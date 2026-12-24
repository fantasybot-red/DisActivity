import { ACTIVITY_CHANGED, MESSAGE_NAMESPACE } from './messages.ts'
import type { SnapshotCommand, CommandResponse } from './messages.ts'
import type { Settings, Snapshot } from './types.ts'

type CommandBody = SnapshotCommand extends infer C
  ? C extends SnapshotCommand
    ? Omit<C, 'ns'>
    : never
  : never

async function send(body: CommandBody): Promise<Snapshot> {
  let response: CommandResponse | undefined
  try {
    response = (await chrome.runtime.sendMessage({
      ns: MESSAGE_NAMESPACE,
      ...body,
    })) as CommandResponse | undefined
  } catch {
    throw new Error('Could not reach the background worker. Try again.')
  }
  if (!response || typeof response !== 'object') {
    throw new Error('Background worker did not respond.')
  }
  if (!response.ok) throw new Error(response.error)
  return response.snapshot
}

export function getSnapshot(): Promise<Snapshot> {
  return send({ type: 'getSnapshot' })
}

export function saveSettings(settings: Settings): Promise<Snapshot> {
  return send({ type: 'saveSettings', settings })
}

export function startAuth(): Promise<Snapshot> {
  return send({ type: 'startAuth' })
}

export function disconnect(): Promise<Snapshot> {
  return send({ type: 'disconnect' })
}

export function setShowOnUnfocus(enabled: boolean): Promise<Snapshot> {
  return send({ type: 'setShowOnUnfocus', enabled })
}

export function completeAuth(callbackUrl: string): Promise<Snapshot> {
  return send({ type: 'completeAuth', callbackUrl })
}

/** Re-read the snapshot on persisted changes or live activity notifications. */
export function subscribe(listener: (snapshot: Snapshot) => void): () => void {
  // Outside an extension context (e.g. a plain dev-server tab) there is no
  // storage event source; stay inert so getSnapshot() can surface its error.
  if (typeof chrome === 'undefined' || !chrome.storage?.onChanged) return () => {}
  let active = true
  let counter = 0
  const refresh = () => {
    const ticket = ++counter
    getSnapshot()
      .then((snapshot) => {
        // Drop stale responses and anything after unsubscribe.
        if (active && ticket === counter) listener(snapshot)
      })
      .catch(() => {
        /* worker restarting; the next storage change will retry */
      })
  }
  const onChanged: Parameters<typeof chrome.storage.onChanged.addListener>[0] = (_changes, area) => {
    if (area === 'local') refresh()
  }
  const onMessage = (message: Partial<typeof ACTIVITY_CHANGED> | null, sender: chrome.runtime.MessageSender) => {
    if (sender.id === chrome.runtime.id && message?.ns === ACTIVITY_CHANGED.ns && message.type === ACTIVITY_CHANGED.type) refresh()
  }
  chrome.storage.onChanged.addListener(onChanged)
  chrome.runtime.onMessage.addListener(onMessage)
  return () => {
    active = false
    chrome.storage.onChanged.removeListener(onChanged)
    chrome.runtime.onMessage.removeListener(onMessage)
  }
}
