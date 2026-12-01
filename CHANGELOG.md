# Changelog

## 1.10.1

- **Fix: POST /dsh-remote-token/save had no guard.** It wrote the trust fence
  for any request that could reach the port, so a proxied visitor could add
  their own authority to `trustedHosts` and defeat the Host/Origin fence. It
  now requires a DSH session, matching what the docs already claimed.
- The file header had drifted from the code (it still described the old
  tap-only design and a listener-origin restriction that no longer existed);
  it now lists the guard for each route and why a peer-address check alone is
  not enough behind a proxy.

## 1.10.0

- The frp tab exposes extra trusted hosts again: the fence often needs a LAN name beside the public one. The public address still joins the list automatically.

## 1.9.0

- **Removed the `reveal` route.** Opening a file manager needs a desktop session, and the button had no entry in the page anyway; a headless server has neither DISPLAY nor `xdg-open`. The plugin now contains no platform-specific code at all.
- Docs: a server/container section covering the bind-address rule, `DSH_HOME`, credentials permissions, and the Node floor.

## 1.8.0

Security and portability pass before making the plugin public.

- **Guards no longer trust the peer address alone.** Behind a reverse proxy every request arrives from `127.0.0.1`, so the loopback check admitted proxied visitors. Routes that read state now use DSH's own session check (`connection.requestRejection`), and the two host-side routes (`reveal`, `key`) additionally require a loopback `Host`.
- **Copy falls back when `navigator.clipboard` is unavailable.** It only exists in a secure context, so a proxied page on plain http could not copy at all; a hidden textarea plus `execCommand('copy')` covers that.
- **Key generation no longer spreads the byte array** into `String.fromCharCode`, which would overflow the stack for a longer key, and reports a failure instead of throwing.
- Docs: the security section now states which routes are session-scoped and which are host-only, and why the peer address is not a fence.

## 1.7.2

- Verification forms switch with tabs instead of stacking.

## 1.7.0

- The lookup route accepts `?key=` so a browser address bar works; a plain navigation redirects to the login URL, a JSON caller still gets the payload.
- A copy-ready `curl` command and browser link are shown on the page.

## 1.6.0

- A stored key is readable again, so forgetting it no longer forces a reset that invalidates every configured client.

## 1.5.0

- Settings split into an access-token tab and an frp tab.
- The frp tab asks for the public address once; it feeds both the trust fence and the advertised URL.
- Generated frpc config for HTTP and TCP transports.

## 1.0.0

- First release: show the current login link in Settings for a reverse-proxied deployment.
