import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import test from 'node:test'
import { basicAuth, mcpbFiles } from './mcpb.js'

const VERSION = '2025-06-18'
const VERSION_KEY = 'io.modelcontextprotocol/protocolVersion'
const username = 'josé'
const password = 'abcd EFGH'

// Installs the bundle's files in a folder outside this package (whose
// "type": "module" would change how index.js runs) and starts it from the
// manifest, like Claude Desktop does.
async function start(t, handler, env = {}) {
  const requests = []
  const server = createServer(async (req, res) => {
    let body = ''
    for await (const chunk of req) body += chunk
    const msg = JSON.parse(body)
    requests.push({ headers: req.headers, msg })
    const json = (status, data, headers = {}) => {
      res.writeHead(status, { 'Content-Type': 'application/json; charset=UTF-8', ...headers })
      res.end(data === undefined ? '' : JSON.stringify(data))
    }
    handler({ req, res, msg, json, result: (result, headers) => json(200, { jsonrpc: '2.0', id: msg.id, result }, headers) })
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const serverUrl = `http://127.0.0.1:${server.address().port}/wp-json/mcp/mcp-adapter-default-server`

  const dir = await mkdtemp(join(tmpdir(), 'mcpb-'))
  const files = mcpbFiles({
    bridgeSource: await readFile(new URL('./mcpbBridge.js', import.meta.url), 'utf8'),
    serverName: 'lume-studio-wp', serverUrl, siteName: 'Lume Studio', username, password,
  })
  const { server: { entry_point: entry, mcp_config: config } } = JSON.parse(files['manifest.json'])
  assert.equal(config.command, 'node')
  assert.deepEqual(config.args, [`\${__dirname}/${entry}`])
  const script = join(dir, 'index.js')
  await writeFile(script, files[entry])

  const child = spawn(process.execPath, [script], { env: { ...process.env, ...config.env, ...env }, stdio: ['pipe', 'pipe', 'ignore'] })
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]()
  t.after(async () => {
    child.kill()
    server.closeAllConnections()
    server.close()
    await rm(dir, { recursive: true })
  })
  const send = (msg) => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...msg }) + '\n')
  const next = async () => JSON.parse((await lines.next()).value)
  return { child, requests, send, next, serverUrl, server }
}

const init = { id: 0, method: 'initialize', params: { protocolVersion: VERSION, capabilities: {}, clientInfo: { name: 'claude-ai', version: '1' } } }

test('carries the password, session and version on each request', { timeout: 10000 }, async (t) => {
  const { requests, send, next } = await start(t, ({ msg, json, result }) => {
    if (msg.method === 'initialize') result({ protocolVersion: VERSION }, { 'Mcp-Session-Id': 's1' })
    else if (msg.id === undefined) json(202)
    else result({ tools: [] })
  })
  // Sent without waiting for replies: the handshake still goes first.
  send(init)
  send({ method: 'notifications/initialized' })
  send({ id: 1, method: 'tools/list' })
  assert.equal((await next()).result.protocolVersion, VERSION)
  assert.deepEqual(await next(), { jsonrpc: '2.0', id: 1, result: { tools: [] } })

  assert.deepEqual(requests.map((r) => r.msg.method), ['initialize', 'notifications/initialized', 'tools/list'])
  for (const { headers } of requests) assert.equal(headers.authorization, basicAuth(username, password))
  assert.equal(requests[0].headers['mcp-session-id'], undefined)
  assert.equal(requests[2].headers['mcp-session-id'], 's1')
  assert.equal(requests[2].headers['mcp-protocol-version'], VERSION)
})

test('starts a new session once when the old one expired', { timeout: 10000 }, async (t) => {
  let current = 0
  const { requests, send, next } = await start(t, ({ req, msg, json, result }) => {
    if (msg.method === 'initialize') return result({ protocolVersion: VERSION }, { 'Mcp-Session-Id': `s${++current}` })
    if (req.headers['mcp-session-id'] !== `s${current}`) return json(404, { jsonrpc: '2.0', id: msg.id ?? null, error: { code: -32001, message: 'Session not found' } })
    return msg.id === undefined ? json(202) : result({ ok: msg.id })
  })
  send(init)
  await next()
  current = 7
  send({ id: 1, method: 'tools/list' })
  send({ id: 2, method: 'tools/list' })
  // Only the two results come back: the renewal stays out of sight.
  assert.deepEqual([(await next()).result.ok, (await next()).result.ok].sort(), [1, 2])
  assert.equal(requests.filter((r) => r.msg.method === 'initialize').length, 2)
})

test('reads event streams, split anywhere', { timeout: 10000 }, async (t) => {
  const { send, next } = await start(t, ({ res, msg }) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    const bytes = Buffer.from([
      ': hi\r\n\r\n',
      'data: {"jsonrpc":"2.0","method":"notifications/progress","params":{}}\r\n\r\n',
      `event: message\r\ndata: {"jsonrpc":"2.0",\r\ndata: "id":${msg.id},"result":{"text":"olá"}}\r\n\r\n`,
    ].join(''))
    let i = 0
    const timer = setInterval(() => {
      if (i < bytes.length) res.write(bytes.subarray(i, i += 1))
      else { clearInterval(timer); res.end() }
    }, 1)
  })
  send({ id: 5, method: 'tools/call', params: { name: 'x' } })
  assert.equal((await next()).method, 'notifications/progress')
  assert.deepEqual(await next(), { jsonrpc: '2.0', id: 5, result: { text: 'olá' } })
})

test('from 2026-07-28 on, headers repeat the version, method and name', { timeout: 10000 }, async (t) => {
  const { requests, send, next } = await start(t, ({ result }) => result({}))
  const call = (id, name) => send({ id, method: 'tools/call', params: { name, _meta: { [VERSION_KEY]: '2026-07-28' } } })
  call(1, 'get-posts')
  await next()
  call(2, 'olá')
  await next()
  assert.equal(requests[0].headers['mcp-protocol-version'], '2026-07-28')
  assert.equal(requests[0].headers['mcp-method'], 'tools/call')
  assert.equal(requests[0].headers['mcp-name'], 'get-posts')
  assert.equal(requests[1].headers['mcp-name'], `=?base64?${Buffer.from('olá').toString('base64')}?=`)
})

test('failures come back as errors for the request', { timeout: 10000 }, async (t) => {
  const { requests, send, next, server } = await start(t, ({ res, msg, json }) => {
    const reply = {
      rejected: () => json(401, { code: 'rest_forbidden', message: 'Nope.', data: { status: 401 } }),
      moved: () => json(301, undefined, { Location: 'https://example.com/mcp' }),
      html: () => { res.writeHead(500, { 'Content-Type': 'text/html' }); res.end('<h1>Critical error</h1>') },
      empty: () => json(200),
      rpc: () => json(400, { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Bad' } }),
    }[msg.method]
    if (reply) reply()
    else json(500)
  })
  const failure = async (method) => {
    send({ id: 9, method })
    const { id, error } = await next()
    assert.equal(id, 9)
    return error.message
  }
  assert.match(await failure('rejected'), /rejected the app password/)
  assert.match(await failure('moved'), /redirects its MCP address to https:\/\/example\.com\/mcp/)
  assert.match(await failure('html'), /HTTP 500/)
  assert.match(await failure('empty'), /no MCP reply/)
  assert.equal(await failure('rpc'), 'Bad')

  // Nobody is waiting for an answer to a notification.
  send({ method: 'notifications/cancelled' })
  while (requests.length < 6) await new Promise((r) => setTimeout(r, 5))
  server.closeAllConnections()
  await new Promise((r) => server.close(r))
  assert.match(await failure('offline'), /Couldn't reach .*ECONNREFUSED/)
})

test('gives up on a site that never answers, and carries on', { timeout: 10000 }, async (t) => {
  const { send, next } = await start(t, ({ msg, res, result }) => {
    if (msg.method === 'initialize') return result({ protocolVersion: VERSION }, { 'Mcp-Session-Id': 's1' })
    if (msg.method === 'notifications/initialized') return res.writeHead(202).end()
    if (msg.params?.name === 'hang') return
    // An answer that starts in time may take longer than the limit to finish.
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    res.write(': started\n\n')
    setTimeout(() => res.end(`data: ${JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { slow: true } })}\n\n`), 900)
  }, { MCP_TIMEOUT_MS: '300' })
  send(init)
  await next()
  send({ method: 'notifications/initialized' })

  const started = Date.now()
  send({ id: 1, method: 'tools/call', params: { name: 'hang' } })
  const reply = await next()
  assert.deepEqual(reply, { jsonrpc: '2.0', id: 1, error: { code: -32000, message: "The site didn't answer within 0 seconds." } })
  assert.ok(Date.now() - started < 2000)

  send({ id: 2, method: 'tools/call', params: { name: 'slow' } })
  assert.deepEqual(await next(), { jsonrpc: '2.0', id: 2, result: { slow: true } })
})

test('exits when the app closes it', { timeout: 10000 }, async (t) => {
  const { child, send, next } = await start(t, ({ result }) => result({}))
  send({ id: 1, method: 'ping' })
  await next()
  child.stdin.end()
  assert.equal(await new Promise((r) => child.on('exit', r)), 0)
})
