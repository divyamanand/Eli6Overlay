# Companion phase 5 — locally approved Windows audio recording

This phase adds a dedicated Windows recorder to the separate, visible Companion
Host. The upstream overlay remains untouched. No capture exclusion, unattended
recording, protected-desktop bypass, or remote input injection is introduced.

## Build and run from source

Prerequisites: Windows 10/11 with a working default microphone/render endpoint,
.NET 8 SDK, and the development dependencies from the complete repository
checkout. The helper uses the pinned open-source NAudio 2.2.1 library and WASAPI.
See [NAudio's loopback documentation](https://github.com/naudio/NAudio/blob/main/Docs/WasapiLoopbackCapture.md).

    dotnet build companion/audio-recorder/Companion.AudioRecorder.csproj --configuration Release
    npm exec -- electron companion/native

For a separate authorized Mac or Windows controller, use the private HTTPS
configuration from phase 3. The controller is a browser. The local Windows
host is the only component that can authorize and launch recording.

1. Pair as described in the native host documentation.
2. In the Windows host, choose a local recording folder. This selection stays
   in memory for this app process; no controller request can change it.
3. Request **Record** under Microphone or System audio from the controller.
4. Review and approve the request on Windows, then select **Start recording**
   locally. Approval alone never opens a capture device. The title and sticky
   recording banner disclose active recording and its source.
5. The controller displays the active recording state for its own approved
   scope. Use Stop on either device, or Stop all & disconnect on the host.
6. The host shows the completed recording's full file path and size. Separate
   source requests can run concurrently, producing separate WAVs.

## Files and scope

- The host saves WAV files under the chosen folder in `Audio/Microphone` and
  `Audio/System`, with a timestamp and random identifier. No existing file
  is overwritten. Incomplete writes use a separate `.partial` filename.
- The helper uses the Windows default input or output endpoint (loopback),
  not a hidden screen recording. The device's audio format is retained.
  Idle loopback may produce no samples; no empty file is published.
  Default endpoint changes, audio-device access errors and disconnects may
  require a fresh request. Actual hardware behavior remains to be verified.
- Each recording has a 10-minute and 256 MiB audio-data cap. No recording
  resumes automatically. Local stop, controller cancellation or expiry,
  host visibility loss, lock, suspend, renderer failure and disconnect end
  authorization. The helper also stops accepting samples when its short lease
  expires (2.5 seconds); it receives only local stdin commands and has no
  network transport. A wedged worker is terminated after a bounded grace.
- The host only marks a file saved after successful helper finalization and a
  basic RIFF/WAVE header check. If forced termination prevents cleanup, an
  orphan `.partial` may remain for the local owner to inspect/delete.
- The controller receives recording state only, not file paths or audio.
  File transfer, raw audio playback on the controller, clipboard/file paste,
  live stream, optional offline transcription, and screen capture remain
  separate future features. Unavailable media scopes are simulations.
- This is source-code development, not a packaged, shipped product. Review
  Electron dependencies, installer signing, file permissions, retention,
  recording disclosures and device interoperability before distribution.

## Verification

    node --test test/companion/*.test.js

Local tests cover approval/start separation, independent recording sources,
unique file paths, stop/revocation, races, fixed recording limits, worker errors,
redirected storage directory rejection, and status-only disclosure. They use
separate child processes and synthetic silence, not physical capture.

Windows CI builds the actual .NET helper and verifies WAV serialization,
exclusive file creation and fail-closed behavior without a local lease. The
Electron smoke test checks the native host's audio approval (without starting
capture) as well as the shared notes tests. The CI runner is not a substitute
for a two-device test with a real Windows audio endpoint and Mac/Windows
controller.

The current local execution environment does not have VirtualBox, a Windows
guest, a physical audio endpoint, or a .NET SDK; native helper compilation and
the GUI smoke test are delegated to Windows CI. No physical device recording,
latency, audio quality or real cross-device audio transmission is claimed.
