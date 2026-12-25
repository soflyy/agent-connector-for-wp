import assert from 'node:assert/strict'
import test from 'node:test'
import { chatgptPluginFiles } from './chatgptPlugin.js'
import { bundleVersion } from './mcpb.js'

const site = {
  serverName: 'lume-studio-wp',
  serverUrl: 'http://localhost:10040/wp-json/mcp/mcp-adapter-default-server',
  siteName: 'Lume Studio',
  username: 'test-user',
  prompts: ['Build a landing page and save it as a draft.'],
}

function readPackage(params) {
  const files = chatgptPluginFiles(params)
  assert.deepEqual(Object.keys(files).sort(), ['.codex-plugin/plugin.json', '.mcp.json'])
  const manifest = JSON.parse(files['.codex-plugin/plugin.json'])
  assert.equal(manifest.mcpServers, './.mcp.json')
  assert.equal(manifest.name, site.serverName)
  assert.equal(manifest.interface.displayName, 'Lume Studio (WordPress)')
  assert.equal(manifest.interface.logo, './assets/icon.png')
  return { manifest, server: JSON.parse(files['.mcp.json']).mcpServers[site.serverName] }
}

test('application-password export connects directly with a Basic auth header', () => {
  const password = 'test-only "quoted" \\ credential'
  for (const username of [site.username, 'josé 日本']) {
    const { manifest, server } = readPackage({ ...site, username, password })
    assert.equal(manifest.interface.defaultPrompt, site.prompts[0])
    const { http_headers: headers, ...rest } = server
    assert.deepEqual(rest, { type: 'http', url: site.serverUrl })
    assert.deepEqual(Object.keys(headers), ['Authorization'])
    const [scheme, value] = headers.Authorization.split(' ')
    assert.equal(scheme, 'Basic')
    assert.equal(Buffer.from(value, 'base64').toString('utf8'), `${username}:${password}`)
  }
})

test('OAuth export remains native HTTP with no embedded credentials', () => {
  for (const password of [undefined, '']) {
    const serverUrl = 'https://example.com/wp-json/mcp/mcp-adapter-default-server'
    const { server } = readPackage({ ...site, serverUrl, password })
    assert.deepEqual(server, { type: 'http', url: serverUrl })
  }
})

test('default prompt is never cut: one over the host limit is skipped', () => {
  for (const password of [undefined, 'test-only']) {
    const { manifest } = readPackage({ ...site, password, prompts: ['x'.repeat(129), 'y'.repeat(128)] })
    assert.equal(manifest.interface.defaultPrompt, 'y'.repeat(128))
    const long = readPackage({ ...site, password, prompts: ['x'.repeat(129)] }).manifest
    assert.equal(Object.hasOwn(long.interface, 'defaultPrompt'), false)
  }
})

test('missing prompts do not create an invalid native default prompt', () => {
  const { manifest } = readPackage({ ...site, prompts: [] })
  assert.equal(Object.hasOwn(manifest.interface, 'defaultPrompt'), false)
})

test('each download has a higher version than earlier ones, for both sign-in methods', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 0, 1) })
  const patch = (version) => Number(version.match(/^1\.0\.(\d+)$/)[1])
  assert.ok(patch(bundleVersion()) > 1)
  for (const password of [undefined, 'test-only']) {
    const first = readPackage({ ...site, password }).manifest.version
    t.mock.timers.tick(1000)
    const second = readPackage({ ...site, password }).manifest.version
    assert.ok(patch(second) > patch(first))
  }
})
