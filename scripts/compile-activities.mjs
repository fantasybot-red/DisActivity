import { build } from 'esbuild'
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, readdirSync, writeFileSync, rmSync } from 'node:fs'
import { join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { adaptSource } from './premid-compat.mjs'

const [source] = process.argv.slice(2)
if (!source) throw new Error('Pass the extracted PreMiD Activities source directory')
const root = resolve(source)
const project = fileURLToPath(new URL('../', import.meta.url))
const catalog = JSON.parse(readFileSync(join(project, 'src/data/premid.json'), 'utf8'))
const dir = join(project, 'public/activities')
const json = (path) => JSON.parse(readFileSync(path, 'utf8'))
const general = json(join(root, 'websites/general.json'))
const entries = {}
const index = {}
const blocked = {}
const helpers = join(root, 'premid/src/index.ts')
const runtime = readFileSync(join(project, 'scripts/website-runtime.js'), 'utf8')
const byName = new Map(catalog.websites.map((entry) => [entry.name, entry]))
const directories = (path) => readdirSync(path, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort()
for (const group of directories(join(root, 'websites'))) {
  for (const site of directories(join(root, 'websites', group))) {
    const folder = join(root, 'websites', group, site)
    const files = readdirSync(folder)
    if (!files.includes('presence.ts') || !files.includes('metadata.json')) continue
    const { service, settings } = json(join(folder, 'metadata.json'))
    if (!byName.has(service)) continue
    const id = createHash('sha256').update(`${group}/${site}`).digest('hex').slice(0, 16)
    entries[id] = join(folder, 'presence.ts')
    const strings = {}
    for (const file of files.filter((file) => file.endsWith('.json') && file !== 'metadata.json' && file !== 'package.json')) {
      for (const [key, entry] of Object.entries(json(join(folder, file)))) {
        if (typeof entry?.message === 'string') strings[key] = entry.message
      }
    }
    const defaults = Object.fromEntries((settings ?? []).map(({ id, value }) => [id, value]))
    index[id] = { service, defaults, strings }
  }
}
if (Object.keys(entries).length !== byName.size) throw new Error('Incomplete website source or mismatched catalog')
const result = await build({
  entryPoints: entries, outdir: dir, write: false, bundle: true, format: 'iife', target: 'chrome120',
  minifyWhitespace: true, minifySyntax: true, legalComments: 'none',
  alias: { premid: helpers }, nodePaths: [join(project, 'node_modules')],
  plugins: [{ name: 'adapt-activities', setup(context) {
    context.onLoad({ filter: /\.ts$/ }, ({ path }) => {
      const source = readFileSync(path, 'utf8').replace(/\r\n/g, '\n')
      const contents = adaptSource(relative(root, path).split(sep).join('/'), source)
        .replace(/\bclientId\s*:\s*['"`]\d+['"`]/g, "clientId: ''")
      return { loader: 'ts', contents }
    })
  } }],
})
const scripts = {}
const bundles = Array.from({ length: 32 }, () => [])
for (const file of result.outputFiles) {
  const id = file.path.slice(-19, -3)
  const { service, defaults, strings } = index[id]
  const code = file.text
  // Do not install scripts requiring access outside a bounded, read-only DOM update.
  const restricted = /\b(?:chrome|browser|eval|Function|fetch|XMLHttpRequest|WebSocket|Worker|sendBeacon|localStorage|sessionStorage|indexedDB|setInterval|setTimeout|addEventListener|postMessage|execInPage|getPageVariable|onRequest|importScripts|MutationObserver|createElement|appendChild|insertAdjacentHTML|setAttribute|removeChild|replaceChild|dispatchEvent|openDatabase|caches|BroadcastChannel|WebTransport|RTCPeerConnection|globalThis|importScripts|WebAssembly|requestAnimationFrame|sendMessage|clipboard|serviceWorker)\b|document\.cookie|\.(?:innerHTML|outerHTML|textContent|href|src)\s*=[^=]|\bnew Image\b|\.(?:click|remove|submit|write|play|pause|open|assign|replaceWith|insertBefore|prepend|append|focus|blur)\(|\bimport\(|\bclientId:["\x27`]\d+/.exec(code)
  if (restricted) {
    blocked[service] = restricted[0]
    continue
  }
  for (const [key, entry] of Object.entries(general)) if (code.includes(key)) strings[key] = entry.message
  const config = JSON.stringify({ service, defaults, strings, hosts: byName.get(service).hosts })
  const bucket = parseInt(id.slice(0, 2), 16) % bundles.length
  const bundle = String(bucket).padStart(2, '0')
  bundles[bucket].push(`case ${JSON.stringify(service)}: return [${config}, (Presence) => {${code}\n}]`)
  scripts[service] = bundle
}
rmSync(dir, { recursive: true, force: true })
mkdirSync(dir, { recursive: true })
for (const [bucket, cases] of bundles.entries()) {
  const file = `bundle-${String(bucket).padStart(2, '0')}.js`
  const contents = runtime.replace('/*ACTIVITIES*/', () => cases.sort().join('\n'))
  writeFileSync(join(dir, file), contents)
}
const sorted = (record) => Object.fromEntries(Object.keys(record).sort().map((key) => [key, record[key]]))
writeFileSync(join(project, 'src/data/activities.json'), JSON.stringify({ revision: catalog.revision, scripts: sorted(scripts) }, null, 2) + '\n')
writeFileSync(join(project, 'scripts/unsupported-activities.json'), JSON.stringify(sorted(blocked), null, 2) + '\n')
console.log(`Compiled ${result.outputFiles.length} activities; packaged ${Object.keys(scripts).length} in ${bundles.length} bundles; ${Object.keys(blocked).length} require unsupported capabilities.`)
