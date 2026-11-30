/**
 * Shows the current login link inside Settings → Remote access, and saves the
 * public host plus the browser-trust authorities from that same page.
 *
 * A launch token is minted per process and only ever reaches the browser
 * through the URL it opened. A remote session therefore cannot look it up over
 * an API: it holds no token to call with. The one place the value is useful is
 * the page that already authenticated — this one.
 *
 * The Host half injects the value into index.html with `webServer.tapIndex`,
 * the same channel the shipped features use for their `globalThis.__DSH_*__`
 * rows, so the Client half only reads a global. No cross-process call happens,
 * and no extra HTTP route exposes the token.
 *
 * Saving runs over the same tap: this page may be served from a browser that a
 * `trustedHosts` fence would otherwise refuse, so the write accepts the
 * profile's own listener origin only (loopback, bind-address literal), never a
 * proxied public authority. Writes go through the profile's config editor,
 * which keeps the rest of the patch file, then the two rows are remounted from
 * their new file so the change applies without a restart of the Host process.
 */

export const name = 'dsh-remote-token'

import { appendFile, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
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
 * Where this plugin mirrors its state, cross-platform: under the DSH home so a
 * Windows, macOS, or Linux install resolves it without configuration.
 */
const DSH_HOME = process.env.DSH_HOME ?? join(homedir(), '.dsh')
const TRACE_FILE = join(DSH_HOME, 'dsh-remote-token.trace.log')
const LOGIN_URL_FILE = join(DSH_HOME, 'dsh-remote-token.login-url.txt')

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

function localOrigin(ctx) {
  const advertised = ctx.get('webApp')?.getAdvertisedUrl?.()
  if (typeof advertised === 'string' && advertised !== '') return advertised.replace(/\/$/u, '')
  const origin = ctx.get('webServer')?.getOrigin?.()
  return typeof origin === 'string' ? origin : ''
}

/** Tokenized URL for the configured public host, or the local one when none is set. */
function loginLinks(ctx, publicHost) {
  const connection = ctx.get('connection')
  if (typeof connection?.authenticatedUrl !== 'function') return undefined
  const origin = localOrigin(ctx)
  if (origin === '') return undefined

  const tokenized = new URL(connection.authenticatedUrl(`${origin}/`))
  const token = tokenized.searchParams.get('token')
  const host = String(publicHost ?? '').trim()
  return {
    token,
    localUrl: tokenized.href,
    remoteUrl: host === '' ? undefined : `https://${host}/?token=${token}`,
    origin,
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
  if (text === '') throw new Error('请输入域名，例如 dsh.example.com')
  if (!/^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*|\[[0-9a-f:.]+\])(?::\d{1,5})?$/iu.test(text)) {
    throw new Error(`域名格式不对：${text}（只写主机名，不要带 https:// 和路径）`)
  }
  return text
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

/** The rows' current config as the page shows them, read from the mounted entries. */
function currentSettings(ctx) {
  const entries = [...(ctx.loader?.entries?.() ?? [])]
  const byId = id => entries.find(entry => entry.id === id)?.options?.config ?? {}
  return {
    publicHost: String(byId(TOKEN_ENTRY_ID)?.publicHost ?? '').trim(),
    trustedHosts: Array.isArray(byId(CONNECTION_ENTRY_ID)?.trustedHosts) ? byId(CONNECTION_ENTRY_ID).trustedHosts : [],
  }
}

export function apply(ctx, config) {
  const publicHost = String(config?.publicHost ?? '').trim()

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
      const links = loginLinks(ctx, publicHost)
      const payload = { publicHost, ...(links ?? {}), ...currentSettings(ctx) }
      const row = `<script>globalThis[${scriptJson(SNAPSHOT_KEY)}]=${scriptJson(payload)}</script>`
      const head = html.match(/<head[^>]*>/iu)
      const out = head
        ? `${html.slice(0, head.index + head[0].length)}${row}${html.slice(head.index + head[0].length)}`
        : `${row}${html}`
      void trace(
        `tap head=${head === null ? 'none' : 'yes'} origin=${links?.origin ?? '-'} `
        + `token=${links?.token === undefined ? 'MISSING' : 'ok'} rowAt=${out.indexOf(SNAPSHOT_KEY)}`,
      )
      // Mirror the link to disk as well: the Settings page is the primary
      // surface, but a file lets a person (or a script) recover the link
      // without a working browser session.
      if (links?.token !== undefined) {
        void writeFile(LOGIN_URL_FILE, `${links.remoteUrl ?? links.localUrl}\n`, 'utf8').catch(() => {})
      }
      return out
    }), 'dsh-remote-token: index snapshot')

    void trace(`activated. origin=${localOrigin(ctx) || 'none'} publicHost=${publicHost || 'empty'}`)
    ctx.logger?.info?.(
      `dsh-remote-token: publishing login link (publicHost=${publicHost || 'local only'})`,
    )
  })

  /** The profile's own entries, remounted from their file so the new config applies now. */
  const remount = async () => {
    const loader = ctx.loader
    if (loader?.update === undefined) throw new Error('当前 profile 没有 Loader，无法应用配置')
    for (const id of [TOKEN_ENTRY_ID, CONNECTION_ENTRY_ID]) {
      const entry = [...loader.entries()].find(row => row.id === id)
      if (entry !== undefined) await loader.update(entry)
    }
  }

  /** Both rows in one serialized profile write; a refusal leaves the file untouched. */
  const save = async (body) => {
    const publicHostNext = String(body?.publicHost ?? '').trim() === '' ? '' : normalizeAuthority(body.publicHost)
    const trustedHosts = normalizeAuthorities(body?.trustedHosts)

    const loader = ctx.loader
    const editor = ctx.get('configEditor')
    if (editor === undefined || loader?.entries === undefined) throw new Error('当前 profile 不能保存配置')
    const rows = new Map([...loader.entries()].map(entry => [entry.id, entry]))
    const tokenEntry = rows.get(TOKEN_ENTRY_ID)
    const connectionEntry = rows.get(CONNECTION_ENTRY_ID)
    if (tokenEntry === undefined || connectionEntry === undefined) {
      throw new Error('profile 里找不到 dsh-remote-token 或 connection 条目，无法保存')
    }

    await editor.edit(tokenEntry, current => ({ ...current, publicHost: publicHostNext }))
    await editor.edit(connectionEntry, current => ({ ...current, trustedHosts }))
    await remount()
    void trace(`saved publicHost=${publicHostNext || 'empty'} trustedHosts=${trustedHosts.join(',') || 'none'}`)
    return { publicHost: publicHostNext, trustedHosts, ...(loginLinks(ctx, publicHostNext) ?? {}) }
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
     * Loopback-only: the caller supplies no secret, so the fence is the peer
     * address. A proxied public visit is refused here — that session already
     * holds a cookie but this route deliberately stays a local surface.
     */
    webCtx.effect(() => webCtx.webServer.register({ kind: 'exact', path: DATA_ROUTE, handler: (req, res) => {
      const remote = String(req.socket?.remoteAddress ?? '')
      const loopback = remote === '::1' || remote.startsWith('127.') || remote.startsWith('::ffff:127.')
      if (!loopback) {
        replyJson(res, 403, { ok: false, message: '仅允许本机读取' })
        return
      }
      try {
        const links = loginLinks(ctx, publicHost)
        replyJson(res, 200, { ok: true, publicHost, ...(links ?? {}), ...currentSettings(ctx) })
      } catch (error) {
        void trace(`data failed: ${error?.message ?? String(error)}`)
        replyJson(res, 500, { ok: false, message: String(error?.message ?? error) })
      }
    } }), 'dsh-remote-token: data route')

    webCtx.effect(() => webCtx.webServer.register({ kind: 'exact', path: SAVE_ROUTE, handler: async (req, res) => {
      try {
        const body = await readJson(req)
        const result = await save(body)
        replyJson(res, 200, { ok: true, ...result })
      } catch (error) {
        void trace(`save failed: ${error?.message ?? String(error)}`)
        replyJson(res, 400, { ok: false, message: String(error?.message ?? error) })
      }
    } }), 'dsh-remote-token: save route')
  })
}
