window.__ModuleLoader__.load({
  id: 'dsh-remote-token',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useEffect, useState } = React

    const SNAPSHOT_KEY = '__DSH_REMOTE_ACCESS_LINK__'
    const SAVE_ROUTE = '/dsh-remote-token/save'
    const DATA_ROUTE = '/dsh-remote-token/data'
    const KEY_ROUTE = '/dsh-remote-token/key'

    /** The index row, when this document was rendered after the plugin loaded. */
    function readSnapshot() {
      const value = globalThis[SNAPSHOT_KEY]
      return value && typeof value === 'object' ? value : undefined
    }

    /**
     * Read the current link and settings on mount.
     *
     * The index row is only written when a document loads, and an Electron
     * window may never reload one, so the row alone is not a reliable source.
     * The Host also serves the same values over `DATA_ROUTE`, which works
     * whenever this component mounts — including in a window that has been open
     * since before the plugin was installed. The row is tried first because it
     * costs nothing.
     */
    function useSnapshot() {
      const [snapshot, setSnapshot] = useState(() => readSnapshot())
      const [error, setError] = useState(undefined)
      // Bumping this re-runs the fetch below, which is how a save pulls the
      // derived values back from the server.
      const [revision, setRevision] = useState(0)

      useEffect(() => {
        let cancelled = false
        const load = async () => {
          try {
            const response = await fetch(DATA_ROUTE, { headers: { accept: 'application/json' } })
            const body = await response.json().catch(() => undefined)
            if (cancelled) return
            if (!response.ok || body?.ok !== true) {
              setError(body?.message ?? `读取失败（HTTP ${response.status}）`)
              return
            }
            setError(undefined)
            setSnapshot(body)
          } catch (failure) {
            if (!cancelled) setError(String(failure?.message ?? failure))
          }
        }
        // Refresh on mount; the row from index.html already covers the common case.
        void load()
        return () => { cancelled = true }
      }, [revision])

      return {
        snapshot,
        error,
        // Re-fetch instead of re-reading the global: after a save the server
        // holds the new values, while the global still carries what index.html
        // rendered beforehand.
        reload: () => setRevision(previous => previous + 1),
      }
    }

    /**
     * Copy text to the clipboard.
     *
     * `navigator.clipboard` only exists in a secure context, and a reverse-proxy
     * visitor is often on plain http, so fall back to a hidden textarea plus
     * `execCommand('copy')`, which still works there.
     *
     * @returns Promise<boolean> whether the copy succeeded.
     */
    function copyText(text) {
      if (!text) return Promise.resolve(false)
      if (navigator.clipboard && navigator.clipboard.writeText) {
        return navigator.clipboard.writeText(text).then(
          () => true,
          () => legacyCopy(text),
        )
      }
      return Promise.resolve(legacyCopy(text))
    }

    function legacyCopy(text) {
      try {
        const area = document.createElement('textarea')
        area.value = text
        area.setAttribute('readonly', '')
        area.style.position = 'fixed'
        area.style.top = '-1000px'
        area.style.opacity = '0'
        document.body.appendChild(area)
        area.select()
        const ok = document.execCommand('copy')
        document.body.removeChild(area)
        return ok
      } catch {
        return false
      }
    }

    function CopyButton({ text }) {
      const [copied, setCopied] = useState(false)
      useEffect(() => {
        if (!copied) return undefined
        const timer = setTimeout(() => setCopied(false), 1600)
        return () => clearTimeout(timer)
      }, [copied])

      return h('button', {
        type: 'button',
        className: 'drt-btn',
        disabled: !text,
        onClick: () => {
          copyText(text).then(ok => setCopied(ok))
        },
      }, copied ? '已复制' : '复制')
    }

    /**
     * Compact icon action for the masked-key row.
     *
     * Drawn as inline SVG so it inherits the host theme's currentColor and needs
     * no icon font or image file.
     */
    function IconButton({ title, kind, onClick }) {
      const [done, setDone] = useState(false)
      useEffect(() => {
        if (!done) return undefined
        const timer = setTimeout(() => setDone(false), 1400)
        return () => clearTimeout(timer)
      }, [done])

      const paths = {
        copy: [
          'M9 9V5.5A1.5 1.5 0 0 0 7.5 4H4.5A1.5 1.5 0 0 0 3 5.5v8A1.5 1.5 0 0 0 4.5 15H7',
          'M7.5 8h8A1.5 1.5 0 0 1 17 9.5v8A1.5 1.5 0 0 1 15.5 19h-8A1.5 1.5 0 0 1 6 17.5v-8A1.5 1.5 0 0 1 7.5 8Z',
        ],
        edit: [
          'M4 16.5V19h2.5L16 9.5 13.5 7 4 16.5Z',
          'M12.5 8 15 5.5a1.4 1.4 0 0 1 2 0l.5.5a1.4 1.4 0 0 1 0 2L15 10.5',
        ],
        delete: [
          'M5 7h14',
          'M9 7V5.5A1.5 1.5 0 0 1 10.5 4h3A1.5 1.5 0 0 1 15 5.5V7',
          'M6.5 7l.8 10.2A1.5 1.5 0 0 0 8.8 18.6h6.4a1.5 1.5 0 0 0 1.5-1.4L17.5 7',
        ],
      }[kind] || []
      const pathsDone = ['M4 11l4 4L17 6']

      return h('button', {
        type: 'button',
        className: 'drt-icon-btn',
        title,
        'aria-label': title,
        onClick: event => {
          onClick(event)
          if (kind === 'copy') setDone(true)
        },
      }, h('svg', {
        width: 14, height: 14, viewBox: '0 0 22 22', fill: 'none',
        stroke: 'currentColor', strokeWidth: 1.6,
        strokeLinecap: 'round', strokeLinejoin: 'round',
      }, (done ? pathsDone : paths).map((d, i) => h('path', { key: i, d }))))
    }

    /** Textarea holding one authority per line, or the single host. */
    function Field({ label, hint, value, onChange, placeholder, rows }) {
      return h('label', { className: 'drt-field' },
        h('span', { className: 'drt-label' }, label),
        h('textarea', {
          className: 'drt-input',
          value,
          rows: rows || 1,
          placeholder,
          spellCheck: false,
          onChange: event => onChange(event.target.value),
        }),
        hint ? h('span', { className: 'drt-hint' }, hint) : null,
      )
    }

    /**
     * Mask the middle of a secret, keeping enough to recognise it.
     *
     * A key that is fully hidden cannot be told apart from a different one, and
     * a key shown in full is readable over someone's shoulder; showing the head
     * and tail keeps both problems away while the copy button supplies the
     * exact value when it is actually needed.
     */
    function maskSecret(value) {
      const text = String(value ?? '')
      if (text === '') return ''
      if (text.length <= 12) return text.slice(0, 2) + '••••'
      return text.slice(0, 6) + '••••••••••••' + text.slice(-4)
    }

    /**
     * The authorities the two transports contribute to the fence.
     *
     * The page shows these in their own fields, so they are subtracted from the
     * free-form list to avoid presenting the same value twice.
     */
    function derivedAuthorities(snapshot) {
      if (!snapshot) return []
      const out = []
      const authority = (host, port) => {
        if (!host) return undefined
        return Number.isInteger(port) ? `${host}:${port}` : host
      }
      const tcp = authority(snapshot.tcpHost, snapshot.tcpPort)
      const http = authority(snapshot.httpHost, snapshot.httpPort)
      if (tcp) out.push(tcp)
      if (http) out.push(http)
      return out
    }

    function RemoteAccessSection() {
      const { snapshot, reload } = useSnapshot()
      const frpc = snapshot?.frpc || {}

      const [mode, setMode] = useState('token')
      const [extraHosts, setExtraHosts] = useState('')
      const [busy, setBusy] = useState(false)
      const [message, setMessage] = useState(undefined)
      // Which frp transport the profile uses; decides which fields are shown.
      const [frpKind, setFrpKind] = useState('tcp')
      // Each transport owns its domain and port. They are separate services, so
      // one shared field would overwrite the other when the tab is switched.
      const [tcpHostDraft, setTcpHostDraft] = useState('')
      const [tcpPortDraft, setTcpPortDraft] = useState('')
      const [httpHostDraft, setHttpHostDraft] = useState('')
      const [httpPortDraft, setHttpPortDraft] = useState('')

      // The proxy configs are reference material: collapsed until asked for.
      const [proxyOpen, setProxyOpen] = useState(false)
      const [proxyTab, setProxyTab] = useState('caddy')
      const [keyDraft, setKeyDraft] = useState(() => snapshot?.lookupKey || '')
      const [keyBusy, setKeyBusy] = useState(false)
      const [keyMessage, setKeyMessage] = useState(undefined)
      // Which verification form to show: a browser link or a shell command.
      const [verifyTab, setVerifyTab] = useState('browser')
      // Editing a stored key swaps the masked row for the form; a stored key is
      // never replaced by an accidental save.
      const [keyEditing, setKeyEditing] = useState(false)
      // null means "no change yet this session"; otherwise it overrides the read
      // value so the UI flips immediately after a save or delete.
      const [keyOverride, setKeyOverride] = useState(null)
      const keyConfigured = keyOverride ?? (snapshot?.lookupKeyConfigured === true)

      /** Copy without the button's own state; the icon shows the tick instead. */
      const copySilent = (text) => {
        if (!text) return
        void copyText(text)
      }

      // The read is a request, so the values land after the first paint. Seed the
      // field once, and only while it is still empty, so a value the user has
      // already typed is never overwritten.
      useEffect(() => {
        if (snapshot === undefined) return
        setFrpKind(snapshot.frpKind === 'http' ? 'http' : 'tcp')
        // Each transport seeds from its own stored pair, so switching tabs shows
        // that transport's values instead of carrying the other one over.
        setTcpHostDraft(previous => previous === '' ? (snapshot.tcpHost || '') : previous)
        setTcpPortDraft(previous => previous === ''
          ? (snapshot.tcpPort === undefined ? '' : String(snapshot.tcpPort))
          : previous)
        setHttpHostDraft(previous => previous === '' ? (snapshot.httpHost || '') : previous)
        setHttpPortDraft(previous => previous === ''
          ? (snapshot.httpPort === undefined ? '' : String(snapshot.httpPort))
          : previous)
        // Show only what the user typed by hand: the authorities derived from
        // the two transports above are already visible in their fields.
        setExtraHosts(previous => previous === ''
          ? (snapshot.trustedHosts || [])
              .filter(host => !derivedAuthorities(snapshot).includes(host))
              .join('\n')
          : previous)
        // Show the stored key so it can be copied again later; without this a
        // forgotten key could only be recovered by generating a new one.
        setKeyDraft(previous => previous === '' ? (snapshot.lookupKey || '') : previous)
      }, [snapshot])

      /**
       * Save the public address and any extra trusted authorities.
       *
       * The public address always joins `trustedHosts`, because the fence
       * compares against the request authority. Extra entries cover the other
       * ways the same instance is reached — a LAN address while the public one
       * goes through the tunnel, for example.
       */
      const submit = async () => {
        setBusy(true)
        setMessage(undefined)
        try {
          // Four independent values: each transport carries its own domain and
          // port, so saving one never touches the other.
          const clean = value => String(value ?? '').trim().replace(/^https?:\/\//iu, '').replace(/[:/].*$/u, '')
          const portOrUndefined = value => {
            const port = Number.parseInt(value, 10)
            return Number.isInteger(port) && port > 0 && port <= 65535 ? port : undefined
          }
          const payload = {
            frpKind,
            tcpHost: clean(tcpHostDraft),
            tcpPort: portOrUndefined(tcpPortDraft),
            httpHost: clean(httpHostDraft),
            httpPort: portOrUndefined(httpPortDraft),
            trustedHosts: extraHosts,
          }

          const response = await fetch(SAVE_ROUTE, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(payload),
          })
          const body = await response.json()
          if (!body.ok) throw new Error(body.message || '保存失败')
          // Echo what was stored, so an invalid port visibly disappears instead
          // of looking saved.
          setTcpHostDraft(body.tcpHost || '')
          setTcpPortDraft(body.tcpPort === undefined ? '' : String(body.tcpPort))
          setHttpHostDraft(body.httpHost || '')
          setHttpPortDraft(body.httpPort === undefined ? '' : String(body.httpPort))
          setExtraHosts(Array.isArray(body.trustedHosts)
            ? body.trustedHosts.filter(host => !derivedAuthorities(body).includes(host)).join('\n')
            : extraHosts)
          // Pull the recomputed stanza and fence, so the panel below and the
          // trust tab reflect what the server now holds.
          reload()
          setMessage({ kind: 'ok', text: '已保存' })
        } catch (error) {
          setMessage({ kind: 'err', text: String(error?.message || error) })
        } finally {
          setBusy(false)
        }
      }

      const saveKey = async () => {
        if (keyDraft.trim() === '') return
        setKeyBusy(true)
        setKeyMessage(undefined)
        try {
          const response = await fetch(KEY_ROUTE, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ key: keyDraft.trim() }),
          })
          const body = await response.json().catch(() => undefined)
          if (!response.ok || body?.ok !== true) {
            throw new Error(body?.message ?? `保存失败（HTTP ${response.status}）`)
          }
          setKeyOverride(body.configured === true)
          // The field already holds the trimmed value the server accepted.
          setKeyDraft(keyDraft.trim())
          setKeyEditing(false)
          setKeyMessage({ kind: 'ok', text: '已保存' })
        } catch (error) {
          setKeyMessage({ kind: 'err', text: String(error?.message || error) })
        } finally {
          setKeyBusy(false)
        }
      }

      const deleteKey = async () => {
        setKeyBusy(true)
        setKeyMessage(undefined)
        try {
          const response = await fetch(KEY_ROUTE, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ key: '' }),
          })
          const body = await response.json().catch(() => undefined)
          if (!response.ok || body?.ok !== true) {
            throw new Error(body?.message ?? `删除失败（HTTP ${response.status}）`)
          }
          setKeyOverride(false)
          setKeyDraft('')
          setKeyEditing(false)
          setKeyMessage({ kind: 'ok', text: '已删除，远程取令牌接口已关闭' })
        } catch (error) {
          setKeyMessage({ kind: 'err', text: String(error?.message || error) })
        } finally {
          setKeyBusy(false)
        }
      }

      /**
       * Two verification forms: a header-based curl (safe) and a browser link
       * (convenient). The link carries the key in the query, so it lands in
       * history and access logs — the page says so next to it.
       */
      // The verify link is opened from wherever this page is being read, so it
      // has to point at the public address, not at loopback. `remoteUrl` went
      // away with the per-transport hosts; `publicUrl` is the derived one for
      // the active transport. Fall back to the local login URL when no public
      // address is configured yet.
      const publicOrigin = snapshot?.publicUrl?.[snapshot?.frpKind === 'http' ? 'http' : 'tcp']
      const keyOrigin = String(publicOrigin || snapshot?.localUrl || '')
        .replace(/\/?\?.*$/u, '')
        .replace(/\/+$/u, '') || 'http://127.0.0.1:3080'
      const keyCurl = `curl -H "X-Remote-Key: ${keyDraft}" ${keyOrigin}/dsh-remote-token/token`
      const keyLink = `${keyOrigin}/dsh-remote-token/token?key=${encodeURIComponent(keyDraft)}`

      const verifyTabs = [
        { id: 'browser', label: '浏览器验证' },
        { id: 'curl', label: '命令行验证' },
      ]

      /**
       * Generate a 192-bit key as base64url.
       *
       * `crypto.getRandomValues` is available in every context including plain
       * http (only `crypto.subtle` requires a secure origin), so this works on
       * a proxied page too.
       */
      const generateKey = () => {
        try {
          const bytes = new Uint8Array(24)
          crypto.getRandomValues(bytes)
          let binary = ''
          for (let i = 0; i < bytes.length; i += 1) binary += String.fromCharCode(bytes[i])
          setKeyDraft(
            btoa(binary).replace(/\+/gu, '-').replace(/\//gu, '_').replace(/=+$/u, ''),
          )
          setKeyMessage(undefined)
        } catch (error) {
          setKeyMessage({ kind: 'err', text: `无法生成随机密钥：${String(error?.message || error)}` })
        }
      }

      const styles = `
        .drt-page { display: flex; flex-direction: column; gap: 12px; padding: 16px 20px; max-width: 720px; }
        .drt-modes { display: flex; gap: 2px; border-bottom: 0.5px solid var(--dsw-alias-border-l1); }
        .drt-mode { cursor: pointer; border: 0; border-bottom: 2px solid transparent; background: transparent; color: var(--dsw-alias-label-tertiary); font-size: 13px; padding: 7px 14px; }
        .drt-mode[data-active='true'] { color: var(--dsw-alias-label-primary); border-bottom-color: var(--dsw-alias-brand-primary); }
        .drt-card { border: 0.5px solid var(--dsw-alias-border-l1); border-radius: 8px; background: var(--dsw-alias-bg-layer-1); padding: 14px 16px; display: flex; flex-direction: column; gap: 10px; }
        .drt-row { display: flex; flex-direction: column; gap: 3px; }
        .drt-label { color: var(--dsw-alias-label-tertiary); font-size: 11px; }
        .drt-value { display: flex; align-items: flex-start; gap: 8px; }
        .drt-code { flex: 1; min-width: 0; word-break: break-all; color: var(--dsw-alias-label-primary); background: var(--dsw-alias-bg-layer-2); border-radius: 6px; padding: 5px 8px; font: 12px/18px var(--ds-font-family-code); }
        .drt-block { margin: 0; width: 100%; white-space: pre; overflow-x: auto; color: var(--dsw-alias-label-primary); background: var(--dsw-alias-bg-layer-2); border-radius: 6px; padding: 8px 10px; font: 12px/18px var(--ds-font-family-code); box-sizing: border-box; }
        /* The expanded panel needs its own flow: the card's gap only applies to
           the card's own children, and these sit one level deeper. */
        .drt-snippets { display: flex; flex-direction: column; gap: 14px; }
        /* One snippet reads as a unit — code, its copy button, then a note — so
           the gaps inside are tighter than the gap between snippets. */
        .drt-snippet { display: flex; flex-direction: column; gap: 6px; }
        .drt-disclosure { display: flex; align-items: center; gap: 6px; width: 100%; padding: 0; cursor: pointer; border: 0; background: transparent; color: var(--dsw-alias-label-secondary); font-size: 12px; font-weight: 600; text-align: left; }
        .drt-disclosure:hover { color: var(--dsw-alias-label-primary); }
        .drt-disclosure-caret { display: inline-block; transition: transform 120ms ease; color: var(--dsw-alias-label-tertiary); }
        .drt-disclosure-caret[data-open='true'] { transform: rotate(90deg); }
        .drt-field { display: flex; flex-direction: column; gap: 3px; }
        .drt-input { width: 100%; box-sizing: border-box; resize: none; color: var(--dsw-alias-label-primary); background: var(--dsw-alias-bg-layer-2); border: 0.5px solid var(--dsw-alias-border-l2); border-radius: 6px; padding: 5px 8px; font: 12px/18px var(--ds-font-family-code); }
        .drt-input:focus { outline: none; border-color: var(--dsw-alias-border-l3); }
        .drt-hint { color: var(--dsw-alias-label-tertiary); font-size: 11px; line-height: 16px; }
        .drt-actions { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
        .drt-btn { flex: none; cursor: pointer; border: 0.5px solid var(--dsw-alias-border-l2); border-radius: 6px; background: transparent; color: var(--dsw-alias-label-primary); font-size: 12px; padding: 4px 10px; }
        .drt-btn:hover { background: var(--dsw-alias-bg-layer-2); }
        .drt-btn:disabled { opacity: 0.45; cursor: default; }
        .drt-tabs { display: flex; gap: 2px; border-bottom: 0.5px solid var(--dsw-alias-border-l1); }
        .drt-tab { cursor: pointer; border: 0; border-bottom: 2px solid transparent; background: transparent; color: var(--dsw-alias-label-tertiary); font-size: 12px; padding: 5px 10px; }
        .drt-tab[data-active='true'] { color: var(--dsw-alias-label-primary); border-bottom-color: var(--dsw-alias-brand-primary); }
        .drt-warn { color: var(--dsw-alias-state-warn-primary); font-size: 12px; line-height: 18px; }
        .drt-ok { color: var(--dsw-alias-state-success-primary); font-size: 12px; }
        .drt-err { color: var(--dsw-alias-state-error-primary); font-size: 12px; }
        .drt-empty { color: var(--dsw-alias-state-warn-primary); font-size: 12px; }
        .drt-title { color: var(--dsw-alias-label-primary); font-size: 13px; font-weight: 600; line-height: 18px; }
        .drt-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
        .drt-badge { flex: none; border: 0.5px solid var(--dsw-alias-border-l2); border-radius: 999px; padding: 1px 8px; color: var(--dsw-alias-label-tertiary); font-size: 11px; line-height: 16px; }
        .drt-badge[data-on='true'] { color: var(--dsw-alias-state-success-primary); border-color: currentColor; }
        .drt-keyrow { display: flex; align-items: center; gap: 4px; background: var(--dsw-alias-bg-layer-2); border-radius: 8px; padding: 10px 12px; }
        .drt-secret-value { flex: 1; min-width: 0; overflow-x: auto; white-space: nowrap; color: var(--dsw-alias-label-secondary); font: 13px/20px var(--ds-font-family-code); letter-spacing: 0.06em; }
        .drt-icon-btn { flex: none; display: grid; place-items: center; width: 26px; height: 26px; padding: 0; cursor: pointer; border: 0.5px solid transparent; border-radius: 5px; background: transparent; color: var(--dsw-alias-label-tertiary); }
        .drt-icon-btn:hover { color: var(--dsw-alias-label-primary); background: var(--dsw-alias-bg-layer-1); border-color: var(--dsw-alias-border-l1); }
        .drt-icon-btn:focus-visible { outline: 1px solid var(--dsw-alias-state-business-primary); outline-offset: 1px; }
      `

      const modes = [
        { id: 'token', label: '访问令牌' },
        { id: 'frp', label: 'FRP 接入' },
        { id: 'trusted', label: '信任主机' },
      ]

      /** Just the key that guards the lookup route; the login URL lives on the
       *  frp tab, beside the fields that produce it. */
      const tokenTab = [
        // Card 1 — the key itself: show it, copy it, replace it.
        h('div', { className: 'drt-card' },
          h('div', { className: 'drt-head' },
            h('div', { className: 'drt-title' }, '远程取令牌密钥'),
            h('span', { className: 'drt-badge', 'data-on': String(keyConfigured) },
              keyConfigured ? '已设置' : '未设置'),
          ),
          // Two shapes: a stored key reads as a masked value with icon actions,
          // an absent one reads as a form. Editing a stored key means going
          // through 更换, which avoids an accidental overwrite from a stray save.
          keyConfigured && !keyEditing
            ? h('div', { className: 'drt-keyrow' },
                h('code', { className: 'drt-secret-value' }, maskSecret(keyDraft)),
                h(IconButton, { title: '复制', kind: 'copy', onClick: () => copySilent(keyDraft) }),
                h(IconButton, { title: '更换', kind: 'edit', onClick: () => setKeyEditing(true) }),
                h(IconButton, { title: '删除', kind: 'delete', onClick: deleteKey }),
              )
            : h('div', { className: 'drt-field' },
                h(Field, {
                  value: keyDraft,
                  onChange: setKeyDraft,
                  placeholder: '点「随机生成」或手动输入',
                }),
                h('div', { className: 'drt-actions' },
                  h('button', { type: 'button', className: 'drt-btn', onClick: generateKey }, '随机生成'),
                  h('button', {
                    type: 'button',
                    className: 'drt-btn',
                    disabled: keyBusy || keyDraft.trim() === '',
                    onClick: saveKey,
                  }, keyBusy ? '保存中…' : '保存'),
                  keyEditing
                    ? h('button', {
                        type: 'button',
                        className: 'drt-btn',
                        onClick: () => { setKeyEditing(false); setKeyDraft(snapshot?.lookupKey || '') },
                      }, '取消')
                    : null,
                ),
              ),
          keyMessage
            ? h('div', { className: keyMessage.kind === 'ok' ? 'drt-ok' : 'drt-err' }, keyMessage.text)
            : null,
          h('div', { className: 'drt-hint' }, '重启后凭它从外部取回当前登录地址'),
        ),

        // Card 2 — how to use the key. Apart from the key row: the two answer
        // different questions and used to be stacked into one block.
        keyConfigured
          ? h('div', { className: 'drt-card' },
              h('div', { className: 'drt-title' }, '验证'),
              h('div', { className: 'drt-tabs' },
                verifyTabs.map(t => h('button', {
                  key: t.id,
                  type: 'button',
                  className: 'drt-tab',
                  'data-active': String(verifyTab === t.id),
                  onClick: () => setVerifyTab(t.id),
                }, t.label)),
              ),
              h('div', { className: 'drt-value' },
                h('code', { className: 'drt-code' }, verifyTab === 'browser' ? keyLink : keyCurl),
                h(CopyButton, { text: verifyTab === 'browser' ? keyLink : keyCurl }),
              ),
              h('div', { className: 'drt-hint' },
                verifyTab === 'browser'
                  ? '在浏览器打开，直接跳到登录地址'
                  : '用请求头传密钥，返回当前登录地址',
              ),
            )
          : null,
      ]

      const transportTabs = [
        { id: 'tcp', label: 'TCP' },
        { id: 'http', label: 'HTTP' },
      ]

      /** Why the two transports need different fields. */
      const transportHint = {
        tcp: 'frps 给本服务单独占用一个端口，访问地址带那个端口。',
        http: '所有 HTTP 代理共用 frps 的一个端口，靠域名区分服务。',
      }

      /** The domain of whichever transport is on screen. */
      const activeHost = frpKind === 'http' ? httpHostDraft : tcpHostDraft

      /**
       * The URL a visitor types for the selected transport, built from that
       * transport's own host and port — the other transport's values never leak
       * in. Left undefined while a piece is missing, so the page says so instead
       * of printing a guess.
       *
       * The launch token is appended when there is one: without it the URL opens a
       * 401, so a copy-ready address that omits it is not actually copy-ready.
       */
      const frpAccessUrl = (() => {
        const domain = String(activeHost ?? '').trim().replace(/^https?:\/\//iu, '').replace(/[:/].*$/u, '')
        if (domain === '') return undefined
        const port = Number.parseInt(frpKind === 'http' ? httpPortDraft : tcpPortDraft, 10)
        if (!Number.isInteger(port) || port <= 0 || port > 65535) return undefined
        const base = `http://${domain}:${port}/`
        const token = snapshot?.token
        return token ? `${base}?token=${encodeURIComponent(token)}` : base
      })()

      /**
       * The form feeds both the advertised URL and the trust fence; the extra
       * field adds the other ways the same instance is reached.
       */
      const frpTab = [
        // Card 1 — how the tunnel presents this instance.
        h('div', { className: 'drt-card' },
          // The transport comes first because it decides which fields matter:
          // TCP claims its own port, HTTP shares frps' vhost port and separates
          // services by domain alone.
          h('div', { className: 'drt-field' },
            h('div', { className: 'drt-label' }, '代理类型'),
            h('div', { className: 'drt-tabs' },
              transportTabs.map(t => h('button', {
                key: t.id,
                type: 'button',
                className: 'drt-tab',
                'data-active': String(frpKind === t.id),
                onClick: () => setFrpKind(t.id),
              }, t.label)),
            ),
            h('div', { className: 'drt-hint' },
              transportHint[frpKind] || '',
            ),
          ),
          // Each transport shows its own pair. Both are always stored, so filling
          // in one leaves the other untouched — they are separate services, often
          // under different names.
          h(Field, {
            label: '域名',
            value: activeHost,
            onChange: value => (frpKind === 'http' ? setHttpHostDraft(value) : setTcpHostDraft(value)),
            placeholder: frpKind === 'http' ? 'yfdsh.example.com' : 'dsh.example.com',
            hint: frpKind === 'http'
              ? 'frps 靠这个域名区分服务，可以和 TCP 的不同'
              : '访问地址为 域名:远程端口，可以和 HTTP 的不同',
          }),
          frpKind === 'http'
            ? h(Field, {
                label: 'frps 的 vhost 端口',
                value: httpPortDraft,
                onChange: setHttpPortDraft,
                placeholder: '9521',
                hint: 'frps 配置里的 vhost_http_port，所有 HTTP 代理共用',
                rows: 1,
              })
            : h(Field, {
                label: '远程端口',
                value: tcpPortDraft,
                onChange: setTcpPortDraft,
                placeholder: '9568',
                hint: 'frps 上为本服务占用的端口',
                rows: 1,
              }),
          // The visitor URL belongs with the fields that produce it, so it is
          // copied from here rather than from a separate card that would repeat
          // it without context.
          h('div', { className: 'drt-field' },
            h('div', { className: 'drt-label' }, '访问地址'),
            frpAccessUrl
              ? h('div', { className: 'drt-value' },
                  h('code', { className: 'drt-code' }, frpAccessUrl),
                  h(CopyButton, { text: frpAccessUrl }),
                )
              : h('div', { className: 'drt-hint' }, '填写域名和端口后生成'),
          ),
          // The fields above are local until saved, and the stanza below is
          // generated from what the server holds — so a save action belongs on
          // this card, not only on the trust tab.
          h('div', { className: 'drt-actions' },
            h('button', {
              type: 'button',
              className: 'drt-btn',
              disabled: busy,
              onClick: submit,
            }, busy ? '保存中…' : '保存'),
            message
              ? h('span', { className: message.kind === 'ok' ? 'drt-ok' : 'drt-err' }, message.text)
              : null,
          ),
        ),

        // Card 2 — the stanza that gets traffic through the tunnel. The visitor
        // URL is not repeated here: it follows from the fields above and already
        // appears on the access-token tab, where it is actually needed.
        h('div', { className: 'drt-card' },
          h('div', { className: 'drt-label' }, 'frpc 配置'),
          snapshot
            ? h('pre', { className: 'drt-block' }, frpc[frpKind] || '（暂无）')
            : h('div', { className: 'drt-hint' }, '等待端口…'),
          frpc[frpKind]
            ? h('div', { className: 'drt-actions' }, h(CopyButton, { text: frpc[frpKind] }))
            : null,
        ),
      ]

      /**
       * The trust fence, plus the proxy configs that feed it.
       *
       * The fence is what decides whether DSH answers a host at all; a proxy is
       * what presents that host to it. Keeping them together is the point: a
       * proxy name that is not in the fence loads the page for nobody, so the
       * two lists belong side by side.
       */
      // The proxy examples follow the transport on screen, so the snippet and
      // the field above it name the same host.
      const fenceHost = String(activeHost ?? '').trim().replace(/^https?:\/\//u, '').replace(/[:/].*$/u, '')
        || 'dsh.example.com'

      /** The three snippets offered behind the disclosure, built once so the
       *  preview and the copy button can never disagree. */
      const caddyConfig = `${fenceHost} {\n    reverse_proxy 127.0.0.1:3080\n}`
      const nginxConfig = [
        'server {',
        '    listen 443 ssl;',
        `    server_name ${fenceHost};`,
        '',
        '    location / {',
        '        proxy_pass http://127.0.0.1:3080;',
        '        proxy_set_header Host $host;',
        '        proxy_http_version 1.1;',
        '        proxy_set_header Upgrade $http_upgrade;',
        '        proxy_set_header Connection "upgrade";',
        '    }',
        '}',
      ].join('\n')
      const dshArgs = [
        'dsh web --port 3080 --host 127.0.0.1 --no-open \\',
        `  --public-url https://${fenceHost}/ \\`,
        `  --trusted-host ${fenceHost}`,
      ].join('\n')

      const proxyTabs = [
        { id: 'caddy', label: 'Caddy' },
        { id: 'nginx', label: 'nginx' },
      ]

      const fenceTab = [
        h('div', { className: 'drt-card' },
          // Show what is already in force before asking for more. The address
          // from the frp tab is added automatically, so without this the list
          // would appear shorter than what the fence actually holds.
          h('div', { className: 'drt-label' }, '已生效'),
          snapshot
            ? (snapshot.trustedHosts || []).length > 0
              ? h('div', { className: 'drt-value', style: { flexWrap: 'wrap', gap: '6px' } },
                  (snapshot.trustedHosts || []).map(host => h('code', {
                    key: host,
                    className: 'drt-code',
                    style: { flex: 'none' },
                  }, host)),
                )
              : h('div', { className: 'drt-hint' }, '暂无，保存一次后这里会列出实际生效的地址')
            : h('div', { className: 'drt-hint' }, '读取中…'),

          h('div', { className: 'drt-label', style: { marginTop: '6px' } }, '其他信任主机'),
          h(Field, {
            value: extraHosts,
            onChange: setExtraHosts,
            placeholder: '192.168.1.10:3080\nnas.local',
            rows: 3,
            hint: '每行一个，用于局域网、内网域名等；FRP 接入里填的地址会自动加入上面那组',
          }),
          h('div', { className: 'drt-actions' },
            h('button', {
              type: 'button',
              className: 'drt-btn',
              disabled: busy,
              onClick: submit,
            }, busy ? '保存中…' : '保存'),
            message
              ? h('span', { className: message.kind === 'ok' ? 'drt-ok' : 'drt-err' }, message.text)
              : null,
          ),
        ),

        h('div', { className: 'drt-card' },
          h('div', { className: 'drt-label' }, '为什么需要它'),
          h('div', { className: 'drt-hint' },
            'DSH 按请求的 Host 头判断是否响应。代理转发时用的域名如果不在信任列表里，'
            + '页面能打开但所有接口返回 403。空着一行都不填也可以，前提是一直用同一个域名访问。',
          ),
        ),

        // The proxy configs are reference material, not something every visitor
        // needs: collapsed by default so the fence above stays the focus, and a
        // single card with tabs rather than two blocks that must scroll past each
        // other.
        h('div', { className: 'drt-card' },
          h('button', {
            type: 'button',
            className: 'drt-disclosure',
            'aria-expanded': String(proxyOpen),
            onClick: () => setProxyOpen(previous => !previous),
          },
            h('span', { className: 'drt-disclosure-caret', 'data-open': String(proxyOpen) }, '▸'),
            h('span', null, '反向代理配置'),
          ),
          proxyOpen
            ? h('div', { className: 'drt-snippets' },
                h('div', { className: 'drt-tabs' },
                  proxyTabs.map(t => h('button', {
                    key: t.id,
                    type: 'button',
                    className: 'drt-tab',
                    'data-active': String(proxyTab === t.id),
                    onClick: () => setProxyTab(t.id),
                  }, t.label)),
                ),
                proxyTab === 'caddy'
                  ? h('div', { className: 'drt-snippet' },
                      h('pre', { className: 'drt-block' }, caddyConfig),
                      h('div', { className: 'drt-actions' }, h(CopyButton, { text: caddyConfig })),
                      h('div', { className: 'drt-hint' },
                        'Caddy 自动申请证书并处理 HTTPS。代理会原样转发 Host，所以上面这个域名要进信任列表。',
                      ),
                    )
                  : h('div', { className: 'drt-snippet' },
                      h('pre', { className: 'drt-block' }, nginxConfig),
                      h('div', { className: 'drt-actions' }, h(CopyButton, { text: nginxConfig })),
                      h('div', { className: 'drt-hint' },
                        'Upgrade 与 Connection 两行必需：会话走 WebSocket，缺了会在首次加载后断开。',
                      ),
                    ),
                h('div', { className: 'drt-snippet' },
                  h('div', { className: 'drt-label' }, 'DSH 启动参数'),
                  h('pre', { className: 'drt-block' }, dshArgs),
                  h('div', { className: 'drt-actions' }, h(CopyButton, { text: dshArgs })),
                  h('div', { className: 'drt-hint' },
                    '不需要 frp 时这样启动即可；代理和 DSH 之间走 loopback，不必绑 0.0.0.0。',
                  ),
                ),
              )
            : h('div', { className: 'drt-hint' }, '点击展开 Caddy / nginx 示例'),
        ),
      ]

      /** Which tab body to render; kept explicit so a new mode is not forgotten. */
      const tabBody = mode === 'token' ? tokenTab : mode === 'trusted' ? fenceTab : frpTab

      return h('div', { className: 'drt-page' },
        h('style', null, styles),
        h('div', { className: 'drt-modes' },
          modes.map(m => h('button', {
            key: m.id,
            type: 'button',
            className: 'drt-mode',
            'data-active': String(mode === m.id),
            onClick: () => setMode(m.id),
          }, m.label)),
        ),
        tabBody,
      )
    }
return {
      inject: ['slots'],
      apply(ctx) {
        ctx.slots.inject('settings.section', () => ctx.slots.register({
          name: 'settings.section',
          id: 'remote-access',
          order: 80,
          label: '远程访问',
        }, RemoteAccessSection))
      },
    }
  },
})
