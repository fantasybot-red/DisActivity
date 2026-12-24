import catalog from '../data/premid.json' with { type: 'json' }

interface Website {
  name: string
  logo: string
}

// For shared hosts, keep the first entry in upstream path order.
const byHostname = new Map<string, Website>()
for (const { name, logo, hosts } of catalog.websites) {
  const website = { name, logo }
  for (const host of hosts) if (!byHostname.has(host)) byHostname.set(host, website)
}

// Match bare/www aliases without overriding an explicit catalog entry.
for (const [host, website] of [...byHostname]) {
  const alias = host.startsWith('www.') ? host.slice(4) : `www.${host}`
  if (!byHostname.has(alias)) byHostname.set(alias, website)
}

export function matchWebsite(url: string): Website | null {
  if (!/^https?:\/\//i.test(url)) return null
  try {
    const parsed = new URL(url)
    if (parsed.username || parsed.password || parsed.port) return null
    return byHostname.get(parsed.hostname.replace(/\.$/, '')) ?? null
  } catch {
    return null
  }
}
