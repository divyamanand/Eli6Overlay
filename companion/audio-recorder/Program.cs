using System.Diagnostics;
using System.Text.Json;
using NAudio.Wave;
using NAudio.CoreAudioApi;

// Local process only. The host must maintain a short stdin lease; there is
// no network listener, background service, device switching or auto-restart.
internal static class Program
{
    private const long MaxBytes = 256L * 1024 * 1024;
    private const int MaxSeconds = 600;
    private const int LeaseMilliseconds = 2500;

    private static void Report(string state, string? message = null) =>
        Console.WriteLine(JsonSerializer.Serialize(new { state, message }));

    private static string OutputPath(string filename)
    {
        if (!Path.IsPathFullyQualified(filename) ||
            !string.Equals(Path.GetExtension(filename), ".wav", StringComparison.OrdinalIgnoreCase))
            throw new ArgumentException("An absolute WAV output path is required.");
        return Path.GetFullPath(filename);
    }

    private static async Task<int> Main(string[] args)
    {
        try
        {
            if (args.Length == 2 && args[0] == "--self-test")
            {
                // Synthetic silence only; this test never opens an audio device.
                using (var output = new FileStream(OutputPath(args[1]), FileMode.CreateNew, FileAccess.Write))
                using (var writer = new WaveFileWriter(output, new WaveFormat(16000, 16, 1)))
                    writer.Write(new byte[32000], 0, 32000);
                Report("finished");
                return 0;
            }
            if (args.Length == 1 && args[0] == "--live-self-test") return LiveCapture.SelfTest();
            if (args.Length == 2 && args[0] == "--live" && args[1] is ("microphone" or "system-audio"))
            {
                if (!Console.IsInputRedirected) throw new InvalidOperationException("A local host lease is required.");
                return await LiveCapture.Run(args[1]);
            }
            if (args.Length != 4 || args[0] != "--source" || args[2] != "--output" ||
                args[1] is not ("microphone" or "system-audio"))
                throw new ArgumentException("Expected --source microphone|system-audio --output <absolute WAV path>.");
            if (!Console.IsInputRedirected) throw new InvalidOperationException("A local host lease is required.");
            return await Record(args[1], OutputPath(args[3]));
        }
        catch (Exception ex)
        {
            if (args.Length > 0 && args[0].StartsWith("--live", StringComparison.Ordinal))
                Console.Error.WriteLine(JsonSerializer.Serialize(new { state = "error", message = ex.Message }));
            else Report("error", ex.Message);
            return 1;
        }
    }

    private static async Task<int> Record(string source, string output)
    {
        // Wait for an explicit initial lease before opening any audio endpoint.
        // Console reads can block on some hosts, so isolate them from the
        // capture worker and monitor timeout on a separate task.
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
        if (!await initial.Task.WaitAsync(TimeSpan.FromMilliseconds(LeaseMilliseconds)) || stop.Task.IsCompleted)
            return 1;

        var deadline = Stopwatch.StartNew();
        bool LeaseValid() => !stop.Task.IsCompleted &&
            deadline.Elapsed.TotalSeconds < MaxSeconds &&
            Stopwatch.GetElapsedTime(Interlocked.Read(ref lastLease)).TotalMilliseconds < LeaseMilliseconds;
        _ = Task.Run(async () =>
        {
            while (LeaseValid()) await Task.Delay(100);
            stop.TrySetResult();
        });
        // A wedged device/driver must not keep this helper alive after
        // revocation or host disappearance. The partial file is not published.
        _ = Task.Run(async () =>
        {
            await stop.Task;
            await Task.Delay(5000);
            Environment.Exit(2);
        });
        if (!LeaseValid()) return 1;

        string partial = output + ".partial";
        bool owned = false;
        long written = 0;
        try
        {
            using (WasapiCapture capture = source == "system-audio" ? new WasapiLoopbackCapture() : new WasapiCapture())
            using (var stream = new FileStream(partial, FileMode.CreateNew, FileAccess.Write, FileShare.None))
            {
                owned = true;
                using var writer = new WaveFileWriter(stream, capture.WaveFormat);
                var stopped = new TaskCompletionSource<Exception?>(TaskCreationOptions.RunContinuationsAsynchronously);
                Exception? writeError = null;
                capture.DataAvailable += (_, data) =>
                {
                    if (!LeaseValid()) { stop.TrySetResult(); return; }
                    try
                    {
                        if (written + data.BytesRecorded > MaxBytes) { stop.TrySetResult(); return; }
                        writer.Write(data.Buffer, 0, data.BytesRecorded);
                        written += data.BytesRecorded;
                    }
                    catch (Exception ex) { writeError = ex; stop.TrySetResult(); }
                };
                capture.RecordingStopped += (_, e) => stopped.TrySetResult(e.Exception);
                if (!LeaseValid()) return 1;
                capture.StartRecording();
                Report("recording");
                await Task.WhenAny(stop.Task, stopped.Task);
                if (!stopped.Task.IsCompleted) capture.StopRecording();
                // Fail fast on a stuck driver instead of publishing a corrupt WAV.
                var error = await stopped.Task.WaitAsync(TimeSpan.FromSeconds(3));
                if (writeError is not null) throw writeError;
                if (error is not null) throw error;
            }
            if (written == 0)
            {
                Report("error", "No audio samples received from the selected endpoint.");
                return 1;
            }
            File.Move(partial, output, overwrite: false);
            owned = false;
            Report("finished");
            return 0;
        }
        finally
        {
            if (owned) try { File.Delete(partial); } catch { /* incomplete file is never published */ }
        }
    }
}
