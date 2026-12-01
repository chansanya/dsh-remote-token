window.__ModuleLoader__.load({
  id: 'dsh-remote-token',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useEffect, useState } = React

    const SNAPSHOT_KEY = '__DSH_REMOTE_ACCESS_LINK__'
    const SAVE_ROUTE = '/dsh-remote-token/save'
    const DATA_ROUTE = '/dsh-remote-token/data'
    const REVEAL_ROUTE = '/dsh-remote-token/reveal'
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
      }, [])

      return { snapshot, error, reload: () => setSnapshot(readSnapshot()) }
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
          if (!text) return
          navigator.clipboard?.writeText(text).then(
            () => setCopied(true),
            () => setCopied(false),
          )
        },
      }, copied ? '已复制' : '复制')
    }

    function Row({ label, value, copyable }) {
      return h('div', { className: 'drt-row' },
        h('div', { className: 'drt-label' }, label),
        h('div', { className: 'drt-value' },
          h('code', { className: 'drt-code' }, value || '—'),
          copyable && value ? h(CopyButton, { text: value }) : null,
        ),
      )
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

    function RemoteAccessSection() {
      const { snapshot, error: readError } = useSnapshot()
      const token = snapshot?.token
      const localUrl = snapshot?.localUrl
      const remoteUrl = snapshot?.remoteUrl
      const frpc = snapshot?.frpc || {}

      const [address, setAddress] = useState('')
      const [trusted, setTrusted] = useState('')
      const [busy, setBusy] = useState(false)
      const [message, setMessage] = useState(undefined)
      const [tab, setTab] = useState('tcp')
      const [keyDraft, setKeyDraft] = useState('')
      const [keyBusy, setKeyBusy] = useState(false)
      const [keyMessage, setKeyMessage] = useState(undefined)
      // null means "no save yet this session"; otherwise it overrides the read
      // value so the UI flips immediately after a save or delete.
      const [keyOverride, setKeyOverride] = useState(null)
      const keyConfigured = keyOverride ?? (snapshot?.lookupKeyConfigured === true)

      // The read is a request, so the values land after the first paint. Seed the
      // fields once, and only while they are still empty, so a value the user has
      // already typed is never overwritten.
      useEffect(() => {
        if (snapshot === undefined) return
        setAddress(previous => previous === '' ? (snapshot.publicAddress || '') : previous)
        setTrusted(previous => previous === '' ? (snapshot.trustedHosts || []).join('\n') : previous)
      }, [snapshot])

      const submit = async () => {
        setBusy(true)
        setMessage(undefined)
        try {
          const response = await fetch(SAVE_ROUTE, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ publicAddress: address.trim(), trustedHosts: trusted }),
          })
          const body = await response.json()
          if (!body.ok) throw new Error(body.message || '保存失败')
          setAddress(body.publicAddress || '')
          setTrusted((body.trustedHosts || []).join('\n'))
          setMessage({ kind: 'ok', text: '已保存' })
        } catch (error) {
          setMessage({ kind: 'err', text: String(error?.message || error) })
        } finally {
          setBusy(false)
        }
      }

      const tabs = [
        { id: 'tcp', label: 'TCP', hint: '访问地址带端口，TLS 自行处理' },
        { id: 'http', label: 'HTTP', hint: '按域名路由，frps 到本机为明文' },
        { id: 'https', label: 'HTTPS', hint: 'TLS 在 frps 终结' },
      ]

      /**
       * Reveal the profile patch in the OS file manager.
       *
       * The shipped Settings page can open the file, but that needs a program
       * registered for `.yml`; opening the folder with the file selected works
       * without any association.
       */
      const revealConfig = async () => {
        setMessage(undefined)
        try {
          const response = await fetch(REVEAL_ROUTE, { method: 'POST' })
          const body = await response.json().catch(() => undefined)
          if (!response.ok || body?.ok !== true) {
            throw new Error(body?.message ?? `打开失败（HTTP ${response.status}）`)
          }
          setMessage({ kind: 'ok', text: '已在资源管理器中打开' })
        } catch (error) {
          setMessage({ kind: 'err', text: String(error?.message || error) })
        }
      }

      /**
       * Save the lookup key.
       *
       * The key is stored in credentials, not in the profile patch file, so this
       * sends it once and never reads it back; the page only learns whether one
       * is configured.
       */
      const saveKey = async () => {
        // Deleting is a separate button: an empty draft here means "nothing to
        // save", never "clear the key".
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
          // Keep the draft visible: the server never returns the key, so this is
          // the only chance to copy it.
          setKeyMessage({
            kind: 'ok',
            text: '密钥已保存，请现在复制留底；离开后不再显示',
          })
        } catch (error) {
          setKeyMessage({ kind: 'err', text: String(error?.message || error) })
        } finally {
          setKeyBusy(false)
        }
      }

      return h('div', { className: 'drt-page' },
        h('style', null, `
          .drt-page { display: flex; flex-direction: column; gap: 12px; padding: 16px 20px; max-width: 720px; }
          .drt-card { border: 0.5px solid var(--dsw-alias-border-l1); border-radius: 8px; background: var(--dsw-alias-bg-layer-1); padding: 12px 14px; display: flex; flex-direction: column; gap: 8px; }
          .drt-row { display: flex; flex-direction: column; gap: 3px; }
          .drt-label { color: var(--dsw-alias-label-tertiary); font-size: 11px; }
          .drt-value { display: flex; align-items: flex-start; gap: 8px; }
          .drt-code { flex: 1; min-width: 0; word-break: break-all; color: var(--dsw-alias-label-primary); background: var(--dsw-alias-bg-layer-2); border-radius: 6px; padding: 5px 8px; font: 12px/18px var(--ds-font-family-code); }
          .drt-block { margin: 0; white-space: pre; overflow-x: auto; color: var(--dsw-alias-label-primary); background: var(--dsw-alias-bg-layer-2); border-radius: 6px; padding: 8px 10px; font: 12px/18px var(--ds-font-family-code); }
          .drt-field { display: flex; flex-direction: column; gap: 3px; }
          .drt-input { width: 100%; box-sizing: border-box; resize: vertical; color: var(--dsw-alias-label-primary); background: var(--dsw-alias-bg-layer-2); border: 0.5px solid var(--dsw-alias-border-l2); border-radius: 6px; padding: 5px 8px; font: 12px/18px var(--ds-font-family-code); }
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
          .drt-title { color: var(--dsw-alias-label-secondary); font-size: 11px; font-weight: 600; text-transform: uppercase; letter-spacing: 0.04em; }
          .drt-value { align-items: center; }
          .drt-code { overflow-x: auto; white-space: nowrap; }
        `),

        snapshot
          ? h('div', { className: 'drt-card' },
              h(Row, { label: '本机', value: localUrl, copyable: true }),
              remoteUrl
                ? h(Row, { label: '公网', value: remoteUrl, copyable: true })
                : h('div', { className: 'drt-warn' }, '未设置公网地址'),
              h(Row, { label: '令牌', value: token, copyable: true }),
            )
          : h('div', { className: 'drt-empty' },
              readError ? `读取失败：${readError}` : '读取中…',
            ),

        h('div', { className: 'drt-card' },
          h(Field, {
            label: '公网地址',
            value: address,
            onChange: setAddress,
            placeholder: 'dsh.example.com:7000',
          }),
          h(Field, {
            label: '信任主机 trustedHosts',
            value: trusted,
            onChange: setTrusted,
            placeholder: 'dsh.example.com:7000',
            rows: 2,
            hint: '每行一个，须包含公网地址，否则接口 403',
          }),
          h('div', { className: 'drt-actions' },
            h('button', {
              type: 'button',
              className: 'drt-btn',
              disabled: busy,
              onClick: submit,
            }, busy ? '保存中…' : '保存'),
            h('button', {
              type: 'button',
              className: 'drt-btn',
              onClick: revealConfig,
            }, '打开配置目录'),
            message
              ? h('span', { className: message.kind === 'ok' ? 'drt-ok' : 'drt-err' }, message.text)
              : null,
          ),
        ),

        h('div', { className: 'drt-card' },
          h('div', { className: 'drt-row' },
            h('div', { className: 'drt-title' }, '远程取令牌'),
            h('div', { className: 'drt-hint' },
              keyConfigured
                ? '已设置密钥。机器重启后可远程获取新令牌。'
                : '设置一个自己的密钥，之后可通过接口远程读取当前登录地址。',
            ),
          ),
          h(Field, {
            label: keyConfigured ? '更换密钥（留空则不修改）' : '设置密钥',
            value: keyDraft,
            onChange: setKeyDraft,
            placeholder: keyConfigured ? '粘贴新密钥可更换，或点下方「随机生成」' : '点「随机生成」或手动输入',
            rows: 1,
            hint: '保存后写入 credentials，页面不再回显；请当场复制留底',
          }),
          h('div', { className: 'drt-actions' },
            h('button', {
              type: 'button',
              className: 'drt-btn',
              onClick: () => {
                // crypto.getRandomValues is available in the page context and
                // needs no plugin round-trip.
                const bytes = new Uint8Array(24)
                crypto.getRandomValues(bytes)
                const generated = btoa(String.fromCharCode(...bytes))
                  .replace(/\+/gu, '-').replace(/\//gu, '_').replace(/=+$/u, '')
                setKeyDraft(generated)
                setKeyMessage(undefined)
              },
            }, '随机生成'),
            h(CopyButton, { text: keyDraft }),
            h('button', {
              type: 'button',
              className: 'drt-btn',
              disabled: keyBusy || keyDraft.trim() === '',
              onClick: saveKey,
            }, keyBusy ? '保存中…' : '保存密钥'),
            keyConfigured
              ? h('button', {
                  type: 'button',
                  className: 'drt-btn',
                  disabled: keyBusy,
                  onClick: async () => {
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
                      setKeyMessage({ kind: 'ok', text: '密钥已删除，远程取令牌接口已关闭' })
                    } catch (error) {
                      setKeyMessage({ kind: 'err', text: String(error?.message || error) })
                    } finally {
                      setKeyBusy(false)
                    }
                  },
                }, '删除密钥')
              : null,
            keyMessage
              ? h('span', { className: keyMessage.kind === 'ok' ? 'drt-ok' : 'drt-err' }, keyMessage.text)
              : null,
          ),
          keyConfigured
            ? h('div', { className: 'drt-hint' },
                '外部获取方式：GET /dsh-remote-token/token，请求头 X-Remote-Key: <你的密钥>',
              )
            : null,
        ),

        h('div', { className: 'drt-card' },
          h('div', { className: 'drt-tabs' },
            tabs.map(t => h('button', {
              key: t.id,
              type: 'button',
              className: 'drt-tab',
              'data-active': String(tab === t.id),
              onClick: () => setTab(t.id),
            }, t.label)),
          ),
          h('div', { className: 'drt-hint' }, tabs.find(t => t.id === tab)?.hint || ''),
          snapshot
            ? h('div', { className: 'drt-actions' },
                h('pre', { className: 'drt-block', style: { width: '100%' } }, frpc[tab] || '（暂无）'),
              )
            : h('div', { className: 'drt-hint' }, '等待端口…'),
          frpc[tab]
            ? h('div', { className: 'drt-actions' }, h(CopyButton, { text: frpc[tab] }))
            : null,
        ),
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
