import assert from 'node:assert/strict'
import test from 'node:test'

/**
 * A tiny hook-capable React double: one render pass, initial state supplied per
 * hook position, effects ignored. Enough to execute the console component and
 * walk the element tree it returns without a DOM or a real renderer.
 */
function fakeReact(states) {
  const index = { value: 0 }
  const next = () => states[index.value++] ?? undefined
  return {
    Fragment: Symbol('Fragment'),
    createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
    useState: (initial) => {
      const supplied = next()
      const value = supplied === undefined ? (typeof initial === 'function' ? initial() : initial) : supplied
      return [value, () => {}]
    },
    useEffect: () => {},
    useMemo: factory => factory(),
    useCallback: callback => callback,
    useRef: value => ({ current: value }),
  }
}

/**
 * Collect element types, class names and text of a rendered tree, calling
 * function components the way a renderer would and skipping stylesheet text.
 */
function collect(node, out = []) {
  if (node === null || node === undefined || node === false) return out
  if (typeof node === 'string' || typeof node === 'number') {
    out.push(String(node))
    return out
  }
  if (Array.isArray(node)) {
    for (const child of node) collect(child, out)
    return out
  }
  if (typeof node !== 'object') return out
  if (typeof node.type === 'function') {
    collect(node.type(node.props ?? {}), out)
    return out
  }
  if (typeof node.type === 'symbol') {
    for (const child of node.children ?? []) collect(child, out)
    return out
  }
  if (typeof node.type === 'string') {
    out.push(node.type)
    if (node.props?.className) out.push(`.${String(node.props.className)}`)
    if (node.type === 'style') return out
    for (const child of node.children ?? []) collect(child, out)
  }
  return out
}

/** The turn payload shape the Host sends. */
function payload() {
  return {
    ok: true,
    sessionId: 'session-main',
    cwd: '/work/app',
    route: { provider: 'p', model: 'deepseek-v4.1-flash', reasoningEffort: 'max', label: 'deepseek-v4.1-flash · max' },
    aux: null,
    turns: [
      {
        turn: 1,
        seq: 0,
        startedAt: Date.now(),
        endedAt: Date.now(),
        reason: 'completed',
        user: { text: '给登录加重试', chars: 6, excerpt: '给登录加重试' },
        assistant: { chars: 12, steps: 2, excerpt: '改好了。', closing: '改好了。', truncated: false },
        tools: { count: 2, names: ['read', 'edit'] },
        changes: { total: 1, added: 33, deleted: 6, files: [{ display: 'src/login.ts', added: 33, deleted: 6 }] },
        reviewable: true,
        review: null,
      },
      {
        turn: 2,
        seq: 9,
        startedAt: Date.now(),
        endedAt: null,
        reason: null,
        user: { text: '再跑测试', chars: 4, excerpt: '再跑测试' },
        assistant: { chars: 0, steps: 1, excerpt: '', closing: '', truncated: false },
        tools: { count: 0, names: [] },
        changes: undefined,
        reviewable: false,
        review: null,
      },
    ],
  }
}

async function loadConsole({ states }) {
  globalThis.window = { __ModuleLoader__: { load: definition => { globalThis.__captured = definition } } }
  await import('../client.js')
  const definition = globalThis.__captured
  let component
  const plugin = definition.factory(() => fakeReact(states))
  const dictionaries = {}
  const ctx = {
    effect: body => body(),
    locale: {
      register: (namespace, dicts) => {
        for (const [locale, dict] of Object.entries(dicts)) dictionaries[locale] = dict
        return () => {}
      },
      bind: () => key => dictionaries.zh?.[key] ?? key,
    },
    sidebarRightTabs: { register: () => () => {} },
    slots: {
      inject: (name, callback) => callback(),
      register: (options, component_) => {
        if (options.name === 'sidebar.right.pane.tab') component = component_
        return () => {}
      },
    },
  }
  plugin.apply(ctx)
  // The real slot injects the same translator the locale service binds; the
  // component resolves placeholder variables itself.
  return props => component({ ...props, t: key => dictionaries.zh?.[key] ?? key })
}

test('the console renders its ready state with rows, details and the review action', async () => {
  const component = await loadConsole({
    // Hook order: payload, phase, error, selected, busy, notice.
    states: [payload(), 'ready', null, 1, '', null],
  })
  const tree = component({ sessionId: 'session-main' })
  const tokens = collect(tree).join('|')
  assert.match(tokens, /\.dsr-root/)
  assert.match(tokens, /\.dsr-row/)
  assert.match(tokens, /\.dsr-detail/)
  assert.match(tokens, /给登录加重试/)
  assert.match(tokens, /src\/login\.ts/)
  assert.match(tokens, /deepseek-v4\.1-flash · max/)
  assert.match(tokens, /审查/)
})

test('the console renders an empty state instead of a broken list', async () => {
  const component = await loadConsole({
    states: [{ ...payload(), turns: [] }, 'ready', null, null, '', null],
  })
  const tokens = collect(component({ sessionId: 'session-main' })).join('|')
  assert.match(tokens, /主对话还没有可审查的消息/)
  assert.doesNotMatch(tokens, /\.dsr-detail/)
})

test('the console renders an error state with a retry action', async () => {
  const component = await loadConsole({
    states: [null, 'error', { message: 'boom', code: 'read-failed' }, null, '', null],
  })
  const tokens = collect(component({ sessionId: 'session-main' })).join('|')
  assert.match(tokens, /读取主对话失败/)
  assert.match(tokens, /读取会话日志失败/)
  assert.match(tokens, /重试/)
})

test('a reviewed message offers opening the review instead of a new request', async () => {
  const reviewed = payload()
  reviewed.turns[0].review = { childId: 'child-1', address: 'dsh-resource://x', launchedAt: 1 }
  const component = await loadConsole({ states: [reviewed, 'ready', null, 1, '', null] })
  const tokens = collect(component({ sessionId: 'session-main' })).join('|')
  assert.match(tokens, /打开审查/)
  assert.match(tokens, /重新审查/)
})

test('a message with nothing to review keeps a disabled Review button', async () => {
  const component = await loadConsole({ states: [payload(), 'ready', null, 2, '', null] })
  const tree = component({ sessionId: 'session-main' })
  const buttons = []
  const walk = (node) => {
    if (node === null || node === undefined) return
    if (Array.isArray(node)) { for (const child of node) walk(child); return }
    if (typeof node !== 'object') return
    if (typeof node.type === 'function') { walk(node.type(node.props ?? {})); return }
    if (node.type === 'button') buttons.push(node)
    for (const child of node.children ?? []) walk(child)
  }
  walk(tree)
  const review = buttons.find(button => button.children.some(child => child === '审查'))
  assert.notEqual(review, undefined)
  assert.equal(review.props.disabled, true)
})

test('a pane without a Session explains itself', async () => {
  const component = await loadConsole({ states: [] })
  const tokens = collect(component({})).join('|')
  assert.match(tokens, /这个侧边栏没有绑定会话/)
})
