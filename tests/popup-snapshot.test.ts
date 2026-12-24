import assert from 'node:assert/strict'
import { test } from 'node:test'
import { subscribe } from '../src/shared/client.ts'
import { ACTIVITY_CHANGED } from '../src/shared/messages.ts'
import type { Snapshot } from '../src/shared/types.ts'

function event<T extends unknown[]>() {
  const listeners = new Set<(...args: T) => void>()
  return {
    addListener: (listener: (...args: T) => void) => { listeners.add(listener) },
    removeListener: (listener: (...args: T) => void) => { listeners.delete(listener) },
    emit: (...args: T) => { for (const listener of listeners) listener(...args) },
  }
}

test('open popup refreshes from a live activity notification without a storage write', async (t) => {
  const onMessage = event<[unknown, { id: string }]>()
  const onChanged = event<[object, string]>()
  let activityName: Snapshot['activityName'] = null
  const names: Snapshot['activityName'][] = []
  const originalChrome = Object.getOwnPropertyDescriptor(globalThis, 'chrome')
  Object.defineProperty(globalThis, 'chrome', { configurable: true, value: {
    runtime: { id: 'extension', onMessage, sendMessage: async () => ({ ok: true, snapshot: { activityName } }) },
    storage: { onChanged },
  } })
  t.after(() => {
    if (originalChrome) Object.defineProperty(globalThis, 'chrome', originalChrome)
    else Reflect.deleteProperty(globalThis, 'chrome')
  })
  const unsubscribe = subscribe((snapshot) => names.push(snapshot.activityName))
  const flush = () => new Promise<void>((resolve) => setImmediate(resolve))

  activityName = 'YouTube'
  onMessage.emit(ACTIVITY_CHANGED, { id: 'not-our-extension' })
  await flush()
  assert.deepEqual(names, [])
  onMessage.emit(ACTIVITY_CHANGED, { id: 'extension' })
  await flush()
  assert.deepEqual(names, ['YouTube'])

  activityName = null
  onMessage.emit(ACTIVITY_CHANGED, { id: 'extension' })
  await flush()
  assert.deepEqual(names, ['YouTube', null])
  unsubscribe()
  onMessage.emit(ACTIVITY_CHANGED, { id: 'extension' })
  await flush()
  assert.deepEqual(names, ['YouTube', null])
})
