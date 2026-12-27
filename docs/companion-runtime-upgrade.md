# Phase 11 — runtime upgrade and deployment readiness

The separate Companion Host is now pinned to Electron 45.8.2, a supported
stable release on 27 December 2026. See https://releases.electronjs.org/ and
https://www.electronjs.org/docs/latest/breaking-changes. The original overlay
is unchanged and is excluded from the package. Runtime mismatch fails closed;
the build verifies the distribution version before staging any files. Electron
42+ downloads the binary on demand: CI explicitly runs the pinned Electron
package installation script before building or launching any native tests.

Electron 45 separates display-capture permission from camera or microphone
permission. The host permits only a video-only display preflight during the
existing short, one-use local Start lease, and still requires the independent
trusted-frame, user-gesture, approved-display and active-scope checks. There is
no legacy generic-media fallback.

Local connection diagnostics show private IPv4 candidates at startup and the
active transport; HTTPS shows the already validated leaf certificate expiry
and SHA-256 fingerprint. No network discovery, certificate trust changes, or
automatic firewall modifications. The local setup guide is accessible from the
host, and invalid launch configuration receives a local error dialog. HTTPS
still requires explicit CLI arguments and controller-trusted certificates.

## Automated gates

- All Node tests, including isolated runtime pin and connection diagnostics.
- Actual Windows Electron screen tests in development and installed package:
  rejected unapproved display request, then locally approved synthetic preview,
  screenshot and encoded video.
- Packaged native HTTPS smoke uses disposable loopback-only certificates,
  checks trust rejection, host-local diagnostics, explicit device approval,
  inaccessible host endpoint and revocation. No trust-store modification.
- Installer and portable ZIP both run the bundled recorder and restart checks.
  Installer uninstalls on the runner. Any native-command failure stops CI.
- Version 0.1.1-preview release artifacts generated only after these gates pass.

## Remaining release gates

Physical Windows 10/11 x64 and Mac or Windows controller on an authorized
private network. Test local HTTPS trust and pairing; approve each source
individually, use synthetic/test media; verify that minimizing/locking,
disconnecting or revoking stops all sharing. Confirm saved WAV, screenshot,
video, and offline transcription with a trusted local model and tools.

No production signing identity or certificate has been provided. Do not mark an
unsigned artifact as signed, bypass SmartScreen or install a test trust
certificate. A trusted publisher must sign the app executable and installer
through its secure signing process, validate the resulting signatures and
recompute the public checksum manifest after signing. Re-run installation and
uninstallation checks on the final signed outputs. Release remains a developer
preview until those and the physical-device checks pass.
