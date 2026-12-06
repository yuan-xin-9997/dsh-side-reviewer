import assert from 'node:assert/strict'
import test from 'node:test'
import { normalizeConfig, routeOf, subagentChatAddress } from '../lib/session.js'

test('composes the canonical Sidebar chat address', () => {
  const address = subagentChatAddress('parent-1', 'child-1')
  assert.equal(address, 'dsh-resource://subagentchat/session/child-1?parent=parent-1&mode=continuable')
  const url = new URL(address)
  assert.equal(url.protocol, 'dsh-resource:')
  assert.equal(url.hostname, 'subagentchat')
  assert.equal(url.pathname, '/session/child-1')
  assert.equal(url.searchParams.get('parent'), 'parent-1')
  assert.equal(url.searchParams.get('mode'), 'continuable')
  assert.equal(subagentChatAddress('p', 'c', 'one-shot').endsWith('mode=one-shot'), true)
})

test('config falls back to the shipped defaults', () => {
  assert.deepEqual(normalizeConfig(undefined), {
    provider: 'spawn',
    mirror: true,
    maxTurns: 60,
    assistantExcerpt: 600,
    maxFiles: 40,
  })
  const custom = normalizeConfig({ provider: 'spawn', mirror: false, maxTurns: 5, assistantExcerpt: 10, maxFiles: 2 })
  assert.equal(custom.mirror, false)
  assert.equal(custom.maxTurns, 5)
  assert.equal(normalizeConfig({ maxTurns: -3, mirror: 'no' }).maxTurns, 60)
  assert.equal(normalizeConfig({ maxTurns: -3, mirror: 'no' }).mirror, true)
})

test('the route label prefers the latest committed request header', () => {
  const agent = {
    options: { provider: 'p', model: 'created-model', reasoningEffort: 'low' },
    session: {
      requestHeader: () => ({ config: { provider: 'p', model: 'deepseek-v4.1-flash', reasoningEffort: 'max' } }),
    },
  }
  const route = routeOf(agent)
  assert.equal(route.model, 'deepseek-v4.1-flash')
  assert.equal(route.reasoningEffort, 'max')
  assert.equal(route.label, 'deepseek-v4.1-flash · max')
})

test('the route label survives an agent without a request header yet', () => {
  const route = routeOf({ options: { provider: 'p', model: 'm' }, session: { requestHeader: () => undefined } })
  assert.equal(route.label, 'm')
  assert.equal(route.reasoningEffort, null)
  assert.equal(routeOf(undefined).label, '')
  assert.equal(routeOf({ session: { requestHeader: () => { throw new Error('not folded') } }, options: {} }).label, '')
})
