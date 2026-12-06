import assert from 'node:assert/strict'
import test from 'node:test'
import {
  buildAuxPrimer, buildReviewPrompt, changesBlock, mirrorRecord, resolveLanguage,
} from '../lib/prompt.js'

const turn = {
  turn: 3,
  user: { text: '给登录加上重试', chars: 7 },
  assistant: { text: '已改成三次指数退避重试。', chars: 13 },
  changes: {
    total: 2,
    added: 40,
    deleted: 6,
    files: [
      { display: 'src/login.ts', added: 33, deleted: 6 },
      { display: 'test/login.test.ts', added: 7, deleted: 0 },
    ],
  },
}

test('resolves the prompt language from a locale tag', () => {
  assert.equal(resolveLanguage('en-US'), 'en')
  assert.equal(resolveLanguage('EN'), 'en')
  assert.equal(resolveLanguage('zh-CN'), 'zh')
  assert.equal(resolveLanguage(undefined), 'zh')
  assert.equal(resolveLanguage(42), 'zh')
})

test('the review prompt carries the instruction, the note, the files and the read-only rule', () => {
  const prompt = buildReviewPrompt({
    language: 'zh',
    cwd: '/work/app',
    route: 'deepseek-v4.1-flash · max',
    turn,
  })
  assert.match(prompt, /给登录加上重试/)
  assert.match(prompt, /已改成三次指数退避重试。/)
  assert.match(prompt, /src\/login\.ts` \+33 −6/)
  assert.match(prompt, /test\/login\.test\.ts/)
  assert.match(prompt, /共 2 个文件，\+40 −6/)
  assert.match(prompt, /\/work\/app/)
  assert.match(prompt, /deepseek-v4\.1-flash · max/)
  assert.match(prompt, /不要修改、创建或删除任何文件/)
  assert.match(prompt, /结论：通过 \/ 需要修改 \/ 有风险/)
})

test('the English review prompt says the same things in English', () => {
  const prompt = buildReviewPrompt({ language: 'en', cwd: '/work/app', route: 'm · max', turn })
  assert.match(prompt, /You are an independent reviewer/)
  assert.match(prompt, /Do not create, modify or delete any file/)
  assert.match(prompt, /Verdict: pass \/ needs changes \/ risky/)
  assert.match(prompt, /`src\/login\.ts` \+33 −6/)
})

test('a turn without a note or recorded changes says so instead of inventing one', () => {
  const prompt = buildReviewPrompt({
    language: 'en',
    cwd: '',
    route: '',
    turn: { turn: 1, user: { text: '' }, assistant: { text: '' }, changes: undefined },
  })
  assert.match(prompt, /the matching user instruction was not found/)
  assert.match(prompt, /this turn left no written note/)
  assert.match(prompt, /no file changes were recorded/)
  assert.match(prompt, /\(unknown\)/)
})

test('changed-file rendering reports binary and oversized entries', () => {
  const block = changesBlock({
    language: 'en',
    changes: {
      total: 3,
      added: 1,
      deleted: 2,
      files: [
        { display: 'a.png', binary: true },
        { display: 'b.bin', oversized: true },
        { display: 'c.js', added: 1, deleted: 2 },
      ],
    },
  })
  assert.match(block, /`a\.png` binary/)
  assert.match(block, /`b\.bin` oversized/)
  assert.match(block, /`c\.js` \+1 −2/)
})

test('the side-chat primer states the isolation rule and carries the mirror', () => {
  const primer = buildAuxPrimer({
    language: 'zh',
    cwd: '/work/app',
    mirror: ['[主对话 #1 · 用户] 先看下 README'],
  })
  assert.match(primer, /不共享上下文/)
  assert.match(primer, /\/work\/app/)
  assert.match(primer, /\[主对话 #1 · 用户\] 先看下 README/)
})

test('the primer says so when there is nothing to mirror yet', () => {
  const primer = buildAuxPrimer({ language: 'en', cwd: '/w', mirror: [] })
  assert.match(primer, /none yet/)
})

test('mirrored records are clipped and labelled per role', () => {
  const record = mirrorRecord({ language: 'en', role: 'assistant', turn: 2, text: 'y'.repeat(4000) })
  assert.match(record, /^\[Main conversation #2 · assistant\] /)
  assert.ok(record.length < 760)
  assert.match(record, /…$/)
  const zh = mirrorRecord({ language: 'zh', role: 'user', turn: 4, text: '  hello\n\nworld  ' })
  assert.equal(zh, '[主对话 #4 · 用户] hello world')
})
