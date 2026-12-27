# Phase 8 — Optional offline speech-to-text

A WAV recording remains useful on its own. Offline transcription is a separate,
optional action on a completed file. No Wispr Flow account, API key, subscription
or cloud inference is required. The actual recognition runs with a locally
installed [whisper.cpp](https://github.com/ggml-org/whisper.cpp) executable and model.
FFmpeg converts the selected WAV to 16 kHz, mono, signed 16-bit PCM in a temporary
directory. This does not alter the original recording.

## One-time installation (Windows host)

1. Build and start the Windows companion as in [companion-native.md](companion-native.md)
   and [companion-audio.md](companion-audio.md).
2. Obtain a trusted Windows FFmpeg distribution from the
   [official download page](https://ffmpeg.org/download.html) and extract it.
3. Download the CPU x64 Windows ZIP from the
   [whisper.cpp v1.8.2 release](https://github.com/ggml-org/whisper.cpp/releases/tag/v1.8.2).
   Extract it, keeping its DLLs beside the executable.
4. Obtain a multilingual **ggml-tiny.bin** or **ggml-base.bin** from the
   [upstream model files](https://huggingface.co/ggerganov/whisper.cpp).
   For English-only testing, use ggml-tiny.en.bin. Verify the published model
   checksum from the [pinned model documentation](https://github.com/ggml-org/whisper.cpp/tree/v1.8.2/models).
   These are model weights, not executable installers.
5. In the visible local host's Optional offline transcription panel, choose
   the trusted FFmpeg executable, whisper-cli.exe, and the downloaded .bin file.
   Re-select these on each app launch; no configuration is sent to the controller.
   The installer does not yet bundle or fetch these dependencies.

## Workflow

- Record microphone or system audio via its separate approval and local Start;
  stop and wait for the WAV to show **saved**. The full actual WAV path appears
  on the host. You can share/download the original independently of speech-to-text.
- In the paired Mac/Windows browser, request **Transcribe** for the matching
  source. The host approves, selects a matching saved WAV and clicks **Transcribe
  this WAV**. Approval alone does not start processing. Live or recording audio
  must be stopped before transcription; use the host's Stop button to cancel.
- Auto-detect, English, Hindi, Punjabi and Telugu are available in the UI; the
  CLI accepts Whisper language codes. Use a multilingual model for non-English
  speech. Accuracy varies by model, speech, language mix and noise.
- The recognized text appears only on the host until it explicitly chooses
  **Share transcript with [device]**. The host may copy text, save a new .txt
  at a chosen local path, or discard the in-memory result. It can also revoke
  a pending share. No text is automatically pasted into another application.
- The controller clicks **Receive transcript**, reviews it, then **Copy
  transcript** / **Download TXT**. Paste copied text into the application of
  your choice. If the browser blocks clipboard access, select and manually
  copy the text. A reply includes no host path, executable configuration, or
  model location. Browser memory is cleared on revocation/expiry/disconnect;
  exported files or clipboard copies already made cannot be recalled.

## Option: run on the controller's Mac or Windows laptop

Download the independently shared WAV, install FFmpeg and whisper.cpp locally
from their upstream projects (build whisper-cli as described in the upstream
README), and download a suitable model. Then run the portable utility with
Node.js 24:

```sh
node companion/transcribe-cli.js \
  --input recording.wav --output transcript.txt \
  --ffmpeg /absolute/path/to/ffmpeg \
  --whisper /absolute/path/to/whisper-cli \
  --model /absolute/path/to/ggml-base.bin --language auto
```

Use the appropriate executable paths for your OS. The CLI refuses to overwrite
an existing TXT. It neither connects to the companion host nor records audio.
The initial tools/model download needs Internet access; recognition itself
does not call a remote API. Runtime speed depends on the selected model and
hardware; real-time transcription is not implemented.

## Boundaries and test plan

- Only one job and one in-memory result are retained by the native host; a new
  successful job replaces the previous result. Shared text has a separate
  one-time recipient-bound lease (2 minutes to receive, 5 minutes to review).
- Approved native-recorded WAVs have a ten-minute recording limit; normalization
  rejects overlong/invalid PCM. A transcription has a 30-minute timeout and
  at most 64 KiB of UTF-8 text. Stop, a changed peer or lost host visibility
  cancels running inference and revokes active transcript shares.
- FFmpeg and Whisper run with fixed argument arrays, no shell, no remote
  executable selection or remote launch route. Locally selected executables
  are trusted dependencies. Review your text before sharing.
- Temporary PCM and intermediate recognizer output are removed on normal
  completion, failure and managed cancellation. A sudden power loss/process
  kill may leave a temporary directory; the app does not promise secure
  erasure of local files.
- Unit, separate-process HTTP/HTTPS and Chromium tests use synthetic audio or
  recognition fixtures. The dedicated CI job builds a pinned whisper.cpp,
  verifies the official tiny.en file and checks actual words recognized from
  the upstream JFK public-domain speech WAV. Native Windows smoke verifies
  the local UI approval boundary without real microphones.
- Physical Windows+Mac audio quality/device testing and VirtualBox validation
  remain separate release gates. The feature is not an automatic live
  dictation service.
