/**
 * Host half of the side reviewer bundle.
 *
 * The browser half owns the right-Sidebar tab, the message list and the
 * Review button. This half owns the only two things a browser cannot do:
 * reading another Session's durable log, and starting the independent child
 * Sessions that watch and review it.
 *
 * Why a child Session instead of a chat drawn by this plugin:
 *
 * - A child Session is a real Session: its own log, model route, tools,
 *   approvals and persistence, rendered and continued by the shipped right
 *   Sidebar chat tab. Nothing here re-implements a conversation.
 * - It shares no context with the main conversation, because it is a fresh
 *   Session seeded only with the single prompt this file writes.
 * - It shares the working directory, because the spawn provider inherits the
 *   parent's directory unless a request names another one.
 * - It inherits the main conversation's current provider, model and reasoning
 *   effort, because `startActivation` merges the parent's latest request route
 *   into the child options when the request passes none. Passing options would
 *   replace that inheritance, so this file deliberately does not.
 *
 * The side conversation is not a copy of the main transcript: what it "sees" is
 * what this file mirrors into it, one compact `recall` record per main message,
 * plus the primer that describes the arrangement. That is the whole point of
 * the feature — an outside reader with its own context, not a second view of
 * the same one.
 */

import {
  buildAuxPrimer, buildReviewPrompt, mirrorRecord, resolveLanguage,
} from './lib/prompt.js'
import { normalizeConfig, routeOf, subagentChatAddress } from './lib/session.js'
import { foldTurns, isReviewable, textOf, turnView } from './lib/turns.js'

/** Route family served to this bundle's browser half. */
const ROUTE_BASE = '/api/dsh-side-review'

/** Rejected request bodies above this size. */
const MAX_BODY_BYTES = 256 * 1024

/** Mirrored records kept in the primer that opens the side conversation. */
const PRIMER_TURNS = 12

/** Tab labels the child Sessions carry into the main conversation's catalog. */
const LABELS = {
  aux: { zh: '侧边对话', en: 'Side conversation' },
  review: { zh: '审查', en: 'Review' },
}

/** The Host services this half cannot work without. */
export const inject = ['agents', 'connection', 'sessionQuery']

/**
 * Register the Sidebar console's routes and the mirror that feeds the side
 * conversation.
 * @param ctx - the Host context.
 * @param config - this row's config.
 */
export function apply(ctx, config) {
  const settings = normalizeConfig(config)
  const connection = ctx.connection
  const register = connection !== undefined && connection.fetch !== undefined
    && typeof connection.fetch.register === 'function'
    ? connection.fetch.register.bind(connection.fetch)
    : undefined
  if (register === undefined) {
    ctx.logger?.warn?.('side-reviewer: the Host connection service exposes no fetch route registry')
    return
  }

  /** Per main-Session state, keyed by the main Session id. */
  const sides = new Map()
  /** Abort controllers this plugin owns, so unload stops what it started. */
  const controllers = new Set()

  const stateFor = (sessionId) => {
    let state = sides.get(sessionId)
    if (state === undefined) {
      state = {
        aux: null,
        reviews: new Map(),
        cache: null,
        language: 'zh',
        activeTurn: null,
        pendingAux: null,
        recovered: false,
      }
      sides.set(sessionId, state)
    }
    return state
  }

  const route = (name, methods, handler) => ctx.effect(() => register({
    path: `${ROUTE_BASE}.${name}`,
    methods,
    requestBody: 'buffered',
    fetch: request => guard(async () => handler(request)),
  }), `side-reviewer: ${name} route`)

  route('messages', ['GET'], async (request) => {
    const url = new URL(request.url ?? '/', 'http://dsh.local')
    const sessionId = url.searchParams.get('sessionId')
    if (sessionId === null || sessionId.length === 0) throw new HttpError(400, 'missing-session', 'missing sessionId')
    const state = stateFor(sessionId)
    const snapshot = await readSnapshot(ctx, settings, sessionId, state)
    return json({
      ok: true,
      sessionId,
      cwd: snapshot.cwd,
      route: snapshot.route,
      aux: describeChild(sessionId, state.aux),
      turns: snapshot.turns.map(turn => ({
        ...turnView(turn, { assistantExcerpt: settings.assistantExcerpt }),
        changes: turn.changes,
        reviewable: isReviewable(turn),
        review: describeChild(sessionId, state.reviews.get(turn.turn)),
      })),
    })
  })

  route('aux', ['POST'], async (request) => {
    const body = await readJson(request)
    const sessionId = requireSessionId(body)
    const language = resolveLanguage(body.locale)
    const state = stateFor(sessionId)
    state.language = language
    // One side conversation per main Session: reopening it returns the same
    // child, even after that child went cold, because the shipped chat tab can
    // restore and continue it.
    if (state.aux !== null) return json({ ok: true, created: false, ...describeChild(sessionId, state.aux) })
    if (state.pendingAux !== null) return state.pendingAux.then(value => json({ ok: true, created: false, ...value }))
    const parent = requireParentAgent(ctx, sessionId)
    const creating = (async () => {
      const snapshot = await readSnapshot(ctx, settings, sessionId, state)
      const primer = buildAuxPrimer({ language, cwd: snapshot.cwd, mirror: primerMirror(snapshot, language) })
      const started = await startChild(ctx, settings, controllers, {
        parent,
        label: LABELS.aux[language],
        text: primer,
      })
      const record = {
        childId: started.childId,
        address: subagentChatAddress(sessionId, started.childId),
        activation: started.activation,
        controller: started.controller,
        launchedAt: Date.now(),
      }
      state.aux = record
      return describeChild(sessionId, record)
    })()
    state.pendingAux = creating
    try {
      const value = await creating
      return json({ ok: true, created: true, ...value })
    } finally {
      state.pendingAux = null
    }
  })

  route('review', ['POST'], async (request) => {
    const body = await readJson(request)
    const sessionId = requireSessionId(body)
    const turnNumber = Number(body.turn)
    if (!Number.isSafeInteger(turnNumber)) throw new HttpError(400, 'bad-turn', 'turn must be an integer')
    const language = resolveLanguage(body.locale)
    const parent = requireParentAgent(ctx, sessionId)
    const state = stateFor(sessionId)
    const snapshot = await readSnapshot(ctx, settings, sessionId, state)
    const turn = snapshot.turns.find(candidate => candidate.turn === turnNumber)
    if (turn === undefined) throw new HttpError(404, 'no-turn', `the main conversation has no message #${turnNumber}`)
    if (!isReviewable(turn)) {
      throw new HttpError(
        409,
        'nothing-to-review',
        'that message produced nothing to review: no answer, no tool call and no recorded file change',
      )
    }
    const prompt = buildReviewPrompt({
      language,
      cwd: snapshot.cwd,
      route: snapshot.route.label,
      turn,
    })
    const started = await startChild(ctx, settings, controllers, {
      parent,
      label: `${LABELS.review[language]} #${turn.turn}`,
      text: prompt,
    })
    const record = {
      childId: started.childId,
      address: subagentChatAddress(sessionId, started.childId),
      activation: started.activation,
      controller: started.controller,
      launchedAt: Date.now(),
    }
    state.reviews.set(turn.turn, record)
    // A reviewer is a one-shot task: release its activation once it settles so
    // repeated reviews never exhaust the tree's live-child budget. The Session
    // itself stays durable, so the tab keeps working and a follow-up prompt
    // restores the child on demand.
    releaseWhenSettled(record, controllers)
    return json({ ok: true, ...describeChild(sessionId, record) })
  })

  if (settings.mirror) {
    ctx.effect(() => ctx.on('session/event', (session, event) => {
      // Only Sessions this plugin already watches have state; every other
      // Session in the process is ignored without allocating anything.
      const state = sides.get(session.id)
      if (state === undefined) return
      try {
        mirrorEvent(ctx, state, event)
      } catch (error) {
        ctx.logger?.warn?.(`side-reviewer: could not mirror a main-conversation message: ${messageOf(error)}`)
      }
    }), 'side-reviewer: mirror the main conversation')
  }

  // Closing a main Session in the UI disposes its state here: the side
  // conversation exists only to watch that Session.
  ctx.effect(() => ctx.on('session/disposed', (session) => {
    const state = sides.get(session.id)
    if (state === undefined) return
    sides.delete(session.id)
    stopRecord(state.aux)
    for (const record of state.reviews.values()) stopRecord(record)
  }), 'side-reviewer: forget a closed main Session')

  ctx.effect(() => () => {
    for (const controller of controllers) controller.abort()
    controllers.clear()
    for (const state of sides.values()) {
      stopRecord(state.aux)
      for (const record of state.reviews.values()) stopRecord(record)
    }
    sides.clear()
  }, 'side-reviewer: stop children on unload')
}

/**
 * Read the main Session's log and fold it into reviewable messages.
 *
 * The fold is cached until the log length changes, so the console can poll
 * without re-walking every event of a long conversation.
 * @param {object} ctx - Host context.
 * @param {object} settings - normalized config.
 * @param {string} sessionId - the main Session.
 * @param {object} state - that Session's plugin state.
 * @returns {Promise<{ cwd: string, route: object, turns: object[] }>} the snapshot.
 */
async function readSnapshot(ctx, settings, sessionId, state) {
  const query = ctx.sessionQuery
  if (query === undefined || typeof query.readSession !== 'function') {
    throw new HttpError(503, 'no-session-query', 'the sessionQuery service is unavailable, so the main conversation cannot be read')
  }
  let log
  try {
    log = await query.readSession(sessionId)
  } catch (error) {
    throw new HttpError(502, 'read-failed', messageOf(error))
  }
  const count = Array.isArray(log.events) ? log.events.length : 0
  if (state.cache !== null && state.cache.count === count && state.cache.maxTurns === settings.maxTurns) {
    return state.cache.snapshot
  }
  const agent = ctx.agents.get(sessionId)
  const route = routeOf(agent)
  const cwd = workingDirectoryOf(ctx, agent, log)
  const turns = foldTurns(log.events, { maxTurns: settings.maxTurns })
    .map(turn => ({ ...turn, changes: changesOf(ctx, settings, sessionId, turn) }))
  const snapshot = { cwd, route, turns }
  state.cache = { count, maxTurns: settings.maxTurns, snapshot }
  return snapshot
}

/**
 * The main Session's effective working directory.
 * @param {object} ctx - Host context.
 * @param {unknown} agent - the live agent, when it exists.
 * @param {object} log - the `readSession` snapshot.
 * @returns {string} the directory, or an empty string when nothing declares one.
 */
function workingDirectoryOf(ctx, agent, log) {
  try {
    if (agent !== undefined && agent !== null && typeof ctx.workingDirectory?.get === 'function') {
      const value = ctx.workingDirectory.get(agent.session)
      if (typeof value === 'string' && value.length > 0) return value
    }
  } catch (error) {
    // Fall through to the persisted header.
  }
  const cwd = log?.session?.cwd
  return typeof cwd === 'string' ? cwd : ''
}

/**
 * Read one turn's recorded workspace summary, when the recorder kept one.
 * @param {object} ctx - Host context.
 * @param {object} settings - normalized config.
 * @param {string} sessionId - the main Session.
 * @param {object} turn - one folded turn.
 * @returns {object | undefined} the changed-file summary.
 */
function changesOf(ctx, settings, sessionId, turn) {
  if (turn.changesSeq === null) return undefined
  const service = typeof ctx.get === 'function' ? ctx.get('workspaceChanges') : undefined
  if (service === undefined || typeof service.summary !== 'function') return undefined
  let summary
  try {
    summary = service.summary(sessionId, turn.changesSeq)
  } catch (error) {
    return undefined
  }
  if (summary === undefined || summary === null) return undefined
  const files = Array.isArray(summary.files) ? summary.files.slice(0, settings.maxFiles) : []
  return {
    total: summary.total,
    added: summary.added,
    deleted: summary.deleted,
    files: files.map(file => ({
      path: file.path,
      display: file.display,
      added: file.added,
      deleted: file.deleted,
      binary: file.binary === true,
      oversized: file.oversized === true,
    })),
  }
}

/**
 * The primer's transcript: the last few turns of the main conversation.
 * @param {{ turns: object[] }} snapshot - the folded snapshot.
 * @param {'zh' | 'en'} language - prompt language.
 * @returns {string[]} one record per message.
 */
function primerMirror(snapshot, language) {
  const records = []
  for (const turn of snapshot.turns.slice(-PRIMER_TURNS)) {
    if (turn.user.text.length > 0) records.push(mirrorRecord({ language, role: 'user', turn: turn.turn, text: turn.user.text }))
    if (turn.assistant.text.length > 0) records.push(mirrorRecord({ language, role: 'assistant', turn: turn.turn, text: turn.assistant.text }))
  }
  return records
}

/**
 * Start one child Session on the main conversation's behalf.
 * @param {object} ctx - Host context.
 * @param {object} settings - normalized config.
 * @param {Set<AbortController>} controllers - plugin-owned cancellation handles.
 * @param {{ parent: object, label: string, text: string }} input - the child request.
 * @returns {Promise<{ childId: string, activation: object, controller: AbortController }>} the started child.
 */
async function startChild(ctx, settings, controllers, { parent, label, text }) {
  const subagents = typeof ctx.get === 'function' ? ctx.get('subagents') : undefined
  if (subagents === undefined || typeof subagents.startActivation !== 'function') {
    throw new HttpError(503, 'no-subagent-service', 'this profile composes no subagent service, so a side Session cannot be started')
  }
  const providerName = settings.provider
  const provider = typeof subagents.getProvider === 'function' ? subagents.getProvider(providerName) : undefined
  if (typeof subagents.getProvider === 'function' && provider === undefined) {
    throw new HttpError(503, 'provider-missing', `subagent provider "${providerName}" is not registered in this profile`)
  }
  if (provider !== undefined && provider.inheritsParentContext === true) {
    throw new HttpError(
      503,
      'provider-inherits',
      `subagent provider "${providerName}" inherits the parent's context, which defeats a review; configure a fresh-context provider such as "spawn"`,
    )
  }
  const controller = new AbortController()
  controllers.add(controller)
  try {
    const activation = await subagents.startActivation({
      provider: providerName,
      label,
      prompt: [{ type: 'text', text }],
      parent,
      signal: controller.signal,
      // `caller` keeps the result out of the main conversation: the user asked
      // for an outside reader, not for delegation notices in their transcript.
      delivery: 'caller',
    })
    return { childId: String(activation.childId), activation, controller }
  } catch (error) {
    controllers.delete(controller)
    throw new HttpError(502, 'start-failed', messageOf(error))
  }
}

/**
 * Mirror one main-conversation message into the side conversation.
 * @param {object} ctx - Host context.
 * @param {object} state - the main Session's plugin state.
 * @param {object} event - the committed event.
 */
function mirrorEvent(ctx, state, event) {
  if (state.aux === null) return
  const data = event.data ?? {}
  if (event.type === 'turn/start' && Number.isSafeInteger(data.turn)) {
    state.activeTurn = data.turn
    return
  }
  let role
  let text
  if (event.type === 'user/message') {
    // A human prompt is `source.kind === 'user'`; injected context and other
    // producers' user-role messages are not things the user said.
    if (data.source?.kind !== 'user') return
    role = 'user'
    text = textOf(data.content)
  } else if (event.type === 'assistant/message') {
    role = 'assistant'
    text = textOf(data.message?.content)
  } else {
    return
  }
  if (typeof text !== 'string' || text.length === 0) return
  const agent = ctx.agents.get(state.aux.childId)
  if (agent === undefined || typeof agent.inject !== 'function') return
  const turn = Number.isSafeInteger(data.turn) ? data.turn : state.activeTurn
  agent.inject({
    content: [{ type: 'text', text: mirrorRecord({ language: state.language, role, turn: turn ?? 0, text }) }],
    // `recall` is the Harness vocabulary for material lifted out of another
    // Session's log, so the Chat renders these as context rather than as
    // something the user typed here.
    source: { kind: 'dsh-side-review', form: 'recall' },
  })
}

/**
 * Release one child activation after its first turn settles.
 * @param {object} record - the child record.
 * @param {Set<AbortController>} controllers - plugin-owned cancellation handles.
 */
function releaseWhenSettled(record, controllers) {
  const result = record.activation?.result
  if (result === undefined || result === null || typeof result.then !== 'function') return
  void result.then(() => {
    controllers.delete(record.controller)
    return record.activation.dispose?.()
  }).catch(() => {
    controllers.delete(record.controller)
  })
}

/**
 * Stop one child record and forget its handles.
 * @param {object | null} record - the child record, when one exists.
 */
function stopRecord(record) {
  if (record === null || record === undefined) return
  try { record.controller?.abort() } catch (error) { /* already settled */ }
  try { void record.activation?.dispose?.() } catch (error) { /* already settled */ }
}

/**
 * Describe one child for the browser.
 * @param {string} sessionId - the main Session.
 * @param {object | null} record - the child record.
 * @returns {{ childId: string, address: string, launchedAt: number } | null} the wire shape.
 */
function describeChild(sessionId, record) {
  if (record === null || record === undefined) return null
  return {
    childId: record.childId,
    address: record.address ?? subagentChatAddress(sessionId, record.childId),
    launchedAt: record.launchedAt ?? null,
  }
}

/**
 * Require a live main-conversation agent.
 * @param {object} ctx - Host context.
 * @param {string} sessionId - the main Session.
 * @returns {object} the live agent.
 */
function requireParentAgent(ctx, sessionId) {
  const agent = ctx.agents.get(sessionId)
  if (agent === undefined) {
    throw new HttpError(409, 'not-live', 'the main conversation is not live in this Harness process; open it in the main column and retry')
  }
  return agent
}

/**
 * Read the `sessionId` of a request body.
 * @param {unknown} body - parsed request body.
 * @returns {string} the Session id.
 */
function requireSessionId(body) {
  const sessionId = body !== null && typeof body === 'object' ? body.sessionId : undefined
  if (typeof sessionId !== 'string' || sessionId.length === 0) throw new HttpError(400, 'missing-session', 'missing sessionId')
  return sessionId
}

/**
 * One JSON response.
 * @param {unknown} body - JSON-serializable payload.
 * @param {number} status - HTTP status.
 * @returns {Response} the response.
 */
function json(body, status) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  })
}

/**
 * Run a handler and turn a refusal into JSON.
 * @param {() => Promise<Response>} handler - the route body.
 * @returns {Promise<Response>} the response.
 */
async function guard(handler) {
  try {
    return await handler()
  } catch (error) {
    if (error instanceof HttpError) return json({ ok: false, code: error.code, error: error.message }, error.status)
    return json({ ok: false, code: 'internal', error: messageOf(error) }, 500)
  }
}

/** One refusal with an HTTP status. */
class HttpError extends Error {
  /**
   * @param {number} status - HTTP status to answer with.
   * @param {string} code - stable reason code the browser half localizes.
   * @param {string} message - developer-facing reason.
   */
  constructor(status, code, message) {
    super(message)
    this.name = 'HttpError'
    this.status = status
    this.code = code
  }
}

/**
 * Read a bounded JSON request body.
 * @param {Request} request - the incoming request.
 * @returns {Promise<unknown>} the parsed body.
 */
async function readJson(request) {
  const text = await request.text()
  if (Buffer.byteLength(text, 'utf8') > MAX_BODY_BYTES) throw new HttpError(413, 'body-too-large', 'the request body is too large')
  if (text.trim().length === 0) return {}
  try {
    return JSON.parse(text)
  } catch (error) {
    throw new HttpError(400, 'bad-json', 'the request body is not valid JSON')
  }
}

/**
 * An error's message, defensively.
 * @param {unknown} error - anything thrown.
 * @returns {string} a readable message.
 */
function messageOf(error) {
  try {
    return error !== null && error !== undefined && error.message !== undefined ? String(error.message) : String(error)
  } catch (failure) {
    return 'unknown error'
  }
}
