/**
 * Browser half of the side reviewer bundle.
 *
 * This module owns one right-Sidebar page: the review console. The console
 * lists the main conversation's messages, marks one, and starts the reviewer.
 * Two kinds of conversation stay outside this file on purpose — the side
 * conversation and the review itself are child Sessions, rendered and
 * continued by the shipped `subagentchat` Sidebar tab. This module never draws
 * a transcript; it draws the picker that starts one.
 *
 * The module talks to its own Host half over the two routes in `index.js`.
 * `window.__ModuleLoader__` supplies `require('react')`; every other capability
 * arrives through the Cordis client context (`slots`, `locale`, `sidebarRight`,
 * `sidebarRightTabs`).
 */

window.__ModuleLoader__.load({
  id: 'dsh-side-reviewer',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useCallback, useEffect, useMemo, useRef, useState } = React

    /** Bundle identity: also the key this page's body registers under. */
    const ID = 'dsh-side-reviewer'
    /** Page kind the guide card opens. */
    const KIND = 'sidereview'
    /** Locale namespace owned by this module. */
    const NS = 'sideReviewer'
    /** Same-origin route family the Host half serves. */
    const API = 'api/dsh-side-review'
    /** Quiet refresh interval while the pane is visible. */
    const POLL_MS = 8000
    /** How long a success notice stays before it clears itself. */
    const NOTICE_MS = 5000
    /** Changed files one selected message shows before it counts the rest. */
    const FILES_SHOWN = 8

    const ZH = {
      'tab.title': '侧边审查',
      'guide.title': '侧边审查',
      'guide.description': '把主对话的一条消息交给独立会话复核',
      'head.title': '侧边审查',
      'head.refresh': '刷新',
      'head.aux': '打开辅对话',
      'head.aux.create': '开始辅对话',
      'note.isolated': '审查会话与主对话不共享上下文，模型与推理强度跟随主对话，工作目录相同。',
      'list.empty': '主对话还没有可审查的消息。先在主对话里发一条消息，再回到这里。',
      'list.loading': '正在读取主对话…',
      'list.failed': '读取主对话失败',
      'list.retry': '重试',
      'list.noSession': '这个侧边栏没有绑定会话，请在某个会话里打开本页。',
      'row.noPrompt': '（这一轮没有用户消息）',
      'row.answer': '{chars} 字回复',
      'row.tools': '{count} 次工具',
      'row.changes': '{files} 个文件 +{added} −{deleted}',
      'row.notReviewable': '无产出',
      'row.reviewed': '已审查',
      'row.turn': '#{turn}',
      'row.expand': '展开这条消息的详情',
      'detail.prompt': '主对话的指令',
      'detail.answer': '助手的收尾说明',
      'detail.changes': '记录到的文件改动',
      'detail.noAnswer': '（没有留下文字说明）',
      'detail.noChanges': '（没有记录到文件改动）',
      'detail.more': '还有 {count} 个文件未列出',
      'foot.hint': '选中一条消息，再点「审查」。',
      'foot.selected': '已选第 {turn} 条',
      'foot.review': '审查',
      'foot.reviewing': '正在启动审查，新会话会出现在右侧栏…',
      'foot.rereview': '重新审查',
      'foot.rereviewHint': '这条消息已经审查过；「重新审查」会再开一个新会话。',
      'foot.auxing': '正在启动辅对话…',
      'foot.refreshing': '正在刷新…',
      'foot.openReview': '打开审查',
      'notice.reviewStarted': '已启动对第 {turn} 条消息的审查，侧边栏里已经打开审查会话。',
      'notice.auxStarted': '辅对话已就绪，侧边栏里已经打开它。',
      'notice.opened': '已切换到侧边栏的会话标签。',
      'notice.dismiss': '关闭提示',
      'notice.openFailed': '无法打开侧边栏会话：{reason}',
      'error.generic': '请求失败：{reason}',
      'error.noRoute': '侧边栏会话标签不可用（缺少 subagentchat 标签类型）。',
      'error.missing-session': '缺少会话标识。',
      'error.not-live': '主对话不在前台运行：先在主栏打开它，再回来试。',
      'error.no-subagent-service': '这个配置没有 subagent 服务，起不了侧边会话。',
      'error.provider-missing': '配置里的 subagent 后端没有注册，请检查 provider 设置。',
      'error.provider-inherits': '这个 subagent 后端会继承父会话上下文，不适合做审查；请换成 spawn。',
      'error.start-failed': '侧边会话启动失败：{reason}',
      'error.read-failed': '读取会话日志失败：{reason}',
      'error.no-session-query': '缺少 sessionQuery 服务，读不到主对话。',
      'error.no-turn': '主对话里没有这条消息，可能已经被压缩或清理。',
      'error.bad-turn': '消息编号不合法。',
      'error.nothing-to-review': '这条消息没有产出可审：没有回复、没有工具调用、也没有记录到改动。',
      'error.bad-json': '请求内容不是合法 JSON。',
      'error.body-too-large': '请求内容过大。',
      'meta.route': '{route}',
      'meta.cwd': '工作目录 {cwd}',
      'busy.wait': '处理中…',
    }

    const EN = {
      'tab.title': 'Side reviewer',
      'guide.title': 'Side reviewer',
      'guide.description': 'Hand one message to an independent reviewer Session',
      'head.title': 'Side reviewer',
      'head.refresh': 'Refresh',
      'head.aux': 'Open side chat',
      'head.aux.create': 'Start side chat',
      'note.isolated': 'The reviewer shares no context with the main conversation; it runs the same model and reasoning effort in the same working directory.',
      'list.empty': 'Nothing to review yet. Send a message in the main conversation first.',
      'list.loading': 'Reading the main conversation…',
      'list.failed': 'Could not read the main conversation',
      'list.retry': 'Retry',
      'list.noSession': 'This Sidebar pane is not bound to a Session; open this page from a conversation.',
      'row.noPrompt': '(this turn has no user message)',
      'row.answer': '{chars} chars',
      'row.tools': '{count} tools',
      'row.changes': '{files} changed · +{added} −{deleted}',
      'row.notReviewable': 'No output',
      'row.reviewed': 'Reviewed',
      'row.turn': '#{turn}',
      'row.expand': 'Show the details of this message',
      'detail.prompt': 'Instruction',
      'detail.answer': 'Closing note',
      'detail.changes': 'Recorded file changes',
      'detail.noAnswer': '(no written note)',
      'detail.noChanges': '(no file changes recorded)',
      'detail.more': '+{count} more file(s)',
      'foot.hint': 'Select a message, then press Review.',
      'foot.selected': 'Selected message {turn}',
      'foot.review': 'Review',
      'foot.reviewing': 'Starting the review; its Session opens in the Sidebar…',
      'foot.rereview': 'Review again',
      'foot.rereviewHint': 'This message was already reviewed; Review again starts a new Session.',
      'foot.auxing': 'Starting the side chat…',
      'foot.refreshing': 'Refreshing…',
      'foot.openReview': 'Open review',
      'notice.reviewStarted': 'Review of message {turn} started; its Session is open in the Sidebar.',
      'notice.auxStarted': 'The side chat is ready and open in the Sidebar.',
      'notice.opened': 'Switched to the Sidebar conversation tab.',
      'notice.dismiss': 'Dismiss',
      'notice.openFailed': 'Could not open the Sidebar conversation: {reason}',
      'error.generic': 'Request failed: {reason}',
      'error.noRoute': 'The Sidebar conversation tab is unavailable (no subagentchat tab type).',
      'error.missing-session': 'The request carried no Session id.',
      'error.not-live': 'The main conversation is not live: open it in the main column, then retry.',
      'error.no-subagent-service': 'This profile has no subagent service, so a side Session cannot start.',
      'error.provider-missing': 'The configured subagent provider is not registered; check the provider setting.',
      'error.provider-inherits': 'That provider inherits the parent context, which defeats a review; use spawn.',
      'error.start-failed': 'The side Session could not start: {reason}',
      'error.read-failed': 'Could not read the Session log: {reason}',
      'error.no-session-query': 'The sessionQuery service is missing, so the main conversation cannot be read.',
      'error.no-turn': 'The main conversation has no such message; it may have been compacted away.',
      'error.bad-turn': 'The message number is not valid.',
      'error.nothing-to-review': 'That message produced nothing to review: no answer, no tool call and no recorded change.',
      'error.bad-json': 'The request body is not valid JSON.',
      'error.body-too-large': 'The request body is too large.',
      'meta.route': '{route}',
      'meta.cwd': 'Working directory {cwd}',
      'busy.wait': 'Working…',
    }

    // Only theme tokens, never literal colours. `card-fill` and the interaction
    // tokens are the ones the shipped cards and rows use, so this page keeps a
    // visible layer in the light theme too; hover sits under `@media (hover:
    // hover)` because a tap latches `:hover` on touch screens.
    const CSS = [
      // The panel already paints the conversation ground; adding a background
      // here would draw a second, slightly wrong rectangle inside it.
      '.dsr-root{display:flex;flex-direction:column;height:100%;min-height:0;box-sizing:border-box;',
      'color:var(--dsw-alias-label-primary);font-size:13px;line-height:1.5;}',
      '.dsr-head{display:flex;flex-direction:column;gap:6px;padding:14px 16px 8px;}',
      '.dsr-head-row{display:flex;align-items:center;justify-content:space-between;gap:10px;min-width:0;}',
      '.dsr-title{margin:0;font-size:14px;font-weight:600;line-height:1.4;}',
      '.dsr-tools{display:flex;flex:none;gap:6px;}',
      '.dsr-button{appearance:none;display:inline-flex;align-items:center;justify-content:center;gap:6px;',
      'box-sizing:border-box;padding:5px 10px;border:0.5px solid var(--dsw-alias-border-l2);border-radius:8px;',
      'background:var(--dsw-alias-card-fill);color:var(--dsw-alias-label-secondary);font:inherit;font-size:12px;',
      'line-height:1.4;cursor:pointer;transition:background-color 120ms ease;}',
      '@media (hover:hover){.dsr-button:hover:not(:disabled){background:var(--dsw-alias-card-fill-hover);',
      'color:var(--dsw-alias-label-primary);}}',
      '.dsr-button:disabled{opacity:.55;cursor:default;}',
      '.dsr-button[data-primary="true"]{border-color:transparent;color:var(--dsw-alias-label-primary-inverted);',
      'background:var(--dsw-alias-button-primary-fill);}',
      '@media (hover:hover){.dsr-button[data-primary="true"]:hover:not(:disabled){',
      'background:var(--dsw-alias-button-primary-hover);color:var(--dsw-alias-label-primary-inverted);}}',
      '.dsr-button:focus-visible{outline:none;box-shadow:0 0 0 2px var(--dsw-alias-brand-primary);}',
      '.dsr-meta{display:flex;flex-wrap:wrap;gap:2px 10px;min-width:0;padding:0 16px 6px;',
      'color:var(--dsw-alias-label-tertiary);font-size:11px;}',
      '.dsr-meta-text{overflow:hidden;max-width:100%;text-overflow:ellipsis;white-space:nowrap;}',
      '.dsr-note{margin:0;padding:0 16px 10px;color:var(--dsw-alias-label-tertiary);font-size:11px;line-height:1.5;}',
      '.dsr-list{display:flex;flex:1 1 auto;flex-direction:column;gap:6px;min-height:0;overflow-y:auto;padding:0 12px 12px;}',
      '.dsr-row{display:flex;gap:10px;box-sizing:border-box;width:100%;min-width:0;padding:9px 11px;',
      'border:0.5px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-lg);',
      'background:var(--dsw-alias-card-fill);color:inherit;font:inherit;text-align:left;cursor:pointer;}',
      '@media (hover:hover){.dsr-row:hover{background:var(--dsw-alias-card-fill-hover);}}',
      '.dsr-row:focus-visible{outline:none;box-shadow:0 0 0 2px var(--dsw-alias-brand-primary);}',
      '.dsr-row[data-selected="true"]{border-color:var(--dsw-alias-brand-primary);',
      'background:color-mix(in srgb,var(--dsw-alias-brand-primary) 9%,var(--dsw-alias-card-fill));}',
      '.dsr-index{flex:none;min-width:26px;color:var(--dsw-alias-label-tertiary);font-size:11px;padding-top:2px;}',
      '.dsr-body{display:flex;flex:1 1 auto;flex-direction:column;gap:4px;min-width:0;}',
      '.dsr-text{display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;overflow:hidden;',
      'font-size:13px;line-height:1.45;word-break:break-word;}',
      '.dsr-row-meta{display:flex;flex-wrap:wrap;gap:2px 9px;color:var(--dsw-alias-label-tertiary);font-size:11px;}',
      '.dsr-flag{display:inline-flex;flex:none;align-items:center;gap:4px;align-self:flex-start;padding-top:1px;',
      'color:var(--dsw-alias-label-secondary);font-size:10px;line-height:1.6;white-space:nowrap;}',
      '.dsr-dot{flex:none;width:6px;height:6px;border-radius:50%;background:var(--dsw-alias-label-tertiary);}',
      '.dsr-flag[data-kind="reviewed"] .dsr-dot{background:var(--dsw-alias-state-success-primary);}',
      '.dsr-detail{display:flex;flex-direction:column;gap:8px;margin:0 0 4px 36px;padding:10px 12px;',
      'border:0.5px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-lg);',
      'background:var(--dsw-alias-card-fill);}',
      '.dsr-detail-title{margin:0;color:var(--dsw-alias-label-tertiary);font-size:10px;letter-spacing:.02em;}',
      '.dsr-detail-body{margin:0;max-height:min(40vh,320px);overflow:auto;white-space:pre-wrap;',
      'word-break:break-word;font-size:12px;line-height:1.55;}',
      '.dsr-detail-foot{margin:0;color:var(--dsw-alias-label-tertiary);font-size:10px;line-height:1.5;}',
      '.dsr-files{margin:0;padding-left:16px;max-height:132px;overflow:auto;color:var(--dsw-alias-label-secondary);',
      'font-size:11px;line-height:1.6;}',
      '.dsr-files code{overflow-wrap:anywhere;font-family:inherit;color:var(--dsw-alias-label-primary);}',
      '.dsr-empty{display:flex;flex:1;flex-direction:column;align-items:center;justify-content:center;gap:10px;',
      'padding:24px;text-align:center;color:var(--dsw-alias-label-secondary);font-size:12px;line-height:1.55;}',
      '.dsr-error{margin:0;color:var(--dsw-alias-state-error-primary);}',
      '.dsr-foot{display:flex;align-items:center;gap:8px;padding:10px 16px;',
      'border-top:0.5px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1);}',
      '.dsr-foot-text{flex:1 1 auto;min-width:0;color:var(--dsw-alias-label-tertiary);font-size:11px;line-height:1.45;}',
      '.dsr-notice{display:flex;align-items:flex-start;gap:8px;margin:0 16px 8px;padding:7px 10px;',
      'border:0.5px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-lg);',
      'background:var(--dsw-alias-card-fill);color:var(--dsw-alias-label-secondary);font-size:11px;line-height:1.5;}',
      '.dsr-notice-text{flex:1 1 auto;min-width:0;}',
      '.dsr-notice[data-kind="error"] .dsr-notice-text{color:var(--dsw-alias-state-error-primary);}',
      '.dsr-notice-close{flex:none;appearance:none;padding:0 2px;border:0;background:transparent;',
      'color:var(--dsw-alias-label-tertiary);font:inherit;font-size:11px;line-height:1.5;cursor:pointer;}',
      '@media (hover:hover){.dsr-notice-close:hover{color:var(--dsw-alias-label-primary);}}',
      '.dsr-spinner{flex:none;width:12px;height:12px;border-radius:50%;border:1.5px solid var(--dsw-alias-border-l2);',
      'border-top-color:var(--dsw-alias-brand-primary);animation:dsr-spin .9s linear infinite;}',
      '@keyframes dsr-spin{to{transform:rotate(360deg);}}',
      '@media (prefers-reduced-motion:reduce){.dsr-spinner{animation:none;}}',
    ].join('')

    /** The runtime cell the console closure reads; filled by `apply`. */
    const runtime = { ctx: null }

    /**
     * Translate one key, falling back to the shipped Chinese dictionary when
     * the slot does not inject a translator yet.
     * @param {object} props - slot props.
     * @param {string} key - dictionary key.
     * @param {Record<string, string | number>} [variables] - placeholder values.
     * @returns {string} the translated string.
     */
    function tr(props, key, variables) {
      let value
      if (props !== null && props !== undefined && typeof props.t === 'function') {
        try { value = props.t(key) } catch (error) { value = undefined }
      }
      if (typeof value !== 'string' || value.length === 0) value = ZH[key] ?? key
      if (variables === undefined) return value
      return value.replace(/\{(\w+)\}/g, (match, name) => (
        variables[name] === undefined ? match : String(variables[name])
      ))
    }

    /**
     * The guide glyph: a lens over a short transcript.
     * @param {{ size?: number, className?: string }} props - icon props.
     * @returns {object} the SVG element.
     */
    function ReviewGlyph({ size = 20, className } = {}) {
      return h('svg', {
        viewBox: '0 0 24 24',
        width: size,
        height: size,
        className,
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.7,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        'aria-hidden': 'true',
      }, [
        h('circle', { key: 'lens', cx: 10.5, cy: 10.5, r: 7 }),
        h('path', { key: 'handle', d: 'M15.6 15.6 21 21' }),
        h('path', { key: 'line-a', d: 'M7.4 9.1h6.2' }),
        h('path', { key: 'line-b', d: 'M7.4 12.4h4.1' }),
      ])
    }

    /**
     * Format one event timestamp for the row meta.
     * @param {number | null} value - epoch milliseconds.
     * @param {string} locale - locale tag.
     * @returns {string} a short clock label, or an empty string.
     */
    function clockLabel(value, locale) {
      if (!Number.isFinite(value)) return ''
      try {
        const date = new Date(value)
        const today = new Date()
        const sameDay = date.getFullYear() === today.getFullYear()
          && date.getMonth() === today.getMonth()
          && date.getDate() === today.getDate()
        const time = new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit' }).format(date)
        if (sameDay) return time
        const day = new Intl.DateTimeFormat(locale, { month: 'numeric', day: 'numeric' }).format(date)
        return `${day} ${time}`
      } catch (error) {
        return ''
      }
    }

    /** Browser locale tag used by date formatting. */
    function localeTag() {
      try {
        if (typeof navigator !== 'undefined' && typeof navigator.language === 'string') return navigator.language
      } catch (error) { /* ignore */ }
      return 'zh-CN'
    }

    /**
     * Localize one request failure through its Host error code.
     * @param {Function} t - translator.
     * @param {unknown} failure - the thrown failure.
     * @returns {string} the user-facing text.
     */
    function describeFailure(t, failure) {
      const code = failure !== null && failure !== undefined ? failure.code : undefined
      if (typeof code === 'string' && code.length > 0) {
        const key = `error.${code}`
        const text = t(key)
        if (text !== key) {
          return text.replace(/\{reason\}/g, String(failure.message ?? ''))
        }
      }
      return t('error.generic', { reason: String(failure?.message ?? failure) })
    }

    /**
     * One message row plus, while selected, the material the reviewer will read.
     * @param {object} props - row props.
     * @returns {object} the row element.
     */
    function MessageRow({ turn, selected, locale, t, onSelect }) {
      const detailRef = useRef(null)
      useEffect(() => {
        if (selected && detailRef.current !== null && typeof detailRef.current.scrollIntoView === 'function') {
          detailRef.current.scrollIntoView({ block: 'nearest' })
        }
      }, [selected])

      const changes = turn.changes
      const detailId = `dsr-detail-${turn.turn}`
      const meta = []
      const time = clockLabel(turn.startedAt, locale)
      if (time.length > 0) meta.push(h('span', { key: 'time' }, time))
      if (turn.assistant.chars > 0) meta.push(h('span', { key: 'answer' }, t('row.answer', { chars: turn.assistant.chars })))
      if (turn.tools.count > 0) meta.push(h('span', { key: 'tools' }, t('row.tools', { count: turn.tools.count })))
      if (changes !== undefined && changes !== null) {
        meta.push(h('span', { key: 'changes' }, t('row.changes', {
          files: changes.total ?? changes.files.length,
          added: changes.added ?? 0,
          deleted: changes.deleted ?? 0,
        })))
      }

      const flag = turn.review !== null
        ? h('span', { key: 'flag', className: 'dsr-flag', 'data-kind': 'reviewed' }, [
          h('span', { key: 'dot', className: 'dsr-dot', 'aria-hidden': 'true' }),
          t('row.reviewed'),
        ])
        : (turn.reviewable ? null : h('span', { key: 'flag', className: 'dsr-flag', 'data-kind': 'idle' }, [
          h('span', { key: 'dot', className: 'dsr-dot', 'aria-hidden': 'true' }),
          t('row.notReviewable'),
        ]))

      const rows = [
        h('button', {
          key: 'row',
          type: 'button',
          className: 'dsr-row',
          'data-selected': String(selected),
          'aria-pressed': selected,
          'aria-expanded': selected,
          'aria-controls': detailId,
          title: t('row.expand'),
          onClick: () => onSelect(turn.turn),
        }, [
          h('span', { key: 'index', className: 'dsr-index' }, t('row.turn', { turn: turn.turn })),
          h('span', { key: 'body', className: 'dsr-body' }, [
            h('span', { key: 'text', className: 'dsr-text' }, turn.user.excerpt.length > 0 ? turn.user.excerpt : t('row.noPrompt')),
            h('span', { key: 'meta', className: 'dsr-row-meta' }, meta),
          ]),
          flag,
        ]),
      ]

      if (selected) {
        const closing = typeof turn.assistant.closing === 'string' && turn.assistant.closing.length > 0
          ? turn.assistant.closing
          : t('detail.noAnswer')
        const detail = [
          h('p', { key: 'prompt-title', className: 'dsr-detail-title' }, t('detail.prompt')),
          h('p', { key: 'prompt', className: 'dsr-detail-body' }, turn.user.text.length > 0 ? turn.user.text : t('row.noPrompt')),
          h('p', { key: 'answer-title', className: 'dsr-detail-title' }, t('detail.answer')),
          h('p', { key: 'answer', className: 'dsr-detail-body' }, closing),
        ]
        if (changes === undefined || changes === null || changes.files.length === 0) {
          detail.push(h('p', { key: 'no-changes', className: 'dsr-detail-foot' }, t('detail.noChanges')))
        } else {
          const shown = Math.min(changes.files.length, FILES_SHOWN)
          detail.push(h('p', { key: 'changes-title', className: 'dsr-detail-title' }, t('detail.changes')))
          detail.push(h('ul', { key: 'files', className: 'dsr-files' }, changes.files.slice(0, shown).map(file => (
            h('li', { key: file.display }, [
              h('code', { key: 'path' }, file.display),
              h('span', { key: 'marks' }, file.binary === true
                ? ' · binary'
                : file.oversized === true
                  ? ' · oversized'
                  : ` · +${file.added ?? 0} −${file.deleted ?? 0}`),
            ])
          ))))
          const remaining = (changes.total ?? changes.files.length) - shown
          if (remaining > 0) detail.push(h('p', { key: 'more', className: 'dsr-detail-foot' }, t('detail.more', { count: remaining })))
        }
        rows.push(h('div', {
          key: 'detail',
          ref: detailRef,
          id: detailId,
          className: 'dsr-detail',
          role: 'group',
        }, detail))
      }
      return h(React.Fragment, null, rows)
    }

    /**
     * The Sidebar review console.
     * @param {object} props - slot props (`sessionId`, `t`, plus any injected face).
     * @returns {object} the page element.
     */
    function ReviewConsole(props) {
      const sessionId = typeof props.sessionId === 'string' ? props.sessionId : undefined
      const t = useCallback((key, variables) => tr(props, key, variables), [props])
      const [payload, setPayload] = useState(null)
      const [phase, setPhase] = useState(sessionId === undefined ? 'no-session' : 'loading')
      const [error, setError] = useState(null)
      const [selected, setSelected] = useState(null)
      const [busy, setBusy] = useState('')
      const [notice, setNotice] = useState(null)
      const aliveRef = useRef(true)
      const abortRef = useRef(null)

      /** Prompt language follows the UI language, not the browser's primary tag. */
      const promptLocale = useCallback(() => (
        t('tab.title') === EN['tab.title'] ? 'en' : 'zh'
      ), [t])

      const load = useCallback(async (quiet) => {
        if (sessionId === undefined) return
        if (!quiet) setPhase(previous => previous === 'ready' ? previous : 'loading')
        try {
          if (abortRef.current !== null) abortRef.current.abort()
          const controller = new AbortController()
          abortRef.current = controller
          const response = await fetch(`${API}.messages?sessionId=${encodeURIComponent(sessionId)}`, {
            headers: { accept: 'application/json' },
            cache: 'no-store',
            signal: controller.signal,
          })
          const body = await response.json()
          if (!response.ok || body.ok !== true) {
            const failure = new Error(body.error || `HTTP ${response.status}`)
            if (typeof body.code === 'string') failure.code = body.code
            throw failure
          }
          if (!aliveRef.current) return
          setPayload(body)
          setError(null)
          setPhase('ready')
          setSelected(previous => {
            if (previous === null) return null
            return body.turns.some(turn => turn.turn === previous) ? previous : null
          })
        } catch (failure) {
          if (!aliveRef.current || failure?.name === 'AbortError') return
          setError(failure)
          setPhase(previous => previous === 'ready' ? previous : 'error')
        }
      }, [sessionId])

      useEffect(() => {
        aliveRef.current = true
        void load(false)
        return () => {
          aliveRef.current = false
          if (abortRef.current !== null) abortRef.current.abort()
        }
      }, [load])

      useEffect(() => {
        const timer = setInterval(() => {
          if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
          void load(true)
        }, POLL_MS)
        return () => clearInterval(timer)
      }, [load])

      // A success notice is a receipt, not a status line: it clears itself so the
      // list keeps its height. An error stays until the user dismisses it.
      useEffect(() => {
        if (notice === null || notice.kind !== 'ok') return undefined
        const timer = setTimeout(() => { setNotice(null) }, NOTICE_MS)
        return () => clearTimeout(timer)
      }, [notice])

      const openAddress = useCallback((address) => {
        if (typeof address !== 'string' || address.length === 0) return false
        const sidebar = runtime.ctx?.sidebarRight
        if (sidebar === undefined || typeof sidebar.openResource !== 'function') {
          setNotice({ kind: 'error', text: t('error.noRoute') })
          return false
        }
        try {
          sidebar.openResource(address, { kind: 'subagentchat', preferNewPane: true })
          return true
        } catch (failure) {
          setNotice({ kind: 'error', text: t('notice.openFailed', { reason: String(failure?.message ?? failure) }) })
          return false
        }
      }, [t])

      const post = useCallback(async (route, body) => {
        const response = await fetch(`${API}.${route}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', accept: 'application/json' },
          cache: 'no-store',
          body: JSON.stringify(body),
        })
        const parsed = await response.json()
        if (!response.ok || parsed.ok !== true) {
          const failure = new Error(parsed.error || `HTTP ${response.status}`)
          if (typeof parsed.code === 'string') failure.code = parsed.code
          throw failure
        }
        return parsed
      }, [])

      const refresh = useCallback(async () => {
        if (busy !== '') return
        setBusy('refresh')
        try {
          await load(false)
        } finally {
          setBusy('')
        }
      }, [busy, load])

      const startAux = useCallback(async () => {
        if (sessionId === undefined || busy !== '') return
        setBusy('aux')
        setNotice(null)
        try {
          const body = await post('aux', { sessionId, locale: promptLocale() })
          if (openAddress(body.address)) {
            setNotice({ kind: 'ok', text: body.created === true ? t('notice.auxStarted') : t('notice.opened') })
          }
          await load(true)
        } catch (failure) {
          setNotice({ kind: 'error', text: describeFailure(t, failure) })
        } finally {
          setBusy('')
        }
      }, [busy, load, openAddress, post, promptLocale, sessionId, t])

      const startReview = useCallback(async () => {
        if (sessionId === undefined || selected === null || busy !== '') return
        setBusy('review')
        setNotice(null)
        try {
          const body = await post('review', { sessionId, turn: selected, locale: promptLocale() })
          if (openAddress(body.address)) {
            setNotice({ kind: 'ok', text: t('notice.reviewStarted', { turn: selected }) })
          }
          await load(true)
        } catch (failure) {
          setNotice({ kind: 'error', text: describeFailure(t, failure) })
        } finally {
          setBusy('')
        }
      }, [busy, load, openAddress, post, promptLocale, selected, sessionId, t])

      const openLastReview = useCallback(() => {
        if (selected === null) return
        const turn = payload?.turns.find(candidate => candidate.turn === selected)
        if (turn?.review !== null && turn?.review !== undefined) {
          if (openAddress(turn.review.address)) setNotice({ kind: 'ok', text: t('notice.opened') })
        }
      }, [openAddress, payload, selected, t])

      const selectedTurn = useMemo(() => (
        selected === null ? undefined : payload?.turns.find(turn => turn.turn === selected)
      ), [payload, selected])

      const header = h('header', { key: 'head', className: 'dsr-head' }, [
        h('div', { key: 'row', className: 'dsr-head-row' }, [
          h('h2', { key: 'title', className: 'dsr-title' }, t('head.title')),
          h('div', { key: 'tools', className: 'dsr-tools' }, [
            h('button', {
              key: 'refresh',
              type: 'button',
              className: 'dsr-button',
              disabled: busy !== '' || sessionId === undefined,
              'aria-busy': busy === 'refresh',
              onClick: () => { void refresh() },
            }, [
              busy === 'refresh' ? h('span', { key: 'spin', className: 'dsr-spinner', 'aria-hidden': 'true' }) : null,
              busy === 'refresh' ? t('foot.refreshing') : t('head.refresh'),
            ]),
            h('button', {
              key: 'aux',
              type: 'button',
              className: 'dsr-button',
              disabled: busy !== '' || sessionId === undefined,
              'aria-busy': busy === 'aux',
              onClick: () => { void startAux() },
            }, [
              busy === 'aux' ? h('span', { key: 'spin', className: 'dsr-spinner', 'aria-hidden': 'true' }) : null,
              busy === 'aux'
                ? t('foot.auxing')
                : (payload?.aux !== null && payload?.aux !== undefined ? t('head.aux') : t('head.aux.create')),
            ]),
          ]),
        ]),
      ])

      const meta = payload === null ? null : h('div', { key: 'meta', className: 'dsr-meta' }, [
        payload.route?.label
          ? h('span', { key: 'route', className: 'dsr-meta-text' }, t('meta.route', { route: payload.route.label }))
          : null,
        payload.cwd
          ? h('span', { key: 'cwd', className: 'dsr-meta-text' }, t('meta.cwd', { cwd: payload.cwd }))
          : null,
      ])

      const list = h('div', { key: 'list', className: 'dsr-list' }, (() => {
        if (phase === 'no-session') return [h('div', { key: 'empty', className: 'dsr-empty' }, t('list.noSession'))]
        if (phase === 'loading') {
          return [h('div', { key: 'loading', className: 'dsr-empty', role: 'status' }, [
            h('span', { key: 'spin', className: 'dsr-spinner', 'aria-hidden': 'true' }),
            h('span', { key: 'text' }, t('list.loading')),
          ])]
        }
        if (phase === 'error') {
          return [h('div', { key: 'error', className: 'dsr-empty' }, [
            h('p', { key: 'message', className: 'dsr-error' }, `${t('list.failed')} · ${describeFailure(t, error)}`),
            h('button', {
              key: 'retry',
              type: 'button',
              className: 'dsr-button',
              onClick: () => { void refresh() },
            }, t('list.retry')),
          ])]
        }
        const turns = payload?.turns ?? []
        if (turns.length === 0) return [h('div', { key: 'empty', className: 'dsr-empty' }, t('list.empty'))]
        const rows = []
        for (let index = turns.length - 1; index >= 0; index -= 1) {
          const turn = turns[index]
          rows.push(h(MessageRow, {
            key: String(turn.turn),
            turn,
            selected: turn.turn === selected,
            locale: localeTag(),
            t,
            onSelect: value => setSelected(previous => previous === value ? null : value),
          }))
        }
        return rows
      })())

      const reviewed = selectedTurn?.review !== null && selectedTurn?.review !== undefined
      const footText = (() => {
        if (busy === 'review') return t('foot.reviewing')
        if (busy === 'aux') return t('foot.auxing')
        if (selectedTurn === undefined) return t('foot.hint')
        if (selectedTurn.reviewable === false) return `${t('foot.selected', { turn: selected })} · ${t('row.notReviewable')}`
        return reviewed
          ? `${t('foot.selected', { turn: selected })} · ${t('foot.rereviewHint')}`
          : t('foot.selected', { turn: selected })
      })()

      const actions = (() => {
        if (selectedTurn === undefined) {
          return [h('button', {
            key: 'review',
            type: 'button',
            className: 'dsr-button',
            'data-primary': 'true',
            disabled: true,
          }, t('foot.review'))]
        }
        if (selectedTurn.reviewable === false) {
          return [h('button', {
            key: 'review',
            type: 'button',
            className: 'dsr-button',
            'data-primary': 'true',
            disabled: true,
            title: t('error.nothing-to-review'),
          }, t('foot.review'))]
        }
        if (reviewed) {
          return [
            h('button', {
              key: 'open',
              type: 'button',
              className: 'dsr-button',
              'data-primary': 'true',
              disabled: busy !== '',
              onClick: openLastReview,
            }, t('foot.openReview')),
            h('button', {
              key: 'again',
              type: 'button',
              className: 'dsr-button',
              disabled: busy !== '',
              'aria-busy': busy === 'review',
              title: t('foot.rereviewHint'),
              onClick: () => { void startReview() },
            }, busy === 'review' ? t('busy.wait') : t('foot.rereview')),
          ]
        }
        return [h('button', {
          key: 'review',
          type: 'button',
          className: 'dsr-button',
          'data-primary': 'true',
          disabled: busy !== '',
          'aria-busy': busy === 'review',
          onClick: () => { void startReview() },
        }, [
          busy === 'review' ? h('span', { key: 'spin', className: 'dsr-spinner', 'aria-hidden': 'true' }) : null,
          busy === 'review' ? t('busy.wait') : t('foot.review'),
        ])]
      })()

      const foot = h('footer', { key: 'foot', className: 'dsr-foot' }, [
        h('span', { key: 'text', className: 'dsr-foot-text' }, footText),
        ...actions,
      ])

      return h('div', { className: 'dsr-root' }, [
        h('style', { key: 'style' }, CSS),
        header,
        meta,
        h('p', { key: 'isolated', className: 'dsr-note' }, t('note.isolated')),
        notice === null ? null : h('div', {
          key: 'notice',
          className: 'dsr-notice',
          'data-kind': notice.kind,
          role: notice.kind === 'error' ? 'alert' : 'status',
          'aria-live': notice.kind === 'error' ? 'assertive' : 'polite',
        }, [
          h('span', { key: 'text', className: 'dsr-notice-text' }, notice.text),
          h('button', {
            key: 'close',
            type: 'button',
            className: 'dsr-notice-close',
            title: t('notice.dismiss'),
            'aria-label': t('notice.dismiss'),
            onClick: () => setNotice(null),
          }, '×'),
        ]),
        list,
        foot,
      ])
    }

    return {
      /** Browser services this bundle needs before it applies. */
      inject: ['slots', 'locale', 'sidebarRight', 'sidebarRightTabs'],
      /**
       * Register the page kind, its guide card and its body.
       * @param {object} ctx - the client root context.
       */
      apply(ctx) {
        runtime.ctx = ctx
        ctx.effect(() => ctx.locale.register(NS, { zh: ZH, en: EN }), 'side-reviewer: dictionaries')
        const t = ctx.locale.bind(NS)
        ctx.effect(() => ctx.sidebarRightTabs.register({
          id: ID,
          kind: KIND,
          priority: 'extension',
          title: () => t('tab.title'),
          guide: [{
            id: 'review',
            // Sits beside the shipped changed-files and context cards, above the
            // terminal (20) and browser (30) entries.
            order: 17,
            title: () => t('guide.title'),
            description: () => t('guide.description'),
            icon: ReviewGlyph,
          }],
        }), 'side-reviewer: page kind')
        ctx.effect(() => ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register({
          name: 'sidebar.right.pane.tab',
          key: ID,
          locale: NS,
        }, ReviewConsole)), 'side-reviewer: console body')
      },
    }
  },
})
