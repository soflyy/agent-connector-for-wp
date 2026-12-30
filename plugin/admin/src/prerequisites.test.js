import assert from 'node:assert/strict'
import test from 'node:test'
import { prerequisites, siteReach } from './prerequisites.js'

const claude = { label: 'Claude Desktop', httpsOnly: true }
const cli = { label: 'Codex CLI', cli: true }
const ready = { oauthTransportAllowed: true, pwAvailable: true, pwUnavailableReason: null, pwUnavailablePlugin: null }
const check = (method, params) => prerequisites(method, {
  agent: claude, serverUrl: 'https://example.com/mcp', reach: 'unknown', canUsePassword: true, status: ready, ...params,
})
const summary = (items) => items.map((i) => `${i.met ? '+' : '-'} ${i.title}`)

test('nothing to show when everything is met', () => {
  assert.deepEqual(check('oauth'), [])
  assert.deepEqual(check('password'), [])
  // A CLI agent signs in to a local http:// site fine.
  assert.deepEqual(check('oauth', { agent: cli, reach: 'local', serverUrl: 'http://site.test/mcp' }), [])
})

test('OAuth on a local site offers the application password once', () => {
  const https = check('oauth', { reach: 'local', serverUrl: 'https://site.test/mcp' })
  assert.deepEqual(summary(https), ['- Put your site online', '+ HTTPS is on'])
  assert.equal(https[0].offerPassword, true)
  // Being local is a guess, unlike missing HTTPS.
  assert.equal(https[0].guess, true)

  const http = check('oauth', { reach: 'local', serverUrl: 'http://site.test/mcp' })
  assert.deepEqual(summary(http), ['- Put your site online', '- Turn on HTTPS'])
  assert.deepEqual(http.map((i) => !!i.offerPassword), [true, false])
  assert.deepEqual(http.map((i) => !!i.guess), [true, false])

  const [noPassword] = check('oauth', { reach: 'local', canUsePassword: false })
  assert.equal(noPassword.offerPassword, undefined)
  assert.match(noPassword.detail, /Connect your live site/)
})

test('a site WordPress calls local, at an address that looks public', () => {
  const items = check('oauth', { reach: 'maybe' })
  assert.deepEqual(summary(items), ['- Check that your site is online', '+ HTTPS is on'])
  assert.equal(items[0].guess, true)
  assert.match(items[0].detail, /^WordPress reports this as a local site\./)
  assert.equal(items[0].offerPassword, true)
})

test('which addresses can\'t be opened from the internet', () => {
  const reach = (host, env = 'production') => siteReach(`https://${host}/wp-json/mcp/x`, env)
  const local = [
    'localhost', 'localhost:8080', 'lume.localhost', 'site.local', 'site.test', 'shop.example', 'wiki.internal',
    'nas.home.arpa', 'intranet.corp', 'wordpress', 'my-site:8899', 'site.ddev.site', 'app.lndo.site', 'x.lvh.me',
    '127.0.0.1', '127.8.9.1:8899', '0.0.0.0', '10.0.0.5', '192.168.1.20', '172.16.0.1', '172.31.255.1',
    '169.254.10.1', '100.64.0.1', '100.100.20.3', '[::1]', '[::1]:8080', '[fd12:3456::1]', '[fe80::1]', 'LOCALHOST', 'site.test.',
  ]
  for (const host of local) assert.equal(reach(host), 'local', host)
  const unknown = [
    'example.com', 'localhost.com', 'mylocal.com', 'test.com', 'contest.io', 'home.com', 'corp.example.org',
    '8.8.8.8', '172.32.0.1', '172.15.0.1', '100.63.0.1', '100.128.0.1', '192.169.1.1', '11.0.0.1',
    '[2001:db8::1]', 'staging.example.com:8443', 'xn--bcher-kva.de',
  ]
  for (const host of unknown) assert.equal(reach(host), 'unknown', host)
  // WordPress's word alone is a weaker sign than the address.
  assert.equal(reach('example.com', 'local'), 'maybe')
  assert.equal(reach('site.test', 'local'), 'local')
  assert.equal(siteReach('', 'production'), 'unknown')
})

test('the Other tile is called "Your app"', () => {
  const [item] = check('oauth', { agent: { id: 'other', label: 'Other' }, reach: 'local' })
  assert.match(item.detail, /^Your app can't sign in to a site/)
})

test('a public site without HTTPS', () => {
  const params = {
    serverUrl: 'http://example.com/mcp', canUsePassword: false,
    status: { ...ready, oauthTransportAllowed: false, pwAvailable: false, pwUnavailableReason: 'transport' },
  }
  assert.deepEqual(summary(check('oauth', params)), ['- Turn on HTTPS'])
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
