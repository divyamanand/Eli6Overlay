# Companion phase 3 — opt-in private-network HTTPS

This phase extends the pairing demonstrator from localhost-only HTTP to an optional TLS-protected controller endpoint on one explicitly selected private IPv4 interface. The host approval interface **always** stays on local loopback. Media capture, the upstream overlay, remote OS input and file transfer are not connected in this phase.

## Local test mode (unchanged)

    node companion/serve.js

Both host and controller HTTP listeners bind only to 127.0.0.1. Use the two terminal URLs in separate visible browser windows.

## Private-network mode (requires two authorized devices)

The Windows host and controller must be on a private network that allows them to communicate, and the controller must trust the host server certificate. Obtain a certificate for the actual selected private IP from a CA trusted by the controller, with that IP in its subject alternative names. Keep the private key local to the host. Do not commit certificates' private keys or place them in shared folders.

    node companion/serve.js --lan-ip PRIVATE_IP --tls-cert CERT_PEM --tls-key KEY_PEM --controller-port 8443

Replace the placeholders with the host's private IPv4 address, certificate PEM (include any required intermediate chain) and associated key PEM paths. The server refuses wildcard, public and non-IPv4 bind addresses; it also refuses incomplete TLS configuration, expired/not-yet-valid certificates, mismatching IP SANs and mismatching keys. It fails closed instead of falling back to unencrypted LAN access. The OS must own the selected address.

On the Windows host, open the **Host UI** shown in the terminal, keep its approval interface visible, and unlock using the local host key. On the other device, open the printed **HTTPS Controller UI** URL. A valid certificate must be recognized by that device; never ignore browser certificate warnings. Confirm the one-time invitation and the displayed peer IP with the device owner. Requests stay pending until the local host approves each scope.

The server does not adjust firewalls or system trust settings, automatically advertise itself, create port forwards or discover devices. Follow your network owner's access controls; do not expose it to public networks or forward ports from the internet.

## Boundaries and controls

- Local approval and controller routes run on distinct listeners. Only the controller listener can use LAN HTTPS, with TLS 1.2 or newer.
- Exact Host and Origin checks; no permissive CORS. The HTTP mode is loopback-only; the HTTPS mode uses a validated certificate and private interface.
- Single-use invitations and session authorization from phase 2. Pending and approved controller tokens are tied to the actual socket peer IPv4 address (not a claimed name or forwarded header). A changed source IP requires re-pairing. Devices behind shared NAT may have the same observed address, so peer IP is only an extra token constraint, not proof of identity.
- The host sees the observed peer IP before pairing. Device name remains a self-reported label, not a verified identity.
- Process-local rate limits cover invitations (6/minute per peer, 30/minute total) and controller requests (180/minute per peer, 600/minute total); counters have a bounded peer map and reset each minute. These are basic anti-abuse controls, not protection against network-level denial of service.
- The local host can revoke the session regardless of the controller rate limit. Host visibility lease expiry, host stop, controller idle expiry and disconnect revoke scopes. Real hardware capture remains disabled; a trusted native host indicator and consent-controlled adapters must precede any hardware integration.

## Verification

    node --test test/companion/*.test.js

New tests cover address and CLI validation, rate-limit bounds, peer-scoped controller tokens, certificate IP/key rejection, untrusted CA rejection, refusal of plaintext and obsolete TLS, HTTPS pairing across separate Node processes, host-only approval, and throttling over the wire. HTTPS tests create short-lived test-only CA/certificate/private-key files in a temporary directory using OpenSSL and remove them after the test. No production key or certificate is committed.

The local Debian container passed all 23 tests, including an actual TLS handshake and pairing flow on loopback. Local access to network interface inventory and VirtualBox kernel devices is unavailable. No connection to a physical second device, actual Windows desktop or capture adapter was tested. The CI matrix includes Windows, macOS and Linux core tests; a dedicated Ubuntu HTTPS job and Linux browser test also run if the workflow executes. Check the run outcome rather than assuming success.

## Next gate

Validate an actual two-device connection using trusted TLS and the host-visible consent controls. Introduce a distinct, visible shared-notes interface and revocation-aware media adapters only after this gate. Do not link the remote controller to the upstream capture-excluded window or enable unattended capture.
