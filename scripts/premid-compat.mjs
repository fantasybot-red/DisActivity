// Build-time adaptations for the isolated DisActivity runtime. The vendor checkout is untouched.
function replaceSection(source, start, end, replacement) {
  const from = source.indexOf(start)
  const to = from < 0 ? -1 : source.indexOf(end, from + start.length)
  if (to < 0) throw new Error(`PreMiD compatibility anchors changed: ${start} … ${end}`)
  return source.slice(0, from) + replacement + source.slice(to)
}

export function adaptSource(path, source) {
  if (path === 'websites/N/Netflix/functions/fetchMetadata.ts') {
    // Not available locally: do not call Netflix's authenticated metadata API.
    return 'export const metadata = null; export function fetchMetadata() {} export function clearMetadata() {}'
  }
  if (path === 'websites/Y/YouTube/video_sources/api.ts') return 'export default { isActive: () => false }'
  if (path === 'websites/Y/YouTube/util/pvPrivacyUI.ts') return 'export const pvPrivacyUI = (privacy) => privacy'
  if (path === 'websites/Y/YouTube/util/index.ts') {
    source = source.replace(/^  privacyParentBox: .*\n/gm, '')
    return replaceSection(source, '// eslint-disable-next-line import/no-mutable-exports', 'const desktopSelectors =', `
export const strings = presence.readLocalStrings(stringMap)
export const checkStringLanguage = () => true
export function getSetting(setting, fallback = null) {
  return presence.readLocalSetting(setting) ?? fallback
}
export function getThumbnail(id) {
  return /^[a-zA-Z0-9_-]{11}$/.test(id) ? \`https://i.ytimg.com/vi/\${id}/hqdefault.jpg\` : undefined
}

`)
  }
  if (path === 'websites/Y/YouTube/presence.ts') {
    // Keep the configured privacy behavior without writing to the site's page or storage.
    source = replaceSection(source, '    let perVideoPrivacy = privacy', '    // Update title to indicate', '    const perVideoPrivacy = privacy\n\n')
    // If no upstream resolver recognizes this player, keep the local player fallback.
    return replaceSection(source, '      nullResolver,', '    const title = resolver.getTitle()', '    ].find(resolver => resolver.isActive())\n    if (!resolver) return\n')
  }
  return source
}
