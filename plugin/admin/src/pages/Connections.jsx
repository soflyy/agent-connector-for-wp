import React, { useState, useEffect, useCallback } from 'react'
import { AlertTriangle, RefreshCw, Trash2, Plug } from 'lucide-react'
import { api } from '../api'

// The REST layer returns UTC datetimes in MySQL format ('Y-m-d H:i:s').
function parseUtc(s) {
  if (!s) return null
  const d = new Date(s.replace(' ', 'T') + 'Z')
  return isNaN(d.getTime()) ? null : d
}

// Used for tooltips only, so an empty string simply means no tooltip.
function formatTime(s) {
  const d = parseUtc(s)
  return d ? d.toLocaleString() : ''
}

function formatRelative(s) {
  const d = parseUtc(s)
  if (!d) return 'Never'

  const seconds = Math.floor((Date.now() - d.getTime()) / 1000)
  if (seconds < 60) return 'Just now'
  if (seconds < 3600) {
    const m = Math.floor(seconds / 60)
    return `${m} minute${m === 1 ? '' : 's'} ago`
  }
  if (seconds < 86400) {
    const h = Math.floor(seconds / 3600)
    return `${h} hour${h === 1 ? '' : 's'} ago`
  }
  const days = Math.floor(seconds / 86400)
  if (days < 30) return `${days} day${days === 1 ? '' : 's'} ago`
  return d.toLocaleDateString()
}

// The line shown under a client's name: the site it belongs to. A client
// identified by a metadata document is named by that document's URL; a
// registered one only by where it sends the authorization code.
function clientIdentity(client) {
  const full = client.metadata_url ? client.client_id : client.redirect_uris?.[0]
  if (!full) return null
  let host = ''
  try {
    const url = new URL(full)
    if (/^https?:$/.test(url.protocol)) host = url.hostname.replace(/^www\./, '')
  } catch {
    // Not a URL: shown as it is.
  }
  if (/^(localhost|127\.\d+\.\d+\.\d+|\[::1\])$/.test(host)) host = 'An app on a computer'
  return { full, short: host || full }
}

const ALL_SCOPES = ['mcp:tools', 'mcp:read', 'mcp:write']

function Access({ scope }) {
  const scopes = (scope || '').split(' ').map(s => s.trim()).filter(Boolean)
  if (scopes.length === 0) return <span className="text-gray-400">None</span>
  if (ALL_SCOPES.every(s => scopes.includes(s))) {
    return <span className="text-gray-700" title={scopes.join(', ')}>Full access</span>
  }
  return (
    <div className="flex flex-wrap gap-1">
      {scopes.map(s => (
        <code key={s} className="text-sm bg-gray-100 text-gray-600 px-1.5 py-0.5 rounded">{s}</code>
      ))}
    </div>
  )
}

export default function Connections() {
  const [data, setData] = useState(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(null)
  const [busy, setBusy] = useState(null) // client_id being revoked, or 'cleanup'

  const load = useCallback(() => {
    setLoading(true)
    setError(null)
    api.getOauthClients()
      .then(setData)
      .catch(e => setError(e.message))
      .finally(() => setLoading(false))
  }, [])

  useEffect(() => { load() }, [load])

  async function handleRevoke(client) {
    const label = client.client_name || client.client_id
    if (!confirm(
      `Disconnect “${label}”?\n\n` +
      'Its access tokens stop working immediately and the registration is removed. ' +
      'The app must be authorized again to reconnect.'
    )) return

    setBusy(client.client_id)
    setError(null)
    try {
      await api.revokeOauthClient(client.client_id)
      load()
    } catch (e) {
      setError(e.message)
    } finally {
      setBusy(null)
    }
  }

  async function handleCleanup() {
    setBusy('cleanup')
    setError(null)
    try {
      await api.cleanupOauthClients()
      load()
    } catch (e) {
      setError(e.message)
    } finally {
      setBusy(null)
    }
  }

  const connections = data?.connections ?? []
  const unusedCount = data?.unused_count ?? 0

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-4">
        <p className="flex-1 text-base text-gray-500">
          Apps that signed in to this site with OAuth.
        </p>
        <button
          onClick={load}
          disabled={loading}
          className="flex flex-shrink-0 items-center gap-2 px-4 py-2 text-base text-gray-600 hover:text-gray-800 border border-gray-300 rounded-lg bg-white hover:bg-gray-50 transition-colors disabled:opacity-50"
        >
          <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
          Refresh
        </button>
      </div>

      {error && (
        <div className="p-4 bg-red-50 border border-red-200 rounded-xl text-base text-red-700">{error}</div>
      )}

      {/* Table */}
      <div className="bg-white rounded-xl border border-gray-200 overflow-hidden">
        <table className="w-full text-sm">
          <thead>
            <tr className="bg-gray-50 border-b border-gray-200">
              {['Agent', 'Authorized by', 'Access', 'Connected', 'Last active', ''].map(h => (
                <th key={h} className="px-5 py-3 text-left text-sm font-semibold text-gray-500 uppercase tracking-wider whitespace-nowrap">
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-100">
            {loading && !data && (
              <tr>
                <td colSpan={6} className="px-4 py-8 text-center">
                  <RefreshCw className="w-5 h-5 animate-spin text-gray-400 mx-auto" />
                </td>
              </tr>
            )}

            {!loading && connections.length === 0 && (
              <tr>
                <td colSpan={6} className="px-4 py-10 text-center">
                  <Plug className="w-6 h-6 text-gray-300 mx-auto mb-2" />
                  <p className="text-base text-gray-400">No apps are connected yet.</p>
                </td>
              </tr>
            )}

            {connections.map(c => {
              const name = c.client_name || 'Unnamed app'
              const identity = clientIdentity(c)
              return (
                <tr key={c.client_id} className="hover:bg-gray-50 transition-colors">
                  <td className="px-5 py-4">
                    <div className="flex items-center gap-3">
                      <div className="flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-lg bg-indigo-50 text-base font-semibold text-indigo-600" aria-hidden="true">
                        {name.trim().charAt(0).toUpperCase()}
                      </div>
                      <div className="min-w-0">
                        <div className="font-medium text-gray-900 text-base">{name}</div>
                        {identity && (
                          <div className="text-sm text-gray-400 truncate max-w-xs" title={identity.full}>
                            {identity.short}
                          </div>
                        )}
                      </div>
                    </div>
                  </td>
                  <td className="px-5 py-4 text-gray-700">
                    {c.user_missing
                      ? <span className="text-amber-600">User deleted</span>
                      : (c.user_name || c.user_login || 'Unknown')}
                  </td>
                  <td className="px-5 py-4"><Access scope={c.scope} /></td>
                  <td className="px-5 py-4 text-gray-500 whitespace-nowrap" title={formatTime(c.granted_at)}>
                    {formatRelative(c.granted_at)}
                  </td>
                  <td className="px-5 py-4 text-gray-500 whitespace-nowrap" title={[formatTime(c.last_used_at), c.last_ip && `IP address ${c.last_ip}`].filter(Boolean).join('\n')}>
                    {formatRelative(c.last_used_at)}
                  </td>
                  <td className="px-5 py-4 text-right whitespace-nowrap">
                    <button
                      onClick={() => handleRevoke(c)}
                      disabled={busy === c.client_id}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-sm text-red-600 hover:text-red-800 border border-red-200 rounded-lg bg-white hover:bg-red-50 transition-colors disabled:opacity-40"
                    >
                      <Trash2 className="w-4 h-4" />
                      Disconnect
                    </button>
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>

      {/* Never-authorized registrations. Registration is public per RFC 7591,
          so anyone can create these; they grant nothing on their own. */}
      {unusedCount > 0 && (
        <div className="flex items-center gap-2.5 p-4 bg-gray-50 border border-gray-200 rounded-xl text-base text-gray-600">
          <AlertTriangle className="w-5 h-5 flex-shrink-0 text-gray-400" />
          <p className="flex-1">
            {unusedCount} app registration{unusedCount !== 1 ? 's' : ''} never completed sign-in.
          </p>
          <button
            onClick={handleCleanup}
            disabled={busy === 'cleanup'}
            className="flex-shrink-0 px-4 py-2 text-base text-gray-600 hover:text-gray-800 border border-gray-300 rounded-lg bg-white hover:bg-gray-50 transition-colors disabled:opacity-40"
          >
            Clear
          </button>
        </div>
      )}
    </div>
  )
}
