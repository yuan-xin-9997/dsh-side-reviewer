import assert from 'node:assert/strict'
import test from 'node:test'
import { foldTurns, isReviewable, textOf, toolCallsOf, turnView } from '../lib/turns.js'

/** One raw event with a plausible envelope. */
function event(seq, type, data) {
  return { type, seq, time: 1_700_000_000_000 + seq, data }
}

/** A two-turn conversation with one injected context message and one edit. */
function conversation() {
  return [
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
          { type: 'text', text: '先看看现在的实现。' },
          { type: 'tool-call', id: 'c1', name: 'read', arguments: '{}' },
        ],
      },
    }),
    event(3, 'assistant/message', {
      turn: 1,
      step: 2,
      message: {
        role: 'assistant',
        source: { kind: 'model', provider: 'p', model: 'm' },
        content: [
          { type: 'tool-call', id: 'c2', name: 'edit', arguments: '{}' },
          { type: 'text', text: '改好了，顺手补了一条重试测试。' },
        ],
      },
    }),
    event(4, 'turn/end', { turn: 1, reason: { kind: 'completed' } }),
    event(5, 'workspace/changes', { turn: 1 }),
    event(6, 'turn/start', { turn: 2 }),
    // Injected context is a user-role message with a producer-owned kind; it is
    // not something the user said and must not appear as a prompt.
    event(7, 'user/message', {
      role: 'user',
      source: { kind: 'dsh-agent-instructions', form: 'instructions' },
      content: [{ type: 'text', text: '<AGENTS.md>' }],
    }),
    event(8, 'user/message', {
      role: 'user',
      source: { kind: 'user' },
      content: [{ type: 'text', text: '再跑一下测试' }],
    }),
  ]
}

test('folds top-level turns and ignores injected context', () => {
  const turns = foldTurns(conversation(), { maxTurns: 10 })
  assert.equal(turns.length, 2)
  const [first, second] = turns
  assert.equal(first.turn, 1)
  assert.equal(first.user.text, '把登录改成可重试的')
  assert.equal(first.assistant.text, '先看看现在的实现。\n\n改好了，顺手补了一条重试测试。')
  assert.equal(first.assistant.closing, '改好了，顺手补了一条重试测试。')
  assert.equal(first.assistant.steps, 2)
  assert.equal(first.tools.count, 2)
  assert.deepEqual(first.tools.names, ['read', 'edit'])
  assert.equal(first.changesSeq, 5)
  assert.equal(first.reason, 'completed')
  assert.equal(second.turn, 2)
  assert.equal(second.user.text, '再跑一下测试')
  assert.equal(second.assistant.chars, 0)
  assert.equal(second.changesSeq, null)
})

test('keeps the newest turns when the bound is smaller than the log', () => {
  const turns = foldTurns(conversation(), { maxTurns: 1 })
  assert.equal(turns.length, 1)
  assert.equal(turns[0].turn, 2)
})

test('a turn with no answer is not reviewable until something was produced', () => {
  const [first, second] = foldTurns(conversation(), { maxTurns: 10 })
  assert.equal(isReviewable(first), true)
  assert.equal(isReviewable(second), false)
  assert.equal(isReviewable({ ...second, changes: { files: [], total: 1, added: 2, deleted: 0 } }), true)
})

test('wire view trims long assistant text and keeps the prompt', () => {
  const long = 'x'.repeat(900)
  const turns = foldTurns([
    event(0, 'turn/start', { turn: 1 }),
    event(1, 'user/message', { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'hi' }] }),
    event(2, 'assistant/message', {
      turn: 1,
      step: 1,
      message: { role: 'assistant', source: { kind: 'model' }, content: [{ type: 'text', text: long }] },
    }),
  ], { maxTurns: 5 })
  const view = turnView(turns[0], { assistantExcerpt: 10 })
  assert.equal(view.assistant.chars, 900)
  assert.equal(view.assistant.excerpt, `${'x'.repeat(10)}…`)
  assert.equal(view.assistant.truncated, true)
  assert.equal(view.user.text, 'hi')
  assert.equal(view.user.excerpt, 'hi')
})

test('unrelated events and malformed payloads are ignored', () => {
  const turns = foldTurns([
    event(0, 'session/title', { title: 'x' }),
    { type: 'turn/start', seq: 1, time: 1, data: null },
    event(2, 'assistant/message', { turn: 4, step: 1, message: { role: 'assistant', content: [] } }),
    null,
  ], { maxTurns: 5 })
  assert.equal(turns.length, 0)
})

test('text and tool-call extraction tolerate unknown blocks', () => {
  assert.equal(textOf([{ type: 'text', text: ' a ' }, { type: 'reasoning', text: 'b' }, { type: 'text', text: 'c' }]), 'a\nc')
  assert.deepEqual(toolCallsOf([{ type: 'tool-call', name: 'bash' }, { type: 'text' }, { type: 'tool-call', name: 'write' }]), ['bash', 'write'])
  assert.equal(textOf(undefined), '')
  assert.deepEqual(toolCallsOf(null), [])
})
