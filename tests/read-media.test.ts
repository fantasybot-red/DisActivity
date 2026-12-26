import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'
import { readActiveMedia } from '../src/background/read-media.ts'
import { readerFor } from '../src/shared/rich-presence.ts'
import { buildPresence } from '../src/lib/activity.ts'

const video = { tagName: 'VIDEO', readyState: 4, duration: 300, currentTime: 50, playbackRate: 1, paused: false, ended: false }

function mockBrowser(t: import('node:test').TestContext, url: string, granted = true, bundleSource?: string) {
  const target = { id: 7, url, incognito: false }
  const calls: string[] = []
  const window: Record<string, unknown> = {}
  window.top = window
  const elements = new Map<string, unknown>()
  const document = {
    hidden: false,
    querySelector: (selector: string) => elements.get(selector) ?? null,
    querySelectorAll: (selector: string) => selector === 'video, audio' ? [video] : [],
  }
  const navigator = { mediaSession: { metadata: { title: 'Sample show', artist: 'Episode one' }, playbackState: 'playing' } }
  const location = new URL(url)
  const sandbox = { location, window, document: Object.assign(document, { location }), navigator, URL, URLSearchParams }
  const chrome = {
    permissions: { contains: async ({ origins }: { origins: string[] }) => {
      assert.deepEqual(origins, [`${new URL(url).origin}/*`])
      return granted
    } },
    scripting: { executeScript: async (options: chrome.scripting.ScriptInjection<unknown[], unknown>) => {
      assert.equal(options.injectImmediately, true)
      if (options.files) {
        const [file] = options.files
        assert.match(file, /^activities\/bundle-\d{2}\.js$/)
        assert.deepEqual(options.target, { tabId: 7, documentIds: ['fixture'] })
        calls.push(file)
        const source = bundleSource ?? readFileSync(new URL(`../public/${file}`, import.meta.url), 'utf8')
        return [{ frameId: 0, result: await runInNewContext(source, sandbox, { timeout: 500 }) }]
      }
      calls.push(options.func!.name)
      assert.equal(options.world, 'ISOLATED')
      assert.deepEqual(options.target, { tabId: target.id, frameIds: [0] })
      const reader = runInNewContext(`(${options.func!.toString()})`, sandbox)
      return [{ frameId: 0, documentId: 'fixture', result: await reader(...options.args!) }]
    } },
  }
  const original = Object.getOwnPropertyDescriptor(globalThis, 'chrome')
  Object.defineProperty(globalThis, 'chrome', { value: chrome, configurable: true })
  t.after(() => {
    if (original) Object.defineProperty(globalThis, 'chrome', original)
    else Reflect.deleteProperty(globalThis, 'chrome')
  })
  const read = () => readActiveMedia(target, async () => target, () => true)
  return { target, calls, elements, document, read, reload: () => runInNewContext('delete globalThis.__rpcActivity', sandbox) }
}

test('Netflix active player returns show and episode to the background worker', async (t) => {
  const { elements, calls, read } = mockBrowser(t, 'https://www.netflix.com/watch/123?token=private')
  elements.set('.watch-video video, .watch-video--player-view video, video', video)
  const result = await read()
  assert.deepEqual(calls, ['readNetflixPage'])
  assert.equal(result?.details, 'Sample show')
  assert.equal(result?.state, 'Episode one')
  assert.deepEqual(result?.buttons, [{ label: 'Watch on Netflix', url: 'https://www.netflix.com/watch/123' }])
  const entry = buildPresence({ name: 'Netflix', rich: result, clientId: '1', sessionId: '2', createdAt: Date.now() }).activities[0]
  assert.deepEqual(entry.buttons, ['Watch on Netflix'])
  assert.deepEqual(entry.metadata?.button_urls, ['https://www.netflix.com/watch/123'])
  assert.doesNotMatch(JSON.stringify(result), /private|token=/)
  assert.equal(readerFor('https://www.netflix.com/browse'), null)
})

test('YouTube hidden ad overlay does not block the video title, state and timestamps', async (t) => {
  const { elements, read } = mockBrowser(t, 'https://www.youtube.com/watch?v=abc')
  elements.set('#movie_player video.html5-main-video', { ...video, closest: () => null })
  elements.set('.ytp-ad-player-overlay', { getClientRects: () => [] })
  const rich = await read()
  const payload = buildPresence({ name: 'YouTube', rich, createdAt: Date.now(), clientId: '1', sessionId: '2' })
  const entry = payload.activities[0]
  assert.equal(entry.type, 3)
  assert.equal(entry.details, 'Sample show')
  assert.equal(entry.state, 'Episode one')
  assert.equal(entry.timestamps!.end - entry.timestamps!.start, 300_000)
})

test('YouTube runs the upstream DOM resolver after the local player guard', async (t) => {
  const { elements, document, calls, read } = mockBrowser(t, 'https://www.youtube.com/watch?v=abc12345_XY')
  const player = { ...video, playbackRate: 2, closest: () => null }
  document.querySelectorAll = (selector) => selector === '.video-stream' ? [player] : []
  elements.set('.ytd-page-manager:not([hidden])', {
    querySelector: (selector: string) => ({
      'h1 yt-formatted-string.ytd-video-primary-info-renderer': { textContent: 'Sample show' },
      'a.ytd-video-description-infocards-section-renderer #title': { textContent: 'Upstream channel' },
      'a.ytd-video-description-infocards-section-renderer': { href: 'https://www.youtube.com/@Upstream' },
    })[selector] ?? null,
  })
  const rich = await read()
  assert.equal(rich?.details, 'Sample show')
  assert.equal(rich?.state, 'Upstream channel')
  assert.equal(rich?.playbackRate, 2)
  assert.equal(rich!.endTimestamp! - rich!.startTimestamp!, 300_000)
  assert.equal(calls[0], 'readYouTubePage')
  assert.equal(calls.filter((name) => name.startsWith('activities/')).length, 1)
  assert.equal((await read())?.state, 'Upstream channel')
  assert.equal(calls.filter((name) => name.startsWith('activities/')).length, 1)

  elements.set('.ytp-ad-player-overlay', { getClientRects: () => [{}] })
  calls.length = 0
  assert.equal(await read(), null)
  assert.deepEqual(calls, ['readYouTubePage'])
})

test('Netflix browsing uses the original activity without calling its private API', async (t) => {
  const { calls, read } = mockBrowser(t, 'https://www.netflix.com/browse/my-list')
  assert.equal((await read())?.details, 'Viewing My List')
  assert.equal(calls.filter((name) => name.startsWith('activities/')).length, 1)
  assert.ok(!calls.includes('readNetflixPage'))
})

test('generic catalog reader uses playback metadata and ignores hidden pages', async (t) => {
  const { read, document, calls } = mockBrowser(t, 'https://www.disneyplus.com/play/123')
  assert.equal((await read())?.details, 'Sample show')
  assert.deepEqual(calls, ['readMediaPage'])
  document.hidden = true
  assert.equal(await read(), null)
})

test('Spotify activity uses Listening, not Watching', async (t) => {
  const { read, elements } = mockBrowser(t, 'https://open.spotify.com/track/abc')
  elements.set('[data-testid="control-button-playpause"]', {})
  const rich = await read()
  assert.equal(rich?.type, 2)
  const payload = buildPresence({ name: 'Spotify', rich, clientId: '1', sessionId: '2', createdAt: Date.now() })
  assert.equal(payload.activities[0].type, 2)
})

test('blocked host access never runs a page script', async (t) => {
  const { read, calls } = mockBrowser(t, 'https://www.youtube.com/watch?v=abc', false)
  assert.equal(await read(), null)
  assert.deepEqual(calls, [])
})

test('no injection when tracking is off, the page changed or the tab is private', async (t) => {
  const { target, calls } = mockBrowser(t, 'https://www.netflix.com/watch/123')
  assert.equal(await readActiveMedia(target, async () => target, () => false), null)
  assert.equal(await readActiveMedia(target, async () => ({ ...target, id: 9 }), () => true), null)
  assert.equal(await readActiveMedia(target, async () => ({ ...target, incognito: true }), () => true), null)
  assert.equal(await readActiveMedia(target, async () => ({ ...target, url: 'https://www.netflix.com/watch/9' }), () => true), null)
  assert.deepEqual(calls, [])
})

test('website activities automatically execute the bundled GitHub script', async (t) => {
  const { calls, read, reload } = mockBrowser(t, 'https://github.com/explore')
  const rich = await read()
  const bundles = () => calls.filter((name) => name.startsWith('activities/'))
  assert.equal(bundles().length, 1)
  const again = await read()
  assert.equal(again?.details, rich?.details)
  assert.equal(bundles().length, 1, 'reuse on the same document')
  reload()
  const afterReload = await read()
  assert.equal(afterReload?.details, rich?.details)
  assert.equal(bundles().length, 2, 'reload only after document replacement')
  assert.equal(rich?.details, 'Browsing repositories')
  const packet = buildPresence({ name: 'GitHub', rich, clientId: '1234', sessionId: 'session', createdAt: Date.now() })
  assert.equal(packet.activities[0].application_id, '1234')
  assert.equal(packet.activities[0].type, 0)
  assert.ok(packet.activities[0].timestamps?.start)
})

test('bundled GitHub repo link reaches the Discord payload without tracking parameters', async (t) => {
  const { elements, read } = mockBrowser(t, 'https://github.com/fantasybot-red/DisActivity?token=private#fragment')
  elements.set('div#repository-container-header', {})
  const rich = await read()
  const url = 'https://github.com/fantasybot-red/DisActivity'
  assert.deepEqual(rich?.buttons, [{ label: 'View Repository', url }])
  const entry = buildPresence({ name: 'GitHub', rich, createdAt: Date.now(), clientId: '1', sessionId: '2' }).activities[0]
  assert.deepEqual(entry.buttons, ['View Repository'])
  assert.deepEqual(entry.metadata?.button_urls, [url])
})

test('the PreMiD adapter filters unsafe links, duplicates and excess buttons', async (t) => {
  const buttons = [
    { label: 'Script', url: 'javascript:alert(1)' },
    { label: 'Outside the service', url: 'https://www.netflix.com/watch/123' },
    { label: 'Credentials', url: 'https://user:password@github.com/repo' },
    { label: 'x'.repeat(33), url: 'https://github.com/too-long' },
    { label: ' Repository ', url: 'https://github.com/repo?token=secret#key' },
    { label: 'Duplicate', url: 'https://github.com/repo#other' },
    { label: 'Issues', url: 'https://github.com/repo/issues' },
    { label: 'Third valid button', url: 'https://github.com/repo/pulls' },
  ]
  const runtime = readFileSync(new URL('../scripts/website-runtime.js', import.meta.url), 'utf8')
  const bundle = runtime.replace('/*ACTIVITIES*/', () => `
    case 'GitHub': return [{service: 'GitHub', hosts: ['github.com']}, (Presence) => {
      const presence = new Presence()
      presence.on('UpdateData', () => presence.setActivity({details: 'Test repository', buttons: ${JSON.stringify(buttons)}}))
    }]
  `)
  const { read } = mockBrowser(t, 'https://github.com/repo', true, bundle)
  assert.deepEqual((await read())?.buttons, [
    { label: 'Repository', url: 'https://github.com/repo' },
    { label: 'Issues', url: 'https://github.com/repo/issues' },
  ])
})

test('YouTube uses canonical watch and channel buttons and a public thumbnail without tracking parameters', async (t) => {
  const { elements, read } = mockBrowser(t, 'https://www.youtube.com/watch?v=abc12345_XY&list=secret&t=30')
  elements.set('#movie_player video.html5-main-video', { ...video, closest: () => null })
  elements.set('#owner #channel-name a', { textContent: 'Channel', getAttribute: () => '/@TestChannel?si=secret' })
  const rich = await read()
  assert.equal(rich?.thumbnail, 'https://i.ytimg.com/vi/abc12345_XY/hqdefault.jpg')
  const entry = buildPresence({ name: 'YouTube', rich, createdAt: Date.now(), clientId: '1', sessionId: '2', image: 'mp:external/thumbnail' }).activities[0]
  assert.equal(entry.assets?.large_image, 'mp:external/thumbnail')
  assert.deepEqual(entry.buttons, ['Watch Video', 'View Channel'])
  assert.deepEqual(entry.metadata?.button_urls, [
    'https://www.youtube.com/watch?v=abc12345_XY', 'https://www.youtube.com/@TestChannel',
  ])
  elements.set('#owner #channel-name a', { textContent: 'Channel', getAttribute: () => 'https://evil.invalid/@unsafe' })
  assert.equal((await read())?.buttons?.length, 1)
})

test('no focused window is not a missing video and must not trigger page injection', async (t) => {
  const { target, calls } = mockBrowser(t, 'https://www.youtube.com/watch?v=abc12345_XY')
  assert.equal(await readActiveMedia(target, async () => undefined, () => true), undefined)
  assert.deepEqual(calls, [])
})

test('committed YouTube player is available before load but pending documents stay private', async (t) => {
  const { target, calls, elements } = mockBrowser(t, 'https://www.youtube.com/watch?v=abc12345_XY')
  const tab = { ...target, status: 'loading' as const }
  await readActiveMedia(target, async () => ({ ...tab, pendingUrl: 'https://github.com/' }), () => true)
  assert.deepEqual(calls, [])
  const read = () => readActiveMedia(target, async () => tab, () => true)
  assert.equal(await read(), undefined)
  elements.set('#movie_player video.html5-main-video', { ...video, closest: () => null })
  assert.equal((await read())?.details, 'Sample show')
  assert.deepEqual(calls, ['readYouTubePage', 'readYouTubePage'])
})
