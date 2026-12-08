import { test } from 'node:test'
import assert from 'node:assert/strict'
import { forPage, merge, reviewer, withDefaults } from './settings.js'

test('withDefaults fills in a config saved before settings existed', () => {
  assert.deepEqual(withDefaults({ host: 'https://gitlab.example.com', token: 'abc' }), {
    host: 'https://gitlab.example.com', token: 'abc', claude: true, codex: true, preferred: 'claude', auto: true, sound: true,
  })
  assert.deepEqual(withDefaults(null), { host: 'https://gitlab.com', token: '', claude: true, codex: true, preferred: 'claude', auto: true, sound: true })
  // automatic reviews are on unless you turned them off
  assert.equal(withDefaults({ token: 'abc', auto: false }).auto, false)
  // a switch turned off stays off
  assert.equal(withDefaults({ token: 'abc', codex: false }).codex, false)
  assert.equal(withDefaults({ token: 'abc', preferred: 'codex' }).preferred, 'codex')
  // a name we do not know (hand-edited config, or a tool we dropped) falls back to the default
  assert.equal(withDefaults({ token: 'abc', preferred: 'gemini' }).preferred, 'claude')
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
    host: 'https://gitlab.com', token: 'saved', claude: true, codex: true, preferred: 'claude', auto: true, sound: false,
  })
  assert.equal(merge(old, { auto: false }).auto, false)
})

test('reviewer picks the tool an automatic review runs', () => {
  assert.equal(reviewer(withDefaults({ token: 'saved' })), 'claude')
  assert.equal(reviewer(withDefaults({ token: 'saved', preferred: 'codex' })), 'codex')
  // the preferred tool is turned off, so the other one does the review
  assert.equal(reviewer(withDefaults({ token: 'saved', preferred: 'codex', codex: false })), 'claude')
  assert.equal(reviewer(withDefaults({ token: 'saved', claude: false })), 'codex')
  // nothing to review with
  assert.equal(reviewer(withDefaults({ token: 'saved', claude: false, codex: false })), null)
})

test('merge takes the preferred reviewer, and keeps it when that tool is turned off', () => {
  const old = withDefaults({ token: 'saved' })
  assert.equal(merge(old, { preferred: 'codex' }).preferred, 'codex')
  assert.equal(merge(old, { preferred: 'nonsense' }).preferred, 'claude')
  // the preference survives the tool being off, so turning it back on restores it
  assert.equal(merge(withDefaults({ token: 'saved', preferred: 'codex' }), { codex: false }).preferred, 'codex')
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
  assert.deepEqual(page, { host: 'https://gitlab.com', hasToken: true, claude: true, codex: true, preferred: 'claude', auto: true, sound: false })
  assert.equal(forPage(withDefaults(null)).hasToken, false)
})
