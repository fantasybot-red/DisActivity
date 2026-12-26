import catalog from '../data/activities.json' with { type: 'json' }
import { matchWebsite } from '../lib/premid.ts'
import { readerFor } from '../shared/rich-presence.ts'
import { readMediaPage } from '../presence/media-page.ts'
import { readNetflixPage } from '../presence/netflix-page.ts'
import { readYouTubePage } from '../presence/youtube-page.ts'
import { mediaPresence } from '../presence/presence.ts'
import { toRichActivity } from '../presence/api.ts'
import type { RichActivity } from '../shared/types.ts'

const readers = { youtube: readYouTubePage, netflix: readNetflixPage, media: readMediaPage }
const scripts = new Map(Object.entries(catalog.scripts))
type Tab = Pick<chrome.tabs.Tab, 'id' | 'url' | 'incognito' | 'pendingUrl' | 'status'>

// Runs in the same isolated world as the local bundle, scoped to one document.
async function sampleWebsite(name: string, url: string) {
  if (window.top !== window || document.hidden || location.href !== url) return null
  const scope = globalThis as typeof globalThis & {
    __rpcActivity?: { name: string; update(): Promise<unknown> }
    __rpcActivityRequest?: { name: string; url: string }
  }
  if (scope.__rpcActivity?.name !== name) {
    scope.__rpcActivityRequest = { name, url }
    return { needsBundle: true }
  }
  return { activity: await scope.__rpcActivity.update() }
}

function websiteButtons(value: unknown, service: string): NonNullable<RichActivity['buttons']> {
  const buttons: NonNullable<RichActivity['buttons']> = []
  if (!Array.isArray(value)) return buttons
  for (const button of value) {
    if (typeof button?.label !== 'string' || typeof button?.url !== 'string') continue
    const label = button.label.trim()
    if (!label || label.length > 32 || /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/.test(label)) continue
    let url: URL
    try { url = new URL(button.url) } catch { continue }
    if (url.protocol !== 'https:' || url.hostname.endsWith('.') || matchWebsite(url.href)?.name !== service) continue
    url.search = ''
    url.hash = ''
    if (url.href.length <= 512 && !buttons.some((button) => button.url === url.href)) {
      buttons.push({ label, url: url.href })
    }
    if (buttons.length === 2) break
  }
  return buttons
}

function websiteActivity(value: unknown, service: string): RichActivity | null {
  if (!value || typeof value !== 'object') return null
  const data = value as Record<string, unknown>
  const { details, state, type, startTimestamp, endTimestamp } = data
  if (typeof details !== 'string' || /https?:\/\//i.test(details)) return null
  const result = toRichActivity({
    details,
    state: typeof state === 'string' && !/https?:\/\//i.test(state) ? state : '',
    startTimestamp: typeof startTimestamp === 'number' ? startTimestamp : undefined,
    endTimestamp: typeof endTimestamp === 'number' ? endTimestamp : undefined,
  })
  if (!result) return null
  result.type = type === 2 || type === 3 || type === 5 ? type : 0
  const buttons = websiteButtons(data.buttons, service)
  if (buttons.length) result.buttons = buttons
  return result
}

export async function readActiveMedia(
  target: { id: number; url: string },
  getActiveTab: () => Promise<Tab | null | undefined>,
  enabled: () => boolean,
): Promise<RichActivity | null | undefined> {
  const site = matchWebsite(target.url)
  if (!site || !enabled()) return null
  const url = new URL(target.url)
  if (url.protocol !== 'https:' || url.hostname.endsWith('.')) return null
  const reader = readerFor(target.url)
  const script = scripts.get(site.name)
  if (!reader && !script) return null
  if (!await chrome.permissions.contains({ origins: [`${url.origin}/*`] })) return null
  const tab = await getActiveTab()
  if (tab === undefined) return undefined
  if (!enabled() || tab?.id !== target.id || tab.url !== target.url || tab.pendingUrl || tab.incognito) return null

  // A committed document can already have usable media long before load.
  // Until then a missing player is not evidence that playback stopped.
  const missing = tab.status === 'loading' ? undefined : null
  const injection = { target: { tabId: target.id, frameIds: [0] }, world: 'ISOLATED' as const, injectImmediately: true }
  // The packaged activity is loaded on demand, not imported into the worker.
  const sampleActivity = async () => {
    if (!script || !enabled()) return null
    const sample = () => chrome.scripting.executeScript({
      ...injection, func: sampleWebsite, args: [site.name, target.url],
    })
    let [frame] = await sample()
    if (!enabled()) return null
    if (frame?.result?.needsBundle) {
      await chrome.scripting.executeScript({
        target: { tabId: target.id, documentIds: [frame.documentId] },
        world: 'ISOLATED', injectImmediately: true, files: [`activities/bundle-${script}.js`],
      })
      if (!enabled()) return null
      ;[frame] = await sample()
    }
    if (!enabled()) return null
    return websiteActivity(frame?.result?.activity, site.name)
  }
  // Keep YouTube's public-player guard in front of any upstream activity.
  // Netflix's upstream watch branch depends on an authenticated API; use the
  // local player there while using the original activity for supported browsing.
  if (reader !== 'youtube' && reader !== 'netflix') {
    const original = await sampleActivity()
    if (original || !reader || !enabled()) return original ?? missing
  }
  if (!reader || !enabled()) return null
  const [frame] = await chrome.scripting.executeScript({ ...injection, func: readers[reader], args: [target.url] })
  if (!enabled()) return null
  const activity = mediaPresence(frame?.result, Date.now())
  if (!activity) return missing
  if (reader === 'netflix') {
    const id = url.pathname.match(/^\/watch\/(\d+)\/?$/)?.[1]
    if (id) activity.buttons = [{ label: 'Watch on Netflix', url: `https://www.netflix.com/watch/${id}` }]
    return activity
  }
  if (reader !== 'youtube') return activity

  const original = tab.status === 'loading' ? null : await sampleActivity()
  if (!enabled()) return null
  // Use PreMiD's player details when it recognizes the same title. Keep the
  // local timer (which knows the actual playback rate) and sanitized links.
  if (original && (original.type === 2 || original.type === 3) && original.details === activity.details) {
    activity.details = original.details
    activity.type = original.type
    if (original.state && !frame.result?.paused && !frame.result?.live) activity.state = original.state
  }

  // Like PreMiD, link the video and its channel; never forward the tab's query string.
  const id = url.pathname.startsWith('/shorts/') ? url.pathname.split('/')[2] : url.searchParams.get('v')
  if (!id || !/^[a-zA-Z0-9_-]{11}$/.test(id)) return activity
  activity.thumbnail = `https://i.ytimg.com/vi/${id}/hqdefault.jpg`
  activity.buttons = [{
    label: frame.result?.live ? 'Watch Stream' : 'Watch Video',
    url: `https://www.youtube.com/watch?v=${id}`,
  }]
  const channel = frame.result?.channelPath
  if (channel && /^\/(?:@|channel\/|c\/|user\/)[a-zA-Z0-9._-]{1,100}$/.test(channel)) {
    activity.buttons.push({ label: 'View Channel', url: `https://www.youtube.com${channel}` })
  }
  return activity
}
