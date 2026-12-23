# dsh-remote-token

Manage the current DeepSeek Harness Web login link and lookup key inside **Settings → Remote token**, list every reachable address in one place, and configure FRP tunnels and trusted hosts from the page — without editing YAML.

## The problem

DSH mints a **launch token on every process start** and only ever hands it to the browser through the URL it opens. If you reach DSH through frp, Cloudflare Tunnel, or nginx, that URL never reaches you, and you cannot log in even though you started the process yourself.

`dsh web` prints the tokenized URL in the terminal. The **desktop app does not** — it opens the URL directly and keeps nothing visible. This plugin puts the link where you can copy it.

## Install

From npm:

```bash
dsh plugin --profile <profile> add dsh-remote-token
```

From GitHub:

```bash
dsh plugin --profile <profile> add github:chansanya/dsh-remote-token
```

Or from a local checkout:

```bash
git clone https://github.com/chansanya/dsh-remote-token.git
dsh plugin --profile <profile> add ./dsh-remote-token
```

The plugin ships plain JavaScript with no build step, so no `prepare` script runs and pnpm's build-approval prompt does not appear.

Then open Settings → Remote token.

## What the page shows

Three tabs keep each concern clear:

| Tab | Purpose |
|---|---|
| **访问令牌** | Manage the lookup key (generate / copy / replace / delete) and view a unified **访问链接** card listing every reachable URL together — enabled FRP TCP / HTTP addresses, auto-detected IPv4 network interfaces (LAN, Tailscale `100.64.0.0/10`, and other NICs), extra trusted hosts, and the loopback origin. Once a key is set, each link includes `/dsh-remote-token/token?key=...` with a copy button. |
| **FRP 接入** | Two stacked independent cards (**TCP 代理** and **HTTP 代理**) instead of tabs. Each shows an automatic **已启用** / **未启用** badge, its generated visitor URL, and an inline `frpc` snippet, saved together. |
| **信任主机** | Displays effective trusted authorities (FRP addresses join automatically) and lets you edit extra hosts such as LAN names or internal domains. The collapsed reverse-proxy snippet card has been removed. |

Open a tokenized login URL once in a browser: the server mints a signed session cookie valid for `cookieMaxAgeDays` (30 by default), and later visits need no token.

### Cross-site login jump (`/dsh-remote-token/enter`)

When another web panel opens `http://target/?token=...` cross-site, DSH answers with a `303 -> ./` redirect. Chromium withholds `SameSite=Strict` cookies across cross-site redirect chains, so the first load lands on the 401 screen until the user presses F5.

`GET /dsh-remote-token/enter?token=<token>` forwards the token exchange to the local DSH listener using `node:http` / `node:https` (preserving `Host`, `X-Forwarded-Proto`, `User-Agent`, and `Cookie` so DSH computes the matching `dsh-auth-*` cookie), passes `Set-Cookie` through unchanged (`SameSite=Strict` intact), and returns `200 OK` with a minimal same-origin HTML meta/JS redirect to `/`.

- `GET /dsh-remote-token/token` (JSON) keeps `url`, `localUrl`, and `token`, and adds `enterUrl`.
- Plain browser navigation to `GET /dsh-remote-token/token?key=...` redirects through `enterUrl`.

### Generated frpc config

Both transport cards emit their own `frpc` `[[proxies]]` block with the live loopback port DSH bound filled in:

| Card | frpc type | Activation & notes |
|---|---|---|
| **TCP 代理** | `tcp` + `remotePort` | Enabled automatically once domain and remote port are set; the visitor URL carries the port. Terminate TLS in front. |
| **HTTP 代理** | `http` + `customDomains` | Enabled automatically once domain is set (add `vhost` port to build the full visitor URL); services share frps' `vhost_http_port`. |

Both variants point at `127.0.0.1` because DSH refuses a wildcard bind. `localPort` is read from the live listener, so re-copy the block after DSH restarts on a different port.

## How the token reaches the page

Two independent paths, because one is not enough:

1. **Index injection.** The Host writes `globalThis.__DSH_REMOTE_ACCESS_LINK__` into `index.html` on every render. Free, but only runs when a document loads — and an Electron window may never reload one after the plugin is installed.

2. **On-demand read.** `GET /dsh-remote-token/data` returns the same values. The Settings view requests it on mount, so it works in a window that has been open since before the plugin existed.

The second path is what makes the desktop app usable: without it the page would show "no token" forever, because its document was rendered once and never again.

## Security

The guard matters behind a proxy: **a reverse proxy forwards over loopback, so every request arrives from `127.0.0.1`.** Neither the peer address nor the `Host` header is a reliable fence on its own — `Host` can be forged. So the settings routes lean on the DSH session, and the lookup route on the key.

| Route | Guard | Reachable from |
|---|---|---|
| `GET /dsh-remote-token/data` | DSH session (Host/Origin fence + signed cookie) | any logged-in session, local or proxied |
| `POST /dsh-remote-token/save` | DSH session | any logged-in session |
| `POST /dsh-remote-token/key` | DSH session | any logged-in session |
| `GET /dsh-remote-token/token` | the lookup key | anyone holding the key (JSON returns `url`, `enterUrl`, `localUrl`, `token`) |
| `GET /dsh-remote-token/enter` | process launch token | anyone holding a valid `token` (verified by DSH itself; permanent key never sent) |

All three settings routes are session-scoped. `key` used to require a loopback
Host as well, which blocked a remote operator behind a proxy even though `data`
already returns that key to the same session.

Other properties:

- The launch token is never stored. It lives in process memory and changes on restart.
- The lookup key is kept in credentials, compared in constant time, and never logged — only which channel supplied it.
- `?key=` is accepted so an address bar works; a plain navigation redirects to the login URL instead of printing JSON.

> **This page hands out a credential.** Anyone who can log into DSH can read the login link, and the lookup key alone grants the same access. Keep the DSH listener on `127.0.0.1` and terminate TLS in front; never expose the listener directly.

## Reaching it from outside

Two shapes, and the settings page has a tab for each.

### Direct reverse proxy (a server with its own public address)

No tunnel and no `0.0.0.0` bind: Caddy or nginx listens on the public address and
forwards to the loopback listener.

```caddy
# Caddyfile — certificates and HTTPS are automatic
dsh.example.com {
    reverse_proxy 127.0.0.1:3080
}
```

```nginx
# nginx — Upgrade/Connection are required, the session rides a WebSocket
location / {
    proxy_pass http://127.0.0.1:3080;
    proxy_set_header Host $host;
    proxy_http_version 1.1;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection "upgrade";
}
```

The proxy must forward `Host` unchanged, and DSH must trust that name — the two
sides of one agreement:

```bash
dsh web --port 3080 --host 127.0.0.1 --no-open \
  --public-url https://dsh.example.com/ \
  --trusted-host dsh.example.com
```

### frp tunnel (no public address on the box)

**TCP** gives the proxy its own port, so the visitor's URL carries it —
`http://dsh.example.com:9568/`:

```ini
[dsh]
type = tcp
local_ip = 127.0.0.1
local_port = 3080
remote_port = 9568
```

**HTTP** shares frps' single `vhost_http_port` and tells services apart by domain
alone — `http://frp.example.com:9521/`:

```ini
[dsh]
type = http
local_ip = 127.0.0.1
local_port = 3080
custom_domains = frp.example.com
```

The settings page generates whichever stanza matches the transport you pick.

Whichever shape you use, terminate TLS in front (Caddy, nginx, Cloudflare) — never serve this over plain HTTP to the internet.

## Running on a server (Linux, container)

The plugin has no platform-specific code: paths come from `node:path`, the home directory from `node:os`, and nothing spawns a desktop program. A few deployment notes still apply.

**Bind address.** DSH refuses a wildcard bind, so `--host 0.0.0.0` fails by design. Keep it on `127.0.0.1` and let the tunnel reach it:

```bash
# On the box, behind frp / cloudflared / nginx:
dsh web --port 3080 --host 127.0.0.1 --no-open \
  --public-url https://dsh.example.com/ \
  --trusted-host dsh.example.com
```

Inside a container this is still correct: map the port with `-p 3080:3080` and the tunnel talks to the published port.

**Home directory.** `DSH_HOME` decides where the profile and credentials live; without it the plugin uses `~/.dsh`. Set it when running as a service account:

```bash
DSH_HOME=/srv/dsh dsh web --port 3080 --host 127.0.0.1 --no-open
```

**Credentials.** The lookup key is written through DSH's credential service, which owns the file permissions — the plugin never writes the key itself. Keep `$DSH_HOME` readable only by the service user:

```bash
chmod 700 "$DSH_HOME"
```

**Node version.** `engines` asks for Node **20+**; the plugin uses no syntax newer than that.

**No GUI needed.** Nothing in the plugin opens a file manager, so a headless host works normally.

## Configuration

Optional, in the bundle's `cordis.patch.yml`:

```yaml
- insert:
    - id: dsh-remote-token
      name: 'dsh-remote-token'
      config:
        publicAddress: dsh.example.com:7000
```

| Key | Default | Meaning |
|---|---|---|
| `publicAddress` | `''` | Initial public address (host plus optional port); the settings page edits it afterwards. |

Installs from before 1.1 stored this key as `publicHost`; the reader accepts both, and saving rewrites it as `publicAddress`.

## Diagnostics

Tracing is off. To capture why a link is missing, start DSH with:

```bash
DSH_REMOTE_TOKEN_TRACE=1 dsh web
```

Lines are appended to `$DSH_HOME/dsh-remote-token.trace.log`. A successful render writes:

```
tap head=yes origin=http://127.0.0.1:3080 token=ok rowAt=61
```

`token=MISSING` means the Host could not read the launch token; no `tap` line at all means no document was ever rendered — the usual cause in the desktop app.

Nothing else is written to disk: the link lives on the Settings page.

## Compatibility

Requires DSH `>=0.2.0-rc.1`. Uses `connection.authenticatedUrl()`, `webServer.tapIndex()`, and `webServer.register()`; all three are checked at runtime and the plugin degrades instead of throwing when one is absent.

## License

MIT
