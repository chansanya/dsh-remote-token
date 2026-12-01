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
      const remoteUrl = snapshot?.remoteUrl
      const frpc = snapshot?.frpc || {}

      const [mode, setMode] = useState('token')
      const [address, setAddress] = useState('')
      const [busy, setBusy] = useState(false)
      const [message, setMessage] = useState(undefined)
      const [transport, setTransport] = useState('http')

      const [keyDraft, setKeyDraft] = useState('')
      const [keyBusy, setKeyBusy] = useState(false)
      const [keyMessage, setKeyMessage] = useState(undefined)
      // null means "no change yet this session"; otherwise it overrides the read
      // value so the UI flips immediately after a save or delete.
      const [keyOverride, setKeyOverride] = useState(null)
      const keyConfigured = keyOverride ?? (snapshot?.lookupKeyConfigured === true)

      // The read is a request, so the values land after the first paint. Seed the
      // field once, and only while it is still empty, so a value the user has
      // already typed is never overwritten.
      useEffect(() => {
        if (snapshot === undefined) return
        setAddress(previous => previous === '' ? (snapshot.publicAddress || '') : previous)
      }, [snapshot])

      /**
       * Save the public address.
       *
       * The trust fence and the advertised URL always name the same authority,
       * so the page asks for it once: the address is written to `trustedHosts`
       * as well, which is what would otherwise be typed a second time.
       */
      const submit = async () => {
        setBusy(true)
        setMessage(undefined)
        try {
          const value = address.trim()
          const response = await fetch(SAVE_ROUTE, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            // trustedHosts is sent empty: the host route adds the address
            // itself, and any value typed here would only duplicate it.
            body: JSON.stringify({ publicAddress: value, trustedHosts: '' }),
          })
          const body = await response.json()
          if (!body.ok) throw new Error(body.message || '保存失败')
          setAddress(body.publicAddress || '')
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
          // Keep the draft: the server never returns the key, so this is the
          // only chance to copy it.
          setKeyMessage({ kind: 'ok', text: '已保存，请现在复制留底' })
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
          setKeyMessage({ kind: 'ok', text: '已删除，远程取令牌接口已关闭' })
        } catch (error) {
          setKeyMessage({ kind: 'err', text: String(error?.message || error) })
        } finally {
          setKeyBusy(false)
        }
      }

      const generateKey = () => {
        const bytes = new Uint8Array(24)
        crypto.getRandomValues(bytes)
        setKeyDraft(
          btoa(String.fromCharCode(...bytes))
            .replace(/\+/gu, '-').replace(/\//gu, '_').replace(/=+$/u, ''),
        )
        setKeyMessage(undefined)
      }

      const styles = `
        .drt-page { display: flex; flex-direction: column; gap: 12px; padding: 16px 20px; max-width: 720px; }
        .drt-modes { display: flex; gap: 2px; border-bottom: 0.5px solid var(--dsw-alias-border-l1); }
        .drt-mode { cursor: pointer; border: 0; border-bottom: 2px solid transparent; background: transparent; color: var(--dsw-alias-label-tertiary); font-size: 13px; padding: 7px 14px; }
        .drt-mode[data-active='true'] { color: var(--dsw-alias-label-primary); border-bottom-color: var(--dsw-alias-brand-primary); }
        .drt-card { border: 0.5px solid var(--dsw-alias-border-l1); border-radius: 8px; background: var(--dsw-alias-bg-layer-1); padding: 12px 14px; display: flex; flex-direction: column; gap: 8px; }
        .drt-row { display: flex; flex-direction: column; gap: 3px; }
        .drt-label { color: var(--dsw-alias-label-tertiary); font-size: 11px; }
        .drt-value { display: flex; align-items: flex-start; gap: 8px; }
        .drt-code { flex: 1; min-width: 0; word-break: break-all; color: var(--dsw-alias-label-primary); background: var(--dsw-alias-bg-layer-2); border-radius: 6px; padding: 5px 8px; font: 12px/18px var(--ds-font-family-code); }
        .drt-block { margin: 0; width: 100%; white-space: pre; overflow-x: auto; color: var(--dsw-alias-label-primary); background: var(--dsw-alias-bg-layer-2); border-radius: 6px; padding: 8px 10px; font: 12px/18px var(--ds-font-family-code); box-sizing: border-box; }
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
      `

      const modes = [
        { id: 'token', label: '访问令牌' },
        { id: 'frp', label: 'FRP 接入' },
      ]

      /** Login links plus the key that guards the remote lookup. */
      const tokenTab = [
        snapshot
          ? h('div', { className: 'drt-card' },
              remoteUrl
                ? h(Row, { label: '公网地址', value: remoteUrl, copyable: true })
                : h('div', { className: 'drt-warn' }, '未设置公网地址，请到 FRP 接入 里填写'),
              h(Row, { label: '令牌', value: token, copyable: true }),
            )
          : h('div', { className: 'drt-empty' }, readError ? `读取失败：${readError}` : '读取中…'),

        h('div', { className: 'drt-card' },
          h('div', { className: 'drt-label' }, '远程取令牌密钥'),
          h(Field, {
            value: keyDraft,
            onChange: setKeyDraft,
            placeholder: keyConfigured
              ? '已设置。重新生成可更换，旧密钥立即失效'
              : '点「随机生成」或手动输入',
          }),
          h('div', { className: 'drt-actions' },
            h('button', { type: 'button', className: 'drt-btn', onClick: generateKey }, '随机生成'),
            h(CopyButton, { text: keyDraft }),
            // Once a key is stored the server never returns it, so saving again
            // would silently replace a working credential with a blank one.
            // Replacing is an explicit action: generate a new value first.
            keyConfigured
              ? null
              : h('button', {
                  type: 'button',
                  className: 'drt-btn',
                  disabled: keyBusy || keyDraft.trim() === '',
                  onClick: saveKey,
                }, keyBusy ? '保存中…' : '保存'),
            keyConfigured
              ? h('button', {
                  type: 'button',
                  className: 'drt-btn',
                  disabled: keyBusy,
                  onClick: deleteKey,
                }, '删除')
              : null,
            keyMessage
              ? h('span', { className: keyMessage.kind === 'ok' ? 'drt-ok' : 'drt-err' }, keyMessage.text)
              : null,
          ),
          keyConfigured
            ? h('div', { className: 'drt-hint' },
                keyDraft === ''
                  ? '密钥已设置但不回显；需要复制请重新生成一次'
                  : '新密钥尚未保存，点「保存」替换当前密钥',
              )
            : h('div', { className: 'drt-hint' },
                '设置后，机器重启也能从外部取回当前登录地址',
              ),
          keyConfigured && keyDraft !== ''
            ? h('div', { className: 'drt-actions' },
                h('button', {
                  type: 'button',
                  className: 'drt-btn',
                  disabled: keyBusy,
                  onClick: saveKey,
                }, keyBusy ? '保存中…' : '保存新密钥'),
              )
            : null,
          keyConfigured
            ? h('div', { className: 'drt-hint' },
                'GET /dsh-remote-token/token　请求头 X-Remote-Key: <密钥>',
              )
            : null,
        ),
      ]

      const transportTabs = [
        { id: 'http', label: 'HTTP' },
        { id: 'tcp', label: 'TCP' },
      ]

      /** One address field; it feeds both the fence and the advertised URL. */
      const frpTab = [
        h('div', { className: 'drt-card' },
          h(Field, {
            label: '公网地址',
            value: address,
            onChange: setAddress,
            placeholder: 'dsh.example.com:9568',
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
          h('div', { className: 'drt-hint' }, '保存后同时写入信任主机'),
        ),

        h('div', { className: 'drt-card' },
          h('div', { className: 'drt-tabs' },
            transportTabs.map(t => h('button', {
              key: t.id,
              type: 'button',
              className: 'drt-tab',
              'data-active': String(transport === t.id),
              onClick: () => setTransport(t.id),
            }, t.label)),
          ),
          snapshot
            ? h('pre', { className: 'drt-block' }, frpc[transport] || '（暂无）')
            : h('div', { className: 'drt-hint' }, '等待端口…'),
          frpc[transport]
            ? h('div', { className: 'drt-actions' }, h(CopyButton, { text: frpc[transport] }))
            : null,
        ),
      ]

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
        mode === 'token' ? tokenTab : frpTab,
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