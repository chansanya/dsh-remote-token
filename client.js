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
      const tcp = snapshot.tcpEnabled === true ? authority(snapshot.tcpHost, snapshot.tcpPort) : undefined
      const http = snapshot.httpEnabled === true ? authority(snapshot.httpHost, snapshot.httpPort) : undefined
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
      // Which frp transport is marked primary in config for legacy callers.
      const [frpKind, setFrpKind] = useState('tcp')
      // Each transport owns its domain, port, and explicit enabled switch
      // (off by default — the user turns each one on manually).
      const [tcpEnabled, setTcpEnabled] = useState(false)
      const [httpEnabled, setHttpEnabled] = useState(false)
      const [frpSeeded, setFrpSeeded] = useState(false)
      const [tcpHostDraft, setTcpHostDraft] = useState('')
      const [tcpPortDraft, setTcpPortDraft] = useState('')
      const [httpHostDraft, setHttpHostDraft] = useState('')
      const [httpPortDraft, setHttpPortDraft] = useState('')

      const [keyDraft, setKeyDraft] = useState(() => snapshot?.lookupKey || '')
      const [keyBusy, setKeyBusy] = useState(false)
      const [keyMessage, setKeyMessage] = useState(undefined)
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
        if (!frpSeeded) {
          setTcpEnabled(snapshot.tcpEnabled === true)
          setHttpEnabled(snapshot.httpEnabled === true)
          setFrpSeeded(true)
        }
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
          const nextTcpHost = clean(tcpHostDraft)
          const nextTcpPort = portOrUndefined(tcpPortDraft)
          const nextHttpHost = clean(httpHostDraft)
          const nextHttpPort = portOrUndefined(httpPortDraft)
          const tcpReady = nextTcpHost !== '' && nextTcpPort !== undefined
          const httpReady = nextHttpHost !== ''
          const nextKind = tcpEnabled && !httpEnabled ? 'tcp' : httpEnabled && !tcpEnabled ? 'http' : (tcpReady && !httpReady ? 'tcp' : httpReady && !tcpReady ? 'http' : frpKind)
          const payload = {
            frpKind: nextKind,
            tcpEnabled,
            httpEnabled,
            tcpHost: nextTcpHost,
            tcpPort: nextTcpPort,
            httpHost: nextHttpHost,
            httpPort: nextHttpPort,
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
          setTcpEnabled(body.tcpEnabled === true)
          setHttpEnabled(body.httpEnabled === true)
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

      const cleanHost = value => String(value ?? '').trim().replace(/^https?:\/\//iu, '').replace(/[:/].*$/u, '')
      const parsePort = value => {
        const port = Number.parseInt(value, 10)
        return Number.isInteger(port) && port > 0 && port <= 65535 ? port : undefined
      }

      const tcpHostClean = cleanHost(tcpHostDraft)
      const tcpPortNum = parsePort(tcpPortDraft)
      const httpHostClean = cleanHost(httpHostDraft)
      const httpPortNum = parsePort(httpPortDraft)
      const tcpConfigured = tcpHostClean !== '' && tcpPortNum !== undefined
      const httpConfigured = httpHostClean !== ''
      const localPort = snapshot?.localPort

      // Live frpc stanza preview derived straight from the current form values
      // so editing host/port updates immediately instead of waiting for save.
      const tcpFrpcPreview = !Number.isInteger(localPort)
        ? '# 尚未取到本地监听端口，无法生成配置'
        : tcpHostClean === ''
          ? '# 请先填写域名，例如 dsh.example.com'
          : tcpPortNum === undefined
            ? '# TCP 模式需要远程端口，例如 9568'
            : [
                '[[proxies]]',
                'name = "dsh-web"',
                'type = "tcp"',
                'localIP = "127.0.0.1"',
                `localPort = ${localPort}`,
                `remotePort = ${tcpPortNum}`,
              ].join('\n')

      const httpFrpcPreview = !Number.isInteger(localPort)
        ? '# 尚未取到本地监听端口，无法生成配置'
        : httpHostClean === ''
          ? '# 请先填写域名，例如 dsh.example.com'
          : [
              '[[proxies]]',
              'name = "dsh-web-http"',
              'type = "http"',
              'localIP = "127.0.0.1"',
              `localPort = ${localPort}`,
              `customDomains = ["${httpHostClean}"]`,
            ].join('\n')

      /**
       * Build the unified list of every reachable URL for this instance:
       * configured FRP addresses, auto-detected NIC IPv4 addresses (LAN / Tailscale / others),
       * extra trusted authorities, and the local loopback origin.
       */
      const accessEntries = (() => {
        const entries = []
        const seen = new Set()
        const pushEntry = (label, baseUrl, tagKind) => {
          const base = String(baseUrl ?? '').trim().replace(/\/?\?.*$/u, '').replace(/\/+$/u, '')
          if (base === '' || seen.has(base.toLowerCase())) return
          seen.add(base.toLowerCase())
          const url = keyConfigured && keyDraft.trim() !== ''
            ? `${base}/dsh-remote-token/token?key=${encodeURIComponent(keyDraft.trim())}`
            : base
          entries.push({ label, base, url, tagKind })
        }

        const tcpBase = tcpEnabled && tcpConfigured
          ? `http://${tcpHostClean}:${tcpPortNum}`
          : ''
        const httpBase = httpEnabled && httpConfigured
          ? (httpPortNum !== undefined ? `http://${httpHostClean}:${httpPortNum}` : `http://${httpHostClean}`)
          : ''
        if (tcpBase) pushEntry('FRP · TCP', tcpBase, 'frp')
        if (httpBase) pushEntry('FRP · HTTP', httpBase, 'frp')

        const netAddrs = Array.isArray(snapshot?.networkAddresses) ? snapshot.networkAddresses : []
        for (const item of netAddrs) {
          if (!item?.url) continue
          const label = item.kind === 'tailscale'
            ? `Tailscale (${item.iface})`
            : item.kind === 'lan'
              ? `局域网 (${item.iface})`
              : item.iface || '网卡'
          pushEntry(label, item.url, item.kind === 'tailscale' ? 'vpn' : 'nic')
        }

        const derived = derivedAuthorities(snapshot)
        const extraFromConfig = String(extraHosts ?? '')
          .split(/[\s,;]+/u)
          .map(s => s.trim())
          .filter(Boolean)
        const trustedList = (snapshot?.trustedHosts || [])
          .filter(host => !derived.includes(host))
        const mergedExtras = [...new Set([...trustedList, ...extraFromConfig])]
        const pageHost = typeof window !== 'undefined' ? window.location.host.toLowerCase() : ''
        const pageProto = typeof window !== 'undefined' ? window.location.protocol : 'http:'
        for (const authority of mergedExtras) {
          const bare = authority.replace(/^https?:\/\//iu, '').replace(/\/.*$/u, '')
          if (bare === '') continue
          const scheme = /^https:\/\//iu.test(authority) || (bare.toLowerCase() === pageHost && pageProto === 'https:') || /:443$/u.test(bare)
            ? 'https://'
            : 'http://'
          pushEntry('其他地址', `${scheme}${bare}`, 'extra')
        }

        const localBase = String(snapshot?.origin || snapshot?.localUrl || '').replace(/\/?\?.*$/u, '').replace(/\/+$/u, '')
        if (localBase) pushEntry('本机', localBase, 'local')

        return entries
      })()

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
        .drt-switch { flex: none; display: inline-flex; align-items: center; gap: 6px; cursor: pointer; border: 0.5px solid var(--dsw-alias-border-l2); border-radius: 999px; padding: 2px 9px 2px 4px; background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-tertiary); font-size: 11px; line-height: 16px; transition: all 140ms ease; }
        .drt-switch:hover { border-color: var(--dsw-alias-border-l3); color: var(--dsw-alias-label-primary); }
        .drt-switch[data-on='true'] { color: var(--dsw-alias-state-success-primary); border-color: currentColor; background: transparent; }
        .drt-switch-dot { width: 12px; height: 12px; border-radius: 999px; background: var(--dsw-alias-label-tertiary); opacity: 0.6; transition: all 140ms ease; }
        .drt-switch[data-on='true'] .drt-switch-dot { background: var(--dsw-alias-state-success-primary); opacity: 1; }
        .drt-link-list { display: flex; flex-direction: column; gap: 8px; }
        .drt-link-item { display: flex; flex-direction: column; gap: 4px; }
        .drt-link-meta { display: flex; align-items: center; gap: 6px; }
        .drt-link-tag { display: inline-flex; align-items: center; border: 0.5px solid var(--dsw-alias-border-l2); border-radius: 5px; padding: 1px 6px; color: var(--dsw-alias-label-secondary); background: var(--dsw-alias-bg-layer-2); font-size: 11px; line-height: 15px; }
        .drt-link-tag[data-kind='frp'], .drt-link-tag[data-kind='vpn'] { color: var(--dsw-alias-brand-primary); border-color: currentColor; background: transparent; }
        .drt-save-bar { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; padding: 2px 2px 0; }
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

        // Card 2 — unified list of every reachable access link (FRP + NICs + extra hosts + local).
        h('div', { className: 'drt-card' },
          h('div', { className: 'drt-head' },
            h('div', { className: 'drt-title' }, '访问链接'),
            h('span', { className: 'drt-badge' }, `${accessEntries.length} 个地址`),
          ),
          accessEntries.length > 0
            ? h('div', { className: 'drt-link-list' },
                accessEntries.map(entry => h('div', { key: entry.base, className: 'drt-link-item' },
                  h('div', { className: 'drt-link-meta' },
                    h('span', { className: 'drt-link-tag', 'data-kind': entry.tagKind }, entry.label),
                  ),
                  h('div', { className: 'drt-value' },
                    h('code', { className: 'drt-code' }, entry.url),
                    h(CopyButton, { text: entry.url }),
                  ),
                )),
              )
            : h('div', { className: 'drt-hint' }, '暂无可用地址，请先在「FRP 接入」或「信任主机」中配置。'),
          h('div', { className: 'drt-hint' },
            keyConfigured
              ? '以上地址均已拼接取令牌参数，可直接用于外部面板收录或打开（链接含密钥，请勿分享给他人）'
              : '设置密钥后，以上地址会自动拼接取令牌参数（?key=...）',
          ),
        ),
      ]

      const token = snapshot?.token
      const tcpAccessUrl = tcpConfigured
        ? `${`http://${tcpHostClean}:${tcpPortNum}/`}${token ? `?token=${encodeURIComponent(token)}` : ''}`
        : undefined
      const httpAccessUrl = httpHostClean !== '' && httpPortNum !== undefined
        ? `${`http://${httpHostClean}:${httpPortNum}/`}${token ? `?token=${encodeURIComponent(token)}` : ''}`
        : undefined

      const frpTab = [
        // Card 1 — TCP proxy (explicitly toggled by user, default off).
        h('div', { className: 'drt-card' },
          h('div', { className: 'drt-head' },
            h('div', { className: 'drt-title' }, 'TCP 代理'),
            h('button', {
              type: 'button',
              role: 'switch',
              'aria-checked': String(tcpEnabled),
              className: 'drt-switch',
              'data-on': String(tcpEnabled),
              onClick: () => setTcpEnabled(prev => !prev),
            },
              h('span', { className: 'drt-switch-dot' }),
              h('span', null, tcpEnabled ? '已启用' : '未启用'),
            ),
          ),
          h('div', { className: 'drt-hint' }, 'frps 给本服务单独占用一个端口，访问地址带那个端口。默认关闭，点击右上角启用后点「保存」生效。'),
          h(Field, {
            label: '域名',
            value: tcpHostDraft,
            onChange: setTcpHostDraft,
            placeholder: 'dsh.example.com',
            hint: '访问地址为 域名:远程端口，可与 HTTP 的不同',
          }),
          h(Field, {
            label: '远程端口',
            value: tcpPortDraft,
            onChange: setTcpPortDraft,
            placeholder: '9568',
            hint: 'frps 上为本服务占用的端口',
            rows: 1,
          }),
          h('div', { className: 'drt-field' },
            h('div', { className: 'drt-label' }, '访问地址'),
            tcpAccessUrl
              ? h('div', { className: 'drt-value' },
                  h('code', { className: 'drt-code' }, tcpAccessUrl),
                  h(CopyButton, { text: tcpAccessUrl }),
                )
              : h('div', { className: 'drt-hint' }, '填写域名和远程端口后生成'),
          ),
          h('div', { className: 'drt-field' },
            h('div', { className: 'drt-label' }, 'frpc 配置'),
            snapshot
              ? h('pre', { className: 'drt-block' }, tcpFrpcPreview)
              : h('div', { className: 'drt-hint' }, '等待端口…'),
            tcpConfigured
              ? h('div', { className: 'drt-actions' }, h(CopyButton, { text: tcpFrpcPreview }))
              : null,
          ),
        ),

        // Card 2 — HTTP proxy (explicitly toggled by user, default off).
        h('div', { className: 'drt-card' },
          h('div', { className: 'drt-head' },
            h('div', { className: 'drt-title' }, 'HTTP 代理'),
            h('button', {
              type: 'button',
              role: 'switch',
              'aria-checked': String(httpEnabled),
              className: 'drt-switch',
              'data-on': String(httpEnabled),
              onClick: () => setHttpEnabled(prev => !prev),
            },
              h('span', { className: 'drt-switch-dot' }),
              h('span', null, httpEnabled ? '已启用' : '未启用'),
            ),
          ),
          h('div', { className: 'drt-hint' }, '所有 HTTP 代理共用 frps 的一个端口，靠域名区分服务。默认关闭，点击右上角启用后点「保存」生效。'),
          h(Field, {
            label: '域名',
            value: httpHostDraft,
            onChange: setHttpHostDraft,
            placeholder: 'yfdsh.example.com',
            hint: 'frps 靠这个域名区分服务，可与 TCP 的不同',
          }),
          h(Field, {
            label: 'frps 的 vhost 端口',
            value: httpPortDraft,
            onChange: setHttpPortDraft,
            placeholder: '9521',
            hint: 'frps 配置里的 vhost_http_port，所有 HTTP 代理共用',
            rows: 1,
          }),
          h('div', { className: 'drt-field' },
            h('div', { className: 'drt-label' }, '访问地址'),
            httpAccessUrl
              ? h('div', { className: 'drt-value' },
                  h('code', { className: 'drt-code' }, httpAccessUrl),
                  h(CopyButton, { text: httpAccessUrl }),
                )
              : h('div', { className: 'drt-hint' }, '填写域名和 vhost 端口后生成'),
          ),
          h('div', { className: 'drt-field' },
            h('div', { className: 'drt-label' }, 'frpc 配置'),
            snapshot
              ? h('pre', { className: 'drt-block' }, httpFrpcPreview)
              : h('div', { className: 'drt-hint' }, '等待端口…'),
            httpConfigured
              ? h('div', { className: 'drt-actions' }, h(CopyButton, { text: httpFrpcPreview }))
              : null,
          ),
        ),

        h('div', { className: 'drt-save-bar' },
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
          label: '远程令牌',
        }, RemoteAccessSection))
      },
    }
  },
})
