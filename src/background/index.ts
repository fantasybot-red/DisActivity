import { createDiscordApi } from '../lib/discord-api.ts'
import { ALARM_RECOVER } from '../lib/constants.ts'
import { installDiscordHeaders } from './discord-headers.ts'
import type { SocketFactory } from '../lib/gateway.ts'
import { getDiagnosticLogger } from '../lib/diagnostics.ts'
import { ACTIVITY_CHANGED, isCommand, isDiagnosticCommand } from '../shared/messages.ts'
import type { DiagnosticResponse } from '../shared/messages.ts'
import { AssetCache } from './asset-cache.ts'
import { Controller } from './controller.ts'
import { isSenderAllowed } from './sender.ts'
import type { StorageLike } from './storage.ts'
import { Tracker } from './tracker.ts'
import { RichPresenceSampler } from './rich-presence.ts'
import { readActiveMedia } from './read-media.ts'

const storage: StorageLike = {
  get: (keys) => chrome.storage.local.get(keys),
  set: (items) => chrome.storage.local.set(items),
  remove: (keys) => chrome.storage.local.remove(keys),
}

const socketFactory: SocketFactory = (url, handlers) => {
  const ws = new WebSocket(url)
  ws.onopen = () => handlers.onOpen()
  ws.onmessage = (event) => handlers.onMessage(event.data)
  ws.onerror = () => handlers.onError()
  ws.onclose = (event) => handlers.onClose(event.code, event.reason)
  return {
    send: (data) => ws.send(data),
    close: (code, reason) => ws.close(code, reason),
  }
}

const logger = getDiagnosticLogger({
  local: {
    get: (keys) => chrome.storage.local.get(keys),
    set: (items) => chrome.storage.local.set(items),
  },
  session: {
    get: (keys) => chrome.storage.session.get(keys),
    set: (items) => chrome.storage.session.set(items),
  },
})

const controller = new Controller({
  diagnostic: (event, details) => logger.record(event, details),
  storage,
  assetCache: new AssetCache({
    get: (keys) => chrome.storage.session.get(keys),
    set: (items) => chrome.storage.session.set(items),
  }),
  api: createDiscordApi({ now: () => Date.now() }),
  clock: {
    now: () => Date.now(),
    setTimeout: (fn, ms) => setTimeout(fn, ms),
    clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
  },
  random: () => Math.random(),
  socketFactory,
  alarms: {
    create: (name, info) => chrome.alarms.create(name, info),
    clear: (name) => chrome.alarms.clear(name),
  },
  openTab: async (url) => {
    await chrome.tabs.create({ url })
  },
  redirectUri: chrome.runtime.getURL('callback.html'),
})

// Keep only tab IDs and times in worker memory; no background URLs or titles.
const openedAt = new Map<number, number>()
let paused = false
let focusedTab: { id: number; url: string } | null = null
const richPresence = new RichPresenceSampler({
  read: (target) => readActiveMedia(target, queryFocusedTab, () =>
    !paused && controller.connected && focusedTab?.id === target.id && focusedTab.url === target.url),
  emit: (activity) => controller.updateRichActivity(activity),
  schedule: (fn, delayMs) => setTimeout(fn, delayMs),
  cancel: (timer) => clearTimeout(timer),
})

async function queryFocusedTab() {
  const window = await chrome.windows.getLastFocused()
  // Chrome may lose focus before onFocusChanged reaches the worker.
  if (!window.focused) return undefined
  if (window.id === undefined || window.type !== 'normal' || window.incognito) return null
  const [tab] = await chrome.tabs.query({ active: true, windowId: window.id })
  // Focus can move while the tab query is in flight. Do not sample that window.
  const current = await chrome.windows.getLastFocused()
  return current.focused && current.id === window.id && !current.incognito ? tab ?? null : undefined
}

function syncRichPresence(): void {
  if (!paused) richPresence.update(controller.connected, focusedTab)
}

const tracker = new Tracker({
  getActiveTab: queryFocusedTab,
  paused: (reason) => {
    paused = true
    richPresence.pause()
    controller.pausePresenceUpdates()
    if (reason === 'blur') controller.setFocused(false)
  },
  resumed: (fromEvent) => {
    controller.setFocused(true)
    if (!paused) {
      if (fromEvent) richPresence.refresh()
      return
    }
    paused = false
    controller.resumePresenceUpdates()
    syncRichPresence()
  },
  emit: (url, id) => {
    focusedTab = url && id !== undefined ? { id, url } : null
    if (id !== undefined && !openedAt.has(id)) openedAt.set(id, Date.now())
    controller.updateActiveTab(url, id === undefined ? undefined : openedAt.get(id))
    if (url && !url.startsWith('https://')) controller.updateRichActivity(null)
    syncRichPresence()
  },
})

// The sampler stops while unfocused or on an unsupported page. Keep a small
// worker-only fallback so a missed event cannot strand it in that state.
const TAB_RECHECK_MS = 2_000
let tabRecheck: ReturnType<typeof setInterval> | undefined

function syncTracking(): void {
  tracker.setEnabled(controller.connected)
  if (controller.connected && tabRecheck === undefined) {
    tabRecheck = setInterval(() => { void tracker.reconcile() }, TAB_RECHECK_MS)
  } else if (!controller.connected && tabRecheck !== undefined) {
    clearInterval(tabRecheck)
    tabRecheck = undefined
  }
  syncRichPresence()
  const title = controller.presenceShown
    ? 'DisActivity: sharing active website'
    : 'DisActivity: open popup'
  void chrome.action.setTitle({ title }).catch(() => undefined)
}

void chrome.action.setBadgeText({ text: '' }).catch(() => undefined)
let lastActivity: string | null = null
let lastStart = controller.activityStart
let lastDetails = controller.publishedActivity
controller.onChange(() => {
  syncTracking()
  const activity = controller.activityName
  const details = controller.publishedActivity
  const changed = activity !== lastActivity || details !== lastDetails || lastStart !== controller.activityStart
  lastStart = controller.activityStart
  if (!changed) return
  lastActivity = activity
  lastDetails = details
  // Notify extension pages to re-read the sanitized snapshot; no tab data is broadcast.
  void chrome.runtime.sendMessage(ACTIVITY_CHANGED).catch(() => undefined)
})

// Register synchronously so any relevant event can wake the worker.
chrome.windows.onFocusChanged.addListener((id) => {
  void ready.then((error) => {
    if (error) return
    tracker.onFocusChanged(id)
  })
})
chrome.windows.onRemoved.addListener((id) => {
  void ready.then((error) => { if (!error) tracker.onWindowRemoved(id) })
})
chrome.tabs.onCreated.addListener((tab) => {
  if (tab.id !== undefined && !tab.incognito) openedAt.set(tab.id, Date.now())
})
chrome.tabs.onActivated.addListener((info) => {
  void ready.then((error) => { if (!error) tracker.onTabActivated(info) })
})
chrome.tabs.onUpdated.addListener((id, change, tab) => {
  void ready.then((error) => {
    if (error) return
    tracker.onTabUpdated(id, change, tab)
    if (tab.active && !tab.pendingUrl && (change.title !== undefined || change.audible !== undefined)) {
      richPresence.refresh(id)
    }
  })
})
chrome.tabs.onRemoved.addListener((id, info) => {
  openedAt.delete(id)
  void ready.then((error) => { if (!error) tracker.onTabRemoved(id, info.windowId) })
})
chrome.tabs.onReplaced.addListener((added, removed) => {
  const start = openedAt.get(removed)
  openedAt.delete(removed)
  if (start !== undefined) openedAt.set(added, start)
  void ready.then((error) => { if (!error) tracker.onTabReplaced(added, removed) })
})

chrome.runtime.onInstalled.addListener((details) => {
  if (details.reason === 'install') {
    void chrome.tabs.create({ url: chrome.runtime.getURL('setup.html') }).catch(() => undefined)
  }
})

// Asynchronous init; every handler awaits it. Listeners below are registered
// synchronously at the top level so Chrome can wake the worker for them.
// Resolves to null on success, or a user-safe message if init failed.
const ready: Promise<string | null> = (async () => {
  try {
    // Fail closed: storage.local is readable by content scripts unless the
    // access level is restricted, and it holds OAuth tokens. If restricting
    // fails, nothing is read, connected or stored.
    await chrome.storage.local.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' })
  } catch {
    return 'Could not restrict extension storage to trusted contexts, so the extension is disabled. Reload it or update Chrome (120+).'
  }
  try {
    // Session storage defaults to trusted contexts; set explicitly, best effort.
    await chrome.storage.session.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' })
  } catch {
    /* diagnostics contain no secrets */
  }
  try {
    await logger.init()
  } catch {
    /* diagnostics are optional */
  }
  try {
    await installDiscordHeaders()
  } catch {
    return 'Could not configure Discord request headers. Reload the extension and check its permissions.'
  }
  try {
    await controller.init()
  } catch {
    return 'Could not load saved extension data. Reload the extension.'
  }
  syncTracking()
  return null
})()

chrome.runtime.onMessage.addListener((message: unknown, sender, sendResponse) => {
  if (!isCommand(message)) return false
  if (!isSenderAllowed(sender, chrome.runtime.id, message.type)) {
    sendResponse({ ok: false, error: 'This sender is not allowed to control the extension.' })
    return false
  }
  if (isDiagnosticCommand(message)) {
    // Gated on `ready` so storage.local is restricted before the logger reads
    // it (fail closed: if init failed, diagnostics are unavailable too).
    void ready
      .then(async (initError): Promise<DiagnosticResponse> => {
        if (initError) return { ok: false, error: initError }
        const run =
          message.type === 'getDiagnostics'
            ? logger.get()
            : message.type === 'setDebugLogging'
              ? logger.setEnabled(message.enabled)
              : logger.clear()
        return { ok: true, diagnostics: await run }
      })
      .then(sendResponse)
      .catch(() => sendResponse({ ok: false, error: 'Could not read diagnostics.' }))
    return true
  }
  void ready
    .then((initError) => initError ? { ok: false as const, error: initError } : controller.handle(message))
    .then(sendResponse)
    .catch(() => sendResponse({ ok: false, error: 'Something went wrong. Try again.' }))
  return true
})

chrome.alarms.onAlarm.addListener((alarm) => {
  void ready
    .then((initError) => {
      if (initError) return
      if (alarm.name === ALARM_RECOVER) void tracker.reconcile()
      return controller.onAlarm(alarm.name)
    })
    .catch(() => undefined)
})

// Waking the worker is enough for init to resume a saved connection.
chrome.runtime.onStartup.addListener(() => {})
