# Companion phase 7 — explicit live listening

The separate, visible Companion Host can stream Windows default microphone or
system output audio to its current paired Mac/Windows browser controller.
Listening is independently authorized per source, creates no recording file,
and does not change or control the upstream overlay.

## Workflow

1. Build the Windows helper and start the native Companion Host as in phase 5.
   Pair the browser over the private HTTPS configuration from phase 3.
2. On the controller select **Listen live** for the desired source.
3. On the visible Windows host review and approve the request, then separately
   choose **Enable live listening**. The sticky sharing indicator and title
   disclose the source. No audio device is opened yet.
4. On the controller's Live audio panel select **Listen to Microphone** or
   **Listen to System audio**. This user gesture starts Web Audio playback and
   subscribes to the matching ready grant. Each source needs its own actions.
5. Use Stop listening or Stop on the controller, Stop for the scope on the
   host, or Stop all & disconnect on the host. A fresh request and local
   Enable are required for a new stream.

Microphone and system audio may be listened to independently at the same time.
Recording and live listening the same source concurrently is not implemented;
stop one before starting the other. Capture is only from the Windows default
endpoints, not from a remotely chosen device. Recording to disk and WAV
sharing remain independent existing workflows.

## Transport and bounded playback

- The host-only enable is bound to the current paired ID, approved listen
  scope and source. It is usable for one subscriber; the private HTTPS POST
  uses the existing peer-bound bearer token and exact Origin validation.
  No token is in the URL. Loopback HTTP remains development-only.
- Ready grants expire in two minutes, connecting is limited to ten seconds,
  and live listening to ten minutes. No automatic reconnection or background
  service. Controller cancellation/disconnect/expiry, host visibility loss,
  local Stop, lock, suspend or renderer failure ends the grant.
- The NAudio helper opens a device only after an authenticated subscriber
  attaches and a short local stdin lease arrives. It uses separate stderr
  format metadata and a binary stdout pipe, not a file or network listener.
  It checks validity before every capture callback and uses a four-chunk
  queue. Slow output or lost lease stops capture, with bounded process
  shutdown. The host closes the network response before removing its lease.
- The wire is signed 16-bit little-endian PCM at the native endpoint's rate
  (8–96 kHz). Mono/stereo stays mono/stereo; 3–8 channels downmix to mono.
  Unsupported formats fail closed. There is no network codec or resampler
  in this phase. Bitrate for 48 kHz stereo is about 1.54 Mbps per source before
  transport overhead; two such sources require about 3.07 Mbps. A silent
  WASAPI loopback endpoint may not emit samples until it plays audio.
- The HTTP response is streamed with backpressure. A one-second stalled
  write ends the grant instead of queuing indefinitely. Browser Web Audio
  schedules 20 ms blocks, keeps less than one partial block and a bounded
  playback queue, and discards stale scheduled audio rather than letting
  latency grow. The receiver has no saved WAV, persistent buffer or automatic
  transcription. Stopping discards its pending playback. Already delivered
  samples cannot be recalled from a recipient.
- This is a LAN-oriented first implementation. Physical device behavior,
  audio quality, dropouts, CPU use, actual latency, Mac Safari and remote
  cross-device interoperability still need testing. No protected-desktop
  bypass, unattended listening or capture exclusion is introduced.

## Verification

    node --test test/companion/*.test.js

Tests use separate workers that emit synthetic silence, not a microphone or
system endpoint. They cover approve/enable/subscription separation, independent
sources, authorization/origin rejection, strict HTTPS, local/remote stop,
disconnect, invalid format, slow receiver and bounded/fractional PCM playback.

Windows CI builds the actual .NET helper and runs synthetic float/PCM and
downmix conversion checks plus no-lease rejection. The native Electron smoke
test verifies enable state without subscribing to hardware. Chromium exercises
real Web Audio scheduling with a synthetic PCM producer and verifies that
revocation stops further scheduling.

The local environment has no VirtualBox, Windows guest, physical audio
endpoint or .NET SDK. The helper and native/browser tests are executed by CI;
do not interpret these tests as actual two-device audio-quality or latency
measurements. Optional offline transcription and screen capture are later
phases.
