// ─── ChatGPT plugin (.zip) builder ───────────────────────────────────────────
//
// Uses Codex's native layout (.codex-plugin/plugin.json + .mcp.json) for both
// sign-in methods, and both connect straight to the site over HTTP. Password
// ZIPs embed the credential; OAuth ZIPs hold none. Built client-side.

import JSZip from 'jszip'
import { WEBSITE, buildIcon, saveFile } from './mcpb.js'

const ICON = './assets/icon.png'

// The plugin name must be lowercase letters, digits, dots and single hyphens,
// at most 64 characters. The server name is already a lowercase slug, so this
// only guards the length and repeated hyphens.
export function pluginName(serverName) {
  return serverName.replace(/-{2,}/g, '-').slice(0, 64).replace(/[-.]+$/, '') || 'wordpress'
}

export function pluginFileName(serverName) {
  return `${pluginName(serverName)}-chatgpt-plugin.zip`
}

// ChatGPT keeps running the installed copy when an uploaded update has the same
// version, so each download gets a higher one: the time in seconds.
export function pluginVersion(now = Date.now()) {
  return `1.0.${Math.floor(now / 1000)}`
}

// Basic auth value. Encoded as UTF-8 first: btoa() alone throws on usernames
// outside Latin-1.
export function basicAuth(username, password) {
  return `Basic ${btoa(String.fromCharCode(...new TextEncoder().encode(`${username}:${password}`)))}`
}

// The plugin's text files by path. Separate from buildChatgptPlugin() so they
// can be generated outside a browser (the icon needs a canvas).
export function chatgptPluginFiles({ serverName, serverUrl, siteName, username, password, prompts = [] }) {
  let host = serverUrl
  try { host = new URL(serverUrl).host } catch {}
  const label = siteName || host
  const description = `Gives the agent access to the WordPress site ${host} through Agent Connector for WP.`

  const identity = {
    name: pluginName(serverName),
    version: pluginVersion(),
    description,
    author: { name: 'Soflyy', url: WEBSITE },
    homepage: WEBSITE,
  }
  const ui = {
    displayName: `${label} (WordPress)`,
    shortDescription: `Build and edit ${host}`,
    longDescription: description,
    developerName: 'Soflyy',
    category: 'Productivity',
    capabilities: ['Read', 'Write'],
    websiteURL: WEBSITE,
  }
  const icons = { composerIcon: ICON, logo: ICON }

  // ChatGPT reads the headers from `http_headers`; it ignores `headers`.
  const server = {
    type: 'http',
    url: serverUrl,
    ...(password ? { http_headers: { Authorization: basicAuth(username, password) } } : {}),
  }

  // ChatGPT allows 128 characters. Use the first prompt that fits, never a cut one.
  const defaultPrompt = prompts.find((p) => p && Array.from(p).length <= 128)
  return {
    '.codex-plugin/plugin.json': JSON.stringify({
      ...identity,
      mcpServers: './.mcp.json',
      interface: { ...ui, ...(defaultPrompt ? { defaultPrompt } : {}), ...icons },
    }, null, 2),
    '.mcp.json': JSON.stringify({
      mcpServers: { [serverName]: server },
    }, null, 2),
  }
}

export async function buildChatgptPlugin(params) {
  const zip = new JSZip()
  for (const [path, content] of Object.entries(chatgptPluginFiles(params))) zip.file(path, content)
  zip.file('assets/icon.png', await buildIcon(params.siteIcon))
  return zip.generateAsync({ type: 'blob', compression: 'DEFLATE' })
}

export async function downloadChatgptPlugin(params) {
  saveFile(await buildChatgptPlugin(params), pluginFileName(params.serverName))
}
