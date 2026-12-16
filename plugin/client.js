/**
 * dsh-huilan-pet —— DSH 设置页里的「身体」一页。
 * 浏览器半端只做界面，读写都走宿主挂的 /api/huilan-pet。
 */
window.__ModuleLoader__.load({
  id: 'dsh-huilan-pet',
  factory: (require) => {
    const React = require('react')
    const h = React.createElement
    const { useState, useEffect, useCallback } = React
    const API = '/api/huilan-pet'

    const CSS = `
[data-hp-page]{display:flex;flex-direction:column;gap:16px;padding:2px 2px 10px;max-width:680px;color:inherit;}
[data-hp-head]{display:flex;align-items:flex-start;justify-content:space-between;gap:14px;flex-wrap:wrap;}
[data-hp-title]{font-size:20px;font-weight:700;letter-spacing:.01em;}
[data-hp-sub]{font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary,#9aa0a6);margin-top:3px;}
[data-hp-badges]{display:flex;gap:6px;flex-wrap:wrap;padding-top:3px;}
[data-hp-badge]{display:inline-flex;align-items:center;gap:5px;font-size:11px;line-height:18px;padding:1px 8px;border-radius:999px;border:1px solid transparent;white-space:nowrap;}
[data-hp-badge][data-on]{color:#16a34a;background:rgba(22,163,74,.12);border-color:rgba(22,163,74,.25);}
[data-hp-badge][data-off]{color:#d97706;background:rgba(217,119,6,.10);border-color:rgba(217,119,6,.25);}
[data-hp-card]{display:flex;flex-direction:column;gap:14px;padding:16px 18px;border-radius:14px;border:1px solid var(--dsw-alias-border-default,rgba(128,128,128,.23));background:var(--dsw-alias-bg-base,transparent);}
[data-hp-h]{font-size:11px;font-weight:700;letter-spacing:.08em;color:var(--dsw-alias-label-tertiary,#9aa0a6);}
[data-hp-row]{display:flex;align-items:center;justify-content:space-between;gap:16px;}
[data-hp-copy]{display:flex;flex-direction:column;gap:3px;min-width:0;flex:1;}
[data-hp-label]{font-size:13px;line-height:19px;font-weight:600;}
[data-hp-desc]{font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary,#9aa0a6);}
[data-hp-ctl]{flex:none;display:flex;align-items:center;justify-content:flex-end;max-width:62%;}
[data-hp-sw]{flex:none;width:38px;height:22px;border-radius:11px;border:0;cursor:pointer;position:relative;padding:0;background:var(--dsw-alias-interactive-bg-hover,rgba(128,128,128,.35));transition:background .15s;}
[data-hp-sw][data-on]{background:#3b82f6;}
[data-hp-sw]::after{content:'';position:absolute;top:3px;left:3px;width:16px;height:16px;border-radius:8px;background:#fff;transition:transform .15s;}
[data-hp-sw][data-on]::after{transform:translateX(16px);}
[data-hp-sw][disabled]{opacity:.55;cursor:default;}
[data-hp-seg]{display:inline-flex;flex-wrap:wrap;gap:4px;padding:3px;border-radius:9px;background:var(--dsw-alias-bg-hover,rgba(128,128,128,.10));}
[data-hp-seg] button{min-width:34px;padding:4px 9px;border-radius:6px;border:0;background:transparent;color:inherit;font:inherit;font-size:12px;line-height:18px;cursor:pointer;white-space:nowrap;opacity:.82;}
[data-hp-seg] button:hover:not([disabled]){background:var(--dsw-alias-interactive-bg-hover,rgba(128,128,128,.16));}
[data-hp-seg] button[data-on]{background:#3b82f6;color:#fff;opacity:1;}
[data-hp-seg] button[disabled]{cursor:default;opacity:.6;}
[data-hp-btn]{padding:7px 14px;border-radius:8px;cursor:pointer;font:inherit;font-size:12px;line-height:18px;border:1px solid var(--dsw-alias-border-default,rgba(128,128,128,.28));background:var(--dsw-alias-interactive-bg-hover,rgba(128,128,128,.14));color:inherit;}
[data-hp-btn]:hover:not([disabled]){filter:brightness(1.05);}
[data-hp-btn][data-primary]{background:#3b82f6;border-color:#3b82f6;color:#fff;}
[data-hp-btn][disabled]{opacity:.5;cursor:default;}
[data-hp-select]{padding:6px 10px;border-radius:8px;font:inherit;font-size:12px;color:inherit;color-scheme:inherit;border:1px solid var(--dsw-alias-border-default,rgba(128,128,128,.28));background:var(--dsw-alias-bg-base,Canvas);}
[data-hp-select] option{color:inherit;background-color:var(--dsw-alias-bg-base,Canvas);}
[data-hp-input]{box-sizing:border-box;width:100%;min-width:0;padding:6px 10px;border-radius:8px;font:inherit;font-size:12px;line-height:18px;color:inherit;border:1px solid var(--dsw-alias-border-default,rgba(128,128,128,.28));background:var(--dsw-alias-bg-base,transparent);}
[data-hp-input]:focus{outline:2px solid #3b82f6;outline-offset:1px;}
[data-hp-input][readonly]{cursor:text;opacity:.92;}
[data-hp-field]{display:flex;flex-direction:column;gap:4px;min-width:0;}
[data-hp-field]>label{font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary,#9aa0a6);}
[data-hp-combo]{display:flex;gap:8px;align-items:center;flex-wrap:wrap;width:100%;}
[data-hp-combo]>[data-hp-select]{flex:0 0 auto;min-width:170px;max-width:44%;}
[data-hp-combo]>[data-hp-input]{flex:1;min-width:180px;}
[data-hp-codebox]{width:100%;}
[data-hp-textarea]{width:100%;box-sizing:border-box;resize:vertical;min-height:58px;padding:9px 12px;border-radius:10px;font:inherit;font-size:13px;line-height:20px;color:inherit;border:1px solid var(--dsw-alias-border-default,rgba(128,128,128,.28));background:var(--dsw-alias-bg-base,transparent);}
[data-hp-test]{display:flex;flex-direction:column;gap:8px;padding:12px 13px;border-radius:11px;background:var(--dsw-alias-bg-hover,rgba(128,128,128,.08));}
[data-hp-testrow]{display:flex;align-items:center;gap:8px;flex-wrap:wrap;}
[data-hp-grow]{flex:1;min-width:100px;}
[data-hp-note]{font-size:11px;line-height:17px;color:var(--dsw-alias-label-tertiary,#9aa0a6);}
[data-hp-msg]{font-size:12px;line-height:18px;padding:7px 11px;border-radius:8px;background:rgba(59,130,246,.10);color:#2563eb;}
[data-hp-msg][data-bad]{background:rgba(220,38,38,.10);color:#dc2626;}
[data-hp-foot]{display:flex;align-items:center;gap:9px;flex-wrap:wrap;}
[data-hp-more]{border-top:1px dashed var(--dsw-alias-border-default,rgba(128,128,128,.24));padding-top:12px;}
[data-hp-more]>summary{cursor:pointer;font-size:12px;font-weight:600;color:var(--dsw-alias-label-tertiary,#9aa0a6);user-select:none;}
[data-hp-morebody]{display:flex;flex-direction:column;gap:14px;padding-top:13px;}
[data-hp-kv]{display:flex;gap:8px;flex-wrap:wrap;font-size:11px;color:var(--dsw-alias-label-tertiary,#9aa0a6);}
[data-hp-kv] code{font-size:11px;padding:0 4px;border-radius:4px;background:var(--dsw-alias-bg-hover,rgba(128,128,128,.12));}
[data-hp-token]{word-break:break-all;white-space:normal;line-height:17px;user-select:all;}
[data-hp-body-launch]{display:inline-flex;flex:none;align-items:center;white-space:nowrap;}
[data-hp-body-launch]>button{display:inline-flex;align-items:center;gap:4px;min-height:28px;padding:0 9px;border:1px solid var(--dsw-alias-border-l2,currentColor);border-radius:999px;background:var(--dsw-alias-border-l1,transparent);color:var(--dsw-alias-label-secondary,inherit);font:inherit;font-size:12px;font-weight:500;line-height:18px;cursor:pointer;transition:background-color .15s ease,color .15s ease;}
[data-hp-body-launch]>button svg{width:13px;height:13px;flex:none;}
[data-hp-body-launch][data-hidden]>button{opacity:.62;}
[data-hp-body-launch]>button[disabled]{opacity:.45;cursor:default;}
@media(hover:hover){[data-hp-body-launch]>button:hover:not([disabled]){background:var(--dsw-alias-interactive-bg-hover,color-mix(in srgb,currentColor 8%,transparent));color:var(--dsw-alias-label-primary,inherit);}}
[data-hp-body-launch]>button:active{background:var(--dsw-alias-interactive-bg-active,color-mix(in srgb,currentColor 12%,transparent));}
[data-hp-body-launch]>button:focus-visible{outline:2px solid var(--dsw-static-blue-500,currentColor);outline-offset:2px;}
@media(prefers-reduced-motion:reduce){[data-hp-body-launch]>button{transition:none;}}
`

    const ACTIONS = [
      ['touch', '碰一碰'], ['pet', '摸一摸'], ['pat', '拍一拍'], ['pinch', '捏一捏'],
      ['scratch', '挠一挠'], ['poke', '戳一戳'], ['rub', '揉一揉'], ['kiss', '亲一下'],
      ['lick', '舔一下'], ['suck', '吸一下'], ['nip', '掐一下'],
    ]
    const EMOTIONS = [
      ['happy', '开心'], ['shy', '害羞'], ['excited', '兴奋'], ['thinking', '思考'],
      ['sleepy', '困'], ['proud', '得意'], ['annoyed', '嫌'], ['surprised', '吃惊'],
    ]
    const VOLUMES = [[1, '100%'], [0.7, '70%'], [0.55, '55%'], [0.4, '40%'], [0.25, '25%'], [0.1, '10%']]
    const RATES = [0.8, 0.9, 1, 1.1, 1.2]
    const SIZES = [[300, 520, '小'], [380, 680, '中'], [480, 860, '大']]
    const CHANCES = [[0, '从不'], [0.3, '少'], [0.5, '中'], [0.7, '多'], [1, '总是']]
    const API_MODES = [['http', 'HTTP API · 仿鲸伴'], ['tool', 'DSH 工具 · huilan_pet']]
    const API_CMDS = [
      ['speak', 'speak · 开口说话'],
      ['show_message', 'show_message · 只说一句气泡'],
      ['perform', 'perform · 换表情'],
      ['mood', 'mood · 切情绪'],
      ['action', 'action · 做动作'],
      ['pet', 'pet · 显示或隐藏'],
      ['show', 'show · 显示出来'],
      ['hide', 'hide · 藏起来'],
      ['stockings', 'stockings · 服装互动（恢复原袜）'],
      ['chat', 'chat · 发消息给绑定会话'],
      ['stop', 'stop · 停止说话'],
    ]
    const API_EXAMPLES = {
      speak: { command: 'speak', text: '你好，主人。' },
      show_message: { command: 'show_message', text: '我在这儿。' },
      perform: { command: 'perform', name: 'happy' },
      mood: { command: 'mood', mood: 'happy' },
      action: { command: 'action', action: 'pet' },
      pet: { command: 'pet', visible: false },
      show: { command: 'show' },
      hide: { command: 'hide' },
      stockings: { command: 'stockings', op: 'reset' },
      chat: { command: 'chat', text: '在干嘛呢？' },
      stop: { command: 'stop' },
    }

    const asJson = async (res) => {
      let j
      try { j = await res.json() } catch { throw new Error('接口返回不是 JSON（HTTP ' + res.status + '）') }
      return j
    }
    const jget = async (p) => asJson(await fetch(API + p, { credentials: 'same-origin' }))
    const jpost = async (p, body) => {
      const j = await asJson(await fetch(API + p, {
        method: 'POST', credentials: 'same-origin',
        headers: { 'content-type': 'application/json' }, body: JSON.stringify(body || {}),
      }))
      if (j && j.ok === false) throw new Error(j.error || (j.busy ? '她正在说话，等这一句念完再试' : '操作没成功'))
      return j
    }

    function Toggle({ checked, onChange, disabled }) {
      return h('button', {
        'data-hp-sw': '', type: 'button', role: 'switch', 'aria-checked': !!checked,
        'data-on': checked ? '' : undefined, disabled: !!disabled,
        onClick: () => { if (!disabled) onChange(!checked) },
      })
    }
    function Seg({ value, options, onChange, disabled }) {
      return h('div', { 'data-hp-seg': '' }, options.map(([v, label]) => h('button', {
        key: String(v), type: 'button', 'data-on': String(value) === String(v) ? '' : undefined,
        disabled: !!disabled, onClick: () => { if (String(value) !== String(v)) onChange(v) },
      }, label)))
    }
    function Row({ label, desc, children }) {
      return h('div', { 'data-hp-row': '' },
        h('div', { 'data-hp-copy': '' },
          h('div', { 'data-hp-label': '' }, label),
          desc ? h('div', { 'data-hp-desc': '' }, desc) : null),
        h('div', { 'data-hp-ctl': '' }, children))
    }
    function Badge({ label, on, text }) {
      return h('span', { 'data-hp-badge': '', 'data-on': on ? '' : undefined, 'data-off': on ? undefined : '' },
        label + ' · ' + (text || (on ? '在线' : '离线')))
    }

    function BodyButton() {
      const [visible, setVisible] = useState(null)
      const [busy, setBusy] = useState(false)
      const alive = React.useRef(true)
      const refresh = useCallback(async () => {
        try {
          const j = await jget('/visibility')
          if (alive.current && typeof j.visible === 'boolean') setVisible(j.visible)
        } catch (e) { /* 外壳没起时按钮保持不可点，等下一拍 */ }
      }, [])
      useEffect(() => {
        alive.current = true
        refresh()
        const timer = setInterval(refresh, 4000)
        return () => { alive.current = false; clearInterval(timer) }
      }, [refresh])
      const toggle = async () => {
        if (busy || visible === null) return
        setBusy(true)
        try {
          const j = await jpost('/visibility', { toggle: true })
          if (typeof j.visible === 'boolean') setVisible(j.visible)
        } catch (e) { /* 忽略单次失败，下一拍会读回真实状态 */ }
        finally { if (alive.current) setBusy(false) }
      }
      const hidden = visible === false
      return h('span', { 'data-hp-body-launch': '', 'data-hidden': hidden ? '' : undefined },
        h('button', {
          type: 'button', disabled: busy || visible === null,
          title: hidden ? '回澜现在藏着，点一下叫出来。只到下一次睡/醒切换前有效。' : '把桌面上的回澜藏起来。只到下一次睡/醒切换前有效。',
          'aria-label': hidden ? '显示回澜的身体' : '隐藏回澜的身体', 'aria-pressed': hidden ? 'false' : 'true',
          onClick: toggle,
        },
          h('svg', { viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', strokeWidth: 1.4, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true' },
            h('circle', { cx: 8, cy: 4.8, r: 2.3 }),
            h('path', { d: 'M3.5 13.2c0-2.45 2-4.1 4.5-4.1s4.5 1.65 4.5 4.1' })),
          h('span', null, '身体')))
    }

    function Panel() {
      const [st, setSt] = useState(null)
      const [busy, setBusy] = useState('')
      const [msg, setMsg] = useState('')
      const [bad, setBad] = useState(false)
      const [sayText, setSayText] = useState('')
      const [sayEmotion, setSayEmotion] = useState('happy')
      const [pick, setPick] = useState('')
      const [apiMode, setApiMode] = useState('http')
      const [apiCmd, setApiCmd] = useState('speak')
      const [iface, setIface] = useState(null)
      const alive = React.useRef(true)

      const load = useCallback(async (quiet) => {
        try {
          const s = await jget('/status')
          if (alive.current) setSt(s)
        } catch (e) {
          if (alive.current && !quiet) { setMsg('读状态失败：' + e.message); setBad(true) }
        }
      }, [])
      useEffect(() => {
        alive.current = true
        load()
        const id = setInterval(() => load(true), 8000)
        return () => { alive.current = false; clearInterval(id) }
      }, [load])

      const apply = async (patch) => {
        if (busy) return
        setBusy('cfg'); setMsg(''); setBad(false)
        try {
          const s = await jpost('/config', patch)
          if (!alive.current) return
          setSt(s)
          if (s.interfaces) setIface(s.interfaces)
        setMsg(s.restarted ? '已保存，身体外壳已自动重载。' : '已生效。')
        } catch (e) {
          if (alive.current) { setMsg(e.message); setBad(true) }
        } finally { if (alive.current) setBusy('') }
      }
      const restart = async () => {
        if (busy) return
        setBusy('restart'); setMsg(''); setBad(false)
        try {
          const s = await jpost('/restart', {})
        if (alive.current) { setSt(s); setMsg('身体外壳已重载，pid ' + (s.pid || '?')) }
        } catch (e) { if (alive.current) { setMsg(e.message); setBad(true) } }
        finally { if (alive.current) setBusy('') }
      }
      const say = async () => {
        const text = sayText.trim()
        if (!text || busy) return
        setBusy('say'); setMsg(''); setBad(false)
        try {
          await jpost('/say', { text, emotion: sayEmotion })
          if (alive.current) { setMsg('已发给她。语音合成好会自己冒泡念出来。') }
          load(true)
        } catch (e) { if (alive.current) { setMsg(e.message); setBad(true) } }
        finally { if (alive.current) setBusy('') }
      }
      const selectSession = async () => {
        const id = pick || st?.session?.linkedAgentId || ''
        if (!id || busy) return
        setBusy('session'); setMsg(''); setBad(false)
        try {
          const s = await jpost('/select', { sessionId: id })
          if (!alive.current) return
          setSt(s)
          setPick('')
          const title = s.title || s.session?.title || s.session?.linkedAgentId || id
        setMsg(s.session?.linked ? ('身体的对话已切到「' + title + '」。') : ('已记住「' + title + '」，正在后台唤醒这个会话…'))
        } catch (e) { if (alive.current) { setMsg('切换失败：' + e.message); setBad(true) } }
        finally { if (alive.current) setBusy('') }
      }
      const resetStockings = async () => {
        if (busy) return
        setBusy('stockings'); setMsg(''); setBad(false)
        try {
          const r = await jpost('/stockings', { op: 'reset' })
          if (!alive.current) return
          if (!r.ok) throw new Error(r.error || '渲染器里还没有服装互动控制器')
          setMsg('已恢复原袜：两腿袜口回到原位，鞋袜重新显示。')
          load(true)
        } catch (e) { if (alive.current) { setMsg(e.message); setBad(true) } }
        finally { if (alive.current) setBusy('') }
      }
      const copyToken = async () => {
        const token = st?.externalApi?.token || ''
        if (!token) return
        try {
          await navigator.clipboard.writeText(token)
          setMsg('API Token 已复制到剪贴板。'); setBad(false)
        } catch {
          setMsg('浏览器没让自动复制，手动选中下面的 Token 就行。'); setBad(true)
        }
      }

      if (!st) return h('div', { 'data-hp-page': '' }, h('div', { 'data-hp-note': '' }, '正在读身体状态…'))
      const c = st.config || {}
      const shell = st.shell || {}
      const online = !!(st.ok && shell.pid)
      const bridgeOk = !!(st.plugin && st.plugin.ok)
      const workerOk = !!(st.worker && st.worker.ok)
      const session = st.session || {}
      const linked = !!session.linked
      const linkedId = session.linkedAgentId || ''
      const sessions = Array.isArray(st.sessions?.items) ? st.sessions.items : []
      const listedLinked = sessions.find(x => x.id === linkedId)
      const sessionTitle = session.title || listedLinked?.title || ''
      const picked = pick || linkedId
      const api = st.externalApi || {}
      const providers = st.providers || {}
      const scheduleApi = providers.schedule || {}
      const moodApi = providers.mood || {}
      const moodProvider = moodApi.provider || {}
      const scheduleProvider = scheduleApi
      const voiceApi = providers.voice || {}
      const voiceProvider = voiceApi.provider || voiceApi || {}
      const ifaceDraft = iface || st.interfaces || {}
      const setIfaceField = (key, value) => setIface(Object.assign({}, ifaceDraft, { [key]: value }))
      const scheduleOptions = Array.isArray(scheduleApi.options) ? scheduleApi.options : [{ id: 'dsh-world', label: 'dsh-world · 世界插件' }]
      const moodOptions = Array.isArray(moodApi.options) ? moodApi.options : [{ id: 'dsh-mood', label: 'dsh-mood · 心情插件' }]
      const voiceOptions = Array.isArray(voiceApi.options) ? voiceApi.options : [{ id: 'huilan-indexTTS2-8100', label: '回澜自定义 · IndexTTS2' }]
      const apiBase = api.baseUrl || ''
      const apiToken = api.token || ''
      const apiExample = 'POST /v1/commands  ' + JSON.stringify(API_EXAMPLES[apiCmd] || { command: apiCmd })
      const dis = !!busy
      const selfTalkOn = !!(c.selfTalk && c.selfTalk.enabled)
      const screenAuto = !!(c.screenLook && c.screenLook.mode === 'auto')

      return h('div', { 'data-hp-page': '' },
        h('div', { 'data-hp-head': '' },
          h('div', {},
        h('div', { 'data-hp-title': '' }, '回澜 · 身体'),
        h('div', { 'data-hp-sub': '' }, '回澜的身体。改这里，她立刻跟着变。')),
          h('div', { 'data-hp-badges': '' },
            h(Badge, { label: '外壳', on: online, text: online ? ('pid ' + shell.pid) : '未运行' }),
            h(Badge, { label: '会话', on: bridgeOk && linked, text: (bridgeOk && linked) ? (sessionTitle || '已连接') : (bridgeOk ? '未连接' : '离线') }),
            h(Badge, { label: '语音', on: workerOk, text: workerOk ? (voiceProvider.pluginName || '自定义接口') : '未就绪' }),
            h(Badge, { label: '作息', on: !!scheduleApi.ok, text: scheduleApi.ok ? (scheduleApi.pluginName || scheduleApi.id || 'dsh-world') : '未读到' }),
            h(Badge, { label: '心情', on: !!moodApi.ok, text: moodApi.ok ? (moodProvider.pluginName || moodProvider.id || 'dsh-mood') : '未读到' }))),

        msg ? h('div', { 'data-hp-msg': '', 'data-bad': bad ? '' : undefined }, msg) : null,

        h('div', { 'data-hp-card': '', 'data-hp-session': '' },
          h('div', { 'data-hp-h': '' }, '会话连接'),
          h('div', { 'data-hp-kv': '' },
            h('span', {}, '状态：'),
            h('span', {}, linked ? ('已连接「' + (sessionTitle || linkedId) + '」') : (bridgeOk ? '会话未连接，正在尝试唤醒…' : '会话桥接离线')),
            linkedId ? h('code', {}, linkedId) : null),
          h('div', { 'data-hp-kv': '' },
            h('span', {}, '模式：'),
          h('span', {}, session.mode === 'main' ? '主会话' : '身体专用会话')),
        h(Row, { label: '身体的对话发给谁', desc: '会话列表直接从 DSH 取，切换立即生效，不用重启。' },
            h('div', { 'data-hp-testrow': '' },
              h('select', {
                'data-hp-session-select': '', 'data-hp-select': '', style: { maxWidth: '230px' },
                value: picked, disabled: dis || !picked,
                onChange: e => setPick(e.target.value),
              },
                !sessions.some(x => x.id === linkedId) && linkedId ? h('option', { value: linkedId }, '（当前）' + (sessionTitle || linkedId)) : null,
                sessions.map(x => h('option', { key: x.id, value: x.id },
                  (x.running ? '● ' : '') + x.title + (x.id === linkedId ? '（当前）' : '')))),
              h('button', {
                'data-hp-session-switch': '', 'data-hp-btn': '', type: 'button',
                disabled: dis || !picked || picked === linkedId,
                onClick: selectSession,
              }, busy === 'session' ? '连接中…' : '切换会话'))),
          !sessions.length ? h('div', { 'data-hp-note': '' }, '现在没读到可切换的 DSH 会话。' + (st.sessions?.error ? (' ' + st.sessions.error) : '')) : null,
          h('div', { 'data-hp-test': '', 'data-hp-api': '' },
            h('div', { 'data-hp-label': '' }, '外部 API（仿鲸伴）'),
            h('div', { 'data-hp-note': '' }, '选一种接入方式。框里的内容点一下就能全选复制；Bearer token 只存在本机 dataDir。'),
            h('div', { 'data-hp-field': '', 'data-hp-codebox': '' },
              h('label', {}, '接入方式'),
              h('select', {
                'data-hp-select': '', 'data-hp-api-mode': '', value: apiMode,
                onChange: e => { setApiMode(e.target.value); setApiCmd('speak') },
              }, API_MODES.map(([v, label]) => h('option', { key: v, value: v }, label)))),
            apiMode === 'http'
              ? h('div', { 'data-hp-api-http': '' },
                h('div', { 'data-hp-field': '' },
                  h('label', {}, '接口地址'),
                  h('input', {
                    'data-hp-input': '', 'data-hp-api-url': '', type: 'text', readOnly: true,
                    value: apiBase, placeholder: '等待桥接就绪…', onFocus: e => e.target.select(),
                  })),
                h('div', { 'data-hp-field': '' },
                  h('label', {}, 'Bearer Token'),
                  h('div', { 'data-hp-combo': '' },
                    h('input', {
                      'data-hp-input': '', 'data-hp-token': '', type: 'text', readOnly: true,
                      value: apiToken, placeholder: '（等桥接就绪）', onFocus: e => e.target.select(),
                    }),
                    h('button', { 'data-hp-copy-token': '', 'data-hp-btn': '', type: 'button', disabled: !apiToken, onClick: copyToken }, '复制 Token'))),
                h('div', { 'data-hp-field': '' },
                  h('label', {}, '命令'),
                  h('select', {
                    'data-hp-select': '', 'data-hp-api-command': '', value: apiCmd,
                    onChange: e => setApiCmd(e.target.value),
                  }, API_CMDS.map(([v, label]) => h('option', { key: v, value: v }, label)))),
                h('div', { 'data-hp-field': '' },
                  h('label', {}, '请求示例（POST，带上面的 Authorization 头）'),
                  h('input', {
                    'data-hp-input': '', 'data-hp-api-example': '', type: 'text', readOnly: true,
                    value: apiExample, onFocus: e => e.target.select(),
                  })),
                h('div', { 'data-hp-note': '' }, '可用命令：' + ((api.commands || []).join(' / ') || '…')))
              : h('div', { 'data-hp-api-tool': '', 'data-hp-note': '' },
                '在对话里直接调用工具 huilan_pet。常用：action=status 看状态；action=set + key + value 改配置；action=say + text 让她说；action=mood 切情绪；action=action 做动作；action=stockings + value=reset 恢复原袜；action=pet + zone 触发触摸；action=menu_list / menu_click 模拟右键菜单；action=bind 切换会话；action=reload / restart 重载。'),
            ),
        ),

        h('div', { 'data-hp-card': '' },
          h('div', { 'data-hp-h': '' }, '互动'),
          h(Row, { label: '桌面互动总开关', desc: '关掉后，点击、拖拽、分区触摸都不响应。' },
            h(Toggle, { checked: c.interactive !== false, disabled: dis, onChange: v => apply({ interactive: v }) })),
          h(Row, { label: '触摸时让 DSH 回话', desc: '碰她一下，就把触碰送进绑定的会话；回复冒泡，并用我的声音念出来。' },
            h(Toggle, { checked: c.bridge !== false, disabled: dis, onChange: v => apply({ bridge: v }) })),
          h(Row, { label: '跟随鼠标', desc: '指针走在屏幕哪边，她就转头看哪边；动作轨播放时让位给动作。' },
            h(Toggle, { checked: c.cursorTrack !== false, disabled: dis, onChange: v => apply({ cursorTrack: v }) })),
          h(Row, { label: '自动情绪', desc: '跟随 dsh-mood 心情插件的当前心情切表情和姿态，回复也沿用它的心情。' },
            h(Toggle, { checked: c.autoMood !== false, disabled: dis, onChange: v => apply({ autoMood: v }) })),
          h(Row, { label: '点击时的动作', desc: '你碰她时用哪种动词。' },
            h('select', {
              'data-hp-select': '', value: c.action || 'pet', disabled: dis,
              onChange: e => apply({ action: e.target.value }),
            }, ACTIONS.map(([v, label]) => h('option', { key: v, value: v }, label)))),
          h(Row, { label: '服装互动 · 丝袜拖拽', desc: '按住左 Alt 再用左键抓住蕾丝袜口向下拖；吊带会渐隐，拖到底鞋袜一起隐藏。松开保留位置。' },
            h('button', {
              'data-hp-btn': '', 'data-hp-stockings-reset': '', type: 'button', disabled: dis, onClick: resetStockings,
            }, busy === 'stockings' ? '恢复中…' : '恢复原袜'))),

        h('div', { 'data-hp-card': '', 'data-hp-providers': '' },
          h('div', { 'data-hp-h': '' }, '生活接口'),
          h('div', { 'data-hp-field': '' },
            h('label', {}, '作息接口（选择提供方）'),
            h('div', { 'data-hp-combo': '' },
              h('select', {
                'data-hp-select': '', 'data-hp-schedule-provider-select': '', value: ifaceDraft.scheduleProvider || 'dsh-world', disabled: dis,
                onChange: e => setIfaceField('scheduleProvider', e.target.value),
              }, scheduleOptions.map(x => h('option', { key: x.id, value: x.id }, x.label))),
              h('input', {
                'data-hp-input': '', 'data-hp-world-file': '', type: 'text',
                value: ifaceDraft.worldFile || '', placeholder: 'world.json 的完整路径',
                disabled: dis || (ifaceDraft.scheduleProvider || 'dsh-world') !== 'custom-json',
                title: '选 custom-json 时可填自己的 world.json；dsh-world 固定读世界插件的文件。',
                onChange: e => setIfaceField('worldFile', e.target.value),
              }),
              h('button', {
                'data-hp-btn': '', 'data-hp-save-iface': 'schedule', type: 'button', disabled: dis,
                onClick: () => apply({
                  scheduleProvider: ifaceDraft.scheduleProvider || 'dsh-world',
                  worldFile: ifaceDraft.worldFile || c.worldFile || '',
                }),
              }, busy === 'cfg' ? '保存中…' : '保存作息接口'))),
          h('div', { 'data-hp-kv': '', 'data-hp-schedule-provider': '' },
            h('span', {}, '作息接口：'),
            h('span', {}, scheduleApi.label || 'dsh-world · 世界插件'),
            h('span', {}, scheduleApi.ok ? '已接入' : ('未读到 · ' + (scheduleApi.error || '等待世界插件'))),
            typeof scheduleApi.file === 'string' && scheduleApi.file ? h('code', {}, 'world.json') : null),
          h('div', { 'data-hp-note': '' },
            '当前：' + (scheduleApi.sleeping === true ? '睡觉（隐藏静默）' : (scheduleApi.sleeping === false ? '醒着（在家）' : '等待同步'))
            + (scheduleApi.wake ? (' · 醒 ' + scheduleApi.wake + ' / 睡 ' + scheduleApi.sleep) : '')
            + ' · 来源：' + (scheduleApi.pluginName || '世界插件') + '（' + (scheduleApi.id || 'dsh-world') + '）'),
          h('div', { 'data-hp-field': '' },
            h('label', {}, '心情接口（选择提供方）'),
            h('div', { 'data-hp-combo': '' },
              h('select', {
                'data-hp-select': '', 'data-hp-mood-provider-select': '', value: ifaceDraft.moodProvider || 'dsh-mood', disabled: dis,
                onChange: e => setIfaceField('moodProvider', e.target.value),
              }, moodOptions.map(x => h('option', { key: x.id, value: x.id }, x.label))),
              h('input', {
                'data-hp-input': '', 'data-hp-mood-file': '', type: 'text',
                value: ifaceDraft.moodFile || '', placeholder: 'dsh-mood.json 的完整路径',
                disabled: dis || (ifaceDraft.moodProvider || 'dsh-mood') !== 'custom-json',
                title: '选 custom-json 时可填自己的心情 JSON；dsh-mood 固定读心情插件的状态文件。',
                onChange: e => setIfaceField('moodFile', e.target.value),
              }),
              h('button', {
                'data-hp-btn': '', 'data-hp-save-iface': 'mood', type: 'button', disabled: dis,
                onClick: () => apply({
                  moodProvider: ifaceDraft.moodProvider || 'dsh-mood',
                  moodFile: ifaceDraft.moodFile || c.moodFile || '',
                }),
              }, busy === 'cfg' ? '保存中…' : '保存心情接口'))),
          h('div', { 'data-hp-kv': '', 'data-hp-mood-provider': '' },
            h('span', {}, '心情接口：'),
            h('span', {}, moodProvider.label || 'dsh-mood · 心情插件'),
            h('span', {}, moodApi.ok ? (moodApi.enabled === false ? '已接入 · 自动情绪已关' : '已接入') : ('未读到 · ' + (moodApi.error || '等待心情插件')))),
          h('div', { 'data-hp-note': '', 'data-hp-mood-current': '' },
            moodApi.ok
              ? ('心情插件当前：' + moodApi.label + (moodApi.score !== null && moodApi.score !== undefined ? '（' + moodApi.score + '）' : '')
                + ' → 身体表现：' + moodApi.bodyLabel + '（' + moodApi.bodyMood + '）'
                + (moodApi.appliedAt ? ' · 已同步' : ''))
              : ('心情接口未就绪：' + (moodApi.error || '等待 dsh-mood'))),
          h('div', { 'data-hp-note': '' }, '两个接口都按插件名注册：默认作息读世界插件的 world.json，心情读 dsh-mood 的当前心情；换提供方只需在这里选择，不改身体内核。')),

        h('div', { 'data-hp-card': '' },
          h('div', { 'data-hp-h': '' }, '语音'),
          h('div', { 'data-hp-field': '' },
            h('label', {}, '语音接口（选择提供方）'),
            h('div', { 'data-hp-combo': '' },
              h('select', {
                'data-hp-select': '', 'data-hp-voice-provider': '', value: ifaceDraft.voiceProvider || 'huilan-indexTTS2-8100', disabled: dis,
                onChange: e => {
                  const v = e.target.value
                  const next = Object.assign({}, ifaceDraft, { voiceProvider: v })
                  if (v === 'huilan-indexTTS2-8100') next.ttsUrl = 'http://127.0.0.1:8100'
                  setIface(next)
                },
              }, voiceOptions.map(x => h('option', { key: x.id, value: x.id }, x.label))),
              h('input', {
                'data-hp-input': '', 'data-hp-tts-url': '', type: 'text',
                value: ifaceDraft.ttsUrl || 'http://127.0.0.1:8100', placeholder: 'http://127.0.0.1:8100',
                disabled: dis || (ifaceDraft.voiceProvider || 'huilan-indexTTS2-8100') !== 'custom-index-tts',
                title: '默认由回澜自定义服务管理本地 8100；选自定义接口时可填别的 IndexTTS2 兼容地址。',
                onChange: e => setIfaceField('ttsUrl', e.target.value),
              }),
              h('button', {
                'data-hp-btn': '', 'data-hp-save-iface': 'voice', type: 'button', disabled: dis,
                onClick: () => apply({
                  voiceProvider: ifaceDraft.voiceProvider || 'huilan-indexTTS2-8100',
                  ttsUrl: ifaceDraft.ttsUrl || 'http://127.0.0.1:8100',
                }),
              }, busy === 'cfg' ? '保存中…' : '保存语音接口'))),
          h('div', { 'data-hp-kv': '' },
            h('span', {}, '语音接口：'),
            h('span', {}, (voiceProvider.label || '回澜自定义 · IndexTTS2') + ' · ' + (voiceProvider.url || (ifaceDraft.ttsUrl || '本地 8100'))),
            h('span', {}, workerOk ? '已就绪' : '未就绪'),
            workerOk && st.worker && st.worker.pid ? h('code', {}, 'worker ' + st.worker.pid) : null),
          h('div', { 'data-hp-note': '' }, '所有 TTS 回复只走这里配置的自定义接口，不接微软 SAPI。默认由插件托管本地 IndexTTS2 服务。'),
          h(Row, { label: '回复时朗读', desc: '气泡出来的时候，用我的声音念给你听。' },
            h(Toggle, { checked: c.speakReplies !== false, disabled: dis, onChange: v => apply({ speakReplies: v }) })),
          h(Row, { label: '语音输入模式', desc: '单次＝按热键说一句；常开＝一直听。语音转文字要 DSH 的转写服务在线。' },
            h(Seg, { value: c.voiceMode || 'single', options: [['single', '单次'], ['always', '常开']], disabled: dis, onChange: v => apply({ voiceMode: v }) })),
          h(Row, { label: '语音音量', desc: '只影响身体页里的朗读和预合成台词。' },
            h(Seg, { value: c.voiceVolume, options: VOLUMES, disabled: dis,
              onChange: v => apply({ voiceVolume: v }) })),
          h(Row, { label: '语速', desc: '默认 1×。改完外壳会重载一下。' },
            h(Seg, { value: c.ttsRate || 1, options: RATES.map(r => [r, r + '×']), disabled: dis,
              onChange: v => apply({ ttsRate: v }) })),
          h('div', { 'data-hp-test': '' },
            h('div', { 'data-hp-label': '' }, '让她说一句'),
            h('textarea', {
              'data-hp-textarea': '', rows: 2, value: sayText, placeholder: '想让我说什么？',
              onChange: e => setSayText(e.target.value),
            }),
            h('div', { 'data-hp-testrow': '' },
              h('select', { 'data-hp-select': '', value: sayEmotion, onChange: e => setSayEmotion(e.target.value) },
                EMOTIONS.map(([v, label]) => h('option', { key: v, value: v }, label + '的语气'))),
              h('div', { 'data-hp-grow': '' }),
              h('button', { 'data-hp-btn': '', 'data-primary': '', type: 'button', disabled: dis || !sayText.trim(), onClick: say },
                busy === 'say' ? '送过去了…' : '说出来')))), 

        h('div', { 'data-hp-card': '' },
          h('div', { 'data-hp-h': '' }, '外观'),
          h(Row, { label: '取景', desc: '近景看上半身，全身看整只。' },
            h(Seg, { value: c.fit === 'full' ? 'full' : 'portrait', options: [['portrait', '近景'], ['full', '全身']], disabled: dis, onChange: v => apply({ fit: v }) })),
          h(Row, { label: '气泡位置', desc: '气泡贴在她的哪一边。' },
            h(Seg, { value: c.bubblePos || 'top', options: [['bottom', '底部'], ['top', '顶部'], ['left', '左侧'], ['right', '右侧']], disabled: dis, onChange: v => apply({ bubblePos: v }) })),
          h(Row, { label: '窗口大小', desc: '当前 ' + (c.width || '?') + ' × ' + (c.height || '?') + '。也可以右键她 → 设置里微调。' },
            h('div', { 'data-hp-seg': '' }, SIZES.map(([w, hh, label]) => h('button', {
              key: label, type: 'button', disabled: dis,
              'data-on': Number(c.width) === w && Number(c.height) === hh ? '' : undefined,
              onClick: () => { if (!(Number(c.width) === w && Number(c.height) === hh)) apply({ width: w, height: hh }) },
            }, label)))),
          h(Row, { label: '置顶显示', desc: '让窗口混在别的窗口上面。' },
            h(Toggle, { checked: c.onTop !== false, disabled: dis, onChange: v => apply({ onTop: v }) })),
          h(Row, { label: '贴窗口（启动时）', desc: '启动的时候贴到别的窗口边上，还是记住上次的位置。' },
            h(Seg, { value: c.dock || 'none', options: [['none', '不贴'], ['left', '贴左边'], ['right', '贴右边']], disabled: dis, onChange: v => apply({ dock: v }) })),
          h('details', { 'data-hp-more': '' },
            h('summary', {}, '更多行为'),
            h('div', { 'data-hp-morebody': '' },
              h(Row, { label: '随机小动作', desc: '没有动作轨在播的时候，她闲不住的概率。' },
                h(Seg, { value: c.randomActionChance === undefined ? 0.7 : c.randomActionChance, options: CHANCES, disabled: dis, onChange: v => apply({ randomActionChance: v }) })),
              h(Row, { label: '自说自话', desc: '独处的时候自己找话说。默认关着。' },
                h(Toggle, { checked: selfTalkOn, disabled: dis, onChange: v => apply({ 'selfTalk.enabled': v }) })),
              h(Row, { label: '看屏幕', desc: '开着时，她会隔一阵自己瞅一眼屏幕。默认关着。' },
                h(Seg, { value: screenAuto ? 'auto' : 'off', options: [['off', '关'], ['auto', '自动']], disabled: dis, onChange: v => apply({ 'screenLook.mode': v }) }))))),

        h('div', { 'data-hp-foot': '' },
          h('button', { 'data-hp-btn': '', type: 'button', disabled: dis, onClick: restart },
          busy === 'restart' ? '重载中…' : '重载身体外壳'),
        h('div', { 'data-hp-note': '' }, '互动和语音音量即时生效；外观和闲时行为自动写进 config.json，然后只重载身体外壳。')),
      )
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        const style = document.createElement('style')
        style.setAttribute('data-plugin-css', 'dsh-huilan-pet')
        style.textContent = CSS
        document.head.appendChild(style)
        ctx.effect(() => () => style.remove(), 'dsh-huilan-pet: 设置页样式')

        const slots = (typeof ctx.get === 'function' ? ctx.get('slots') : undefined) || ctx.slots
        if (!slots) return
        slots.inject('settings.section', () => slots.register(
      { name: 'settings.section', id: 'huilan-pet', order: 36, label: '身体' },
          () => h(Panel),
        ))
        ;['conversation.hero.options', 'conversation.session.header.actions'].forEach((name) => {
          slots.inject(name, () => slots.register(
            { name: name, id: 'huilan-pet-body', order: -8 },
            () => h(BodyButton),
          ))
        })
      },
    }
  },
})
