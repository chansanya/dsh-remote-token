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
     * whenever this component mounts.
     */
    function useSnapshot() {
      const [snapshot, setSnapshot] = useState(() => readSnapshot())
      const [error, setError] = useState(undefined)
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
        void load()
        return () => { cancelled = true }
      }, [revision])

      return {
        snapshot,
        error,
        reload: () => setRevision(previous => previous + 1),
        patchSnapshot: patch => setSnapshot(previous => previous ? { ...previous, ...patch } : patch),
      }
    }

    /**
     * Copy text to the clipboard.
     *
     * `navigator.clipboard` only exists in a secure context, and a reverse-proxy
     * visitor is often on plain http, so fall back to a hidden textarea plus
     * `execCommand('copy')`, which still works there.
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
     * Compact icon action for masked-key and trusted-host rows.
     *
     * Drawn as inline SVG so it inherits the host theme's currentColor and needs
     * no icon font or image file.
     */
    function IconButton({ title, kind, disabled, onClick }) {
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
        disabled: Boolean(disabled),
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

    /** Textarea field. */
    function Field({ label, hint, value, onChange, placeholder, rows }) {
      return h('label', { className: 'drt-field' },
        label ? h('span', { className: 'drt-label' }, label) : null,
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

    /** Mask the middle of a secret, keeping enough to recognise it. */
    function maskSecret(value) {
      const text = String(value ?? '')
      if (text === '') return ''
      if (text.length <= 12) return text.slice(0, 2) + '••••'
      return text.slice(0, 6) + '••••••••••••' + text.slice(-4)
    }

    function RemoteAccessSection() {
      const { snapshot, reload, patchSnapshot } = useSnapshot()

      const [mode, setMode] = useState('token')
      const [newHostDraft, setNewHostDraft] = useState('')
      const [busy, setBusy] = useState(false)
      const [message, setMessage] = useState(undefined)

      const [keyDraft, setKeyDraft] = useState(() => snapshot?.lookupKey || '')
      const [keyBusy, setKeyBusy] = useState(false)
      const [keyMessage, setKeyMessage] = useState(undefined)
      const [keyEditing, setKeyEditing] = useState(false)
      const [keyOverride, setKeyOverride] = useState(null)
      const keyConfigured = keyOverride ?? (snapshot?.lookupKeyConfigured === true)

      const trustedHosts = Array.isArray(snapshot?.trustedHosts) ? snapshot.trustedHosts : []
      const startupTrustedHosts = Array.isArray(snapshot?.startupTrustedHosts) ? snapshot.startupTrustedHosts : []
      const startupOnlyHosts = (() => {
        const configuredKeys = new Set(trustedHosts.map(item => String(item ?? '').trim().toLowerCase()))
        return startupTrustedHosts.filter(item => !configuredKeys.has(String(item ?? '').trim().toLowerCase()))
      })()
      const totalTrustedCount = startupOnlyHosts.length + trustedHosts.length
      const listenHost = (() => {
        const raw = String(snapshot?.origin || snapshot?.localUrl || '').trim()
        if (!raw) return ''
        try {
          return new URL(raw).host
        } catch {
          return ''
        }
      })()

      const copySilent = (text) => {
        if (!text) return
        void copyText(text)
      }

      useEffect(() => {
        if (snapshot === undefined) return
        setKeyDraft(previous => previous === '' ? (snapshot.lookupKey || '') : previous)
      }, [snapshot])

      const addHost = async () => {
        const value = newHostDraft.trim()
        if (value === '') return
        setBusy(true)
        setMessage(undefined)
        try {
          const response = await fetch(SAVE_ROUTE, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ action: 'add', hosts: value }),
          })
          const body = await response.json().catch(() => undefined)
          if (!response.ok || body?.ok !== true) {
            throw new Error(body?.message ?? `添加失败（HTTP ${response.status}）`)
          }
          setNewHostDraft('')
          if (Array.isArray(body.trustedHosts)) patchSnapshot({ trustedHosts: body.trustedHosts })
          reload()
          setMessage({ kind: 'ok', text: '已添加并生效' })
        } catch (error) {
          setMessage({ kind: 'err', text: String(error?.message || error) })
        } finally {
          setBusy(false)
        }
      }

      const removeHost = async (host) => {
        setBusy(true)
        setMessage(undefined)
        try {
          const response = await fetch(SAVE_ROUTE, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ action: 'remove', host }),
          })
          const body = await response.json().catch(() => undefined)
          if (!response.ok || body?.ok !== true) {
            throw new Error(body?.message ?? `删除失败（HTTP ${response.status}）`)
          }
          if (Array.isArray(body.trustedHosts)) patchSnapshot({ trustedHosts: body.trustedHosts })
          reload()
          setMessage({ kind: 'ok', text: `已删除 ${host}` })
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
       * Build the unified list of every reachable URL for this instance:
       * configured trusted hosts, auto-detected NIC IPv4 addresses (LAN /
       * Tailscale / others), and the local loopback origin.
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

        const pageHost = typeof window !== 'undefined' ? window.location.host.toLowerCase() : ''
        const pageProto = typeof window !== 'undefined' ? window.location.protocol : 'http:'
        const pushTrustedAuthority = (authority, label) => {
          const bare = String(authority ?? '').trim().replace(/^https?:\/\//iu, '').replace(/\/.*$/u, '')
          if (bare === '') return
          const scheme = /^https:\/\//iu.test(authority) || (bare.toLowerCase() === pageHost && pageProto === 'https:') || /:443$/u.test(bare)
            ? 'https://'
            : 'http://'
          pushEntry(label, `${scheme}${bare}`, 'trusted')
        }
        for (const authority of startupTrustedHosts) {
          pushTrustedAuthority(authority, '启动参数')
        }
        for (const authority of trustedHosts) {
          pushTrustedAuthority(authority, '信任主机')
        }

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

        const localBase = String(snapshot?.origin || snapshot?.localUrl || '').replace(/\/?\?.*$/u, '').replace(/\/+$/u, '')
        if (localBase) pushEntry('本机', localBase, 'local')

        return entries
      })()

      /**
       * Generate a 192-bit key as base64url.
       *
       * `crypto.getRandomValues` is available in every context including plain
       * http (only `crypto.subtle` requires a secure origin).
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
        .drt-label { color: var(--dsw-alias-label-tertiary); font-size: 11px; }
        .drt-value { display: flex; align-items: flex-start; gap: 8px; }
        .drt-code { flex: 1; min-width: 0; word-break: break-all; color: var(--dsw-alias-label-primary); background: var(--dsw-alias-bg-layer-2); border-radius: 6px; padding: 5px 8px; font: 12px/18px var(--ds-font-family-code); }
        .drt-field { display: flex; flex-direction: column; gap: 3px; }
        .drt-input { width: 100%; box-sizing: border-box; resize: none; color: var(--dsw-alias-label-primary); background: var(--dsw-alias-bg-layer-2); border: 0.5px solid var(--dsw-alias-border-l2); border-radius: 6px; padding: 5px 8px; font: 12px/18px var(--ds-font-family-code); }
        .drt-input:focus { outline: none; border-color: var(--dsw-alias-border-l3); }
        .drt-add-row { display: flex; align-items: center; gap: 8px; }
        .drt-add-input { flex: 1; min-width: 0; box-sizing: border-box; color: var(--dsw-alias-label-primary); background: var(--dsw-alias-bg-layer-2); border: 0.5px solid var(--dsw-alias-border-l2); border-radius: 6px; padding: 6px 9px; font: 12px/18px var(--ds-font-family-code); }
        .drt-add-input:focus { outline: none; border-color: var(--dsw-alias-border-l3); }
        .drt-hint { color: var(--dsw-alias-label-tertiary); font-size: 11px; line-height: 16px; }
        .drt-actions { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
        .drt-btn { flex: none; cursor: pointer; border: 0.5px solid var(--dsw-alias-border-l2); border-radius: 6px; background: transparent; color: var(--dsw-alias-label-primary); font-size: 12px; padding: 5px 12px; }
        .drt-btn:hover { background: var(--dsw-alias-bg-layer-2); }
        .drt-btn:disabled { opacity: 0.45; cursor: default; }
        .drt-ok { color: var(--dsw-alias-state-success-primary); font-size: 12px; }
        .drt-err { color: var(--dsw-alias-state-error-primary); font-size: 12px; }
        .drt-title { color: var(--dsw-alias-label-primary); font-size: 13px; font-weight: 600; line-height: 18px; }
        .drt-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
        .drt-badge { flex: none; border: 0.5px solid var(--dsw-alias-border-l2); border-radius: 999px; padding: 1px 8px; color: var(--dsw-alias-label-tertiary); font-size: 11px; line-height: 16px; }
        .drt-badge[data-on='true'] { color: var(--dsw-alias-state-success-primary); border-color: currentColor; }
        .drt-link-list { display: flex; flex-direction: column; gap: 8px; }
        .drt-link-item { display: flex; flex-direction: column; gap: 4px; }
        .drt-link-meta { display: flex; align-items: center; gap: 6px; }
        .drt-link-tag { display: inline-flex; align-items: center; border: 0.5px solid var(--dsw-alias-border-l2); border-radius: 5px; padding: 1px 6px; color: var(--dsw-alias-label-secondary); background: var(--dsw-alias-bg-layer-2); font-size: 11px; line-height: 15px; }
        .drt-link-tag[data-kind='trusted'], .drt-link-tag[data-kind='vpn'] { color: var(--dsw-alias-brand-primary); border-color: currentColor; background: transparent; }
        .drt-host-list { display: flex; flex-direction: column; gap: 6px; }
        .drt-host-row { display: flex; align-items: center; gap: 8px; background: var(--dsw-alias-bg-layer-2); border-radius: 6px; padding: 6px 8px 6px 10px; }
        .drt-host-text { flex: 1; min-width: 0; word-break: break-all; color: var(--dsw-alias-label-primary); font: 12px/18px var(--ds-font-family-code); }
        .drt-host-source { flex: none; border: 0.5px solid var(--dsw-alias-border-l2); border-radius: 5px; padding: 1px 6px; color: var(--dsw-alias-label-tertiary); font-size: 11px; line-height: 15px; }
        .drt-keyrow { display: flex; align-items: center; gap: 4px; background: var(--dsw-alias-bg-layer-2); border-radius: 8px; padding: 10px 12px; }
        .drt-secret-value { flex: 1; min-width: 0; overflow-x: auto; white-space: nowrap; color: var(--dsw-alias-label-secondary); font: 13px/20px var(--ds-font-family-code); letter-spacing: 0.06em; }
        .drt-icon-btn { flex: none; display: grid; place-items: center; width: 26px; height: 26px; padding: 0; cursor: pointer; border: 0.5px solid transparent; border-radius: 5px; background: transparent; color: var(--dsw-alias-label-tertiary); }
        .drt-icon-btn:hover:not(:disabled) { color: var(--dsw-alias-label-primary); background: var(--dsw-alias-bg-layer-1); border-color: var(--dsw-alias-border-l1); }
        .drt-icon-btn:disabled { opacity: 0.4; cursor: default; }
        .drt-icon-btn:focus-visible { outline: 1px solid var(--dsw-alias-state-business-primary); outline-offset: 1px; }
      `

      const modes = [
        { id: 'token', label: '访问令牌' },
        { id: 'trusted', label: '信任主机' },
      ]

      const tokenTab = [
        h('div', { className: 'drt-card' },
          h('div', { className: 'drt-head' },
            h('div', { className: 'drt-title' }, '远程取令牌密钥'),
            h('span', { className: 'drt-badge', 'data-on': String(keyConfigured) },
              keyConfigured ? '已设置' : '未设置'),
          ),
          keyConfigured && !keyEditing
            ? h('div', { className: 'drt-keyrow' },
                h('code', { className: 'drt-secret-value' }, maskSecret(keyDraft)),
                h(IconButton, { title: '复制', kind: 'copy', onClick: () => copySilent(keyDraft) }),
                h(IconButton, { title: '更换', kind: 'edit', onClick: () => setKeyEditing(true) }),
                h(IconButton, { title: '删除', kind: 'delete', disabled: keyBusy, onClick: deleteKey }),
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
            : h('div', { className: 'drt-hint' }, '暂无可用地址，请先在「信任主机」中配置。'),
          h('div', { className: 'drt-hint' },
            keyConfigured
              ? '以上地址均已拼接取令牌参数，可直接用于外部面板收录或打开（链接含密钥，请勿分享给他人）'
              : '设置密钥后，以上地址会自动拼接取令牌参数（?key=...）',
          ),
        ),
      ]

      const fenceTab = [
        h('div', { className: 'drt-card' },
          h('div', { className: 'drt-head' },
            h('div', { className: 'drt-title' }, '信任主机'),
            h('span', { className: 'drt-badge', 'data-on': String(totalTrustedCount > 0) },
              `${totalTrustedCount} 项`),
          ),

          h('div', { className: 'drt-add-row' },
            h('input', {
              type: 'text',
              className: 'drt-add-input',
              value: newHostDraft,
              disabled: busy,
              spellCheck: false,
              placeholder: '输入域名或 IP，例如 dsh.example.com:9568 或 192.168.1.10:3080',
              onChange: event => setNewHostDraft(event.target.value),
              onKeyDown: event => {
                if (event.key === 'Enter') {
                  event.preventDefault()
                  void addHost()
                }
              },
            }),
            h('button', {
              type: 'button',
              className: 'drt-btn',
              disabled: busy || newHostDraft.trim() === '',
              onClick: addHost,
            }, busy ? '处理中…' : '添加'),
          ),

          h('div', { className: 'drt-hint' },
            '填 主机名 或 主机:端口（不带端口匹配任意端口）；一次输入多个时可用逗号或空格分隔。',
          ),

          message
            ? h('div', { className: message.kind === 'ok' ? 'drt-ok' : 'drt-err' }, message.text)
            : null,

          snapshot === undefined
            ? h('div', { className: 'drt-hint' }, '读取中…')
            : totalTrustedCount > 0
              ? h('div', { className: 'drt-host-list' },
                  startupOnlyHosts.map(host => h('div', { key: `cli:${host}`, className: 'drt-host-row' },
                    h('code', { className: 'drt-host-text' }, host),
                    h('span', {
                      className: 'drt-host-source',
                      title: '来自启动参数 --trusted-host（只读），如需修改请调整启动命令或服务配置',
                    }, '启动参数'),
                  )),
                  trustedHosts.map(host => h('div', { key: host, className: 'drt-host-row' },
                    h('code', { className: 'drt-host-text' }, host),
                    h(IconButton, {
                      title: `删除 ${host}`,
                      kind: 'delete',
                      disabled: busy,
                      onClick: () => removeHost(host),
                    }),
                  )),
                )
              : h('div', { className: 'drt-hint' },
                  listenHost
                    ? `暂无自定义信任主机（回环地址与当前监听 ${listenHost} 默认放行）。`
                    : '暂无自定义信任主机（回环地址与本机监听 IP 默认放行）。'),

          listenHost && totalTrustedCount > 0
            ? h('div', { className: 'drt-hint' },
                `此外，回环地址与当前监听 ${listenHost} 默认放行；标有「启动参数」的项来自 --trusted-host，为只读展示。`)
            : null,
        ),

        h('div', { className: 'drt-card' },
          h('div', { className: 'drt-label' }, '为什么需要它'),
          h('div', { className: 'drt-hint' },
            'DSH 默认只信任本机回环地址（localhost、127.0.0.1、[::1]）以及启动时明确绑定的监听 IP。'
            + '通过 FRP、反向代理或局域网/Tailscale 访问时，需要把对应的访问域名或 主机:端口 加入上方列表，'
            + '否则页面虽能打开但所有接口都会返回 403。',
          ),
        ),
      ]

      const tabBody = mode === 'trusted' ? fenceTab : tokenTab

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
