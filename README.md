# dsh-remote-token

Show the current DeepSeek Harness Web login link inside **Settings → Remote access**, and configure the public host and trusted hosts for a reverse-proxied deployment — from the page, without editing YAML.

## The problem

DSH mints a **launch token on every process start** and only ever hands it to the browser through the URL it opens. If you reach DSH through frp, Cloudflare Tunnel, or nginx, that URL never reaches you, and you cannot log in even though you started the process yourself.

`dsh web` prints the tokenized URL in the terminal. The **desktop app does not** — it opens the URL directly and keeps nothing visible. This plugin puts the link where you can copy it.

## Install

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
| **Trusted hosts** | Authorities the `/api` fence accepts, one per line. The public address is added automatically on save — without it the page loads but every API call returns 403. |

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

- `GET /dsh-remote-token/data` accepts **loopback callers only** (`127.x`, `::1`). It carries no secret, so the peer address is the fence. A proxied public visit gets 403.
- `POST /dsh-remote-token/save` writes only to the profile's own patch rows through the config editor, and validates authorities before writing.
- The token itself is never stored. It lives in process memory and changes on restart.

> **This page hands out a credential.** Anything that can reach that route on loopback can read it and log in as you. Keep the port bound to `127.0.0.1`; do not expose the DSH listener directly to a network.

## Using it with a reverse proxy

```bash
# Advertise the public URL and trust its authority, in one command:
dsh web --port 3080 --host 127.0.0.1 \
  --public-url https://dsh.example.com/ \
  --trusted-host dsh.example.com
```

Equivalently, set the same two values through this settings page.

Then point your tunnel at `127.0.0.1:3080`:

```ini
# frp
[dsh]
type = tcp
local_ip = 127.0.0.1
local_port = 3080
remote_port = 3080
```

Terminate TLS in front (nginx, Caddy, Cloudflare) — never serve this over plain HTTP to the internet.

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

The current link is also mirrored to `$DSH_HOME/dsh-remote-token.login-url.txt` on each render.

## Compatibility

Requires DSH `>=0.2.0-rc.1`. Uses `connection.authenticatedUrl()`, `webServer.tapIndex()`, and `webServer.register()`; all three are checked at runtime and the plugin degrades instead of throwing when one is absent.

## License

MIT
