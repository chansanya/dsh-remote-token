# Changelog

## 1.3.0

- **Both transport authorities are kept.** With a TCP port and an frps vhost
  port configured, the same instance answers on either, so both go into the
  fence. Previously saving while on one transport replaced the other's entry,
  silently revoking access over it.
- **Ports are validated before they reach the fence.** A value outside 1-65535
  used to be concatenated into the authority, producing a profile the fence
  refused to load — one bad keystroke away from a broken install.
- The visitor URL sits with the fields that produce it on the frp tab, so it is
  copied from where it is built instead of from a separate card.
## 1.2.1

- The third tab is the trust fence, renamed to match what it holds, and it now
  opens with the hosts that are actually in force. The address from the frp tab
  joins that list automatically, so without showing it the list looked shorter
  than the fence really was.
- The reverse-proxy examples live on that tab: a proxy presents the host, the
  fence decides whether DSH answers it, and a name in one but not the other
  loads a page that then fails every API call.
## 1.2.0

### A tab for the plain reverse-proxy case

Not every deployment needs a tunnel. On a cloud server the box already has a
public address, so Caddy or nginx can forward straight to the loopback listener
— no frp, and no `0.0.0.0` bind (which DSH refuses anyway).

The new tab carries a ready Caddyfile, an nginx server block, and the matching
`dsh web` invocation, all filled in with the domain from the frp tab.

The nginx block includes `Upgrade` and `Connection`: the session rides a
WebSocket, and a proxy that drops those headers breaks it after the first page
load — a failure that looks like a DSH bug rather than a proxy misconfiguration.

## 1.1.2

### The frp tab now asks for the transport first

TCP and HTTP are not interchangeable, and one address field could not express
both:

| Transport | Port | Why |
|---|---|---|
| **TCP** | its own `remotePort` on frps | the visitor's URL carries it — `http://dsh.example.com:9568/` |
| **HTTP** | frps' shared `vhost_http_port` | services are told apart by domain alone — `http://frp.example.com:9521/` |

The form leads with the choice and shows the fields that belong to it: a remote
port for TCP, the frps vhost port for HTTP. Both are stored in the profile, so
reopening the page keeps them.

### Also in this release

- The trust fence has its own card. It is not part of the frp setup: frp brings
  traffic in, `trustedHosts` decides whether DSH answers it, and mixing the two
  suggested the domain alone was enough.
- The frp tab no longer repeats the visitor URL. The address that matters is the
  one with a token on the access-token tab.

## 1.0.0

First public release.

### What it does

DSH mints a launch token on every process start and only hands it to the browser
through the URL it opens. Reach DSH through frp, cloudflared, or nginx and that
URL never arrives, so you cannot log in even though you started the process
yourself. This plugin puts the link in Settings, where it can be copied, and
gives you a key-guarded way to fetch it after an unattended restart.

### Features

- **Login link in Settings** — the public URL, one click to copy. Falls back to
  the loopback URL when no public address is configured.
- **frp helper** — one address field feeds both the trust fence and the
  advertised URL; extra authorities (a LAN name beside the public one) are
  accepted; `frpc` config is generated for the HTTP and TCP transports.
- **Remote recovery** — `GET /dsh-remote-token/token` answers the current login
  URL to any caller holding your key. `?key=` works from an address bar and
  redirects to the login page; the header form returns JSON for scripts.
- **Key management** — generate, mask, copy, replace, or delete the key from the
  page. It lives in credentials, never in the profile patch file.

### Security

- Routes are guarded by DSH's own session fence (`connection.requestRejection`),
  not by the peer address: behind a reverse proxy every request arrives from
  `127.0.0.1`, so a loopback check would admit proxied visitors, and a `Host`
  header can be forged.
- `save` and `data` require a session; `key` additionally requires a loopback
  `Host`, because it changes a credential held on the machine.
- The lookup key is compared in constant time and never logged — only which
  channel supplied it.
- The launch token is never stored; it lives in process memory and changes on
  restart.

### Portability

No platform-specific code: paths come from `node:path`, the home directory from
`node:os`, and nothing is spawned. Runs the same on Windows, macOS, and a
headless Linux box. Requires Node 20+ and DSH `>=0.2.0-rc.1`.

See the README's server section before deploying: DSH refuses `--host 0.0.0.0`
by design, so keep the listener on `127.0.0.1` and let the tunnel reach it.
