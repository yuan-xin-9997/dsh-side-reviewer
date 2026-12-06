import assert from 'node:assert/strict'
import test from 'node:test'

/** The definition the browser module table receives from this bundle. */
let captured

/**
 * A React double: enough for registration-time wiring, no rendering.
 * @returns {object} the module table's React.
 */
function fakeReact() {
  return {
    createElement: (type, props, ...children) => ({ type, props, children }),
    Fragment: Symbol('Fragment'),
    useState: value => [typeof value === 'function' ? value() : value, () => {}],
    useEffect: () => {},
    useMemo: factory => factory(),
    useCallback: callback => callback,
    useRef: value => ({ current: value }),
  }
}

test('the browser half registers its locale, page kind, guide card and body', async () => {
  globalThis.window = { __ModuleLoader__: { load: definition => { captured = definition } } }
  await import('../client.js')
  assert.notEqual(captured, undefined)
  assert.equal(captured.id, 'dsh-side-reviewer')

  const plugin = captured.factory(name => {
    assert.equal(name, 'react')
    return fakeReact()
  })

  assert.deepEqual(plugin.inject, ['slots', 'locale', 'sidebarRight', 'sidebarRightTabs'])

  const dictionaries = {}
  const tabs = []
  const registrations = []
  const injections = []
  const ctx = {
    effect: body => body(),
    locale: {
      register: (namespace, dicts) => {
        assert.equal(namespace, 'sideReviewer')
        for (const [locale, dict] of Object.entries(dicts)) dictionaries[locale] = dict
        return () => {}
      },
      bind: () => key => dictionaries.zh[key],
    },
    sidebarRightTabs: {
      register: (definition) => {
        tabs.push(definition)
        return () => {}
      },
    },
    slots: {
      inject: (name, callback) => {
        injections.push(name)
        return callback()
      },
      register: (options, component) => {
        registrations.push({ options, component })
        return () => {}
      },
    },
  }

  plugin.apply(ctx)

  assert.deepEqual(Object.keys(dictionaries).sort(), ['en', 'zh'])
  assert.equal(injections[0], 'sidebar.right.pane.tab')

  assert.equal(tabs.length, 1)
  const definition = tabs[0]
  assert.equal(definition.id, 'dsh-side-reviewer')
  assert.equal(definition.kind, 'sidereview')
  assert.equal(definition.title(), '侧边审查')
  assert.equal(definition.guide.length, 1)
  const entry = definition.guide[0]
  assert.equal(entry.id, 'review')
  assert.equal(typeof entry.order, 'number')
  assert.equal(entry.title(), '侧边审查')
  assert.match(entry.description(), /独立会话/)
  assert.equal(typeof entry.icon, 'function')

  assert.equal(registrations.length, 1)
  const registration = registrations[0]
  assert.equal(registration.options.name, 'sidebar.right.pane.tab')
  assert.equal(registration.options.key, definition.id)
  assert.equal(registration.options.locale, 'sideReviewer')
  assert.equal(typeof registration.component, 'function')
})

test('the English dictionary covers every key the Chinese one defines', async () => {
  const plugin = captured.factory(() => fakeReact())
  const dictionaries = {}
  const ctx = {
    effect: body => body(),
    locale: {
      register: (namespace, dicts) => {
        for (const [locale, dict] of Object.entries(dicts)) dictionaries[locale] = dict
        return () => {}
      },
      bind: () => key => key,
    },
    sidebarRightTabs: { register: () => () => {} },
    slots: { inject: (name, callback) => callback(), register: () => () => {} },
  }
  plugin.apply(ctx)
  const missing = Object.keys(dictionaries.zh).filter(key => dictionaries.en[key] === undefined)
  assert.deepEqual(missing, [])
  const extra = Object.keys(dictionaries.en).filter(key => dictionaries.zh[key] === undefined)
  assert.deepEqual(extra, [])
})
