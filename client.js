window.__ModuleLoader__.load({
  id: 'dsh-remote-token',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useEffect, useState } = React

    const SNAPSHOT_KEY = '__DSH_REMOTE_ACCESS_LINK__'
    const SAVE_ROUTE = '/dsh-remote-token/save'
    const DATA_ROUTE = '/dsh-remote-token/data'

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
      const [saved, setSaved] = useState(undefined)
      const [host, setHost] = useState(snapshot?.publicHost || '')
      const [trusted, setTrusted] = useState((snapshot?.trustedHosts || []).join('\n'))
      const [busy, setBusy] = useState(false)
      const [message, setMessage] = useState(undefined)

      // The values arrive after the first paint (the read is a request), so seed
      // the fields once they land. A later edit by the user is never overwritten
      // because this only runs while both fields are still empty.
      useEffect(() => {
        if (snapshot === undefined) return
        setHost(previous => previous === '' ? (snapshot.publicHost || '') : previous)
        setTrusted(previous => previous === '' ? (snapshot.trustedHosts || []).join('\n') : previous)
      }, [snapshot])

      const effectiveHost = saved ? saved.publicHost : (snapshot?.publicHost || '')
      const remoteUrl = saved
        ? saved.remoteUrl
        : (snapshot?.remoteUrl || (effectiveHost && token ? 'https://' + effectiveHost + '/?token=' + token : undefined))

      const submit = async () => {
        setBusy(true)
        setMessage(undefined)
        try {
          const response = await fetch(SAVE_ROUTE, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ publicHost: host.trim(), trustedHosts: trusted }),
          })
          const body = await response.json()
          if (!body.ok) throw new Error(body.message || '保存失败')
          setSaved(body)
          setHost(body.publicHost || '')
          setTrusted((body.trustedHosts || []).join('\n'))
          setMessage({ kind: 'ok', text: '已保存，连接已按新配置重新加载。' })
        } catch (error) {
          setMessage({ kind: 'err', text: String(error?.message || error) })
        } finally {
          setBusy(false)
        }
      }

      const fillFromHost = () => {
        const value = host.trim().replace(/^https?:\/\//iu, '').replace(/\/.*$/u, '')
        if (value === '') return
        const lines = trusted.split('\n').map(line => line.trim()).filter(Boolean)
        if (!lines.includes(value)) setTrusted([value, ...lines].join('\n'))
      }

      return h('div', { className: 'drt-page' },
        h('style', null, `
          .drt-page { display: flex; flex-direction: column; gap: 14px; padding: 16px 20px; max-width: 760px; }
          .drt-intro { color: var(--dsw-alias-label-secondary); font-size: 13px; line-height: 20px; }
          .drt-card { border: 0.5px solid var(--dsw-alias-border-l1); border-radius: 8px; background: var(--dsw-alias-bg-layer-1); padding: 12px 14px; display: flex; flex-direction: column; gap: 10px; }
          .drt-row { display: flex; flex-direction: column; gap: 4px; }
          .drt-label { color: var(--dsw-alias-label-tertiary); font-size: 11px; }
          .drt-value { display: flex; align-items: flex-start; gap: 8px; }
          .drt-code { flex: 1; min-width: 0; word-break: break-all; color: var(--dsw-alias-label-primary); background: var(--dsw-alias-bg-layer-2); border-radius: 6px; padding: 6px 8px; font: 12px/18px var(--ds-font-family-code); }
          .drt-field { display: flex; flex-direction: column; gap: 4px; }
          .drt-input { width: 100%; box-sizing: border-box; resize: vertical; color: var(--dsw-alias-label-primary); background: var(--dsw-alias-bg-layer-2); border: 0.5px solid var(--dsw-alias-border-l2); border-radius: 6px; padding: 6px 8px; font: 12px/18px var(--ds-font-family-code); }
          .drt-input:focus { outline: none; border-color: var(--dsw-alias-border-l3); }
          .drt-hint { color: var(--dsw-alias-label-tertiary); font-size: 11px; line-height: 16px; }
          .drt-actions { display: flex; align-items: center; gap: 8px; }
          .drt-btn { flex: none; cursor: pointer; border: 0.5px solid var(--dsw-alias-border-l2); border-radius: 6px; background: transparent; color: var(--dsw-alias-label-primary); font-size: 12px; padding: 5px 10px; }
          .drt-btn:hover { background: var(--dsw-alias-bg-layer-2); }
          .drt-btn:disabled { opacity: 0.4; cursor: default; }
          .drt-primary { background: var(--dsw-alias-brand-primary); border-color: var(--dsw-alias-brand-primary); color: #fff; padding: 6px 14px; }
          .drt-warn { color: var(--dsw-alias-state-warn-primary); font-size: 12px; line-height: 18px; }
          .drt-ok { color: var(--dsw-alias-state-success-primary); font-size: 12px; }
          .drt-err { color: var(--dsw-alias-state-error-primary); font-size: 12px; word-break: break-all; }
          .drt-empty { color: var(--dsw-alias-state-warn-primary); font-size: 13px; }
        `),
        h('p', { className: 'drt-intro' },
          '登录令牌每次启动 DSH 时重新生成，仅对本次运行有效。把下面的地址在你自己的浏览器里打开一次，'
          + '服务端会签发 30 天有效的会话 cookie，之后即可正常访问。',
        ),
        snapshot
          ? h('div', { className: 'drt-card' },
              h(Row, { label: '本机登录地址', value: localUrl, copyable: true }),
              remoteUrl
                ? h(Row, { label: '远程登录地址（' + effectiveHost + '）', value: remoteUrl, copyable: true })
                : h('div', { className: 'drt-warn' },
                    '尚未配置公网域名。在下面填好域名并保存，这里就会出现远程地址。'),
              h(Row, { label: '令牌', value: token, copyable: true }),
            )
          : h('div', { className: 'drt-empty' },
              readError
                ? `读取登录信息失败：${readError}`
                : '正在读取登录信息……如果一直停在这里，请关闭并重新打开设置页。',
            ),
        h('div', { className: 'drt-card' },
          h(Field, {
            label: '公网域名',
            value: host,
            onChange: setHost,
            placeholder: 'dsh.example.com',
            hint: '反向代理对外使用的域名，只写主机名；留空则只有本机地址。',
          }),
          h(Field, {
            label: '信任的主机（trustedHosts）',
            value: trusted,
            rows: 3,
            onChange: setTrusted,
            placeholder: 'dsh.example.com',
            hint: '每行一个，可写 主机 或 主机:端口，不要带协议和路径。经代理访问时必须包含上面的域名，否则接口返回 403。',
          }),
          h('div', { className: 'drt-actions' },
            h('button', { type: 'button', className: 'drt-btn drt-primary', disabled: busy, onClick: submit },
              busy ? '保存中…' : '保存'),
            h('button', { type: 'button', className: 'drt-btn', disabled: busy, onClick: fillFromHost }, '把域名加进信任列表'),
            message ? h('span', { className: message.kind === 'ok' ? 'drt-ok' : 'drt-err' }, message.text) : null,
          ),
          h('span', { className: 'drt-hint' },
            '保存会写入本 profile 的 cordis.patch.yml，并重新加载 dsh-remote-token 与 connection 两个条目，无需重启。'),
        ),
        h('p', { className: 'drt-intro' },
          '注意：如果上一步保存时报错，也可以手动在 cordis.patch.yml 里改，改完需要重启 DSH。',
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
