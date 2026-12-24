import assert from 'node:assert/strict'
import test from 'node:test'
import { prerequisites, prerequisitesByScope } from './prerequisites.js'

const claude = { label: 'Claude Desktop', httpsOnly: true }
const cli = { label: 'Codex CLI', cli: true }
const ready = { oauthTransportAllowed: true, pwAvailable: true, pwUnavailableReason: null, pwUnavailablePlugin: null }
const check = (method, params) => prerequisites(method, {
  agent: claude, serverUrl: 'https://example.com/mcp', isLocal: false, canUsePassword: true, status: ready, ...params,
})
const summary = (items) => items.map((i) => `${i.met ? '+' : '-'} ${i.title}`)

test('nothing to show when everything is met', () => {
  assert.deepEqual(check('oauth'), [])
  assert.deepEqual(check('password'), [])
  // A CLI agent signs in to a local http:// site fine.
  assert.deepEqual(check('oauth', { agent: cli, isLocal: true, serverUrl: 'http://site.test/mcp' }), [])
})

test('OAuth on a local site offers the application password once', () => {
  const https = check('oauth', { isLocal: true, serverUrl: 'https://site.test/mcp' })
  assert.deepEqual(summary(https), ['- Put your site online', '+ HTTPS is on'])
  assert.equal(https[0].offerPassword, true)

  const http = check('oauth', { isLocal: true, serverUrl: 'http://site.test/mcp' })
  assert.deepEqual(summary(http), ['- Put your site online', '- Turn on HTTPS'])
  assert.deepEqual(http.map((i) => !!i.offerPassword), [true, false])

  const [noPassword] = check('oauth', { isLocal: true, canUsePassword: false })
  assert.equal(noPassword.offerPassword, undefined)
  assert.match(noPassword.detail, /Connect your live site/)
})

test('a public site without HTTPS', () => {
  const params = {
    serverUrl: 'http://example.com/mcp', canUsePassword: false,
    status: { ...ready, oauthTransportAllowed: false, pwAvailable: false, pwUnavailableReason: 'transport' },
  }
  assert.deepEqual(summary(check('oauth', params)), ['- Turn on HTTPS', '+ Your site is online'])
  assert.deepEqual(summary(check('oauth', { ...params, agent: cli })), ['- Turn on HTTPS'])
  assert.deepEqual(summary(check('password', params)), ['- Turn on HTTPS'])
})

test('application passwords turned off', () => {
  const off = (reason, plugin = null) => check('password', { status: { ...ready, pwAvailable: false, pwUnavailableReason: reason, pwUnavailablePlugin: plugin } })
  assert.deepEqual(summary(off('disabled')), ['- Turn on application passwords', '+ HTTPS is on'])
  assert.match(off('disabled')[0].detail, /^A plugin or theme turned them off\./)
  assert.match(off('disabled', 'Wordfence')[0].detail, /^The "Wordfence" plugin turned them off\./)
  assert.match(off('disabled_for_user', 'Wordfence')[0].detail, /turned them off for your account\./)
})

test('only what blocks both methods goes above the tabs', () => {
  const split = (method, params) => {
    const { shared, own } = prerequisitesByScope(method, { agent: claude, isLocal: false, canUsePassword: true, status: ready, ...params })
    return [summary(shared), summary(own)]
  }
  const noHttps = {
    serverUrl: 'http://example.com/mcp', canUsePassword: false,
    status: { ...ready, oauthTransportAllowed: false, pwAvailable: false, pwUnavailableReason: 'transport' },
  }
  assert.deepEqual(split('oauth', noHttps), [['- Turn on HTTPS'], []])
  assert.deepEqual(split('password', noHttps), [['- Turn on HTTPS'], []])
  assert.deepEqual(split('oauth', { ...noHttps, isLocal: true }), [['- Turn on HTTPS'], []])
  // Here the application password works, so HTTPS is only about OAuth.
  const local = { serverUrl: 'http://site.test/mcp', isLocal: true }
  assert.deepEqual(split('oauth', local), [[], ['- Put your site online', '- Turn on HTTPS']])
  assert.deepEqual(split('password', local), [[], []])
})
