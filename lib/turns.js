/**
 * Fold one Session's raw event log into the reviewable messages the Sidebar
 * console lists.
 *
 * The fold is pure and reads only the event types this plugin understands, so a
 * newer Harness may add event types without breaking it, and `node --test` can
 * exercise it without a running Harness. Nothing here touches a filesystem, a
 * service, or the clock.
 *
 * A "message" in this plugin means one top-level turn of the main conversation:
 * the prompt a human typed, the assistant's replies and tool calls for that
 * turn, and (when the workspace recorder kept one) the changed-file summary for
 * the same turn. Synthetic user-role messages such as injected context are not
 * prompts and are skipped.
 */

/**
 * Text of one message content array.
 * @param {unknown} content - message content blocks.
 * @returns {string} the joined text of every text block.
 */
export function textOf(content) {
  if (!Array.isArray(content)) return ''
  const parts = []
  for (const block of content) {
    if (block !== null && typeof block === 'object' && block.type === 'text' && typeof block.text === 'string') {
      const text = block.text.trim()
      if (text.length > 0) parts.push(text)
    }
  }
  return parts.join('\n')
}

/**
 * Tool names requested by one assistant message.
 * @param {unknown} content - assistant message content blocks.
 * @returns {string[]} tool names in declaration order.
 */
export function toolCallsOf(content) {
  if (!Array.isArray(content)) return []
  const names = []
  for (const block of content) {
    if (block !== null && typeof block === 'object' && block.type === 'tool-call' && typeof block.name === 'string') {
      names.push(block.name)
    }
  }
  return names
}

/**
 * Normalize a turn-end reason to a short machine word.
 * @param {unknown} reason - the event's `reason` payload.
 * @returns {string | null} a short kind, or null when the log carries none.
 */
export function reasonOf(reason) {
  if (reason === null || reason === undefined) return null
  if (typeof reason === 'string') return reason
  if (typeof reason === 'object' && typeof reason.kind === 'string') return reason.kind
  return null
}

/**
 * Whether a folded turn produced anything a reviewer can look at.
 * @param {object} turn - one folded turn.
 * @returns {boolean} whether the turn carries an answer, a tool call, or a change.
 */
export function isReviewable(turn) {
  return turn.assistant.chars > 0 || turn.tools.count > 0 || turn.changes !== undefined
}

/**
 * Fold a Session's raw events into top-level turns.
 * @param {readonly object[]} events - raw `SessionEvent` records in log order.
 * @param {{ maxTurns?: number }} [options] - how many trailing turns to keep.
 * @returns {object[]} turns in log order, oldest first.
 */
export function foldTurns(events, options = {}) {
  const maxTurns = Number.isSafeInteger(options.maxTurns) && options.maxTurns > 0 ? options.maxTurns : 60
  /** @type {Map<number, object>} */
  const buckets = new Map()
  let activeTurn = null

  const bucketFor = (turn) => {
    let bucket = buckets.get(turn)
    if (bucket === undefined) {
      bucket = {
        turn,
        startSeq: null,
        startedAt: null,
        endedAt: null,
        reason: null,
        userTexts: [],
        assistantTexts: [],
        closingText: '',
        assistantSteps: 0,
        toolNames: [],
        changesSeq: null,
      }
      buckets.set(turn, bucket)
    }
    return bucket
  }

  for (const event of events) {
    if (event === null || typeof event !== 'object') continue
    const data = event.data
    if (data === null || typeof data !== 'object') continue
    switch (event.type) {
      case 'turn/start': {
        if (!Number.isSafeInteger(data.turn)) break
        activeTurn = data.turn
        const bucket = bucketFor(data.turn)
        if (bucket.startSeq === null) bucket.startSeq = event.seq
        if (bucket.startedAt === null) bucket.startedAt = event.time
        break
      }
      case 'user/message': {
        // Only a human prompt (or an SDK caller's user-role prompt) starts a
        // message here; injected context is logged with a producer-owned kind.
        if (data.source === null || typeof data.source !== 'object' || data.source.kind !== 'user') break
        const turn = activeTurn
        if (turn === null) break
        const text = textOf(data.content)
        if (text.length === 0) break
        const bucket = bucketFor(turn)
        bucket.userTexts.push(text)
        break
      }
      case 'assistant/message': {
        const turn = Number.isSafeInteger(data.turn) ? data.turn : activeTurn
        if (turn === null) break
        const message = data.message
        const content = message !== null && typeof message === 'object' ? message.content : undefined
        const bucket = bucketFor(turn)
        bucket.assistantSteps += 1
        for (const name of toolCallsOf(content)) bucket.toolNames.push(name)
        const text = textOf(content)
        if (text.length > 0) {
          bucket.assistantTexts.push(text)
          // The last assistant message of the turn is what the user reads as the
          // closing note; the earlier ones are progress narration.
          bucket.closingText = text
        }
        break
      }
      case 'turn/end': {
        if (!Number.isSafeInteger(data.turn)) break
        const bucket = bucketFor(data.turn)
        bucket.endedAt = event.time
        bucket.reason = reasonOf(data.reason)
        break
      }
      case 'workspace/changes': {
        // The recorder announces one top-level turn's changed-file summary
        // after the turn closed; the summary itself stays on the Host and is
        // addressed by this event's sequence number.
        if (!Number.isSafeInteger(data.turn)) break
        bucketFor(data.turn).changesSeq = event.seq
        break
      }
      default:
        break
    }
  }

  const folded = []
  for (const bucket of buckets.values()) {
    const userText = bucket.userTexts.join('\n\n')
    const assistantText = bucket.assistantTexts.join('\n\n')
    if (userText.length === 0 && assistantText.length === 0 && bucket.toolNames.length === 0) continue
    folded.push({
      turn: bucket.turn,
      seq: bucket.startSeq,
      startedAt: bucket.startedAt,
      endedAt: bucket.endedAt,
      reason: bucket.reason,
      user: { text: userText, chars: userText.length },
      assistant: {
        text: assistantText,
        chars: assistantText.length,
        steps: bucket.assistantSteps,
        closing: bucket.closingText,
      },
      tools: { count: bucket.toolNames.length, names: [...new Set(bucket.toolNames)] },
      changesSeq: bucket.changesSeq,
    })
  }
  folded.sort((left, right) => left.turn - right.turn)
  return folded.slice(-maxTurns)
}

/**
 * Trim one folded turn to the shape the browser console renders.
 * @param {object} turn - one folded turn.
 * @param {{ assistantExcerpt?: number }} [options] - assistant excerpt bound.
 * @returns {object} the wire shape.
 */
export function turnView(turn, options = {}) {
  const limit = Number.isSafeInteger(options.assistantExcerpt) ? options.assistantExcerpt : 600
  const truncated = turn.assistant.text.length > limit
  const assistant = truncated ? `${turn.assistant.text.slice(0, limit)}…` : turn.assistant.text
  return {
    turn: turn.turn,
    seq: turn.seq,
    startedAt: turn.startedAt,
    endedAt: turn.endedAt,
    reason: turn.reason,
    user: {
      text: turn.user.text,
      chars: turn.user.chars,
      excerpt: turn.user.text.length > 240 ? `${turn.user.text.slice(0, 240)}…` : turn.user.text,
    },
    assistant: {
      chars: turn.assistant.chars,
      steps: turn.assistant.steps,
      excerpt: assistant,
      closing: turn.assistant.closing,
      truncated,
    },
    tools: turn.tools,
    changes: turn.changes,
  }
}
