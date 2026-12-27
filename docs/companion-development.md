# Companion development — Phase 1

This branch adds an isolated, dependency-free policy and local file-allocation foundation. It does not change the upstream Electron window, enable remote access, collect audio, record the screen, or add a background service. The existing app is not yet connected to the new modules.

## Session contract

- A trusted host-local UI owns the session. Connection identity in the current in-process class is a placeholder for a verified, authenticated transport identity; it is not a credential or pairing implementation.
- The controller can request an individual source and mode, or cancel/stop its own requests. A request never starts capture.
- The host must locally approve the requested scope; the future capture service must only operate while the separate host sharing indicator is actually visible. The boolean in the policy is supplied by trusted host UI, not a remote peer.
- Microphone, system audio and screen sharing are separate scopes. Transcription is optional and separately approved. Record, listen, preview and snapshot are also independent.
- Denial, local Stop All, controller disconnect, window closure, loss of host-visible status, session expiry and process shutdown must revoke authorization and stop actual media when adapters are introduced.
- No automatic capture at startup or reconnection; the future host UI must visibly display the remote device, active sources and a local stop button. It must be separate from any capture-excluded overlay and must not be hidden from screen recordings or screenshots.
- User-selected text or files may be copied explicitly on the controller; no arbitrary remote input injection or access to unrelated clipboard content.

## Local media file allocation

`MediaFiles` accepts bounded Buffer data from trusted local callers, creates per-source subfolders under a locally selected absolute root, assigns unique names, writes exclusively, and returns the actual path and size. It rejects unsupported formats and pre-existing redirecting symlink subdirectories. The helper does not validate or encode media bytes, stream large recordings, provide persistent indexing, or handle mid-write races with a malicious local filesystem actor. Production recording requires a streaming, cancellation-aware writer and format validation.

## Future implementation gates

1. Visible host and controller UI; host-originated consent; expiring authenticated session establishment.
2. Capture adapters limited to the approved sources, explicit start/stop, real sharing indicator, no implicit re-enable after disconnect.
3. Independent local storage, audio/video export and optional local transcription, plus user-selected copy/paste. No cloud transcription dependency.
4. Verify permission revocation and real device behavior on Windows 10/11 and a Mac or second Windows controller using authorized test media. Validate capture under both local and remote network conditions. Do not use protected system windows or attempt to bypass OS security.

## Current test scope

Run from repository root with Node.js 18+:

    node --test test/companion/*.test.js

The separate-process test uses private child-process IPC. A test-only message explicitly simulates the host-side approval and stop UI; it is not a production protocol or a network endpoint. Other tests exercise duplicate/invalid requests, revocation, independent mode authorization and synthetic fixture byte storage in temporary directories. No production devices or third-party content are captured.

The current Linux container lacks /dev/kvm, /dev/vboxdrv, a kernel module build tree and elevated capabilities. VirtualBox cannot be used here. Separate-process tests are not a substitute for Windows VM or hardware integration testing.
