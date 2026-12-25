// ─── Application-password server entries ─────────────────────────────────────
//
// Agents connect straight to the site over HTTP, sending the application
// password as a Basic auth header, so nothing has to be installed. The entry
// is the same everywhere; only the field names differ per app.
//
// The exceptions still go through the mcp-wordpress-remote proxy, run with npx
// (so they need Node.js):
// - Grok Build (formerly Cursor) starts the OAuth sign-in whenever a server
//   offers one, even with an Authorization header configured, and this site does.
//   https://forum.cursor.com/t/mcp-headers-config-ignored-when-server-has-oauth-discovery/156054
// - "Other" offers it as a fallback, for apps that only run local servers.

import { basicAuth } from './mcpb.js'

const PROXY_PACKAGE = '@automattic/mcp-wordpress-remote@latest'

// Double-quoted rather than single-quoted: these commands are copy-pasted
// into whatever terminal the operator has (bash/zsh, PowerShell, or Windows
// cmd.exe). cmd.exe doesn't treat single quotes as quote characters at all, so
// they'd end up inside the argument. Double quotes are understood by all three.
export const shellArg = (s) => '"' + s.replace(/[\\"]/g, '\\$&') + '"'

const authHeaders = ({ username, password }) => ({ Authorization: basicAuth(username, password) })

export function proxyServer({ serverUrl, username, password }) {
  return {
    command: 'npx',
    args: ['-y', PROXY_PACKAGE],
    env: { WP_API_URL: serverUrl, WP_API_USERNAME: username, WP_API_PASSWORD: password },
  }
}

const FORMATS = {
  'vscode-copilot': (url, headers) => ({ type: 'http', url, headers }),
  // Without a type, Cline assumes the older SSE transport.
  cline: (url, headers) => ({ type: 'streamableHttp', url, headers }),
  windsurf: (url, headers) => ({ serverUrl: url, headers }),
  antigravity: (url, headers) => ({ serverUrl: url, headers }),
  zed: (url, headers) => ({ url, headers }),
  pi: (url, headers) => ({ url, headers }),
  // oauth: false, or OpenCode answers a rejected password with an OAuth sign-in.
  opencode: (url, headers) => ({ type: 'remote', url, headers, oauth: false, enabled: true }),
  other: (url, headers) => ({ type: 'http', url, headers }),
}

export function directServer(agentId, params) {
  return FORMATS[agentId](params.serverUrl, authHeaders(params))
}

// `--transport http` is Streamable HTTP.
export const claudeCodeAdd = ({ serverName, serverUrl }) => (
  `claude mcp add --transport http --scope user ${shellArg(serverName)} ${shellArg(serverUrl)}`
)

export function claudeCodeCommand(params) {
  const { Authorization } = authHeaders(params)
  // --header takes any number of values, so it goes last.
  return `${claudeCodeAdd(params)} --header ${shellArg(`Authorization: ${Authorization}`)}`
}

// `codex mcp add` can't set headers, so Codex gets a config.toml section. JSON
// strings are valid TOML strings.
export function codexToml(params) {
  const { Authorization } = authHeaders(params)
  return [
    `[mcp_servers.${JSON.stringify(params.serverName)}]`,
    `url = ${JSON.stringify(params.serverUrl)}`,
    `http_headers = { Authorization = ${JSON.stringify(Authorization)} }`,
  ].join('\n')
}
