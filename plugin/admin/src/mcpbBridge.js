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
const running = new Map() // the client's requests in progress, by id, to cancel them

const isRequest = (msg) => msg.method !== undefined && msg.id !== undefined
const send = (msg) => process.stdout.write(JSON.stringify(msg) + '\n')

// Header values are Latin-1 at most; anything else travels as Base64.
const headerValue = (value) => /^[\x21-\x7e]([\x20-\x7e]*[\x21-\x7e])?$/.test(value) && !value.startsWith('=?base64?')
  ? value
  : `=?base64?${Buffer.from(value, 'utf8').toString('base64')}?=`

const sessionHeaders = () => ({
  ...(session && { 'Mcp-Session-Id': session }),
  ...(version && { 'MCP-Protocol-Version': version }),
})

async function post(msg, controller = new AbortController()) {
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
    Object.assign(headers, sessionHeaders())
  }
  // The timer stops once the answer starts: a stream may then stay open for
  // as long as the site keeps sending.
  const seconds = Math.round(TIMEOUT_MS / 1000)
  const timer = setTimeout(() => controller.abort(new Error(`The site didn't answer within ${seconds} seconds.`)), TIMEOUT_MS)
  // Redirects aren't followed: a redirected POST becomes a GET.
  const request = () => fetch(MCP_URL, { method: 'POST', headers, body: JSON.stringify(msg), redirect: 'manual', signal: controller.signal })
  try {
    return await request()
  } catch (error) {
    // Nothing was sent yet when the certificate is refused, so it's safe to
    // send it again.
    if (UNTRUSTED.has(error.cause?.code) && trustSystemCertificates()) return await request()
    throw error
  } finally {
    clearTimeout(timer)
  }
}

const UNTRUSTED = new Set([
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'UNABLE_TO_GET_ISSUER_CERT', 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
  'SELF_SIGNED_CERT_IN_CHAIN', 'DEPTH_ZERO_SELF_SIGNED_CERT', 'CERT_UNTRUSTED',
])

// Node.js only trusts its own list of certificate authorities. Local
// development tools and company networks add theirs to the computer's list,
// the one browsers use, so trust that one too. Older Node.js versions can't.
let systemTrusted = null
function trustSystemCertificates() {
  if (systemTrusted === null) {
    try {
      const tls = process.getBuiltinModule('node:tls')
      tls.setDefaultCACertificates([...tls.getCACertificates('default'), ...tls.getCACertificates('system')])
      systemTrusted = true
    } catch {
      systemTrusted = false
    }
  }
  return systemTrusted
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
  if (!res.ok) return res.body?.cancel(), false
  for await (const reply of messages(res)) if (reply.id === initialize.id) startSession(res, reply)
  if (session) (await post({ jsonrpc: '2.0', method: 'notifications/initialized' })).body?.cancel()
  return !!session
}

async function deliver(msg, controller) {
  const usedSession = session
  let res = await post(msg, controller)
  if (res.status === 404 && usedSession && initialize && msg.method !== 'initialize') {
    if (session === usedSession) renewing ??= renewSession().finally(() => { renewing = null })
    if (renewing ? await renewing : session) {
      res.body?.cancel() // the 404, so its connection is free again
      res = await post(msg, controller)
    }
  }

  let answered = false
  let detail = ''
  let code = ''
  try {
    for await (const reply of messages(res)) {
      if (reply?.jsonrpc !== '2.0') {
        // A WordPress error: { code, message, data }.
        detail = reply?.message || ''
        code = reply?.code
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
    // Agent Connector's answer when no Authorization header reached WordPress.
    res.status === 401 && code === 'rest_not_logged_in' ? 'The app password was sent, but it never reached WordPress. The site\'s web server or a proxy removes the Authorization header. Ask the web host to let it through.'
      : res.status === 401 ? 'The site rejected the app password. Download a new file from Agent Connector and install it again.'
      : location ? `The site redirects its MCP address to ${location}. Download a new file from Agent Connector at the site's current address.`
      : detail || (res.status === 403 && 'The site blocked the request (HTTP 403). A firewall or security plugin may be the cause.')
        || `The site answered with HTTP ${res.status} and no MCP reply.`
  )
}

// Why the site couldn't be reached, in plain words where the code has some.
const UNREACHABLE = {
  ENOTFOUND: 'its address wasn\'t found. Check the internet connection',
  EAI_AGAIN: 'its address wasn\'t found. Check the internet connection',
  ECONNREFUSED: 'nothing is running at that address. Check that the site is up',
  CERT_HAS_EXPIRED: 'its HTTPS certificate has expired',
  ERR_TLS_CERT_ALTNAME_INVALID: 'its HTTPS certificate is for another address',
}
function unreachable(cause) {
  const words = UNREACHABLE[cause.code] || (UNTRUSTED.has(cause.code) && 'this computer doesn\'t trust its HTTPS certificate')
  const code = cause.code || cause.message
  return `Couldn't reach ${MCP_URL}${words ? `: ${words}` : ''} (${code}).`
}

async function forward(msg) {
  // Stop waiting for a request the client cancelled. The site is told too.
  if (msg.method === 'notifications/cancelled') running.get(msg.params?.requestId)?.cancel()

  const controller = new AbortController()
  let cancelled = false
  // MCP doesn't let clients cancel the handshake.
  if (isRequest(msg) && msg.method !== 'initialize') {
    running.set(msg.id, { cancel: () => { cancelled = true; controller.abort() } })
  }
  try {
    if (msg.method === 'initialize') {
      initialize = msg
      session = version = null
    }
    await deliver(msg, controller)
  } catch (error) {
    // The client no longer expects an answer.
    if (cancelled) return
    const message = error.cause ? unreachable(error.cause) : error.message
    console.error(message)
    if (isRequest(msg)) send({ jsonrpc: '2.0', id: msg.id, error: { code: -32000, message } })
  } finally {
    running.delete(msg.id)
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
    if (!msg || typeof msg !== 'object') {
      send({ jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request' } })
      continue
    }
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

// The app closes stdin to stop the script. End the session on the site instead
// of leaving it there to expire, but don't hold up the app for it.
let closing = false
async function close() {
  if (closing) return
  closing = true
  if (session) {
    await fetch(MCP_URL, {
      method: 'DELETE',
      headers: { Authorization: MCP_AUTHORIZATION, ...sessionHeaders() },
      redirect: 'manual',
      signal: AbortSignal.timeout(2000),
    }).catch(() => {})
  }
  process.exit(0)
}
process.stdin.on('end', close)
process.on('SIGTERM', close)
