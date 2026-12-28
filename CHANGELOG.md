# Changelog

## 1.7.0

### Display launch-time `--trusted-host` authorities

- Reads `--trusted-host` flags from DSH's `webStartup` service (with a `process.argv` fallback for older DSH builds) and exposes them as `startupTrustedHosts` in both the initial HTML snapshot and `GET /dsh-remote-token/data`.
- Lists launch-time authorities in the **信任主机** tab with a read-only **启动参数** badge, alongside the current listening address (`--host`/`--port`), and includes them in **访问链接** on the **访问令牌** tab.
- Preserves launch-time `--trusted-host` entries when hot-remounting `connection` after profile edits, preventing accidental lockout.

## 1.6.0

### Runs on DSH 0.4

Extends `engines.dsh` and `peerDependencies` to include DSH `0.4.x` (`>=0.4.0-rc.1 <0.5.0-0`) and `@deepseek-ai/cordis` `4.3.0`. All Host and Client APIs used by the plugin (`webServer.register`, `webServer.tapIndex`, `webserver/entry-url`, `credentials`, `configEditor`, `ctx.loader`, and `settings.section`) remain compatible on DSH `0.4.0-rc.1`.

### Removed FRP / `frpc` example tab; direct add/delete for trusted hosts

- Removed the **FRP 接入** tab and `frpc` configuration snippet generation; the settings page now has two tabs: **访问令牌** and **信任主机**.
- Existing `connection.trustedHosts` entries are preserved untouched across upgrades and treated as the single source of truth.
- The **信任主机** tab now lists every configured authority with an inline delete action and an input to add new authorities (`host` or `host:port`, single or multiple) directly to `connection.trustedHosts`.
- `GET /dsh-remote-token/token` now derives its redirect origin from the incoming request's validated `Host` header (falling back to the local origin), so every link listed under **访问链接** works directly.

## 1.5.1

### Explicit opt-in toggles for TCP and HTTP proxies

Filling in a host and port no longer enables a transport automatically. Both
**TCP 代理** and **HTTP 代理** now carry explicit `tcpEnabled` / `httpEnabled`
flags that default to `false`, controlled by a clickable switch in the top-right
corner of each card (click **保存** to apply).

- Disabled transports are excluded from `trustedHosts`, omitted from the
  **访问链接** list, and skipped by `/dsh-remote-token/token`, while keeping
  their saved host and port values intact.

### Live `frpc` preview

The `frpc 配置` preview inside both proxy cards now updates live from the
current form inputs instead of waiting for a round-trip save, fixing the case
where **访问地址** showed the new host/port while the `frpc` snippet still
showed `# 请先填写域名`.

## 1.5.0

### Same-origin browser jump route (`/dsh-remote-token/enter`)

Opening a cross-site `/?token=<token>` link from another web panel triggers
DSH's native `303 -> ./` redirect, and Chromium withholds `SameSite=Strict`
session cookies across a cross-site redirect chain — so the first load lands on
the 401 login screen until the user presses F5.

The plugin now exposes `GET /dsh-remote-token/enter?token=<token>` (`auth: 'anonymous'`).
It forwards the exchange to the local DSH listener with `node:http`/`node:https`
(preserving the original `Host`, `X-Forwarded-Proto`, `User-Agent`, and `Cookie`
headers so DSH derives the matching `dsh-auth-*` cookie), passes `Set-Cookie`
through unchanged (keeping `SameSite=Strict`), and responds with `200 OK` plus a
minimal HTML meta/JS redirect to `/`. Because the redirect originates from the
target host itself, browsers send the cookie immediately with no refresh needed.

- `GET /dsh-remote-token/token` (JSON) keeps `url`, `localUrl`, and `token` for
  compatibility and adds `enterUrl`.
- Plain browser navigation to `GET /dsh-remote-token/token?key=...` now redirects
  through `enterUrl`.

### Settings page redesign

- Renamed the sidebar entry from **远程访问** to **远程令牌** to avoid confusion
  with DSH's built-in **远程连接** section.
- **访问令牌** tab: replaced the **验证** card (`浏览器验证` / `命令行验证`) with
  a unified **访问链接** card listing every reachable address together — configured
  FRP TCP / HTTP URLs, auto-detected IPv4 network interfaces (LAN, Tailscale
  `100.64.0.0/10`, and other NICs), extra trusted hosts, and the loopback origin.
  `/dsh-remote-token/data` now returns `networkAddresses`.
- **FRP 接入** tab: removed the TCP / HTTP tab switcher and split them into two
  independent stacked cards (**TCP 代理** and **HTTP 代理**) with automatic
  **已启用** / **未启用** badges and inline `frpc` previews, saved together.
- **信任主机** tab: removed the collapsed **反向代理配置** example card.

## 1.4.6

### The key can be set through a proxy

`POST /dsh-remote-token/key` required the session **and** a loopback Host, so an
operator reaching DSH only through a proxy (frp, a reverse proxy) got
`仅允许本机设置密钥` when saving — while `data` already returns the same key to
that session. The route is now session-scoped like `data` and `save`;
`localGuard` is gone.

## 1.4.5

### The token tab is split into two cards

The key and the ways to use it sat in one block — masked value, icon actions,
verification tabs and the code field all stacked together. They are now two
cards: the key (with a 已设置 / 未设置 badge) and, below it, a 验证 card holding
the two tabs and the code field.

The verification link also pointed at `127.0.0.1`. It was built from `remoteUrl`,
which disappeared when each transport got its own host in 1.4.0. It now uses the
public URL of the active transport and falls back to the local URL when no
public address is configured.

### The page works on DSH 0.3 again

The 1.4.4 guard called `connection.admit()` a second time with only the headers.
On 0.3 a WebServer route already admits the request — `auth` defaults to
`required` — and hands the admitted Peer to the handler as its third argument.
The upgrade guide says to consume that Peer and not authenticate again: the
second admit was refused, so every route answered 403.

The handlers now take that Peer. The key lookup route, guarded by the key itself,
declares `auth: 'anonymous'` so it stays reachable without a session. 0.2.x keeps
the `requestRejection` path it has always used.

## 1.4.4

### Runs on DSH 0.3

DSH 0.3 refuses a plugin whose declared requirements exclude the runtime, and it
also moved two Connection methods this plugin called:

| Call | In 0.3.0-rc.4 |
|---|---|
| `connection.requestRejection({ headers })` | removed |
| `connection.authenticatedUrl(base)` | moved off Connection |

The route guard tries `connection.admit(request)` first — 0.3 returns `{ peer }`
or `{ rejection: 401 | 403 | 503 }` — and keeps the old call for 0.2.x.

The tokenized login URL now comes from the `webserver/entry-url` contributors on
0.3, the same path the shipped Remote-connection plugin uses; 0.2.x keeps
reading it from `authenticatedUrl`.

`engines.dsh` states the supported range directly (`>=0.2.0-rc.1 <0.2.3-0 ||
>=0.3.0-rc.1 <0.4.0-0`), so DSH uses that alone and ignores the older peer range.

## 1.4.3

- Publishing from the tag workflow now works end to end. Two things had to line
  up: trusted publishing needs npm CLI 11.5.1+ (Node 22 bundles 10.x, so the job
  upgrades npm first), and `setup-node` writes a placeholder `_authToken` into
  `.npmrc` whenever `registry-url` is set, which makes npm skip the OIDC exchange
  and sign a provenance statement before failing with a bare 404.

## 1.4.2

- **The package is published to npm.** `dsh plugin --profile <profile> add dsh-remote-token`
  now installs it the same way as any other package, alongside the existing
  `github:` form.
- A tag push publishes to the registry as well as creating the GitHub release.
  The npm job re-runs the version and syntax checks, prints the shipped file
  list, and refuses to continue when the version already exists — a published
  version cannot be replaced.
- Publishing authenticates by **trusted publishing (OIDC)**: the runner exchanges
  a workflow-bound identity for a short-lived credential, so no npm token is
  stored in the repository. `--provenance` signs the tarball against that run.
- `peerDependencies` are marked optional, so installing the package on its own
  does not warn about a Host that is not there.

## 1.4.1

### The frp tab can save

It had no save action. The fields were local state, while the stanza beneath them
is generated from what the server holds, so filling in a domain produced no
output and no way to make it stick — the trust tab's button was the only one on
the page, and it sits behind a different tab.

### Saved values reach the panel that displays them

The settings read ran once on mount, and its `reload` re-read the value carried
in `index.html` rather than asking the server. After a save the generated stanza
therefore kept showing the pre-save state. `reload` now triggers a fresh request.

### Config is replaced, not merged

Clearing the old single-address keys with `undefined` was not reliable —
the value could survive as `null` or be merged away, leaving the legacy field to
shadow the per-transport ones. The row's config is now written as a whole.

## 1.4.0

### Each transport keeps its own domain

Both transports shared one address field, so the TCP tab and the HTTP tab wrote
to the same key. Switching tabs carried the other transport's host across, and
in the worst case the generated `customDomains` disagreed with the domain shown
directly above it.

Each transport now stores its own host and port:

```yaml
frpKind: tcp
tcpHost: dsh.example.com
tcpPort: 9568
httpHost: yfdsh.example.com
httpPort: 9551
```

Saving keeps both, and the fence receives one authority per configured
transport, so neither is silently revoked by editing the other. This is the
normal shape: a TCP tunnel and an frps vhost are separate services and regularly
live under different names.

A profile from the single-address layout is read as the TCP host, so upgrading
loses nothing.

## 1.3.5

### The settings page is reorganised into three tabs

The single long column mixed three separate concerns — the lookup key, the
tunnel, and the trust fence — so each now has its own tab.

| Tab | Holds |
|---|---|
| **访问令牌** | the key that guards remote lookup, with generate / copy / replace / delete |
| **FRP 接入** | transport choice, domain and ports, the generated `frpc` stanza |
| **信任主机** | the hosts in force, plus Caddy and nginx examples (collapsed) |

### frp: the transport decides the fields

TCP and HTTP are not interchangeable, and one address field could not express
both:

| Transport | Port | Why |
|---|---|---|
| **TCP** | its own `remotePort` on frps | the visitor's URL carries it — `http://dsh.example.com:9568/` |
| **HTTP** | frps' shared `vhost_http_port` | services are told apart by domain alone — `http://frp.example.com:9521/` |

The form leads with the choice and shows the matching fields. Both ports are
stored, and **both authorities go into the fence**, so switching transports
never silently revokes access over the other one.

### The access URL carries the token

A copy-ready address without the token opens a 401, so it was not actually
copy-ready. The frp tab now shows the login URL beside the fields that build it,
with `?token=` appended. The URL is no longer repeated on the token tab.

### The fence shows what is in force

The trust tab opens with the authorities actually configured, including the one
the frp tab adds automatically. Extra hosts (a LAN name, an internal domain) are
entered one per line and merged with the derived authority.

### Ports are validated

A value outside 1–65535 used to be concatenated into the authority, producing a
profile the fence refused to load — one bad keystroke from a broken install.

### Proxy examples are collapsed

Caddy and nginx reference material sat open above the fence, pushing the thing
that matters off screen. It is now one card, collapsed by default, with Caddy
and nginx switched by tabs.

## 1.1.2

### The frp tab asks for the transport first

TCP gives the proxy its own port, so the address carries it
(`http://dsh.example.com:9568/`), while HTTP shares frps' single vhost port and
separates services by domain alone (`http://frp.example.com:9521/`).

## 1.0.0

First public release.
