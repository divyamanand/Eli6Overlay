# Companion phase 4 — visible native host and shared notes

The native host is a separate Electron application entry point, not an extension of the upstream capture-excluded browser. A paired controller can request permission to edit its own standard, always-on-top shared-notes window. Audio and screen permissions remain simulated; no actual media is captured.

## Development launch

Phase 11 uses a separate pinned, supported Electron runtime, not the upstream
dependency. From a checkout on Windows PowerShell:

    $version = node -p "require('./companion/runtime').ELECTRON_VERSION"
    npm install --prefix "$env:TEMP/companion-dev-deps" --no-save --no-package-lock "electron@$version"
    & "$env:TEMP/companion-dev-deps/node_modules/.bin/electron.cmd" companion/native

For an approved private network using an already trusted TLS certificate (see phase 3 transport documentation):

    & "$env:TEMP/companion-dev-deps/node_modules/.bin/electron.cmd" companion/native --lan-ip PRIVATE_IP --tls-cert CERT_PEM --tls-key KEY_PEM --controller-port 8443

This phase was a development demonstrator; for the later unsigned Companion installer see companion-windows-preview.md. The upstream app is not distributed with the Companion Host.

1. Keep the native Companion Host window visible and within the display work area. Its controller address appears under Connect your controller.
2. Create an invitation; use the displayed controller address and invitation on the authorized controller browser. Review and approve the device and observed peer locally.
3. On the controller, select **Request shared notes**, then approve the specific request on the host.
4. Enter text, horizontal/vertical position, relative width/height, opacity (70–100%), and whether the notes window is visible. Apply changes.
5. Use Stop on either side for the specific notes request or Stop all & disconnect on the host.

The controller manipulates only this new, approved shared-notes window. Remote minimize/restore affects the notes window, never the local approval controls. Notes are plain text, not HTML, a shell command, browser navigation, generic input injection or remote clipboard access. Text is limited to 1,000 characters and 3,000 UTF-8 bytes, stored in memory and cleared on scope revocation. On Windows/macOS opacity is applied through Electron; Linux opacity behavior depends on the compositor.

## Native host boundaries

- The native host disables the web-admin HTTP listener entirely. A narrowly scoped preload IPC interface accepts host requests only from the trusted local host main frame. All browser permissions are denied in the native shell.
- The host window is a standard visible always-on-top window with a local Stop all control; minimizing, hiding, closing, leaving the visible work area, screen lock and suspend revoke the session. The main process refreshes a presence lease from the native window state; this is not a capture indicator or guarantee over protected OS desktops.
- The separate standard notes window stays in the taskbar and is intentionally included in normal screen captures. Its bounds fit within the primary display work area and avoid the host control window. If insufficient space remains, the notes scope is revoked. No capture exclusion, hidden mode, auto-start or protected-desktop bypass is added.
- Each notes request has a distinct local approval. Session expiry, disconnect, host revocation, controller cancellation and local notes closure reset content and close the display window. No saved note data remains after the session.
- The original upstream application is unchanged and is not remotely controlled. Hardware capture, encoding, file transfer, optional transcription and Windows installation are future work requiring a separate consent-controlled adapter and actual device tests.

## Verification

Local Node tests:

    node --test test/companion/*.test.js

28 tests passed locally. New coverage tests scope isolation, pre-approval rejection, invalid patch rejection, peer constraints, text reset on revocation and idle expiry, non-overlapping bounded geometry, and HTTP behavior without a web admin listener.

The Windows CI native smoke test exercises the real Electron application using an isolated Electron dependency and Playwright (host clicks and authenticated remote HTTP). The Linux browser job also exercises the shared-notes controls in a real Chromium page. These are pending CI execution for this phase; the local container has no Electron or functional Chromium runtime and does not provide VirtualBox or native Windows hardware.
