import assert from 'node:assert/strict'
import test from 'node:test'
import { apply } from '../index.js'

/** One raw event with a plausible envelope. */
function event(seq, type, data, time = 1_700_000_000_000 + seq) {
  return { type, seq, time, data }
}

const MAIN = 'session-main'

/** A two-turn main conversation; the first turn produced a changed file. */
function log() {
  return {
    session: { id: MAIN, cwd: '/work/app' },
    inheritedEventCount: 0,
    events: [
      event(0, 'turn/start', { turn: 1 }),
      event(1, 'user/message', {
        role: 'user',
        source: { kind: 'user' },
        content: [{ type: 'text', text: '把登录改成可重试的' }],
      }),
      event(2, 'assistant/message', {
        turn: 1,
        step: 1,
        message: {
          role: 'assistant',
          source: { kind: 'model', provider: 'p', model: 'm' },
          content: [
            { type: 'tool-call', id: 'c1', name: 'edit', arguments: '{}' },
            { type: 'text', text: '改好了，加了三次指数退避重试。' },
          ],
        },
      }),
      event(3, 'turn/end', { turn: 1, reason: { kind: 'completed' } }),
      event(4, 'workspace/changes', { turn: 1 }),
      event(5, 'turn/start', { turn: 2 }),
      event(6, 'user/message', {
        role: 'user',
        source: { kind: 'user' },
        content: [{ type: 'text', text: '再跑一下测试' }],
      }),
      event(7, 'assistant/message', {
        turn: 2,
        step: 1,
        message: { role: 'assistant', source: { kind: 'model' }, content: [] },
      }),
      event(8, 'turn/end', { turn: 2, reason: { kind: 'completed' } }),
    ],
  }
}

/**
 * A Host context double carrying only what the plugin touches.
 * @param {{ live?: boolean, subagents?: object }} [options] - overrides.
 */
function createHost({ live = true, subagents } = {}) {
  const routes = new Map()
  const listeners = new Map()
  const injections = []
  const changesSummary = {
    turn: 1,
    cwd: '/work/app',
    files: [{ path: 'src/login.ts', display: 'src/login.ts', added: 33, deleted: 6 }],
    total: 1,
    added: 33,
    deleted: 6,
  }
  const agent = {
    options: { provider: 'p', model: 'created-model', reasoningEffort: 'low' },
    session: {
      id: MAIN,
      requestHeader: () => ({ config: { provider: 'p', model: 'deepseek-v4.1-flash', reasoningEffort: 'max' } }),
    },
    inject: payload => { injections.push(payload) },
  }
  // The side conversation's own Agent is what receives mirrored records; in the
  // real Host it was registered by the subagent manager.
  const childAgent = { session: { id: 'child-1' }, inject: payload => { injections.push(payload) } }
  const started = []
  const runtime = subagents ?? {
    getProvider: name => (name === 'spawn' ? { name: 'spawn', inheritsParentContext: false } : undefined),
    startActivation: async (spec) => {
      started.push(spec)
      return {
        childId: `child-${started.length}`,
        messageId: `message-${started.length}`,
        result: Promise.resolve({ stopReason: 'completed' }),
        dispose: async () => {},
      }
    },
  }
  const ctx = {
    logger: { warn: () => {}, info: () => {} },
    connection: {
      fetch: {
        register: route => {
          routes.set(route.path, route)
          return () => routes.delete(route.path)
        },
      },
    },
    agents: {
      get: (id) => {
        if (id === MAIN) return live ? agent : undefined
        return String(id).startsWith('child-') ? childAgent : undefined
      },
    },
    sessionQuery: {
      readSession: async (id) => {
        if (id !== MAIN) throw new Error(`no session ${id}`)
        return log()
      },
    },
    workingDirectory: { get: () => '/work/app' },
    get: name => (name === 'subagents' ? runtime : name === 'workspaceChanges'
      ? { summary: () => changesSummary }
      : undefined),
    effect: (body) => body(),
    on: (name, listener) => {
      listeners.set(name, listener)
      return () => listeners.delete(name)
    },
  }
  apply(ctx, { provider: 'spawn' })
  return { routes, listeners, injections, started, agent }
}

/**
 * Call one registered route the way the connection carrier does.
 * @param {Map<string, object>} routes - registered routes.
 * @param {string} name - route suffix.
 * @param {{ method?: string, body?: unknown }} [options] - request shape.
 * @returns {Promise<{ status: number, body: any }>} the parsed answer.
 */
async function call(routes, name, options = {}) {
  const route = routes.get(`/api/dsh-side-review.${name}`)
  assert.notEqual(route, undefined, `route ${name} is registered`)
  assert.ok(route.methods.includes(options.method ?? 'GET'))
  const url = options.body === undefined
    ? `http://host/api/dsh-side-review.${name}?sessionId=${options.query ?? MAIN}`
    : `http://host/api/dsh-side-review.${name}`
  const request = new Request(url, {
    method: options.method ?? 'GET',
    ...(options.body === undefined ? {} : { body: JSON.stringify(options.body), headers: { 'content-type': 'application/json' } }),
  })
  const response = await route.fetch(request)
  return { status: response.status, body: await response.json() }
}

test('the three routes exist and reject a missing Session id', async () => {
  const { routes } = createHost()
  assert.deepEqual([...routes.keys()].sort(), [
    '/api/dsh-side-review.aux',
    '/api/dsh-side-review.messages',
    '/api/dsh-side-review.review',
  ])
  const missing = await call(routes, 'messages', { query: '' })
  assert.equal(missing.status, 400)
  assert.equal(missing.body.ok, false)
})

test('the message list folds turns, labels the route and reads recorded changes', async () => {
  const { routes } = createHost()
  const { status, body } = await call(routes, 'messages')
  assert.equal(status, 200)
  assert.equal(body.ok, true)
  assert.equal(body.cwd, '/work/app')
  assert.equal(body.route.label, 'deepseek-v4.1-flash · max')
  assert.equal(body.turns.length, 2)
  assert.equal(body.turns[0].user.text, '把登录改成可重试的')
  assert.equal(body.turns[0].changes.total, 1)
  assert.equal(body.turns[0].changes.files[0].display, 'src/login.ts')
  assert.equal(body.turns[0].reviewable, true)
  assert.equal(body.turns[1].reviewable, false)
  assert.equal(body.aux, null)
})

test('an unknown Session id is refused, not invented', async () => {
  const { routes } = createHost()
  const { status, body } = await call(routes, 'messages', { query: 'someone-else' })
  assert.equal(status, 502)
  assert.equal(body.ok, false)
  assert.equal(body.code, 'read-failed')
})

test('the side conversation starts once, inherits the route and receives the primer', async () => {
  const { routes, started } = createHost()
  const first = await call(routes, 'aux', { method: 'POST', body: { sessionId: MAIN, locale: 'zh-CN' } })
  assert.equal(first.status, 200)
  assert.equal(first.body.created, true)
  assert.equal(first.body.childId, 'child-1')
  assert.equal(
    first.body.address,
    'dsh-resource://subagentchat/session/child-1?parent=session-main&mode=continuable',
  )
  assert.equal(started.length, 1)
  const spec = started[0]
  assert.equal(spec.provider, 'spawn')
  assert.equal(spec.label, '侧边对话')
  assert.equal(spec.delivery, 'caller')
  assert.equal(spec.parent.session.id, MAIN)
  // Inheritance is the whole point: no agentOptions means the manager merges the
  // parent's current provider, model and reasoning effort into the child.
  assert.equal('agentOptions' in spec, false)
  assert.equal('cwd' in spec, false)
  const primer = spec.prompt[0].text
  assert.match(primer, /不共享上下文/)
  assert.match(primer, /\/work\/app/)
  assert.match(primer, /\[主对话 #1 · 用户\] 把登录改成可重试的/)

  const second = await call(routes, 'aux', { method: 'POST', body: { sessionId: MAIN, locale: 'zh-CN' } })
  assert.equal(second.body.created, false)
  assert.equal(second.body.childId, 'child-1')
  assert.equal(started.length, 1)
})

test('main-conversation messages are mirrored into the live side conversation', async () => {
  const { routes, listeners, injections } = createHost()
  await call(routes, 'aux', { method: 'POST', body: { sessionId: MAIN, locale: 'zh-CN' } })
  const listener = listeners.get('session/event')
  assert.equal(typeof listener, 'function')
  listener({ id: MAIN }, event(9, 'turn/start', { turn: 3 }))
  listener({ id: MAIN }, event(10, 'user/message', {
    role: 'user',
    source: { kind: 'user' },
    content: [{ type: 'text', text: '顺手把日志也加上' }],
  }))
  listener({ id: MAIN }, event(11, 'user/message', {
    role: 'user',
    source: { kind: 'dsh-agent-instructions', form: 'instructions' },
    content: [{ type: 'text', text: '<AGENTS.md>' }],
  }))
  assert.equal(injections.length, 1)
  assert.equal(injections[0].source.kind, 'dsh-side-review')
  assert.equal(injections[0].source.form, 'recall')
  assert.match(injections[0].content[0].text, /^\[主对话 #3 · 用户\] 顺手把日志也加上$/)
  // A Session this plugin does not watch is ignored without allocating state.
  listener({ id: 'other-session' }, event(12, 'user/message', {
    role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'x' }],
  }))
  assert.equal(injections.length, 1)
})

test('review starts an independent child with the recorded material and a read-only rule', async () => {
  const { routes, started } = createHost()
  const { status, body } = await call(routes, 'review', { method: 'POST', body: { sessionId: MAIN, turn: 1, locale: 'zh-CN' } })
  assert.equal(status, 200)
  assert.equal(body.ok, true)
  assert.equal(body.childId, 'child-1')
  assert.equal(started.length, 1)
  const spec = started[0]
  assert.equal(spec.label, '审查 #1')
  assert.equal('agentOptions' in spec, false)
  const prompt = spec.prompt[0].text
  assert.match(prompt, /把登录改成可重试的/)
  assert.match(prompt, /改好了，加了三次指数退避重试。/)
  assert.match(prompt, /src\/login\.ts` \+33 −6/)
  assert.match(prompt, /不要修改、创建或删除任何文件/)
})

test('review refuses a turn that produced nothing, and an unknown turn', async () => {
  const { routes } = createHost()
  const empty = await call(routes, 'review', { method: 'POST', body: { sessionId: MAIN, turn: 2 } })
  assert.equal(empty.status, 409)
  assert.equal(empty.body.code, 'nothing-to-review')
  assert.match(empty.body.error, /nothing to review/)
  const unknown = await call(routes, 'review', { method: 'POST', body: { sessionId: MAIN, turn: 99 } })
  assert.equal(unknown.status, 404)
})

test('review refuses a parent that is not live', async () => {
  const { routes } = createHost({ live: false })
  const { status, body } = await call(routes, 'review', { method: 'POST', body: { sessionId: MAIN, turn: 1 } })
  assert.equal(status, 409)
  assert.equal(body.code, 'not-live')
  assert.match(body.error, /not live/)
})

test('a provider that inherits parent context is refused', async () => {
  const { routes } = createHost({
    subagents: {
      getProvider: () => ({ name: 'fork', inheritsParentContext: true }),
      startActivation: async () => { throw new Error('must not start') },
    },
  })
  const { status, body } = await call(routes, 'review', { method: 'POST', body: { sessionId: MAIN, turn: 1 } })
  assert.equal(status, 503)
  assert.equal(body.code, 'provider-inherits')
  assert.match(body.error, /inherits the parent's context/)
})

test('a failed start is reported without leaking the child', async () => {
  const { routes } = createHost({
    subagents: {
      getProvider: () => ({ name: 'spawn' }),
      startActivation: async () => { throw new Error('capacity exhausted') },
    },
  })
  const { status, body } = await call(routes, 'review', { method: 'POST', body: { sessionId: MAIN, turn: 1 } })
  assert.equal(status, 502)
  assert.equal(body.code, 'start-failed')
  assert.match(body.error, /capacity exhausted/)
})

test('a malformed body is refused before any service work', async () => {
  const { routes } = createHost()
  const route = routes.get('/api/dsh-side-review.review')
  const response = await route.fetch(new Request('http://host/api/dsh-side-review.review', {
    method: 'POST',
    body: '{not json',
  }))
  assert.equal(response.status, 400)
  assert.equal((await response.json()).code, 'bad-json')
})
