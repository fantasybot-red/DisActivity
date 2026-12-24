import assert from 'node:assert/strict'
import { runInNewContext } from 'node:vm'
import { test } from 'node:test'
import { Presence, toRichActivity } from '../src/presence/api.ts'
import { readYouTubePage } from '../src/presence/youtube-page.ts'
import { mediaPresence } from '../src/presence/presence.ts'

const NOW = 1_800_000_000_000
const sample = (over: Record<string, unknown> = {}) => ({
  kind: 'watch', title: 'A title', channel: 'A channel', paused: false, live: false,
  duration: 200, currentTime: 50, playbackRate: 1, ...over,
})

test('Presence subset: on/setActivity/clearActivity, no App ID', () => {
  const p = new Presence()
  assert.equal(Presence.length, 0)
  assert.equal(p.update(), null)
  let n = 0
  p.on('UpdateData', () => { n++; p.setActivity({ details: ' d\u202e x ', state: 's', startTimestamp: 10 }) })
  assert.deepEqual(p.update(), { details: 'd x', state: 's', startTimestamp: 10_000 })
  p.on('UpdateData', () => p.clearActivity())
  assert.equal(p.update(), null)
  assert.equal(n, 2)
  assert.throws(() => p.on('Other' as 'UpdateData', () => {}), TypeError)
  const bad = new Presence()
  bad.on('UpdateData', () => { bad.setActivity({ details: 'x' }); throw new Error('boom') })
  assert.equal(bad.update(), null)
})

test('toRichActivity converts seconds to ms and rejects bad data', () => {
  assert.equal(toRichActivity(null), null)
  assert.equal(toRichActivity({ details: '   ' }), null)
  assert.deepEqual(toRichActivity({ details: 'd', startTimestamp: 5.9, endTimestamp: 9 }),
    { details: 'd', state: '', startTimestamp: 5900, endTimestamp: 9000 })
  assert.deepEqual(toRichActivity({ details: 'd', startTimestamp: 9, endTimestamp: 9 }),
    { details: 'd', state: '', startTimestamp: 9000 })
  assert.deepEqual(toRichActivity({ details: 'd', startTimestamp: NaN, endTimestamp: Infinity }), { details: 'd', state: '' })
  assert.equal(toRichActivity({ details: 'x'.repeat(500) })?.details.length, 128)
})

test('mediaPresence: playing finite video gets seek-aware ms timestamps', () => {
  assert.deepEqual(mediaPresence(sample(), NOW), {
    details: 'A title', state: 'A channel', startTimestamp: NOW - 50_000, endTimestamp: NOW + 150_000,
  })
  // Seek forward 100s: start moves back, end comes closer.
  const seeked = mediaPresence(sample({ currentTime: 150 }), NOW)
  assert.equal(seeked?.startTimestamp, NOW - 150_000)
  assert.equal(seeked?.endTimestamp, NOW + 50_000)
  // Playback speed must not halve the displayed media position or duration.
  const fast = mediaPresence(sample({ playbackRate: 2 }), NOW)
  assert.equal(fast?.startTimestamp, NOW - 50_000)
  assert.equal(fast?.endTimestamp, NOW + 150_000)
  assert.equal(fast?.playbackRate, 2)
  const exact = mediaPresence(sample({ currentTime: 50.875, duration: 200.125 }), NOW)
  assert.equal(exact?.startTimestamp, NOW - 50_875)
  assert.equal(exact?.endTimestamp, NOW + 149_250)
  const shorts = mediaPresence(sample({ kind: 'shorts' }), NOW)
  assert.equal(shorts?.details, 'A title')
})

test('mediaPresence: paused and live have no timestamps', () => {
  assert.deepEqual(mediaPresence(sample({ paused: true }), NOW), { details: 'A title', state: 'Paused · A channel' })
  assert.deepEqual(mediaPresence(sample({ live: true, duration: null }), NOW), { details: 'A title', state: 'Live · A channel' })
  assert.deepEqual(mediaPresence(sample({ duration: null }), NOW), { details: 'A title', state: 'A channel' })
  assert.equal(mediaPresence(sample({ currentTime: 300 }), NOW)?.endTimestamp, undefined)
})

test('mediaPresence: malformed or no media returns null and never throws', () => {
  const cases: unknown[] = [null, undefined, 1, 'x', [], {}, sample({ kind: 'home' }), sample({ title: '' }),
    sample({ channel: '  ' }), sample({ title: 5 }), sample({ paused: 'no' }), sample({ live: undefined }),
    sample({ duration: 0 }), sample({ duration: NaN }), sample({ duration: Infinity }), sample({ duration: '9' }),
    sample({ currentTime: -1 }), sample({ currentTime: NaN }), sample({ playbackRate: 0 }), sample({ playbackRate: 99 }),
    sample({ title: 'x'.repeat(300) })]
  for (const c of cases) assert.equal(mediaPresence(c, NOW), null, JSON.stringify(c))
  for (const now of [NaN, Infinity, 0, -1, '1' as unknown as number]) assert.equal(mediaPresence(sample(), now), null)
})

test('mediaPresence output carries no extra fields, URLs or IDs', () => {
  const out = mediaPresence({ ...sample(), videoId: 'abc123', url: 'https://www.youtube.com/watch?v=abc123' }, NOW)
  assert.deepEqual(Object.keys(out ?? {}).sort(), ['details', 'endTimestamp', 'startTimestamp', 'state'])
  assert.doesNotMatch(JSON.stringify(out), /abc123|youtube\.com/)
})

// ---- simulated DOM for readYouTubePage ---------------------------------------------

interface Fixture {
  url?: string
  top?: boolean
  video?: Record<string, unknown> | null
  title?: string
  channel?: string
  ad?: boolean
  adOverlay?: boolean
  badge?: string
  kind?: 'watch' | 'shorts'
}

function read(f: Fixture = {}): unknown {
  const url = new URL(f.url ?? 'https://www.youtube.com/watch?v=SECRET123')
  const shorts = f.kind === 'shorts' || url.pathname.startsWith('/shorts/')
  const el = (textContent: string, extra: object = {}) => ({
    textContent, getAttribute: () => null, classList: { contains: () => false }, ...extra,
  })
  const video = f.video === null ? null : {
    readyState: 4, duration: 200, currentTime: 50, paused: false, ended: false, playbackRate: 1,
    closest: () => ({ classList: { contains: (c: string) => f.ad && c === 'ad-showing' } }),
    ...f.video,
  }
  const title = f.title === undefined ? 'Some title' : f.title
  const channel = f.channel === undefined ? 'Some channel' : f.channel
  const watchDom: Record<string, unknown> = {
    '#movie_player video.html5-main-video': video,
    'ytd-watch-metadata h1': title && el(`  ${title}\n `),
    'ytd-watch-metadata #owner ytd-channel-name a': channel && el(channel),
    '.ytp-ad-player-overlay': f.adOverlay ? el('', { getClientRects: () => [1] }) : null,
  }
  const reel = {
    querySelector: (s: string) => ({
      video, 'h2.ytShortsVideoTitleViewModelShortsVideoTitle': title && el(title),
      '.ytReelChannelBarViewModelChannelName a': channel && el(channel),
    } as Record<string, unknown>)[s === 'video' ? 'video' : s] ?? null,
  }
  const document = {
    querySelector: (s: string) => (shorts
      ? ({ 'ytd-reel-video-renderer[is-active]': reel, '.ytp-ad-player-overlay': f.adOverlay ? el('', { getClientRects: () => [1] }) : null } as Record<string, unknown>)[s]
      : watchDom[s]) ?? null,
    querySelectorAll: (s: string) => (s.includes('[aria-label]') && f.badge
      ? [el('', { getAttribute: () => f.badge })] : []),
  }
  const win: Record<string, unknown> = {}
  win.top = f.top === false ? {} : win
  const sandbox = {
    location: { protocol: url.protocol, port: url.port, hostname: url.hostname, pathname: url.pathname },
    window: win,
    document,
  }
  // Run the function from its source text in a context with ONLY the DOM stubs,
  // proving it needs no outside bindings (as with chrome.scripting.executeScript).
  const fn = runInNewContext(`(${readYouTubePage.toString()})`, sandbox) as () => unknown
  // executeScript results are structured-cloned; JSON round trip drops the foreign realm.
  const result = fn()
  return result === null ? null : JSON.parse(JSON.stringify(result))
}

test('readYouTubePage reads title/channel/state on /watch and /shorts without ids', () => {
  const watch = read()
  assert.deepEqual(watch, {
    kind: 'watch', title: 'Some title', channel: 'Some channel', paused: false, live: false,
    duration: 200, currentTime: 50, playbackRate: 1,
  })
  assert.doesNotMatch(JSON.stringify(watch), /SECRET123/)
  assert.equal((read({ video: { paused: true } }) as { paused: boolean }).paused, true)
  assert.equal((read({ video: { ended: true } }) as { paused: boolean }).paused, true)
  assert.equal((read({ video: { duration: Infinity } }) as { live: boolean }).live, true)
  assert.equal((read({ channel: '' }) as { channel: string }).channel, 'YouTube')
  const short = read({ url: 'https://m.youtube.com/shorts/SECRET456' }) as { kind: string }
  assert.equal(short.kind, 'shorts')
  assert.doesNotMatch(JSON.stringify(short), /SECRET456/)
  assert.deepEqual(mediaPresence(watch, NOW)?.details, 'Some title')
})

test('readYouTubePage rejects other pages, hosts, frames, ads, bad players and private videos', () => {
  const bad: Fixture[] = [
    { url: 'http://www.youtube.com/watch?v=x' }, { url: 'https://evil.com/watch?v=x' },
    { url: 'https://www.youtube.com.evil.com/watch?v=x' }, { url: 'https://music.youtube.com/watch?v=x' },
    { url: 'https://www.youtube.com:8443/watch?v=x' }, { url: 'https://www.youtube.com/' },
    { url: 'https://www.youtube.com/results?search_query=x' }, { url: 'https://www.youtube.com/embed/x' },
    { top: false }, { video: null }, { title: '' }, { ad: true }, { adOverlay: true },
    { video: { readyState: 0 } }, { video: { duration: NaN } }, { video: { duration: 0 } },
    { video: { currentTime: NaN } }, { badge: 'Unlisted' }, { badge: 'private' },
    { url: 'https://www.youtube.com/shorts/x', video: null },
  ]
  for (const f of bad) assert.equal(read(f), null, JSON.stringify(f))
  assert.notEqual(read({ url: 'https://youtube.com/watch?v=x' }), null)
  assert.notEqual(read({ url: 'https://m.youtube.com/watch?v=x' }), null)
})

test('readYouTubePage is self-contained and read-only', () => {
  const src = readYouTubePage.toString()
  assert.doesNotMatch(src, /\b(fetch|XMLHttpRequest|WebSocket|sendBeacon|chrome|localStorage|eval|import|require)\b/)
  assert.doesNotMatch(src, /\.(click|play|pause|setAttribute|appendChild|remove|innerHTML|dispatchEvent)\b|\bvideo\.\w+\s*=[^=]/)
})
