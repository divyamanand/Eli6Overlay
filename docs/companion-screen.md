# Phase 9 — Screen preview, screenshots, and short video

The **Windows Companion Host** is a separate, ordinary visible window. Screen
capture uses the supported Electron display-media API. It never changes
capture-exclusion flags, hides the capture indicator, bypasses protected
content, or injects input into unrelated applications. The Mac/Windows
controller is the existing paired browser over local transport or private
HTTPS. It does not receive a list of windows or monitors.

## Local controls

1. Keep the host visible on the display you intend to share. Close unrelated
   private content before sharing. Move the host to another display before
   preparation if appropriate.
2. Choose a **Local screen save folder** in the host's Screen storage section
   if you need screenshots or videos. No folder is needed for a live preview.
3. Pair your laptop. In the controller's Screen card choose **Live preview**,
   **Screenshot**, or **Record**. Each is an independent request. The host
   must Approve, then Prepare that specific action, then explicitly click
   **Start sharing this display**. Approval or preparation alone does not
   open the capture stream.
4. The app captures only the display containing the visible host controls,
   using its exact native display ID (no thumbnails or default-first-monitor
   fallback). The local red status and title indicate the active mode.
   A changed display, hide/minimize, session revocation, stale renderer
   heartbeat, screen lock, suspend or capture interruption stops the action.

The implementation does not change Windows permission or protected-content
settings. The Phase 11 Electron 45 preliminary display-capture permission is restricted
to the trusted local Start's short, single-use video-only display request;
actual display selection still requires the independent user-gesture and
exact-display grant. Camera and microphone device permissions remain denied
in the screen renderer. A display that cannot be identified/captured fails closed. Screen
sharing is currently integrated for Windows hosts only.

## Modes

- **Preview**: an explicitly started local live preview generates bounded
  JPEG frames up to 1280×720 (roughly 1–2 frames/sec, not full-motion
  video). Click **View live preview** on the controller. Only the newest
  frame is held in memory; frames expire after three seconds. Preview is
  never saved by the host. Stop either locally or on the laptop. The
  preview session is capped at ten minutes and also ends on pairing expiry.
- **Screenshot**: one JPEG is captured after local Start, and saved in
  `Screenshots/` under the selected local folder. No repeated remote
  screenshots or automatic transfer. Exact screenshot path and size are
  shown on the host.
- **Record**: video-only WebM/VP8, requested max 1280×720, 15 fps and target
  1.8 Mbps. Finish on the host or use **Finish & save video on host** on the
  paired controller to finalize an already-running approved recording.
  It automatically finishes after approximately 55 seconds and has a
  24 MiB memory limit. A normal finish saves the WebM in `Videos/` under the
  selected folder. A general Stop, hide, disconnect or revocation immediately
  stops and discards unfinalized video. Audio capture remains an independent
  consent-controlled feature, and is not mixed into WebM in this phase.

The bounded screenshot/recorded bytes are saved exclusively via the local
media allocator. The most recent completed screen file is listed in the
host UI. Earlier saved files remain in the selected folder.

## Transfer

The host can separately **Share screen file with [device]**, and the controller
can **Receive screen file**, view the image/video, and download the original
captured bytes. No path, filename selection, monitor identifier or remote
start command is accepted over the network. The share expires after two
minutes if not received, supports one delivery, and is revocable during
transfer. A sent file or a downloaded copy cannot be recalled. Browser views
are cleared on revocation/disconnect. Preview frames are bounded, authenticated,
no-store and aborted when approval ends; already delivered frames cannot be
recalled. There is no automatic upload or background service.

## Tests

```sh
node --test test/companion/*.test.js
```

Tests use original synthetic solid-color media, separate host/controller
processes over HTTP and strict HTTPS, scoped authorization, expiration,
revocation, one-time downloads, and browser rendering. Windows native
smoke tests verify local approval and the second Start boundary. A separate
Windows CI job exercises actual Electron display capture, screenshot
storage, video MediaRecorder and finish with a synthetic test desktop; it
does not upload captured content. Physical Windows/Mac or VM testing,
multi-monitor/DPI behavior, long recordings, audio/video muxing and smoother
full-motion transport are future release gates.
