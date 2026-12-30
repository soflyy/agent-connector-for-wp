// What a site still needs before an agent can connect with the chosen method.
// Returns [{ met, title, detail, offerPassword, guess }], unmet ones first, or
// an empty list when nothing is missing: met items only give context to the
// rest. `guess` marks an unmet item that may be wrong.

const isHttps = (url) => /^https:/i.test(url)

// Whether apps that connect from the internet (Claude, ChatGPT, Gemini) can
// open the site, judged by the address they would be given:
//   'local'   - the address can't be opened from the internet, whoever asks;
//   'maybe'   - the address looks public, but WordPress says the site is local;
//   'unknown' - nothing says it's local. That doesn't prove it's online: a
//               firewall, a VPN or a hosts file entry can't be seen from here.
// Command-line agents run on the same computer, so none of this applies to
// them (see the `cli` flag in Connect.jsx).
export function siteReach(serverUrl, envType) {
  let host = ''
  try { host = new URL(serverUrl).hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '') } catch {}
  if (host && isPrivateHost(host)) return 'local'
  return envType === 'local' ? 'maybe' : 'unknown'
}

// Names that are never on the public internet: reserved by RFC 2606, 6761,
// 6762, 7686 and 8375, ICANN's .internal, and .home and .corp, which ICANN
// won't hand out.
const PRIVATE_NAMES = /(^|\.)(localhost|local|test|example|invalid|internal|onion|home|corp|home\.arpa)$/
// Public names that developer tools point at this computer (127.0.0.1).
const LOOPBACK_NAMES = /(^|\.)(ddev\.site|lndo\.site|lvh\.me|localtest\.me)$/

function isPrivateHost(host) {
  if (host.includes(':')) {
    // IPv6: unspecified, loopback, unique local (fc00::/7), link-local (fe80::/10).
    return host === '::' || host === '::1' || /^f[cd]/.test(host) || /^fe[89ab]/.test(host)
  }
  const ip = host.match(/^(\d{1,3})\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/)
  if (ip) {
    const [a, b] = [Number(ip[1]), Number(ip[2])]
    return a === 0 || a === 10 || a === 127 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31)
      || (a === 169 && b === 254) // link-local
      || (a === 100 && b >= 64 && b <= 127) // shared by carriers and VPNs such as Tailscale
  }
  // A name without a dot only means something on its own network.
  return !host.includes('.') || PRIVATE_NAMES.test(host) || LOOPBACK_NAMES.test(host)
}

export function prerequisites(method, { agent, serverUrl, reach, canUsePassword, status }) {
  // OAuth can't work yet, but the other method can: offer it once.
  const offer = method === 'oauth' && canUsePassword
  const items = method === 'oauth'
    ? oauthItems({ agent, serverUrl, reach, status })
    : passwordItems({ serverUrl, status })
  // passwordDetail is only for choosing the wording below.
  const unmet = items.filter((item) => !item.met).map(({ passwordDetail, ...item }, i) => (
    i === 0 && offer ? { ...item, detail: passwordDetail || item.detail, offerPassword: true } : item
  ))
  if (!unmet.length) return []
  return [...unmet, ...items.filter((item) => item.met)]
}

function oauthItems({ agent, serverUrl, reach, status }) {
  const items = []
  // "Other" is a tile, not an app's name.
  const name = agent.id === 'other' ? 'Your app' : agent.label
  // A CLI agent runs on this machine, so it can open a local site.
  if (!agent.cli) {
    // Nothing is said when the site isn't known to be local: whether it's
    // really online can't be checked from here (see siteReach()).
    if (reach === 'local') {
      items.push({
        guess: true, // a tunnel can make a local site public
        title: 'Put your site online',
        detail: `${name} can't open a site on your own computer or network. Connect your live site instead.`,
        passwordDetail: `${name} can't sign in to a site on your own computer or network.`,
      })
    } else if (reach === 'maybe') {
      items.push({
        guess: true,
        title: 'Check that your site is online',
        detail: `WordPress reports this as a local site. ${name} can't open a site on your own computer or network.`,
      })
    }
  }
  // The plugin keeps OAuth off on a public site without HTTPS, and some agents
  // refuse http:// URLs anywhere.
  if (!status.oauthTransportAllowed || (agent.httpsOnly && !isHttps(serverUrl))) {
    items.push({
      title: 'Turn on HTTPS',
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
      title: 'Turn on HTTPS',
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
