using System.Buffers.Binary;
using System.Diagnostics;
using System.Text.Json;
using System.Threading.Channels;
using NAudio.CoreAudioApi;
using NAudio.Wave;

// Fixed wire samples: signed little-endian PCM16, native endpoint rate,
// mono/stereo. Multichannel inputs are downmixed to mono. No filesystem IO.
internal sealed class LivePcm
{
    private readonly WaveFormat format;
    public int Rate => format.SampleRate;
    public int Channels => format.Channels <= 2 ? format.Channels : 1;

    public LivePcm(WaveFormat input)
    {
        format = input is WaveFormatExtensible ext ? ext.ToStandardWaveFormat() : input;
        if (format.SampleRate < 8000 || format.SampleRate > 96000 ||
            format.Channels < 1 || format.Channels > 8 ||
            format.BlockAlign != format.Channels * (format.BitsPerSample / 8) ||
            !(format.Encoding == WaveFormatEncoding.Pcm && format.BitsPerSample is 8 or 16 or 24 or 32 ||
              format.Encoding == WaveFormatEncoding.IeeeFloat && format.BitsPerSample == 32))
            throw new InvalidOperationException("Live audio needs a supported PCM/float endpoint (8–96 kHz).");
    }

    private double Sample(ReadOnlySpan<byte> data)
    {
        if (format.Encoding == WaveFormatEncoding.IeeeFloat)
        {
            float value = BitConverter.Int32BitsToSingle(BinaryPrimitives.ReadInt32LittleEndian(data));
            return float.IsFinite(value) ? Math.Clamp(value, -1f, 1f) : 0;
        }
        return format.BitsPerSample switch
        {
            8 => (data[0] - 128) / 128.0,
            16 => BinaryPrimitives.ReadInt16LittleEndian(data) / 32768.0,
            24 => ((data[0] | data[1] << 8 | data[2] << 16) << 8 >> 8) / 8388608.0,
            32 => BinaryPrimitives.ReadInt32LittleEndian(data) / 2147483648.0,
            _ => throw new InvalidOperationException("Unsupported PCM format.")
        };
    }

    public byte[] Convert(ReadOnlySpan<byte> data)
    {
        if (data.Length % format.BlockAlign != 0 || data.Length > format.AverageBytesPerSecond / 2)
            throw new InvalidOperationException("Invalid or oversized audio frame.");
        int frames = data.Length / format.BlockAlign, width = format.BitsPerSample / 8;
        byte[] result = new byte[frames * Channels * 2];
        for (int i = 0; i < frames; i++)
        for (int ch = 0; ch < Channels; ch++)
        {
            double value;
            if (format.Channels <= 2) value = Sample(data.Slice(i * format.BlockAlign + ch * width, width));
            else
            {
                value = 0;
                for (int k = 0; k < format.Channels; k++) value += Sample(data.Slice(i * format.BlockAlign + k * width, width));
                value /= format.Channels;
            }
            var sample = (short)Math.Clamp(Math.Round(value * 32768), short.MinValue, short.MaxValue);
            BinaryPrimitives.WriteInt16LittleEndian(result.AsSpan((i * Channels + ch) * 2), sample);
        }
        return result;
    }
}

internal static class LiveCapture
{
    private const int LeaseMs = 2500, MaxSeconds = 600;

    private static void Report(object data) => Console.Error.WriteLine(JsonSerializer.Serialize(data));
    private static void Format(LivePcm pcm) => Report(new {state="format", sampleRate=pcm.Rate, channels=pcm.Channels, encoding="pcm-s16le"});

    public static int SelfTest()
    {
        var pcm = new LivePcm(WaveFormat.CreateIeeeFloatWaveFormat(48000, 2));
        var input = new byte[16];
        BinaryPrimitives.WriteInt32LittleEndian(input.AsSpan(0), BitConverter.SingleToInt32Bits(-1f));
        BinaryPrimitives.WriteInt32LittleEndian(input.AsSpan(4), BitConverter.SingleToInt32Bits(1f));
        BinaryPrimitives.WriteInt32LittleEndian(input.AsSpan(8), BitConverter.SingleToInt32Bits(float.NaN));
        BinaryPrimitives.WriteInt32LittleEndian(input.AsSpan(12), BitConverter.SingleToInt32Bits(0.5f));
        byte[] converted = pcm.Convert(input);
        if (!converted.SequenceEqual(new byte[]{0,128,255,127,0,0,0,64}))
            throw new InvalidOperationException("Float-to-PCM test failed.");
        var pcm24 = new LivePcm(new WaveFormat(44100, 24, 1));
        if (!pcm24.Convert(new byte[]{0,0,128,255,255,127}).SequenceEqual(new byte[]{0,128,255,127}))
            throw new InvalidOperationException("PCM24 test failed.");
        var surround = new LivePcm(new WaveFormat(48000, 16, 4));
        if (!surround.Convert(new byte[]{0,64,0,192,0,64,0,192}).SequenceEqual(new byte[]{0,0}))
            throw new InvalidOperationException("Downmix test failed.");
        Format(pcm);
        using var stdout = Console.OpenStandardOutput();
        stdout.Write(converted);
        return 0;
    }

    public static async Task<int> Run(string source)
    {
        // Independent short local lease. No audio device is opened until the
        // native host approves, a listener connects and the initial lease arrives.
        var initial = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
        var stop = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        long lastLease = 0;
        _ = Task.Run(() =>
        {
            try
            {
                while (Console.ReadLine() is { } line)
                {
                    if (line != "lease") break;
                    Interlocked.Exchange(ref lastLease, Stopwatch.GetTimestamp());
                    initial.TrySetResult(true);
                }
            }
            finally { initial.TrySetResult(false); stop.TrySetResult(); }
        });
        if (!await initial.Task.WaitAsync(TimeSpan.FromMilliseconds(LeaseMs)) || stop.Task.IsCompleted) return 1;
        var deadline = Stopwatch.StartNew();
        bool Valid() => !stop.Task.IsCompleted && deadline.Elapsed.TotalSeconds < MaxSeconds &&
            Stopwatch.GetElapsedTime(Interlocked.Read(ref lastLease)).TotalMilliseconds < LeaseMs;
        _ = Task.Run(async () =>
        {
            while (Valid()) await Task.Delay(100);
            stop.TrySetResult();
            await Task.Delay(5000);
            Environment.Exit(2);
        });
        if (!Valid()) return 1;

        using WasapiCapture capture = source == "system-audio" ? new WasapiLoopbackCapture() : new WasapiCapture();
        var pcm = new LivePcm(capture.WaveFormat);
        var queue = Channel.CreateBounded<byte[]>(new BoundedChannelOptions(4)
        {
            SingleReader = true, SingleWriter = true, FullMode = BoundedChannelFullMode.Wait
        });
        var stopped = new TaskCompletionSource<Exception?>(TaskCreationOptions.RunContinuationsAsynchronously);
        Exception? captureError = null;
        capture.DataAvailable += (_, data) =>
        {
            if (!Valid()) { stop.TrySetResult(); return; }
            if (data.BytesRecorded == 0) return;
            try
            {
                var chunk = pcm.Convert(data.Buffer.AsSpan(0, data.BytesRecorded));
                if (!queue.Writer.TryWrite(chunk))
                    throw new IOException("Live audio receiver is too slow.");
            }
            catch (Exception e) { captureError = e; stop.TrySetResult(); }
        };
        capture.RecordingStopped += (_, e) => stopped.TrySetResult(e.Exception);
        if (!Valid()) return 1;
        capture.StartRecording();
        Format(pcm);
        using var output = Console.OpenStandardOutput();
        var sender = Task.Run(async () =>
        {
            await foreach (var chunk in queue.Reader.ReadAllAsync())
            {
                if (!Valid()) break;
                await output.WriteAsync(chunk);
                await output.FlushAsync();
            }
        });
        await Task.WhenAny(stop.Task, stopped.Task, sender);
        stop.TrySetResult();
        queue.Writer.TryComplete();
        if (!stopped.Task.IsCompleted) capture.StopRecording();
        var error = await stopped.Task.WaitAsync(TimeSpan.FromSeconds(3));
        await sender.WaitAsync(TimeSpan.FromSeconds(3));
        if (captureError is not null) throw captureError;
        if (error is not null) throw error;
        return 0;
    }
}
