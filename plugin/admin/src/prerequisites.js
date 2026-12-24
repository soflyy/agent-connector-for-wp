// What a site still needs before an agent can connect with the chosen method.
// Returns [{ met, title, detail, offerPassword }], unmet ones first, or an
// empty list when nothing is missing: met items only give context to the rest.

const HTTPS = 'Turn on HTTPS'
const isHttps = (url) => /^https:/i.test(url)

export function prerequisites(method, { agent, serverUrl, isLocal, canUsePassword, status }) {
  const items = method === 'oauth'
    ? oauthItems({ agent, serverUrl, isLocal, status })
    : passwordItems({ serverUrl, status })
  const unmet = items.filter((item) => !item.met)
  if (!unmet.length) return []
  // OAuth can't work yet, but the other method can: offer it once.
  if (method === 'oauth' && canUsePassword) {
    unmet[0] = { ...unmet[0], detail: unmet[0].passwordDetail || unmet[0].detail, offerPassword: true }
  }
  return [...unmet, ...items.filter((item) => item.met)]
}

// Splits what's missing in two for the method tabs: `shared` blocks both
// methods, so it goes above the tabs, alone until it's fixed; `own` is only
// about the selected one.
export function prerequisitesByScope(method, params) {
  const own = prerequisites(method, params)
  const needsHttps = (m) => prerequisites(m, params).some((item) => !item.met && item.title === HTTPS)
  if (!needsHttps('oauth') || !needsHttps('password')) return { shared: [], own }
  return {
    shared: [{
      title: HTTPS,
      detail: 'Both ways to connect need it. On a local development site, you can set WP_ENVIRONMENT_TYPE to local in wp-config.php instead.',
    }],
    own: [],
  }
}

function oauthItems({ agent, serverUrl, isLocal, status }) {
  const items = []
  // A CLI agent runs on this machine, so it can open a local site.
  if (!agent.cli) {
    items.push(isLocal ? {
      title: 'Put your site online',
      detail: `${agent.label} can't open a site on your own computer or network. Connect your live site instead.`,
      passwordDetail: `${agent.label} can't sign in to a site on your own computer or network. An application password works here.`,
    } : { met: true, title: 'Your site is online' })
  }
  // The plugin keeps OAuth off on a public site without HTTPS, and some agents
  // refuse http:// URLs anywhere.
  if (!status.oauthTransportAllowed || (agent.httpsOnly && !isHttps(serverUrl))) {
    items.push({
      title: HTTPS,
      detail: isHttps(serverUrl)
        ? 'WordPress doesn\'t detect HTTPS on this site. Fix that, then come back to this page.'
        : 'This site uses http://. Switch it to https://, then come back to this page.',
    })
  } else if (isHttps(serverUrl)) {
    items.push({ met: true, title: 'HTTPS is on' })
  }
  return items
}

function passwordItems({ serverUrl, status }) {
  const { pwAvailable, pwUnavailableReason: reason, pwUnavailablePlugin: plugin } = status
  const disabled = reason === 'disabled' || reason === 'disabled_for_user'
  if (!pwAvailable && !disabled) {
    return [{
      title: HTTPS,
      detail: 'WordPress only allows application passwords over HTTPS. On a local development site, you can set WP_ENVIRONMENT_TYPE to local in wp-config.php instead.',
    }]
  }
  const who = plugin ? `The "${plugin}" plugin` : 'A plugin or theme'
  const forWhom = reason === 'disabled_for_user' ? ' for your account' : ''
  const where = plugin ? 'Allow them in its settings' : 'Check your security plugin\'s settings'
  return [
    pwAvailable
      ? { met: true, title: 'Application passwords are on' }
      : { title: 'Turn on application passwords', detail: `${who} turned them off${forWhom}. ${where}, then reload this page.` },
    ...(isHttps(serverUrl) ? [{ met: true, title: 'HTTPS is on' }] : []),
  ]
}
