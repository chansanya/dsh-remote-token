# dsh-remote-token

Show the current DeepSeek Harness Web login link inside **Settings → Remote access**, and configure the public host and trusted hosts for a reverse-proxied deployment — from the page, without editing YAML.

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

Then open Settings → Remote access.

## What the page shows

- **Local login URL** — `http://127.0.0.1:<port>/?token=<token>`, one click to copy
- **Remote login URL** — built from the public host you configure
- **Token** — separately, for pasting into another client

Open the URL once in a browser: the server mints a signed session cookie valid for `cookieMaxAgeDays` (30 by default), and later visits need no token.

### Editing the deployment settings

The same page edits two profile values and writes them through DSH's config editor, so the rest of your patch file is preserved:

| Field | Meaning |
|---|---|
| **Public address** | What a browser types, e.g. `dsh.example.com:7000` or `https://dsh.example.com`. Host plus optional port; a scheme prefix is accepted and decides the printed URL. |
| **Other trusted hosts** | More authorities the fence accepts, one per line — a LAN address, an internal name, a second domain. The public address joins the list automatically on save. |

Leaving extra hosts out is fine; leaving the public address out of the fence is not, which is why it is added for you.

Saving remounts the `dsh-remote-token` and `connection` rows, so the change applies without restarting the process.

### Generated frpc config

The page emits an frpc `[[proxies]]` block for the selected transport, with the loopback port DSH actually bound filled in:

| Tab | frpc type | Notes |
|---|---|---|
| **TCP** | `tcp` + `remotePort` | frps publishes one port; the visitor's URL carries it. Terminate TLS in front. |
| **HTTP** | `http` + `customDomains` | frps routes by domain on `vhost_http_port`; several services can share port 80. The frps-to-local hop is plaintext. |
| **HTTPS** | `https` + `customDomains` | frps routes on `vhost_https_port` and terminates TLS; configure the certificate on frps. |

Every variant points at `127.0.0.1` because DSH refuses a wildcard bind. `localPort` is read from the live listener, so re-copy the block after DSH restarts on a different port.

## How the token reaches the page

Two independent paths, because one is not enough:

1. **Index injection.** The Host writes `globalThis.__DSH_REMOTE_ACCESS_LINK__` into `index.html` on every render. Free, but only runs when a document loads — and an Electron window may never reload one after the plugin is installed.

2. **On-demand read.** `GET /dsh-remote-token/data` returns the same values. The Settings view requests it on mount, so it works in a window that has been open since before the plugin existed.

The second path is what makes the desktop app usable: without it the page would show "no token" forever, because its document was rendered once and never again.

## Security

Routes are guarded at two levels, and the distinction matters behind a proxy: **a reverse proxy forwards over loopback, so every request arrives from `127.0.0.1`.** Neither the peer address nor the `Host` header is a reliable fence on its own — `Host` can be forged.

| Route | Guard | Reachable from |
|---|---|---|
| `GET /dsh-remote-token/data` | DSH session (Host/Origin fence + signed cookie) | any logged-in session, local or proxied |
| `POST /dsh-remote-token/save` | DSH session | any logged-in session |
| `POST /dsh-remote-token/reveal` | session **and** loopback Host | the machine only |
| `POST /dsh-remote-token/key` | session **and** loopback Host | the machine only |
| `GET /dsh-remote-token/token` | the lookup key | anyone holding the key |

The two host-side routes stay loopback-only because they launch a process and change a credential; a remote viewer has no business causing either. Everything else leans on the session DSH already issued, which is why a proxied visitor can still read their own login link.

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
