import { copyFileSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { domainToASCII } from 'node:url'

const [root, revision] = process.argv.slice(2)
if (!root || !/^[a-f0-9]{40}$/.test(revision ?? '')) {
  console.error('Usage: npm run update:premid -- <PreMiD Activities directory> <full commit SHA>')
  process.exit(1)
}

const catalog = []
const names = (dir) => readdirSync(dir, { withFileTypes: true })
  .filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort()
const websites = join(root, 'websites')
for (const letter of names(websites)) {
  const group = join(websites, letter)
  for (const directory of names(group)) {
    const file = join(group, directory, 'metadata.json')
    if (!readdirSync(join(group, directory)).includes('metadata.json')) continue
    const { service, url, logo } = JSON.parse(readFileSync(file, 'utf8'))
    if (typeof service !== 'string' || !service.trim()) continue
    const hosts = (Array.isArray(url) ? url : [url]).flatMap((entry) => {
      if (typeof entry !== 'string' || /[\s:/@*?#]/.test(entry)) return []
      const hostname = domainToASCII(entry).toLowerCase().replace(/\.$/, '')
      // Use explicit public DNS names, not regex rules, IP literals or localhost.
      return /^(?:[a-z0-9-]+\.)+[a-z][a-z0-9-]*$/.test(hostname) && !hostname.endsWith('.localhost') ? [hostname] : []
    })
    if (!hosts.length) continue
    const image = typeof logo === 'string' ? URL.parse(logo) : null
    const safeLogo = image?.origin === 'https://cdn.rcd.gg' && !image.username && !image.password &&
      image.pathname.startsWith('/PreMiD/websites/') && !image.search && !image.hash
    catalog.push({ name: service.trim(), logo: safeLogo ? image.href : '', hosts: [...new Set(hosts)].sort() })
  }
}
if (!catalog.length) throw new Error('No website metadata was found.')

mkdirSync(new URL('../src/data/', import.meta.url), { recursive: true })
mkdirSync(new URL('../public/', import.meta.url), { recursive: true })
copyFileSync(join(root, 'LICENSE'), new URL('../public/PreMiD-LICENSE.txt', import.meta.url))
writeFileSync(new URL('../src/data/premid.json', import.meta.url), `{"revision":${JSON.stringify(revision)},"websites":[\n${catalog.map((entry) => JSON.stringify(entry)).join(',\n')}\n]}\n`)
writeFileSync(new URL('../public/PreMiD-CATALOG.txt', import.meta.url), `PreMiD Activities catalog source: https://github.com/PreMiD/Activities/tree/${revision}/websites\nCorresponding source form: src/data/premid.json in the DisActivity extension source repository.\nLicense: PreMiD-LICENSE.txt\n`)
console.log(`Generated ${catalog.length} website entries from ${revision}`)
