import assert from 'node:assert/strict'
import { test } from 'node:test'
import { PRESENCE_MIN_INTERVAL_MS } from '../src/background/controller.ts'

// Exercise the actual service-worker listeners through to outbound gateway frames.
test('rapid supported navigation replaces the status once; internal pages clear immediately', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1_000_000 })
  const tick = () => new Promise<void>((resolve) => setImmediate(resolve))
  const clientId = '123456789012345678'
  const stored = {
    desired: true, settings: { clientId, clientSecret: 'fixture' },
    credentials: { clientId, accessToken: 'fixture', expiresAt: Date.now() + 3600000 },
  }
  const tab = { id: 7, active: true, windowId: 1, incognito: false, url: 'https://www.youtube.com/', status: 'complete' }
  const event = { addListener() {} }
  const area = { async get() { return {} }, async set() {}, async remove() {}, async setAccessLevel() {} }
  type Listener = (id: number, change: { url?: string; status: string }, current: typeof tab) => void
  let update!: Listener
  let created!: (tab: typeof tab) => void
  let activate!: (info: { windowId: number; tabId: number }) => void
  const browser = {
    storage: { local: { ...area, async get() { return stored } }, session: area },
    declarativeNetRequest: { async updateSessionRules() {} },
    runtime: { getManifest: () => ({ version: '0.0.103' }), getURL: () => `chrome-extension://${'e'.repeat(32)}/callback.html`, async sendMessage() {}, onMessage: event, onInstalled: event, onStartup: event },
    windows: { onFocusChanged: event, onRemoved: event, getLastFocused: async () => ({ id: 1, focused: true, type: 'normal' }) },
    tabs: { query: async () => [{ ...tab }], onActivated: { addListener(fn: typeof activate) { activate = fn } },
      onCreated: { addListener(fn: typeof created) { created = fn } }, onRemoved: event, onReplaced: event,
      onUpdated: { addListener(fn: Listener) { update = fn } } },
    alarms: { create() {}, clear() {}, onAlarm: event },
    action: { async setBadgeText() {}, async setTitle() {} },
    permissions: { contains: async () => false },
  }
  let receive!: (packet: unknown) => void
  const frames: (string | null)[] = []
  const starts: number[] = []
  class Socket {
    onmessage!: (event: { data: string }) => void
    constructor() { receive = (packet) => this.onmessage({ data: JSON.stringify(packet) }) }
    send(data: string) {
      const packet = JSON.parse(data)
      if (packet.op === 3) {
        frames.push(packet.d.activities[0]?.details ?? null)
        starts.push(packet.d.activities[0]?.timestamps?.start)
      }
    }
  }
  for (const [key, value] of Object.entries({ chrome: browser, WebSocket: Socket, fetch: async () => new Response('[]') })) {
    const original = Object.getOwnPropertyDescriptor(globalThis, key)
    Object.defineProperty(globalThis, key, { configurable: true, value })
    t.after(() => original ? Object.defineProperty(globalThis, key, original) : Reflect.deleteProperty(globalThis, key))
  }
  await import('../src/background/index.ts')
  await tick()
  receive({ op: 10, d: { heartbeat_interval: 41250 } })
  receive({ op: 0, t: 'READY', s: 1, d: { session_id: 'session' } })
  await tick()
  assert.deepEqual(frames, ['YouTube'])
  async function navigate(url: string) {
    tab.url = url
    tab.status = 'loading'
    update(tab.id, { url, status: tab.status }, tab)
    await tick()
  }
  await navigate('https://www.twitch.tv/channel')
  await navigate('https://github.com/explore')
  t.mock.timers.tick(PRESENCE_MIN_INTERVAL_MS)
  await tick()
  assert.deepEqual(frames, ['YouTube', 'GitHub'])
  await navigate('https://github.com/topics')
  t.mock.timers.tick(PRESENCE_MIN_INTERVAL_MS)
  await tick()
  assert.deepEqual(frames, ['YouTube', 'GitHub'], 'same-site change does not resend the site label')
  const opened = Date.now()
  created({ ...tab, id: 9 })
  t.mock.timers.tick(500)
  tab.id = 9
  tab.url = 'https://www.youtube.com/watch?v=abc12345_XY'
  activate({ tabId: tab.id, windowId: 1 })
  update(tab.id, { status: 'loading' }, tab)
  await tick()
  assert.deepEqual(frames, ['YouTube', 'GitHub', 'YouTube'])
  tab.id = 7
  tab.url = 'https://github.com/topics'
  activate({ tabId: tab.id, windowId: 1 })
  await tick()
  t.mock.timers.tick(PRESENCE_MIN_INTERVAL_MS)
  await tick()
  assert.deepEqual(starts, [1_000_000, 1_000_000, opened, 1_000_000])
  await navigate('chrome://settings/')
  assert.deepEqual(frames, ['YouTube', 'GitHub', 'YouTube', 'GitHub', null])
})
