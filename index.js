/**
 * Shows the current login link inside Settings → Remote access, and manages
 * `connection.trustedHosts` (adding / deleting trusted authorities) from that
 * same page.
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
 * visitor who logged in can read the link, manage trusted hosts, and set the
 * lookup key.
 *
 * `GET /dsh-remote-token/token` is the exception: it is reachable by anyone
 * holding the lookup key, which is its whole purpose.
 *
 * Writes go through the profile's config editor, editing `connection.trustedHosts`
 * directly without mutating unrelated rows or dropping historical entries, then
 * remounting `connection` so the change applies without restarting the Host.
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

/** Endpoint the Client half posts to for adding/deleting/saving trustedHosts. */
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

/** Connection row in the profile's user layer that owns `trustedHosts`. */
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
 *   0.3.x+ WebServer routes default to `auth: 'required'`: it runs the Host/Origin
 *          fence and the credential verifier itself, and hands the admitted Peer
 *          to the handler as a third argument.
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

function localOrigin(ctx) {
  const advertised = ctx.get('webApp')?.getAdvertisedUrl?.()
  if (typeof advertised === 'string' && advertised !== '') return advertised.replace(/\/$/u, '')
  const origin = ctx.get('webServer')?.getOrigin?.()
  return typeof origin === 'string' ? origin : ''
}

/**
 * Derive the origin the visitor actually dialed from the request's Host and
 * scheme, falling back to the local origin if the header is missing or invalid.
 */
function requestOrigin(req, fallbackOrigin) {
  const rawHost = Array.isArray(req.headers?.host) ? req.headers.host[0] : req.headers?.host
  const host = String(rawHost ?? '').trim()
  if (host === '') return fallbackOrigin
  const rawProto = Array.isArray(req.headers?.['x-forwarded-proto'])
    ? req.headers['x-forwarded-proto'][0]
    : req.headers?.['x-forwarded-proto']
  const protoHint = String(rawProto ?? '').split(',')[0].trim().toLowerCase()
  const proto = protoHint === 'https' || protoHint === 'http'
    ? `${protoHint}:`
    : (req.socket?.encrypted ? 'https:' : 'http:')
  try {
    return new URL(`${proto}//${host}/`).origin
  } catch {
    return fallbackOrigin
  }
}

/**
 * Enumerate reachable IPv4 interface URLs for the listening port so the Settings
 * page can show LAN / Tailscale / bridge addresses alongside trusted hosts.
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
 * Where the tokenized URL comes from differs by Harness generation:
 *
 *   0.2.x  `connection.authenticatedUrl(base)` returned it directly.
 *   0.3.x+ that method moved off Connection into the authentication plugin,
 *          which publishes the URL through `webserver/entry-url`.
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
    // 0.3.x+: ask the entry-url contributors for a token-bearing URL.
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
  const portMatch = text.match(/:(\d+)$/u)
  if (portMatch !== null) {
    const port = Number(portMatch[1])
    if (!Number.isInteger(port) || port <= 0 || port > 65535) {
      throw new Error(`端口超出范围（1-65535）：${text}`)
    }
  }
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

/**
 * Parse `--trusted-host` flags directly from argv as a fallback when the
 * `webStartup` Cordis service is unavailable (e.g. DSH 0.2.x).
 *
 * Matches Commander's variadic `--trusted-host <authority...>` option: accepts
 * both `--trusted-host=a` and `--trusted-host a b` up to the next `-*` flag.
 */
function parseCliTrustedHosts(argv = process.argv) {
  if (!Array.isArray(argv)) return []
  const raw = []
  for (let i = 0; i < argv.length; i += 1) {
    const arg = String(argv[i] ?? '')
    if (arg === '--') break
    if (arg === '--trusted-host') {
      while (i + 1 < argv.length) {
        const next = String(argv[i + 1] ?? '')
        if (next === '' || next.startsWith('-')) break
        raw.push(next)
        i += 1
      }
      continue
    }
    if (arg.startsWith('--trusted-host=')) {
      const value = arg.slice('--trusted-host='.length)
      if (value !== '') raw.push(value)
    }
  }
  return raw
}

/**
 * Read immutable authorities passed via `--trusted-host` at process launch.
 *
 * Prefers DSH 0.3+/0.4+'s `webStartup` service (which already ran Commander),
 * falling back to `process.argv` parsing.
 */
function readStartupTrustedHosts(ctx) {
  const fromService = ctx?.get?.('webStartup')?.trustedHosts
  const raw = Array.isArray(fromService) && fromService.length > 0
    ? fromService
    : parseCliTrustedHosts(process.argv)
  const seen = new Set()
  const result = []
  for (const entry of raw) {
    for (const piece of String(entry ?? '').split(/[\s,;]+/u)) {
      const cleaned = piece.trim().replace(/^https?:\/\//iu, '').replace(/\/.*$/u, '')
      if (cleaned === '') continue
      const key = cleaned.toLowerCase()
      if (seen.has(key)) continue
      seen.add(key)
      result.push(cleaned)
    }
  }
  return result
}

/**
 * Read the current `connection.trustedHosts` verbatim from the profile without
 * mutating or re-deriving historical entries, alongside read-only startup
 * `--trusted-host` flags.
 */
function currentSettings(ctx) {
  const editor = ctx.get('configEditor')
  const rows = typeof editor?.entries === 'function' ? editor.entries() : []
  const connection = rows.find(entry => entry.options?.id === CONNECTION_ENTRY_ID)?.options?.config ?? {}
  const configured = Array.isArray(connection.trustedHosts)
    ? connection.trustedHosts.filter(item => typeof item === 'string' && item.trim() !== '')
    : []
  return {
    trustedHosts: configured,
    startupTrustedHosts: readStartupTrustedHosts(ctx),
  }
}

export function apply(ctx, _config) {
  ctx.inject(['webServer'], (webCtx) => {
    // Recompute per index render so a page opened after a restart sees the
    // token of the run actually serving it.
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

    void trace(`activated. origin=${localOrigin(ctx) || 'none'}`)
    ctx.logger?.info?.('dsh-remote-token: publishing login link')
  })

  /**
   * Resolve an addressable profile row for the config editor.
   *
   * `ctx.loader.entries()` returns live Loader entries, but `configEditor.edit`
   * only accepts the rows `configEditor.entries()` reports: those whose parent
   * fiber is the `include` group.
   */
  const findConfigRow = (editor, id) =>
    editor.entries().find(entry => entry.options.id === id)

  /**
   * Remount the `connection` row so its updated `trustedHosts` takes effect
   * immediately across both 0.2.x and 0.3.x/0.4.x.
   */
  const remountConnection = async (trustedHosts) => {
    const loader = ctx.loader
    if (typeof loader?.update !== 'function' || typeof loader?.entries !== 'function') {
      throw new Error('当前 profile 没有 Loader，无法应用配置')
    }
    const rows = [...loader.entries()]
    const entry = rows.find(candidate => candidate.options?.id === CONNECTION_ENTRY_ID)
      ?? rows.find(candidate => candidate.id === CONNECTION_ENTRY_ID)
      ?? rows.find(candidate => candidate.id === `include:${CONNECTION_ENTRY_ID}`)
    if (entry === undefined) return
    const id = entry.id ?? entry.options?.id
    if (typeof id !== 'string') return
    // Keep launch-time `--trusted-host` authorities active when remounting so
    // editing profile rows never locks out an operator connected via CLI flags.
    const merged = []
    const seen = new Set()
    for (const item of [...readStartupTrustedHosts(ctx), ...trustedHosts]) {
      const key = String(item ?? '').trim().toLowerCase()
      if (key === '' || seen.has(key)) continue
      seen.add(key)
      merged.push(String(item).trim())
    }
    await loader.update(id, { config: { ...(entry.options?.config ?? {}), trustedHosts: merged } })
  }

  /**
   * Update `connection.trustedHosts` in one serialized profile write.
   *
   * Supports three modes so UI actions never accidentally drop historical rows:
   *  - `{ action: 'add', hosts }` — normalize and append new authorities.
   *  - `{ action: 'remove', host }` — remove one authority while preserving the rest.
   *  - `{ trustedHosts }` — replace the list directly (legacy / batch clients).
   */
  const saveTrustedHosts = async (body) => {
    const editor = ctx.get('configEditor')
    if (editor === undefined || typeof editor.edit !== 'function') {
      throw new Error('当前 profile 不能保存配置')
    }
    const connectionEntry = findConfigRow(editor, CONNECTION_ENTRY_ID)
    void trace(`save rows: ${editor.entries().map(entry => entry.options?.id).join(',')}`)
    if (connectionEntry === undefined) {
      throw new Error(`profile 里找不到 ${CONNECTION_ENTRY_ID} 条目，无法保存`)
    }

    const existing = Array.isArray(connectionEntry.options?.config?.trustedHosts)
      ? connectionEntry.options.config.trustedHosts.filter(item => typeof item === 'string' && item.trim() !== '')
      : []
    const startupHosts = readStartupTrustedHosts(ctx)

    let nextHosts
    const action = typeof body?.action === 'string' ? body.action : ''
    if (action === 'add') {
      const additions = normalizeAuthorities(body?.hosts ?? body?.host)
      if (additions.length === 0) {
        throw new Error('请输入要添加的信任主机，例如 dsh.example.com:9568')
      }
      const existingKeys = new Set(existing.map(item => String(item).toLowerCase()))
      const startupKeys = new Set(startupHosts.map(item => String(item).toLowerCase()))
      const fresh = additions.filter(item => !existingKeys.has(item.toLowerCase()) && !startupKeys.has(item.toLowerCase()))
      if (fresh.length === 0) {
        const allFromStartup = additions.every(item => startupKeys.has(item.toLowerCase()) && !existingKeys.has(item.toLowerCase()))
        throw new Error(allFromStartup
          ? `已由启动参数 --trusted-host 放行，无需重复添加：${additions.join(', ')}`
          : `信任主机已存在：${additions.join(', ')}`)
      }
      nextHosts = [...existing, ...fresh]
    } else if (action === 'remove') {
      const target = String(body?.host ?? '').trim().toLowerCase()
      if (target === '') {
        throw new Error('未指定要删除的信任主机')
      }
      nextHosts = existing.filter(item => String(item).trim().toLowerCase() !== target)
      if (nextHosts.length === existing.length) {
        throw new Error(`未找到信任主机：${body?.host}`)
      }
    } else {
      nextHosts = normalizeAuthorities(body?.trustedHosts)
    }

    await editor.edit(connectionEntry, current => ({ ...current, trustedHosts: nextHosts }))
    await remountConnection(nextHosts)
    void trace(`saved action=${action || 'replace'} trusted=${nextHosts.join(',') || 'none'}`)
    return {
      trustedHosts: nextHosts,
      startupTrustedHosts: startupHosts,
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

    /** Current link, trusted hosts, and NIC addresses, read on demand. */
    webCtx.effect(() => webCtx.webServer.register({ kind: 'exact', path: DATA_ROUTE, handler: async (req, res, peer) => {
      const rejected = sessionGuard(ctx, req, peer)
      if (rejected !== undefined) {
        replyJson(res, rejected, { ok: false, message: '请先登录' })
        return
      }
      try {
        const settings = currentSettings(ctx)
        const links = loginLinks(ctx)
        if (links === undefined) {
          throw new Error('Web 端口尚未绑定')
        }
        const key = await readLookupKey(ctx)
        replyJson(res, 200, {
          ok: true,
          ...settings,
          ...links,
          lookupKey: key ?? '',
          lookupKeyConfigured: key !== undefined,
          networkAddresses: detectNetworkAddresses(links.localPort),
        })
      } catch (error) {
        void trace(`data failed: ${error?.message ?? String(error)}`)
        replyJson(res, 500, { ok: false, message: String(error?.message ?? error) })
      }
    } }), 'dsh-remote-token: data route')

    webCtx.effect(() => webCtx.webServer.register({ kind: 'exact', path: SAVE_ROUTE, handler: async (req, res, peer) => {
      const rejected = sessionGuard(ctx, req, peer)
      if (rejected !== undefined) {
        replyJson(res, rejected, { ok: false, message: '请先登录' })
        return
      }
      try {
        const body = await readJson(req)
        const result = await saveTrustedHosts(body)
        replyJson(res, 200, { ok: true, ...result })
      } catch (error) {
        void trace(`save failed: ${error?.message ?? String(error)}`)
        replyJson(res, 400, { ok: false, message: String(error?.message ?? error) })
      }
    } }), 'dsh-remote-token: save route')

    /** Set or clear the lookup key. Session-scoped like the other routes. */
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
     * Anonymous on 0.3+: the key in the request is the whole fence, while
     * Connection's Host/Origin source check still runs.
     */
    webCtx.effect(() => webCtx.webServer.register({ kind: 'exact', path: LOOKUP_ROUTE, auth: 'anonymous', handler: async (req, res) => {
      const expected = await readLookupKey(ctx)
      if (expected === undefined) {
        replyJson(res, 404, { ok: false, message: '未设置密钥' })
        return
      }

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
        void trace(`lookup rejected: key mismatch (via ${fromHeader ? 'header' : fromQuery ? 'query' : 'none'})`)
        replyJson(res, 401, { ok: false, message: '密钥不正确' })
        return
      }

      try {
        const links = loginLinks(ctx)
        if (links === undefined) throw new Error('Web 端口尚未绑定')
        const wantsJson = String(req.headers.accept ?? '').includes('application/json')
          || fromHeader !== undefined
        const origin = requestOrigin(req, links.origin).replace(/\/+$/u, '')
        const base = `${origin}/`
        const tokenParam = encodeURIComponent(links.token ?? '')
        const target = `${base}?token=${tokenParam}`
        const enterUrl = `${origin}${ENTER_ROUTE}?token=${tokenParam}`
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
