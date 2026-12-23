/**
 * Shows the current login link inside Settings → Remote access, and saves the
 * public address plus the browser-trust authorities from that same page.
 *
 * A launch token is minted per process and only ever reaches the browser
 * through the URL it opened. A remote session therefore cannot look it up over
 * an API: it holds no token to call with. The one place the value is useful is
 * the page that already authenticated — this one.
 *
 * Two ways in, because one is not enough. The Host half injects the value into
 * `index.html` with `webServer.tapIndex` for a freshly loaded document, and
 * `GET /dsh-remote-token/data` answers the same values on demand for a window
 * that has been open since before this plugin existed (an Electron window may
 * never reload its document).
 *
 * Every settings route is session-scoped: data, save and key all lean on the
 * session DSH already issued (Host/Origin fence + signed cookie), so a proxied
 * visitor who logged in can read the link and set the key. `key` used to be
 * loopback-only, which blocked exactly that: a remote operator behind a proxy
 * could read the key from `data` but was refused when saving it.
 *
 * A peer-address check alone is never sufficient: a reverse proxy forwards over
 * loopback, so a proxied visitor arrives from 127.0.0.1, and a `Host` header can
 * be forged. `sessionGuard` therefore defers to the Harness's own check — on
 * 0.3 the Peer WebServer already admitted, on 0.2 `connection.requestRejection`.
 *
 * `GET /dsh-remote-token/token` is the exception: it is reachable by anyone
 * holding the lookup key, which is its whole purpose.
 *
 * Writes go through the profile's config editor, which keeps the rest of the
 * patch file, then the two rows are remounted so the change applies without
 * restarting the Host process.
 */

export const name = 'dsh-remote-token'

import { appendFile } from 'node:fs/promises'
import { timingSafeEqual } from 'node:crypto'
import { request as httpRequest } from 'node:http'
import { request as httpsRequest } from 'node:https'
import { homedir, networkInterfaces } from 'node:os'
import { join } from 'node:path'

/** Global the Client half reads. */
const SNAPSHOT_KEY = '__DSH_REMOTE_ACCESS_LINK__'

/** Endpoint the Client half posts to. */
const SAVE_ROUTE = '/dsh-remote-token/save'

/**
 * Endpoint the Client half reads. The page can request this at any time, so
 * the Settings view works even when the window never reloaded index.html —
 * `tapIndex` only runs on a document load, which an Electron window may never
 * repeat.
 */
const DATA_ROUTE = '/dsh-remote-token/data'

/**
 * Remote token lookup, guarded by the user's own key rather than the DSH token.
 *
 * The reason this exists: a launch token is minted per process, so after an
 * unattended restart the operator has no way to reach the GUI and no way to
 * read the new token. This route answers with the current login URL for anyone
 * holding the key, from any address — which is exactly why the key lives in
 * credentials (never in the patch file) and is compared in constant time.
 */
const LOOKUP_ROUTE = '/dsh-remote-token/token'

/** Set or clear the lookup key; session-scoped. */
const KEY_ROUTE = '/dsh-remote-token/key'

/**
 * Browser landing route that exchanges `?token=` against the local DSH listener
 * and responds with `200 OK` + passthrough `Set-Cookie` + a same-origin JS/meta
 * jump to `/`. This avoids Chromium withholding `SameSite=Strict` cookies on a
 * cross-site `303 -> ./` redirect chain.
 */
const ENTER_ROUTE = '/dsh-remote-token/enter'

/** Credential record holding the lookup key. */
const LOOKUP_RECORD = 'dsh-remote-token/lookup-key'

/** Diagnostics file, only written when DSH_REMOTE_TOKEN_TRACE=1. */
const DSH_HOME = process.env.DSH_HOME ?? join(homedir(), '.dsh')
const TRACE_FILE = join(DSH_HOME, 'dsh-remote-token.trace.log')

/** Rows this page owns in the profile's user layer. */
const TOKEN_ENTRY_ID = 'dsh-remote-token'
const CONNECTION_ENTRY_ID = 'connection'

/**
 * Opt-in diagnostics. Off by default: a shipped install must not append to a
 * log on every page render. Enable with DSH_REMOTE_TOKEN_TRACE=1.
 */
const TRACE_ENABLED = process.env.DSH_REMOTE_TOKEN_TRACE === '1'

async function trace(line) {
  if (!TRACE_ENABLED) return
  try {
    await appendFile(TRACE_FILE, `${new Date().toISOString()} ${line}\n`, 'utf8')
  } catch {
    // Diagnostics must never break rendering.
  }
}

/**
 * Read the lookup key from credentials.
 *
 * A grant record keeps it out of the profile patch file, matching how the
 * Harness itself stores its launch-token secret.
 *
 * @returns the key string, or undefined when none is set.
 */
async function readLookupKey(ctx) {
  const credentials = ctx.get('credentials')
  if (typeof credentials?.readRecord !== 'function') return undefined
  try {
    const record = await credentials.readRecord(LOOKUP_RECORD)
    const value = record?.payload?.key
    return typeof value === 'string' && value !== '' ? value : undefined
  } catch {
    return undefined
  }
}

/** Store or clear the lookup key. An empty value deletes the record. */
async function writeLookupKey(ctx, value) {
  const credentials = ctx.get('credentials')
  if (typeof credentials?.modifyRecord !== 'function') {
    throw new Error('当前 profile 没有 credentials 服务，无法保存密钥')
  }
  const key = String(value ?? '').trim()
  if (key === '') {
    await credentials.deleteRecord(LOOKUP_RECORD)
    return
  }
  await credentials.modifyRecord(LOOKUP_RECORD, async () => ({
    kind: 'grant',
    payload: { version: 1, key },
  }))
}

/**
 * Whether a request came from the machine itself.
 *
 * The peer address is not enough: a reverse proxy forwards over loopback, so a
 * remote visitor's request also arrives from 127.0.0.1. The Host header is what
 * separates them — a local visit names the listener (`127.0.0.1:port`,
 * `localhost:port`, `[::1]:port`), while a proxied visit names the public
 * authority.
 *
 * Both frp transports are covered: TCP forwards the Host untouched, HTTP has
 * frps rewrite it to the configured domain, and neither names loopback.
 */
function isLocalRequest(req) {
  const host = String(req.headers?.host ?? '').trim().toLowerCase()
  if (host === '') return false
  const bare = host.startsWith('[') ? host.replace(/\]:\d+$/u, ']') : host.replace(/:\d+$/u, '')
  return bare === 'localhost' || bare === '[::1]' || bare === '::1'
    || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/u.test(bare)
}

/**
 * Guard a route with the Harness's own browser authentication.
 *
 * Two Harness generations, two shapes:
 *
 *   0.2.x  routes carry no admission of their own, so the handler calls
 *          `connection.requestRejection({headers})` → 401/403/undefined.
 *   0.3.x  WebServer routes default to `auth: 'required'`: it runs the Host/Origin
 *          fence and the credential verifier itself, and hands the admitted Peer
 *          to the handler as a third argument. The upgrade guide says to consume
 *          that Peer and not authenticate again — a second `connection.admit()`
 *          carrying only the headers is refused, which is what turned this page
 *          into 403 after the 0.3 upgrade.
 *
 * So: a Peer means the request was already admitted. Otherwise fall back to the
 * 0.2 check. The Host check alone is not a reliable fence — a caller can send
 * `Host: 127.0.0.1`, and both frp transports arrive from the loopback peer.
 *
 * @returns undefined when the request may proceed, else the status to send.
 */
function sessionGuard(ctx, req, peer) {
  if (peer !== undefined) return undefined
  const connection = ctx.get('connection')
  if (connection === undefined) {
    return isLocalRequest(req) ? undefined : 403
  }
  try {
    // 0.2: requestRejection() returns the refusal status directly.
    if (typeof connection.requestRejection === 'function') {
      return connection.requestRejection({ headers: req.headers })
    }
  } catch {
    // A throwing fence must not become an open door.
    return 403
  }
  return isLocalRequest(req) ? undefined : 403
}

/** Constant-time string compare that never throws on a length mismatch. */
function safeEqual(actual, expected) {
  if (typeof actual !== 'string' || typeof expected !== 'string') return false
  const a = Buffer.from(actual, 'utf8')
  const b = Buffer.from(expected, 'utf8')
  if (a.length !== b.length) {
    // Spend the same work on equal-length padding so the probe learns nothing.
    timingSafeEqual(a, Buffer.alloc(a.length))
    return false
  }
  return timingSafeEqual(a, b)
}


function localOrigin(ctx) {  const advertised = ctx.get('webApp')?.getAdvertisedUrl?.()
  if (typeof advertised === 'string' && advertised !== '') return advertised.replace(/\/$/u, '')
  const origin = ctx.get('webServer')?.getOrigin?.()
  return typeof origin === 'string' ? origin : ''
}

/**
 * Enumerate reachable IPv4 interface URLs for the listening port so the Settings
 * page can show LAN / Tailscale / bridge addresses alongside FRP and extra hosts.
 */
function isTailscaleIp(ip) {
  const parts = String(ip).split('.').map(Number)
  return parts.length === 4 && parts[0] === 100 && parts[1] >= 64 && parts[1] <= 127
}

function isLanIp(ip) {
  const parts = String(ip).split('.').map(Number)
  if (parts.length !== 4) return false
  if (parts[0] === 192 && parts[1] === 168) return true
  if (parts[0] === 10) return true
  return false
}

function detectNetworkAddresses(localPort) {
  if (!Number.isInteger(localPort) || localPort <= 0 || localPort > 65535) return []
  const ifaces = networkInterfaces()
  const seen = new Set()
  const items = []
  for (const [iface, infos] of Object.entries(ifaces)) {
    if (!Array.isArray(infos)) continue
    for (const info of infos) {
      if (!info || info.internal || info.family !== 'IPv4') continue
      const ip = String(info.address ?? '').trim()
      if (ip === '' || ip.startsWith('169.254.') || seen.has(ip)) continue
      seen.add(ip)
      const kind = isTailscaleIp(ip) ? 'tailscale' : isLanIp(ip) ? 'lan' : 'other'
      const order = kind === 'lan' ? 0 : kind === 'tailscale' ? 1 : 2
      items.push({
        ip,
        iface,
        kind,
        order,
        url: `http://${ip}:${localPort}`,
      })
    }
  }
  items.sort((a, b) => a.order - b.order || a.ip.localeCompare(b.ip))
  return items.map(({ order: _order, ...rest }) => rest)
}

/**
 * The launch token and the local listening facts.
 *
 * The public URL is not built here: each transport carries its own host and
 * port, so only the page knows which one to combine.
 *
 * Where the tokenized URL comes from differs by Harness generation:
 *
 *   0.2.x  `connection.authenticatedUrl(base)` returned it directly.
 *   0.3.x  that method moved off Connection into the authentication plugin,
 *          which publishes the URL through `webserver/entry-url`. Emitting the
 *          event here asks every contributor to append their entry, and the one
 *          carrying a token is ours to read — the same call the shipped
 *          Remote-connection plugin makes.
 *
 * @returns the token, the loopback login URL, and the listener port.
 */
function loginLinks(ctx) {
  const origin = localOrigin(ctx)
  if (origin === '') return undefined

  const connection = ctx.get('connection')
  let authenticated
  if (typeof connection?.authenticatedUrl === 'function') {
    // 0.2.x
    authenticated = connection.authenticatedUrl(`${origin}/`)
  } else {
    // 0.3.x: ask the entry-url contributors for a token-bearing URL.
    const webServer = ctx.get('webServer')
    const entries = []
    try {
      const base = new URL(`${origin}/`)
      ctx.emit(webServer, 'webserver/entry-url', `${origin}/`, entries)
      const found = entries.find(entry => {
        try {
          const url = new URL(entry.url)
          return url.origin === base.origin
            && url.pathname === base.pathname
            && url.searchParams.getAll('token').length === 1
            && Boolean(url.searchParams.get('token'))
        } catch {
          return false
        }
      })
      authenticated = found?.url
    } catch {
      authenticated = undefined
    }
  }
  if (typeof authenticated !== 'string' || authenticated === '') return undefined

  const tokenized = new URL(authenticated)
  return {
    token: tokenized.searchParams.get('token'),
    localUrl: tokenized.href,
    origin,
    localPort: Number(tokenized.port || (tokenized.protocol === 'https:' ? 443 : 80)),
  }
}

/** Escape a value for embedding inside a <script> body. */
function scriptJson(value) {
  return JSON.stringify(value)
    .replace(/</gu, '\\u003c')
    .replace(/\u2028/gu, '\\u2028')
    .replace(/\u2029/gu, '\\u2029')
}


/** A host as `host` or `host:port`: no scheme, path, or slash, which the trust fence refuses. */
function normalizeAuthority(value) {
  const text = String(value ?? '').trim().replace(/^https?:\/\//iu, '').replace(/\/.*$/u, '')
  if (text === '') throw new Error('请输入域名或主机，例如 dsh.example.com')
  if (!/^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*|\[[0-9a-f:.]+\])(?::\d{1,5})?$/iu.test(text)) {
    throw new Error(`格式不对：${text}（只写主机名或 主机:端口，不要带 https:// 和路径）`)
  }
  return text.toLowerCase()
}

/** One accepted value: a comma, space, or newline separated list of authorities. */
function normalizeAuthorities(values) {
  const list = (Array.isArray(values) ? values : [values])
    .flatMap(entry => String(entry ?? '').split(/[\s,;]+/u))
    .map(entry => entry.trim())
    .filter(entry => entry !== '')
    .map(normalizeAuthority)
  return [...new Set(list)]
}

/** The rows' current config as the page shows them, read from the editor's own rows. */
function currentSettings(ctx) {
  const editor = ctx.get('configEditor')
  const rows = typeof editor?.entries === 'function' ? editor.entries() : []
  const byId = id => rows.find(entry => entry.options?.id === id)?.options?.config ?? {}
  const token = byId(TOKEN_ENTRY_ID)
  const connection = byId(CONNECTION_ENTRY_ID)

  // Each transport carries its own domain and port: a TCP tunnel and an frps
  // vhost are different services, often under different names, and sharing one
  // field meant switching tabs overwrote the other's host.
  const frpKind = token.frpKind === 'http' ? 'http' : 'tcp'

  // Older installs stored a single `publicAddress`; expose it as the TCP host so
  // an existing setup keeps working after the upgrade.
  const legacy = String(token.publicAddress ?? token.publicHost ?? '').trim()
  const legacyHost = legacy.replace(/^https?:\/\//u, '').replace(/:\d+$/u, '')

  return {
    frpKind,
    tcpEnabled: token.tcpEnabled === true,
    httpEnabled: token.httpEnabled === true,
    tcpHost: String(token.tcpHost ?? (frpKind === 'tcp' ? legacyHost : '')).trim(),
    tcpPort: Number.isInteger(token.tcpPort)
      ? token.tcpPort
      : (frpKind === 'tcp' ? Number.isInteger(token.remotePort) ? token.remotePort : undefined : undefined),
    httpHost: String(token.httpHost ?? (frpKind === 'http' ? legacyHost : '')).trim(),
    httpPort: Number.isInteger(token.httpPort)
      ? token.httpPort
      : (frpKind === 'http' ? Number.isInteger(token.vhostPort) ? token.vhostPort : undefined : undefined),
    trustedHosts: Array.isArray(connection.trustedHosts) ? connection.trustedHosts : [],
  }
}

/**
 * Build an frpc `[[proxies]]` stanza.
 *
 * Every variant forwards to the loopback listener DSH actually bound, because
 * the Host refuses a wildcard bind. What differs is how frps presents the
 * service back to the world, and the two are not interchangeable:
 *
 *  - `tcp` gives the proxy its **own** `remotePort` on frps. The domain can be
 *    any name that resolves there, and the visitor's URL carries the port:
 *    `http://dsh.example.com:9568/`
 *  - `http` shares frps' single `vhost_http_port` and routes by
 *    `customDomains`, so the **domain** is what distinguishes one service from
 *    another and the port is the same for all of them:
 *    `http://frp.example.com:9521/`
 *
 * The two URL shapes follow from that, which is why the page asks for different
 * fields per transport instead of taking one address and guessing.
 *
 * @param {object} spec
 * @param {'tcp'|'http'} spec.kind - transport the user selected.
 * @param {string} spec.domain - host name for the visitor.
 * @param {number|undefined} spec.remotePort - TCP only: frps port to claim.
 * @param {number|undefined} spec.vhostPort - HTTP only: frps `vhost_http_port`.
 * @param {number|undefined} spec.localPort - the listener DSH bound.
 * @returns the stanza text, or a comment explaining what is still missing.
 */
function frpcProxy(spec) {
  const { kind, domain, remotePort, vhostPort, localPort } = spec
  if (localPort === undefined) return '# 尚未取到本地监听端口，无法生成配置'
  if (domain === undefined || domain === '') {
    return '# 请先填写域名，例如 dsh.example.com'
  }

  const name = 'dsh-web'
  const localIp = '127.0.0.1'

  if (kind === 'http') {
    // frpc does not name vhost_http_port — that lives on frps. The value is only
    // used to print the address a visitor would type, so leaving it out is not
    // an error here.
    return [
      '[[proxies]]',
      `name = "${name}-http"`,
      'type = "http"',
      `localIP = "${localIp}"`,
      `localPort = ${localPort}`,
      `customDomains = ["${domain}"]`,
    ].join('\n')
  }

  if (remotePort === undefined) {
    return '# TCP 模式需要远程端口，例如 9568'
  }
  return [
    '[[proxies]]',
    `name = "${name}"`,
    'type = "tcp"',
    `localIP = "${localIp}"`,
    `localPort = ${localPort}`,
    `remotePort = ${remotePort}`,
  ].join('\n')
}

/**
 * The URL a visitor types, derived from the transport.
 *
 * TCP carries its own port, so the address is `domain:remotePort`. HTTP shares
 * frps' vhost port, so the address is `domain:vhostPort` — and when vhostPort is
 * unknown the address is `domain` alone rather than a wrong number.
 */
function publicUrlFor(spec) {
  const { kind, domain, remotePort, vhostPort } = spec
  if (domain === undefined || domain === '') return undefined
  if (kind === 'http') {
    return vhostPort === undefined ? `http://${domain}/` : `http://${domain}:${vhostPort}/`
  }
  return remotePort === undefined ? undefined : `http://${domain}:${remotePort}/`
}

export function apply(ctx, config) {
  // Kept only so an older profile with this key still loads; the host and port
  // now belong to each transport and are edited from the settings page.
  const legacyAddress = String(config?.publicAddress ?? config?.publicHost ?? '').trim()

  ctx.inject(['webServer'], (webCtx) => {
    // Recompute per index render so a page opened after a restart sees the
    // token of the run actually serving it.
    //
    // Placement matters: `tapIndex` transforms run after the shipped
    // `__DSH_*__` rows are rendered, and the main bundle tag sits before the
    // last of them. Appending near `</head>` would therefore land *after* the
    // module that reads this value. Inserting straight after `<head>` puts the
    // row ahead of every script, including the client module loader.
    webCtx.effect(() => webCtx.webServer.tapIndex((html) => {
      let links
      try {
        links = loginLinks(ctx)
      } catch {
        // A broken link must not take the page down; the Settings route reports
        // whatever is wrong when the user opens it.
        links = undefined
      }
      const payload = { ...(links ?? {}), ...currentSettings(ctx) }
      const row = `<script>globalThis[${scriptJson(SNAPSHOT_KEY)}]=${scriptJson(payload)}</script>`
      const head = html.match(/<head[^>]*>/iu)
      const out = head
        ? `${html.slice(0, head.index + head[0].length)}${row}${html.slice(head.index + head[0].length)}`
        : `${row}${html}`
      void trace(
        `tap head=${head === null ? 'none' : 'yes'} origin=${links?.origin ?? '-'} `
        + `token=${links?.token === undefined ? 'MISSING' : 'ok'} rowAt=${out.indexOf(SNAPSHOT_KEY)}`,
      )
      return out
    }), 'dsh-remote-token: index snapshot')

    void trace(`activated. origin=${localOrigin(ctx) || 'none'}${legacyAddress ? ` legacyAddress=${legacyAddress}` : ''}`)
    ctx.logger?.info?.('dsh-remote-token: publishing login link')
  })

  /**
   * Resolve an addressable profile row for the config editor.
   *
   * `ctx.loader.entries()` returns live Loader entries, but `configEditor.edit`
   * only accepts the rows `configEditor.entries()` reports: those whose parent
   * fiber is the `include` group. Passing a Loader entry makes the editor
   * reconcile a non-string id and fail with `id.split is not a function`.
   */
  const findConfigRow = (editor, id) =>
    editor.entries().find(entry => entry.options.id === id)

  /** The profile's own entries, remounted from their file so the new config applies now. */
  /**
   * Remount the two rows so their new config takes effect.
   *
   * `loader.update(id, options)` resolves the id itself (it calls `id.split`),
   * so the first argument must be an entry id string. The second argument is
   * required: `Entry.update` runs `Object.entries(options)` to merge it in, and
   * an undefined second argument fails with
   * `Cannot convert undefined or null to object`.
   *
   * The merge only touches the keys supplied, so re-sending the row's current
   * config — which `configEditor.edit` just wrote — is enough to make the
   * Loader re-read and apply it without disturbing `id` or `name`.
   */
  const remount = async () => {
    const loader = ctx.loader
    if (typeof loader?.update !== 'function' || typeof loader?.entries !== 'function') {
      throw new Error('当前 profile 没有 Loader，无法应用配置')
    }
    const rows = [...loader.entries()]
    for (const rowId of [TOKEN_ENTRY_ID, CONNECTION_ENTRY_ID]) {
      const entry = rows.find(candidate => candidate.options?.id === rowId)
        ?? rows.find(candidate => candidate.id === rowId)
        ?? rows.find(candidate => candidate.id === `include:${rowId}`)
      if (entry === undefined) continue
      const id = entry.id ?? entry.options?.id
      if (typeof id !== 'string') continue
      await loader.update(id, { config: entry.options?.config ?? {} })
    }
  }

  /**
   * Both rows in one serialized profile write.
   *
   * The public address is added to `trustedHosts` automatically: without it the
   * page loads but every `/api` call returns 403, and asking the user to type
   * the same value twice is a trap. Extra authorities they typed are kept.
   */
  const save = async (body) => {
    const typed = normalizeAuthorities(body?.trustedHosts)

    const editor = ctx.get('configEditor')
    if (editor === undefined || typeof editor.edit !== 'function') {
      throw new Error('当前 profile 不能保存配置')
    }
    const tokenEntry = findConfigRow(editor, TOKEN_ENTRY_ID)
    const connectionEntry = findConfigRow(editor, CONNECTION_ENTRY_ID)
    // Record what the editor actually offers: a row missing here is the usual
    // reason a save reports it cannot find the entry.
    void trace(`save rows: ${editor.entries().map(entry => entry.options?.id).join(',')}`)
    if (tokenEntry === undefined || connectionEntry === undefined) {
      const missing = [
        tokenEntry === undefined ? TOKEN_ENTRY_ID : undefined,
        connectionEntry === undefined ? CONNECTION_ENTRY_ID : undefined,
      ].filter(Boolean)
      throw new Error(`profile 里找不到 ${missing.join(' 和 ')} 条目，无法保存`)
    }

    // A port is only usable if it parses to a legal TCP port; anything else
    // would be concatenated into an invalid authority that the fence rejects at
    // load time, taking the whole profile down with it.
    const normalizePort = value => {
      const port = typeof value === 'number' ? value : Number(value)
      return Number.isInteger(port) && port > 0 && port <= 65535 ? port : undefined
    }
    const normalizeHost = value =>
      String(value ?? '').trim().replace(/^https?:\/\//u, '').replace(/[:/].*$/u, '').toLowerCase()

    // Each transport keeps its own domain and port. They are separate services —
    // a TCP tunnel and an frps vhost regularly live under different names — so
    // one field could not describe both, and switching tabs used to overwrite
    // the other's host.
    const tcpHost = normalizeHost(body?.tcpHost)
    const tcpPort = normalizePort(body?.tcpPort)
    const httpHost = normalizeHost(body?.httpHost)
    const httpPort = normalizePort(body?.httpPort)
    const tcpEnabled = body?.tcpEnabled === true
    const httpEnabled = body?.httpEnabled === true
    const requestedKind = body?.frpKind === 'http' ? 'http' : body?.frpKind === 'tcp' ? 'tcp' : undefined
    const frpKind = requestedKind ?? (tcpEnabled ? 'tcp' : httpEnabled ? 'http' : 'tcp')

    // Only enabled transports contribute their authority to `trustedHosts`,
    // so disabling one closes access over it while keeping the typed host/port
    // saved for when the user turns it back on.
    const derivedHosts = []
    if (tcpEnabled && tcpHost !== '') derivedHosts.push(tcpPort !== undefined ? `${tcpHost}:${tcpPort}` : tcpHost)
    if (httpEnabled && httpHost !== '') derivedHosts.push(httpPort !== undefined ? `${httpHost}:${httpPort}` : httpHost)
    const trustedHosts = [...new Set([...derivedHosts, ...typed])]

    // Replace the whole config instead of spreading `current` and blanking a
    // few keys: `undefined` is not a dependable way to delete one — it can
    // survive as null or be merged away, leaving the old single-address field
    // to shadow the per-transport ones on the next read.
    await editor.edit(tokenEntry, () => ({
      frpKind,
      tcpEnabled,
      httpEnabled,
      ...(tcpHost !== '' ? { tcpHost } : {}),
      ...(tcpPort !== undefined ? { tcpPort } : {}),
      ...(httpHost !== '' ? { httpHost } : {}),
      ...(httpPort !== undefined ? { httpPort } : {}),
    }))
    await editor.edit(connectionEntry, current => ({ ...current, trustedHosts }))
    await remount()
    void trace(`saved kind=${frpKind} tcp=${tcpEnabled ? 'on' : 'off'}:${tcpHost}:${tcpPort ?? '-'} http=${httpEnabled ? 'on' : 'off'}:${httpHost}:${httpPort ?? '-'} trusted=${trustedHosts.join(',') || 'none'}`)
    return {
      frpKind,
      tcpEnabled,
      httpEnabled,
      tcpHost,
      tcpPort,
      httpHost,
      httpPort,
      trustedHosts,
      ...(loginLinks(ctx) ?? {}),
    }
  }

  ctx.inject(['webServer'], (webCtx) => {
    const readJson = async request => {
      const chunks = []
      let size = 0
      for await (const chunk of request) {
        size += chunk.length
        if (size > 16 * 1024) throw new Error('请求体过大')
        chunks.push(chunk)
      }
      return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')
    }

    const replyJson = (res, status, body) => {
      res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
      res.end(JSON.stringify(body))
    }

    /**
     * Current link and settings, read on demand.
     *
     * Session-scoped, like the shipped `/api`: any session that could open the
     * page — local or proxied — may read the link it is already allowed to see.
     * A peer-address check would be useless here, since a proxy forwards over
     * loopback.
     */
    webCtx.effect(() => webCtx.webServer.register({ kind: 'exact', path: DATA_ROUTE, handler: async (req, res, peer) => {
      // Read-only: any session that can already open this page may read its own
      // login link, including a proxied visitor.
      const rejected = sessionGuard(ctx, req, peer)
      if (rejected !== undefined) {
        replyJson(res, rejected, { ok: false, message: '请先登录' })
        return
      }
      try {
        const settings = currentSettings(ctx)
        const links = loginLinks(ctx)
        if (links === undefined) {
          // No listener bound yet; still answer so the page can explain why.
          throw new Error('Web 端口尚未绑定')
        }
        // The key is returned in full: the page shows it so a forgotten key can
        // be copied again instead of reset. A session that can reach this route
        // is already the owner's — DSH is single-owner.
        const key = await readLookupKey(ctx)
        // One spec per transport, each from its own host and port, so the two
        // previews can differ in both fields instead of sharing one address.
        const tcpSpec = {
          kind: 'tcp',
          domain: settings.tcpHost,
          remotePort: settings.tcpPort,
          localPort: links.localPort,
        }
        const httpSpec = {
          kind: 'http',
          domain: settings.httpHost,
          vhostPort: settings.httpPort,
          localPort: links.localPort,
        }
        replyJson(res, 200, {
          ok: true,
          ...settings,
          ...links,
          lookupKey: key ?? '',
          lookupKeyConfigured: key !== undefined,
          networkAddresses: detectNetworkAddresses(links.localPort),
          frpc: {
            tcp: frpcProxy(tcpSpec),
            http: frpcProxy(httpSpec),
          },
          publicUrl: {
            tcp: publicUrlFor(tcpSpec),
            http: publicUrlFor(httpSpec),
          },
        })
      } catch (error) {
        void trace(`data failed: ${error?.message ?? String(error)}`)
        replyJson(res, 500, { ok: false, message: String(error?.message ?? error) })
      }
    } }), 'dsh-remote-token: data route')

    webCtx.effect(() => webCtx.webServer.register({ kind: 'exact', path: SAVE_ROUTE, handler: async (req, res, peer) => {
      // Session-scoped: this writes the profile's trust fence. Without a check
      // any request that could reach the port — including one a proxy forwards,
      // where the peer looks like loopback — could add its own authority to
      // `trustedHosts` and defeat the Host/Origin fence it is meant to uphold.
      const rejected = sessionGuard(ctx, req, peer)
      if (rejected !== undefined) {
        replyJson(res, rejected, { ok: false, message: '请先登录' })
        return
      }
      try {
        const body = await readJson(req)
        const result = await save(body)
        replyJson(res, 200, { ok: true, ...result })
      } catch (error) {
        void trace(`save failed: ${error?.message ?? String(error)}`)
        replyJson(res, 400, { ok: false, message: String(error?.message ?? error) })
      }
    } }), 'dsh-remote-token: save route')

    /**
     * Set or clear the lookup key. Session-scoped like the other routes: a
     * signed-in owner behind a proxy has to be able to set it — `data` already
     * hands that same session the key, so a loopback-only gate only blocked
     * the operator, not an attacker.
     */
    webCtx.effect(() => webCtx.webServer.register({ kind: 'exact', path: KEY_ROUTE, handler: async (req, res, peer) => {
      const rejected = sessionGuard(ctx, req, peer)
      if (rejected !== undefined) {
        replyJson(res, rejected, { ok: false, message: '请先登录' })
        return
      }
      try {
        const body = await readJson(req)
        await writeLookupKey(ctx, body?.key)
        const configured = (await readLookupKey(ctx)) !== undefined
        void trace(`lookup key ${configured ? 'set' : 'cleared'}`)
        replyJson(res, 200, { ok: true, configured })
      } catch (error) {
        replyJson(res, 400, { ok: false, message: String(error?.message ?? error) })
      }
    } }), 'dsh-remote-token: key route')

    /**
     * Answer the current login URL to a caller holding the key.
     *
     * This route deliberately accepts remote callers: it exists so an operator
     * can recover the token after an unattended restart. The key is the whole
     * fence, so it is compared in constant time and never echoed back.
     */
    // Anonymous on 0.3: the key in the request is the whole fence, so the route
    // must be reachable without a session. Connection's source check still runs.
    webCtx.effect(() => webCtx.webServer.register({ kind: 'exact', path: LOOKUP_ROUTE, auth: 'anonymous', handler: async (req, res) => {
      const expected = await readLookupKey(ctx)
      if (expected === undefined) {
        replyJson(res, 404, { ok: false, message: '未设置密钥' })
        return
      }

      // A header is the tidy way; `?key=` exists so the route can be opened in
      // a browser, where headers cannot be typed. The query form leaves the key
      // in history and any access log, which is why the page warns about it.
      const suppliedHeader = req.headers['x-remote-key']
      const fromHeader = Array.isArray(suppliedHeader) ? suppliedHeader[0] : suppliedHeader
      let fromQuery
      try {
        fromQuery = new URL(req.url ?? '/', 'http://localhost').searchParams.get('key') ?? undefined
      } catch {
        fromQuery = undefined
      }
      const supplied = typeof fromHeader === 'string' && fromHeader !== '' ? fromHeader : fromQuery

      if (!safeEqual(supplied, expected)) {
        // Log only which channel was used, never the value.
        void trace(`lookup rejected: key mismatch (via ${fromHeader ? 'header' : fromQuery ? 'query' : 'none'})`)
        replyJson(res, 401, { ok: false, message: '密钥不正确' })
        return
      }

      try {
        const settings = currentSettings(ctx)
        const links = loginLinks(ctx)
        if (links === undefined) throw new Error('Web 端口尚未绑定')
        // A browser hitting this route wants the destination, not a JSON blob,
        // so a plain navigation gets a redirect; anything asking for JSON or
        // carrying the header gets the payload.
        const wantsJson = String(req.headers.accept ?? '').includes('application/json')
          || fromHeader !== undefined
        // Only enabled transports produce the remote lookup URL; if both are
        // off, fall back to the local origin so lookups still succeed safely.
        const tcpUrl = settings.tcpEnabled
          ? publicUrlFor({ kind: 'tcp', domain: settings.tcpHost, remotePort: settings.tcpPort })
          : undefined
        const httpUrl = settings.httpEnabled
          ? publicUrlFor({ kind: 'http', domain: settings.httpHost, vhostPort: settings.httpPort })
          : undefined
        const active = settings.frpKind === 'http'
          ? (httpUrl ?? tcpUrl)
          : (tcpUrl ?? httpUrl)
        const base = active ?? `${links.origin}/`
        const tokenParam = encodeURIComponent(links.token ?? '')
        const target = `${base}${base.includes('?') ? '&' : '?'}token=${tokenParam}`
        const enterBase = base.replace(/\/+$/u, '')
        const enterUrl = `${enterBase}${ENTER_ROUTE}?token=${tokenParam}`
        if (!wantsJson) {
          res.writeHead(302, { location: enterUrl, 'cache-control': 'no-store' })
          res.end()
          return
        }
        replyJson(res, 200, {
          ok: true,
          url: target,
          enterUrl,
          localUrl: links.localUrl,
          token: links.token,
        })
      } catch (error) {
        replyJson(res, 500, { ok: false, message: String(error?.message ?? error) })
      }
    } }), 'dsh-remote-token: lookup route')

    /**
     * Same-origin browser jump for cross-site token login.
     *
     * Uses `node:http` / `node:https` rather than `fetch` because undici treats
     * `Host` as a forbidden header and would drop it — DSH hashes the request
     * authority into its `dsh-auth-*` cookie name, so the original `Host` must
     * arrive intact.
     */
    const forwardTokenExchange = (origin, token, reqHeaders, isEncrypted) => new Promise((resolve, reject) => {
      const target = new URL(`${origin}/`)
      target.searchParams.set('token', token)
      const sender = target.protocol === 'https:' ? httpsRequest : httpRequest
      const headers = { accept: 'text/html' }
      if (typeof reqHeaders.host === 'string' && reqHeaders.host !== '') {
        headers.host = reqHeaders.host
      }
      const xfp = reqHeaders['x-forwarded-proto']
      if (typeof xfp === 'string' && xfp !== '') {
        headers['x-forwarded-proto'] = xfp
      } else if (isEncrypted) {
        headers['x-forwarded-proto'] = 'https'
      }
      if (typeof reqHeaders['user-agent'] === 'string' && reqHeaders['user-agent'] !== '') {
        headers['user-agent'] = reqHeaders['user-agent']
      }
      if (typeof reqHeaders.cookie === 'string' && reqHeaders.cookie !== '') {
        headers.cookie = reqHeaders.cookie
      }
      const upstream = sender({
        protocol: target.protocol,
        hostname: target.hostname,
        port: target.port || (target.protocol === 'https:' ? 443 : 80),
        path: `${target.pathname}${target.search}`,
        method: 'GET',
        headers,
        timeout: 8000,
      }, (upstreamRes) => {
        upstreamRes.resume()
        resolve({
          statusCode: upstreamRes.statusCode ?? 502,
          setCookie: upstreamRes.headers['set-cookie'],
        })
      })
      upstream.on('timeout', () => upstream.destroy(new Error('本机认证超时')))
      upstream.on('error', reject)
      upstream.end()
    })

    const enterHtml = [
      '<!doctype html>',
      '<html lang="zh-CN">',
      '<head>',
      '<meta charset="utf-8">',
      '<meta name="referrer" content="no-referrer">',
      '<meta http-equiv="refresh" content="0;url=/">',
      '<title>正在进入…</title>',
      '</head>',
      '<body>',
      '<script>location.replace("/")</script>',
      '<noscript><a href="/">继续进入</a></noscript>',
      '</body>',
      '</html>',
    ].join('')

    webCtx.effect(() => webCtx.webServer.register({ kind: 'exact', path: ENTER_ROUTE, auth: 'anonymous', handler: async (req, res) => {
      let token
      try {
        token = new URL(req.url ?? '/', 'http://localhost').searchParams.get('token')?.trim() || ''
      } catch {
        token = ''
      }
      if (token === '') {
        replyJson(res, 400, { ok: false, message: '缺少 token 参数' })
        return
      }
      try {
        const links = loginLinks(ctx)
        if (links === undefined) throw new Error('Web 端口尚未绑定')
        const result = await forwardTokenExchange(links.origin, token, req.headers, Boolean(req.socket?.encrypted))
        if (result.statusCode === 303 || result.statusCode === 200) {
          const outHeaders = {
            'content-type': 'text/html; charset=utf-8',
            'cache-control': 'no-store',
            'referrer-policy': 'no-referrer',
          }
          if (result.setCookie !== undefined) {
            outHeaders['set-cookie'] = result.setCookie
          }
          res.writeHead(200, outHeaders)
          res.end(enterHtml)
          void trace('enter ok (200 same-origin jump)')
          return
        }
        if (result.statusCode === 401 || result.statusCode === 403) {
          replyJson(res, result.statusCode, { ok: false, message: result.statusCode === 401 ? '令牌无效或已过期' : '当前访问地址未被信任，请加入信任主机列表' })
          return
        }
        replyJson(res, 502, { ok: false, message: `本机认证返回异常状态（HTTP ${result.statusCode}）` })
      } catch (error) {
        void trace(`enter failed: ${error?.message ?? String(error)}`)
        replyJson(res, 502, { ok: false, message: String(error?.message ?? error) })
      }
    } }), 'dsh-remote-token: enter route')
  })
}
