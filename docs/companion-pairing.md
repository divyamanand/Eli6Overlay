# Companion phase 2 — local pairing demonstrator

## Run

Use Node.js 18 or later from the repository root. No npm dependencies are needed for the local demonstrator.

    node companion/serve.js

The terminal prints two distinct loopback URLs plus a freshly generated host access key. The key is a local credential: keep it private and enter it only in the Host UI.

1. Open the printed Host URL in a visible browser window. Enter the key and unlock.
2. Create a one-time invitation. Open the Controller URL in a separate browser window (keep the Host visible).
3. Enter a device name and the invitation. The host reviews the request and approves or denies it.
4. On the controller, request an audio, screen, or transcription action. Independently approve or deny it on the host. The controller may cancel or stop a request.
5. Stop all on the host or disconnect on the controller. An expired session cannot be resumed with its previous token.

This is a localhost demonstration. It does **not** expose ports to the LAN or internet. It is not yet integrated with the existing Electron overlay. A browser UI on another physical computer cannot connect directly to these loopback URLs.

## Security boundaries

- Host and controller use separate listeners bound to 127.0.0.1. The controller server has no host approval routes.
- Both listeners require exact Host and Origin checks for API requests, with no CORS allowance. Role authorization uses independent high-entropy tokens, stored as hashes in the session service, carried in bearer headers, not URLs or browser persistence. The local host key is generated per server run.
- Invitations are single-use, rotate on reissue, and expire after 2 minutes. Claiming a code only creates a pending pairing. The host has 90 seconds to approve it. Pending and active sessions use an opaque controller token.
- An approved session has a 30-minute maximum and a 30-second controller activity timeout. A separate host presence lease expires after 12 seconds; the Host UI refreshes it only while visible and asks to revoke when hidden. The lease is a demonstrator safeguard, not a trusted native OS capture indicator.
- None of the approvals enable physical device access. The UI explicitly labels all requests as policy-only, browser camera/microphone/display capture is disabled, and no media adapter, shell execution, remote clipboard access or background capture is exposed.
- Only the local host can approve a pairing or media scope. Revocation clears all pending and approved scopes and invalidates old controller tokens.
- HTTPS with verified peer identity, rate limiting appropriate for remote transport, secure native host consent/indicator controls, and revocation-aware media adapters are mandatory before any cross-device hardware capture integration. Do not bind the test server to a public address.

## Verification

    node --test test/companion/*.test.js

Includes the phase 1 suite, fake-clock expiration tests, and real HTTP integration tests with the server and controller in separate Node.js processes. These exercise bearer-role separation, denied cross-origin and wrong-Host calls, invalid/replayed invitations, scope-by-scope authorization, revocation, and malformed input. They use no physical screen or microphone.

Optional UI smoke test (Playwright and a compatible Chromium installed separately):

    node test/companion/browser-smoke.cjs

Set CHROMIUM_BIN to use an existing Chromium executable. It opens independent browser contexts, clicks through pairing, approval, recording request, stopping, transcription denial, and session revocation. The provided environment has Playwright but no functional Chromium binary, so the optional browser run is pending. The local Node suite passed 17/17.

The proposed GitHub Actions workflow runs the core suite on Linux, Windows and macOS, plus the optional browser smoke test on Linux. A workflow configured in a draft PR is not proof that these checks have run; inspect the actual CI results.

VirtualBox remains unavailable in the restricted Linux container. Actual Windows/macOS hardware, LAN transport, capture and transcription validation remain future gates.
