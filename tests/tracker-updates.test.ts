import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Tracker } from '../src/background/tracker.ts'

const youtube = 'https://www.youtube.com/watch?v=video'
const twitch = 'https://www.twitch.tv/channel'
const tab = (id: number, url: string, windowId = 1) => ({ id, url, windowId, incognito: false })
type ActiveTab = ReturnType<typeof tab> & { pendingUrl?: string }
const tick = () => new Promise<void>((resolve) => setImmediate(resolve))

function rig() {
  const emitted: (string | null)[] = []
  const pending: ((tab: ActiveTab | null | undefined) => void)[] = []
  const tracker = new Tracker({
    getActiveTab: () => new Promise((resolve) => pending.push(resolve)),
    emit: (url) => emitted.push(url),
  })
  async function settle(active: ActiveTab | null | undefined) {
    const resolve = pending.shift()
    assert.ok(resolve, 'expected an active-tab read')
    resolve(active)
    await tick()
  }
  return { tracker, pending, emitted, settle }
}

test('observes the focused window only and ignores inactive tabs and other windows', async () => {
  const { tracker, pending, emitted, settle } = rig()
  tracker.onFocusChanged(1)
  assert.equal(pending.length, 0, 'disabled tracking does not query tabs')
  tracker.setEnabled(true)
  await settle(tab(1, youtube))
  tracker.onTabUpdated(3, { url: twitch }, { active: false, windowId: 1 })
  tracker.onTabUpdated(4, { url: twitch }, { active: true, windowId: 2 })
  tracker.onTabActivated({ windowId: 2 })
  tracker.onWindowRemoved(2)
  assert.equal(pending.length, 1, 'activation can verify focus without trusting the event window')
  await settle(tab(1, youtube))
  assert.deepEqual(emitted, [youtube])
  tracker.onFocusChanged(2)
  assert.deepEqual(emitted, [youtube])
  await settle(tab(4, twitch, 2))
  assert.deepEqual(emitted, [youtube, twitch])
})

test('blur retains the last activity, cancels stale reads and refreshes on refocus', async () => {
  const { tracker, pending, emitted, settle } = rig()
  tracker.setEnabled(true)
  await settle(tab(1, youtube))
  tracker.onTabUpdated(1, { status: 'complete' }, { active: true, windowId: 1 })
  tracker.onFocusChanged(-1)
  await settle(tab(2, twitch))
  tracker.onTabActivated({ windowId: 1 })
  await settle(undefined)
  assert.deepEqual(emitted, [youtube])
  tracker.onFocusChanged(1)
  await settle(tab(1, youtube))
  assert.deepEqual(emitted, [youtube], 'refocusing the same tab never clears it')
  tracker.onFocusChanged(-1)
  tracker.onFocusChanged(1)
  await settle(tab(2, twitch))
  assert.deepEqual(emitted, [youtube, twitch])
})

test('closing the retained tab, navigating away, or disabling tracking clears it even while unfocused', async () => {
  for (const action of ['close', 'navigate', 'disable']) {
    const { tracker, pending, emitted, settle } = rig()
    tracker.setEnabled(true)
    await settle(tab(1, youtube))
    tracker.onFocusChanged(-1)
    if (action === 'close') tracker.onTabRemoved(1, 1)
    if (action === 'navigate') tracker.onTabUpdated(1, { url: 'chrome://settings/' }, { active: true, windowId: 1 })
    if (action === 'disable') tracker.setEnabled(false)
    assert.deepEqual(emitted, [youtube, null])
    if (action !== 'disable') await settle(undefined)
    assert.deepEqual(emitted, [youtube, null], 'an unfocused query cannot resume sharing')
  }
})

test('new tab wins even when a read for the old tab resolves last', async () => {
  const { tracker, pending, emitted } = rig()
  tracker.setEnabled(true)
  tracker.onTabActivated({ windowId: 1 })
  pending[1](tab(2, twitch))
  await tick()
  pending[0](tab(1, youtube))
  await tick()
  assert.deepEqual(emitted, [twitch])
  tracker.setEnabled(false)
  assert.deepEqual(emitted, [twitch, null])
})

test('pending navigation, private and browser pages do not yield URLs', async () => {
  const { tracker, emitted, settle } = rig()
  tracker.setEnabled(true)
  await settle(tab(1, youtube))
  tracker.onTabUpdated(1, { status: 'loading' }, { active: true, windowId: 1, pendingUrl: 'chrome://settings/' })
  assert.deepEqual(emitted, [youtube, null])
  tracker.onTabUpdated(1, { url: 'chrome://settings/' }, { active: true, windowId: 1 })
  await settle(tab(1, 'chrome://settings/'))
  tracker.onTabActivated({ windowId: 1 })
  await settle({ ...tab(3, twitch), incognito: true })
  assert.deepEqual(emitted, [youtube, null])
})

test('removing or replacing the current tab withdraws it before reading again', async () => {
  const { tracker, emitted, settle } = rig()
  tracker.setEnabled(true)
  await settle(tab(1, youtube))
  tracker.onTabReplaced(2, 1)
  assert.deepEqual(emitted, [youtube, null])
  await settle(tab(2, twitch))
  tracker.onTabRemoved(2, 1)
  assert.deepEqual(emitted, [youtube, null, twitch, null])
  await settle(null)
})

test('same-page reload suspends the reader without clearing presence, then resumes', async () => {
  const events: string[] = []
  const tracker = new Tracker({
    getActiveTab: async () => tab(1, youtube),
    emit: (url) => events.push(url ?? 'clear'),
    paused: () => events.push('pause'),
    resumed: () => events.push('resume'),
  })
  tracker.setEnabled(true)
  await tick()
  tracker.onTabUpdated(1, { status: 'loading' }, { active: true, windowId: 1 })
  tracker.onTabUpdated(1, { status: 'complete' }, { active: true, windowId: 1 })
  await tick()
  assert.deepEqual(events, [youtube, 'resume', 'pause', 'resume'])
})

test('background reconciliation recovers a missed focus event but never revives a stale tab', async () => {
  const { tracker, emitted, settle } = rig()
  tracker.setEnabled(true)
  await settle(null)
  tracker.onFocusChanged(-1)
  const first = tracker.reconcile()
  await settle(tab(1, youtube))
  await first
  assert.deepEqual(emitted, [youtube])
  const stale = tracker.reconcile()
  tracker.setEnabled(false)
  await settle(tab(1, youtube))
  await stale
  assert.deepEqual(emitted, [youtube, null])
})

test('a second refresh can already be pending when the previous completion is queried', async () => {
  const { tracker, emitted, settle } = rig()
  tracker.setEnabled(true)
  await settle(tab(1, youtube))
  tracker.onTabUpdated(1, { status: 'complete' }, { active: true, windowId: 1 })
  await settle({ ...tab(1, youtube), pendingUrl: youtube })
  tracker.onTabUpdated(1, { status: 'complete' }, { active: true, windowId: 1 })
  await settle(tab(1, youtube))
  assert.deepEqual(emitted, [youtube])
})

test('pending supported navigation waits for commit, then SPA and tab switches replace directly', async () => {
  const { tracker, emitted, settle } = rig()
  const active = { active: true, windowId: 1 }
  tracker.setEnabled(true)
  await settle(tab(1, youtube))
  tracker.onTabUpdated(1, { status: 'loading' }, { ...active, pendingUrl: twitch })
  assert.deepEqual(emitted, [youtube])
  tracker.onTabUpdated(1, { status: 'loading', url: twitch }, active)
  await settle(tab(1, twitch))
  const next = twitch + '/videos'
  tracker.onTabUpdated(1, { url: next }, active)
  await settle(tab(1, next))
  tracker.onTabActivated({ windowId: 1 })
  await settle(tab(2, youtube))
  assert.deepEqual(emitted, [youtube, twitch, next, youtube])
  tracker.onTabActivated({ windowId: 1 })
  await settle({ ...tab(3, twitch), incognito: true })
  assert.deepEqual(emitted, [youtube, twitch, next, youtube, null])
})

test('activation recovers a missed focus event without trusting the event window', async () => {
  const { tracker, emitted, settle } = rig()
  tracker.setEnabled(true)
  await settle(tab(1, youtube))
  tracker.onFocusChanged(-1)
  tracker.onTabActivated({ windowId: 2 })
  await settle(tab(2, twitch, 2))
  assert.deepEqual(emitted, [youtube, twitch])
})

test('periodic reconciliation never overwrites a more recent activation', async () => {
  const { tracker, emitted, pending, settle } = rig()
  tracker.setEnabled(true)
  await settle(tab(1, youtube))
  const check = tracker.reconcile()
  tracker.onTabActivated({ windowId: 1 })
  await tracker.reconcile()
  assert.equal(pending.length, 2)
  pending[1](tab(2, twitch))
  await tick()
  pending[0](tab(1, youtube))
  await check
  assert.deepEqual(emitted, [youtube, twitch])
})
