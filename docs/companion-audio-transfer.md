# Companion phase 6 — explicit local WAV sharing

The separate, visible Companion Host can offer one completed recording to its
currently paired Mac or Windows browser controller. Audio is never uploaded
automatically, and the upstream overlay remains unchanged.

## Workflow

1. Build the Windows recorder and pair a controller using the private HTTPS
   configuration in the earlier phase documentation. Loopback HTTP is for
   local development only.
2. Request and locally approve a microphone or system-audio recording, choose
   its local folder, and select Start recording on Windows.
3. Stop recording and wait for the finalized WAV. The host displays the local
   path and size. Only a successful recording in this app session is eligible.
4. On the visible local host, select **Share WAV with [paired device]** next to
   the specific recording. The host discloses the recipient and transfer state.
   No controller-side operation can create the share.
5. On the controller, select **Receive WAV**. After receipt, use the browser's
   audio controls or **Download WAV**. The generated download name is displayed
   on the host; your browser/OS determines the destination folder. You can
   attach that local file in another application manually.
6. Revoke the audio share on the host before offering another recording. A
   completed transfer cannot be recalled from the recipient's device.

## Boundaries and design

- One share at a time, one fetch per share. The offer is bound to the exact
  approved pairing ID, and the transfer endpoint requires that pairing's
  bearer token and network peer, exact browser origin, and a share ID.
  Pairing replacement does not transfer permissions. No arbitrary file path,
  folder browsing, remote filesystem write or host clipboard action exists.
- The ready offer expires after two minutes; an attempted transfer has a
  five-minute deadline. A failed or interrupted transfer consumes the offer;
  retry requires a new explicit local share. Cancel or hide/close/minimize
  the native host, lock/suspend, lose controller presence, change pairing, or
  stop the session to revoke. A renderer heartbeat and short reconciliation
  interval stop stalled sockets as well as active reads.
- At finalization the recorder records the exact file's device/inode, size and
  modification/change timestamps privately. The share reads a verified
  read-only file handle, rejects symbolic/redirected paths and missing or
  changed recordings, checks identity before and after 64 KiB chunks, and
  streams with backpressure and a fixed content length. This is protection
  against pathname substitution and ordinary mutations, not a defense against
  a malicious local administrator with access to the recorder files.
- The controller sees source, generated filename, size and transfer state,
  not the Windows path or filesystem identity. No URL carries a token.
  The private HTTPS route preserves prior certificate/peer/origin checks.
  Cache is disabled and audio playback uses a local browser Blob URL.
  No range requests or automatic retry. The controller keeps at most one
  received WAV in its page and clears it on revocation/disconnect; manually
  downloaded or otherwise copied files cannot be erased remotely.
- Browser memory usage can be significant for long WAVs (the maximum is
  256 MiB of audio data, plus WAV header). Test real-world formats and browsers
  before shipping; the browser may choose not to decode some endpoint-native
  WAV encodings. Raw download remains available for a successfully received file.
- Live audio streaming, offline transcription, clipboard-file insertion and
  screen capture are not implemented in this phase.

## Tests

    node --test test/companion/*.test.js

The local suite exercises two separate processes, exact WAV bytes, strict TLS,
authorization/origin rejection, unknown or stale file shares, concurrent
duplicate requests, one-time consumption, path replacement, missing share
expiry and interrupted sockets. Fixtures are synthetic silence only.

CI also runs a real Chromium browser to receive, decode and download that
synthetic WAV, then verifies Blob URL removal on revocation; Windows CI builds
the actual helper and checks that audio cannot be shared without a finalized
recording. Neither test accesses physical audio hardware.

VirtualBox, physical Windows microphone/system-audio endpoints and live
Mac-to-Windows audio latency/quality still require real-device verification.
