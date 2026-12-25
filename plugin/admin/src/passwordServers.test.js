import assert from 'node:assert/strict'
import test from 'node:test'
import { claudeCodeCommand, codexToml, directServer, proxyServer } from './passwordServers.js'

const site = {
  serverName: 'lume-studio-wp',
  serverUrl: 'http://localhost:10040/wp-json/mcp/mcp-adapter-default-server',
  username: 'josé',
  password: 'abcd EFGH 1234',
}
const Authorization = `Basic ${Buffer.from('josé:abcd EFGH 1234', 'utf8').toString('base64')}`

test('every app connects straight to the site with a Basic auth header', () => {
  for (const id of ['vscode-copilot', 'cline', 'windsurf', 'antigravity', 'zed', 'pi', 'opencode', 'other']) {
    const server = directServer(id, site)
    assert.equal(server.url ?? server.serverUrl, site.serverUrl, id)
    assert.deepEqual(server.headers, { Authorization }, id)
    assert.equal(server.command, undefined, id)
  }
})

test('apps with their own field names and types get them', () => {
  assert.equal(directServer('windsurf', site).serverUrl, site.serverUrl)
  assert.equal(directServer('antigravity', site).serverUrl, site.serverUrl)
  assert.equal(directServer('cline', site).type, 'streamableHttp')
  assert.equal(directServer('vscode-copilot', site).type, 'http')
  assert.equal(directServer('opencode', site).oauth, false)
})

test('command-line apps', () => {
  assert.equal(
    claudeCodeCommand(site),
    `claude mcp add --transport http --scope user "lume-studio-wp" "${site.serverUrl}" --header "Authorization: ${Authorization}"`,
  )
  assert.equal(codexToml(site), [
    '[mcp_servers."lume-studio-wp"]',
    `url = "${site.serverUrl}"`,
    `http_headers = { Authorization = "${Authorization}" }`,
  ].join('\n'))
})

test('the proxy fallback passes the credentials as given', () => {
  assert.deepEqual(proxyServer(site).env, {
    WP_API_URL: site.serverUrl, WP_API_USERNAME: site.username, WP_API_PASSWORD: site.password,
  })
})
