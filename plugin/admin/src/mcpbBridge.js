// The local server inside the .mcpb file (see mcpb.js), shipped as is. Claude
// Desktop runs it with its own Node.js and talks to it over stdio; it forwards
// each message to the site's MCP endpoint with the application password.
//
// It uses only Node.js built-in globals: no imports and no dependencies. Stdout
// carries the MCP messages, so anything else goes to stderr.

const { MCP_URL, MCP_AUTHORIZATION } = process.env
const VERSION_KEY = 'io.modelcontextprotocol/protocolVersion'

// How long the site gets to start answering. It answers a tool call once the
// tool has finished, so this is also the longest a tool can run. Longer than
// the 100 seconds after which Cloudflare gives up on a site.
const TIMEOUT_MS = Number(process.env.MCP_TIMEOUT_MS) || 120_000

let initialize = null // the client's initialize request, to renew the session with
let session = null
let version = null
let renewing = null

const isRequest = (msg) => msg.method !== undefined && msg.id !== undefined
const send = (msg) => process.stdout.write(JSON.stringify(msg) + '\n')

// Header values are Latin-1 at most; anything else travels as Base64.
const headerValue = (value) => /^[\x21-\x7e]([\x20-\x7e]*[\x21-\x7e])?$/.test(value) && !value.startsWith('=?base64?')
  ? value
  : `=?base64?${Buffer.from(value, 'utf8').toString('base64')}?=`

function post(msg) {
  const headers = {
    'Content-Type': 'application/json',
    Accept: 'application/json, text/event-stream',
    Authorization: MCP_AUTHORIZATION,
  }
  // From MCP 2026-07-28 on there are no sessions: every request names its
  // version, and the headers repeat what's in the body.
  const requestVersion = msg.params?._meta?.[VERSION_KEY]
  if (requestVersion) {
    headers['MCP-Protocol-Version'] = requestVersion
    if (msg.method) headers['Mcp-Method'] = msg.method
    const name = { 'tools/call': msg.params.name, 'prompts/get': msg.params.name, 'resources/read': msg.params.uri }[msg.method]
    if (typeof name === 'string') headers['Mcp-Name'] = headerValue(name)
  } else {
    if (session) headers['Mcp-Session-Id'] = session
    if (version) headers['MCP-Protocol-Version'] = version
  }
  // The timer stops once the answer starts: a stream may then stay open for
  // as long as the site keeps sending.
  const waiting = new AbortController()
  const seconds = Math.round(TIMEOUT_MS / 1000)
  const timer = setTimeout(() => waiting.abort(new Error(`The site didn't answer within ${seconds} seconds.`)), TIMEOUT_MS)
  // Redirects aren't followed: a redirected POST becomes a GET.
  return fetch(MCP_URL, { method: 'POST', headers, body: JSON.stringify(msg), redirect: 'manual', signal: waiting.signal })
    .finally(() => clearTimeout(timer))
}

// The JSON-RPC messages in a response, whether it's plain JSON or a stream.
async function* messages(res) {
  if (!(res.headers.get('content-type') || '').includes('text/event-stream')) {
    const text = await res.text()
    if (text.trim()) yield* [JSON.parse(text)].flat()
    return
  }
  const decoder = new TextDecoder()
  let buffer = ''
  let data = []
  for await (const chunk of res.body) {
    buffer += decoder.decode(chunk, { stream: true })
    // Hold back a trailing \r: its \n may be in the next chunk.
    const lines = buffer.split(/\r\n|\n|\r(?!$)/)
    buffer = lines.pop()
    for (const line of lines) {
      if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''))
      else if (line === '' && data.length) {
        const event = data.join('\n')
        data = []
        if (event.trim()) yield* [JSON.parse(event)].flat()
      }
    }
  }
}

function startSession(res, reply) {
  session = res.headers.get('mcp-session-id')
  version = reply.result?.protocolVersion ?? null
}

// Sessions expire on the site while the app stays open. Start a new one with
// the client's own initialize request, unseen by the client.
async function renewSession() {
  session = version = null
  const res = await post(initialize)
  if (!res.ok) return false
  for await (const reply of messages(res)) if (reply.id === initialize.id) startSession(res, reply)
  if (session) await post({ jsonrpc: '2.0', method: 'notifications/initialized' })
  return !!session
}

async function deliver(msg) {
  const usedSession = session
  let res = await post(msg)
  if (res.status === 404 && usedSession && initialize && msg.method !== 'initialize') {
    if (session === usedSession) renewing ??= renewSession().finally(() => { renewing = null })
    if (renewing ? await renewing : session) res = await post(msg)
  }

  let answered = false
  let detail = ''
  try {
    for await (const reply of messages(res)) {
      if (reply?.jsonrpc !== '2.0') {
        // A WordPress error: { code, message, data }.
        detail = reply?.message || ''
        continue
      }
      // The site can't always tell which request an error is for.
      if (reply.error && (reply.id === null || reply.id === undefined)) reply.id = msg.id
      if (!reply.method && reply.id === msg.id) {
        answered = true
        if (msg.method === 'initialize') startSession(res, reply)
      }
      if (reply.method || reply.id !== undefined) send(reply)
    }
  } catch (error) {
    if (answered) return
    if (res.ok) throw new Error(`The site sent a reply that isn't valid MCP (${error.message}).`)
  }

  if (answered || (res.ok && !isRequest(msg))) return
  const location = res.headers.get('location')
  throw new Error(
    res.status === 401 ? 'The site rejected the app password. Download a new file from Agent Connector and install it again.'
      : location ? `The site redirects its MCP address to ${location}. Download a new file from Agent Connector at the site's current address.`
      : detail || `The site answered with HTTP ${res.status} and no MCP reply.`
  )
}

async function forward(msg) {
  try {
    if (msg.method === 'initialize') {
      initialize = msg
      session = version = null
    }
    await deliver(msg)
  } catch (error) {
    const reason = error.cause?.code || error.cause?.message
    const message = reason ? `Couldn't reach ${MCP_URL} (${reason}).` : error.message
    console.error(message)
    if (isRequest(msg)) send({ jsonrpc: '2.0', id: msg.id, error: { code: -32000, message } })
  }
}

// Messages are forwarded side by side, except that the handshake finishes
// before anything after it is sent.
let handshake = Promise.resolve()
function receive(line) {
  if (!line.trim()) return
  let parsed
  try {
    parsed = JSON.parse(line)
  } catch {
    send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } })
    return
  }
  for (const msg of [parsed].flat()) {
    const done = handshake.then(() => forward(msg))
    if (msg.method === 'initialize' || msg.method === 'notifications/initialized') handshake = done
  }
}

let input = ''
process.stdin.setEncoding('utf8')
process.stdin.on('data', (chunk) => {
  input += chunk
  const lines = input.split('\n')
  input = lines.pop()
  lines.forEach(receive)
})
process.stdin.on('end', () => receive(input))
