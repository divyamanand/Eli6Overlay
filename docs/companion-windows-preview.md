# Companion Host — Windows x64 development preview (Phase 11, 0.1.1)

This distribution contains the visible Companion Host, not the upstream overlay.
It is unsigned development software using the pinned Electron 45.8.2 release,
supported at the time of the Phase 11 upgrade (December 2026). Do not deploy it
as production software: refresh runtime security updates and sign/test the
installer with a trusted publisher certificate before distribution. Windows
10/11 x64 support still needs physical-device validation.

## Install or extract

- Download the Windows preview artifact from the successful Phase 11 GitHub
  Actions run. Compare the installer or portable ZIP SHA-256 with
  `SHA256SUMS.txt` using `Get-FileHash -Algorithm SHA256 <file>`.
- Run the installer normally, or extract the entire portable ZIP into a local
  folder and open `CompanionHost.exe`. Do not run the executable out of the ZIP.
- The per-user installer includes Electron and the self-contained Windows
  .NET recorder; neither Node nor a separately installed .NET runtime is
  required. It creates Start-menu entries, does not start the host at logon,
  request administrator privileges, install a service, open firewall ports or
  add trust certificates. Uninstall through Windows Settings; media files and
  per-user preferences remain. Portable refers to the app files, not settings.
- Keep the visible host controls open. On launch, nothing is capturing and no
  device is paired. The app defaults to a localhost-only controller address.

## Connect your Mac or another Windows device

The controller is a web page; it needs no installation. On a private network
you control, expand **Connection details** on the host to see candidate local
private IPv4 addresses at launch. Choose the correct network interface and obtain a
certificate with that IP as a SAN, issued by a CA already trusted on the
controller. Keep the associated PEM private key on the Windows host. Consult
your network administrator if needed. Exit Companion Host, then launch it
explicitly from PowerShell (replace the example placeholders):

    & "C:\path\to\CompanionHost.exe" --lan-ip PRIVATE_IP --tls-cert "C:\path\host-cert.pem" --tls-key "C:\path\host-key.pem" --controller-port 8443

The installer default is under `$env:LOCALAPPDATA\Programs\Companion Host`.
The app refuses incomplete/mismatched TLS configuration and never uses
unencrypted LAN HTTP. It does not automatically configure firewall access,
certificate trust or network discovery. Do not forward ports to the internet,
use a public interface, or ignore certificate warnings. The local Connection
details panel displays the configured transport and certificate SHA-256 fingerprint
and expiry for troubleshooting, never the private key. The controller must still
validate trust independently. Open setup guide opens this bundled local file. If
configuration fails, the packaged app closes its listener and displays an error.

When the host is visible, copy the controller HTTPS address from the host to
the controller browser. Click Create invitation on the host, enter its
one-time code on the controller, confirm the observed peer and approve the
pair on the host. Each capture, listening or sharing scope requires its own
visible approval; starting capture is a further local action. Stop all &
disconnect is always available for an active session. Closing or minimizing
the host revokes sharing. No consent or session is persisted.

## Audio, screenshots, video and optional transcription

Choose local folders in the host before recording or saving. Audio WAVs are
stored under the selected root's `Audio\Microphone` or `Audio\System`
subdirectories. Screenshots and WebM files are local; live previews are not
stored. The UI displays each completed file path. Sharing a completed file is
a separate, locally authorized action. Received files can be copied or pasted
using the controller's normal OS file/clipboard functionality.

For optional offline transcription, obtain trusted Windows builds of FFmpeg
(https://ffmpeg.org/download.html) and whisper.cpp
(https://github.com/ggml-org/whisper.cpp/releases), together with a compatible
Whisper GGML model (https://github.com/ggml-org/whisper.cpp/tree/master/models).
These tools and models are not bundled, downloaded, or run on startup. Use
a multilingual model if you want Hindi, Punjabi or Telugu. In Optional offline
transcription, choose the FFmpeg executable, whisper-cli executable and model
file. After a completed WAV and the appropriate approval, use Transcribe this
WAV and locally review, copy, save or explicitly share the text. No paid API is
necessary; recognition quality varies by model and recording.

Selected paths are remembered at the preferences file shown in the host UI.
Missing files/folders are cleared on restart and need selection again. Clear
saved paths removes these preferences, not media. Saved recordings are not
automatically reindexed or shared across sessions. Local settings contain no
invitations, private keys, controller tokens, approved scopes or media content.

## Reproduce the package

On Windows x64 with Node 24, .NET SDK 8 and Inno Setup 6, from the repo root:

    $version = node -p "require('./companion/runtime').ELECTRON_VERSION"
    npm install --prefix "$env:TEMP/companion-pack-deps" --no-save --no-package-lock "electron@$version"
    node "$env:TEMP/companion-pack-deps/node_modules/electron/install.js"
    .\companion\packaging\build-windows.ps1 -ElectronDist "$env:TEMP/companion-pack-deps/node_modules/electron/dist" -WorkDir "$env:TEMP/companion-pack-work" -OutputDir "$env:TEMP/companion-pack-out"

Use clean, unused WorkDir and OutputDir paths. The package uses the project MIT
license, Electron/Chromium's distribution notices, the NAudio 2.2.1 license,
and .NET runtime notices. GitHub CI builds and exercises both distributions
on a hosted Windows runner with synthetic media, not a physical microphone.
The build validates the exact runtime distribution version; native test jobs and
the installer use the same pin in companion/runtime.js.

Source: https://github.com/divyamanand/Eli6Overlay
