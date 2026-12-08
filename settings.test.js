import { test } from 'node:test'
import assert from 'node:assert/strict'
import { forPage, merge, withDefaults } from './settings.js'

test('withDefaults fills in a config saved before settings existed', () => {
  assert.deepEqual(withDefaults({ host: 'https://gitlab.example.com', token: 'abc' }), {
    host: 'https://gitlab.example.com', token: 'abc', claude: true, codex: true, sound: true,
  })
  assert.deepEqual(withDefaults(null), { host: 'https://gitlab.com', token: '', claude: true, codex: true, sound: true })
  // a switch turned off stays off
  assert.equal(withDefaults({ token: 'abc', codex: false }).codex, false)
})

test('merge keeps the saved token when the page sends none', () => {
  const old = withDefaults({ host: 'https://gitlab.com', token: 'saved' })
  assert.equal(merge(old, { sound: false }).token, 'saved')
  assert.equal(merge(old, { token: '  ' }).token, 'saved')
  assert.equal(merge(old, { token: ' new ' }).token, 'new')
})

test('merge changes only what the page sent', () => {
  const old = withDefaults({ token: 'saved', claude: false })
  assert.deepEqual(merge(old, { claude: true, sound: false }), {
    host: 'https://gitlab.com', token: 'saved', claude: true, codex: true, sound: false,
  })
})

test('merge checks the host and the token', () => {
  const old = withDefaults({ token: 'saved' })
  assert.equal(merge(old, { host: 'https://gitlab.example.com/path' }).host, 'https://gitlab.example.com')
  assert.throws(() => merge(old, { host: 'gitlab.example.com' }), /not valid/)
  assert.throws(() => merge(old, { host: 'http://gitlab.example.com' }), /https/)
  assert.throws(() => merge(withDefaults(null), {}), /Token is required/)
})

test('forPage leaves the token out', () => {
  const page = forPage(withDefaults({ token: 'secret', sound: false }))
  assert.deepEqual(page, { host: 'https://gitlab.com', hasToken: true, claude: true, codex: true, sound: false })
  assert.equal(forPage(withDefaults(null)).hasToken, false)
})
