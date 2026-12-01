# Changelog

## 1.1.0

- **The frp tab asks for the transport first.** TCP and HTTP are not
  interchangeable: TCP gives the proxy its own port, so the address carries it
  (`http://dsh.example.com:9568/`), while HTTP shares frps' single vhost port
  and separates services by domain alone (`http://frp.example.com:9521/`).
  The fields now follow the choice — a remote port for TCP, the frps vhost port
  for HTTP — instead of one address field the plugin had to guess apart.
- The visitor URL is derived from those fields and shown above the generated
  stanza, so the address and the config cannot disagree.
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
