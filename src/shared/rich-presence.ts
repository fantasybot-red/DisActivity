import { matchWebsite } from '../lib/premid.ts'

export function readerFor(href: string): 'youtube' | 'netflix' | 'media' | null {
  if (!matchWebsite(href)) return null
  const url = new URL(href)
  if (url.protocol !== 'https:' || url.hostname.endsWith('.')) return null
  const host = url.hostname.replace(/^www\./, '')
  if (host === 'youtube.com' || host === 'm.youtube.com') {
    return /^\/(watch\/?|shorts\/[^/]+\/?)$/.test(url.pathname) ? 'youtube' : null
  }
  if (host === 'netflix.com') return /^\/watch\/\d+\/?$/.test(url.pathname) ? 'netflix' : null
  return 'media'
}
