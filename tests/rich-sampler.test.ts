import assert from 'node:assert/strict'
import { test } from 'node:test'
import { RichPresenceSampler } from '../src/background/rich-presence.ts'
import type { RichActivity } from '../src/shared/types.ts'

const first = { id: 1, url: 'https://www.youtube.com/watch?v=first' }
const next = { id: 1, url: 'https://www.youtube.com/watch?v=next' }
const activity = { details: 'Current video', state: 'Channel' }
const tick = () => new Promise<void>((resolve) => setImmediate(resolve))

test('samples only enabled, supported active pages and drops results after navigation or opt-out', async () => {
  const reads: Array<{ id: number; resolve: (value: RichActivity | null) => void }> = []
  const results: (RichActivity | null)[] = []
  const timers = new Set<ReturnType<typeof setTimeout>>()
  const sampler = new RichPresenceSampler({
    read: ({ id }) => new Promise((resolve) => reads.push({ id, resolve })),
    emit: (value) => results.push(value),
    schedule: () => {
      const timer = setTimeout(() => {}, 60_000)
      timers.add(timer)
      return timer
    },
    cancel: (timer) => { timers.delete(timer); clearTimeout(timer) },
  })
  sampler.update(false, first)
  sampler.update(true, { id: 2, url: 'https://www.youtube.com.evil.invalid/watch' })
  sampler.update(true, { id: 2, url: 'chrome://settings/' })
  assert.deepEqual(reads, [])
  sampler.update(true, first)
  sampler.update(true, next)
  reads[0].resolve({ details: 'Stale title', state: '' })
  await tick()
  assert.deepEqual(results, [])
  reads[1].resolve(activity)
  await tick()
  assert.deepEqual(results, [activity])
  assert.equal(timers.size, 1)
  sampler.update(false, next)
  assert.equal(timers.size, 0)
  assert.equal(results.at(-1), null)
  sampler.update(true, next)
  sampler.update(true, null)
  reads[2].resolve(activity)
  await tick()
  assert.equal(results.at(-1), null)
  assert.equal(timers.size, 0)
})

test('pausing keeps the last result without emitting a clear or accepting a late response', async () => {
  const results: (RichActivity | null)[] = []
  const late = Promise.withResolvers<RichActivity | null>()
  let calls = 0
  let scheduled!: () => void
  const sampler = new RichPresenceSampler({
    read: async () => ++calls === 1 ? activity : late.promise,
    emit: (value) => results.push(value),
    schedule: (fn) => { scheduled = fn; return 1 as unknown as ReturnType<typeof setTimeout> },
    cancel: () => {},
  })
  sampler.update(true, first)
  await tick()
  scheduled()
  sampler.pause()
  late.resolve(null)
  await tick()
  assert.deepEqual(results, [activity])
  assert.equal(calls, 2)
})

test('a hidden player followed by Chrome focus loss keeps the full activity until refocus', async () => {
  const video = { ...activity, thumbnail: 'https://i.ytimg.com/vi/abc12345_XY/hqdefault.jpg',
    buttons: [{ label: 'Watch Video', url: 'https://www.youtube.com/watch?v=abc12345_XY' }], startTimestamp: 1000, endTimestamp: 60000 }
  const samples = [video, null, undefined, undefined, null, null]
  const results: (RichActivity | null)[] = []
  let scheduled!: () => void
  const sampler = new RichPresenceSampler({
    read: async () => samples.shift(),
    emit: (value) => results.push(value),
    schedule: (fn) => { scheduled = fn; return 1 as unknown as ReturnType<typeof setTimeout> },
    cancel: () => {},
  })
  sampler.update(true, first)
  await tick()
  for (let i = 0; i < 3; i++) { scheduled(); await tick() }
  sampler.pause()
  assert.deepEqual(results, [video])
  sampler.update(true, first)
  await tick()
  scheduled()
  await tick()
  assert.deepEqual(results, [video, null], 'confirmed absence on refocus clears the details')
})

test('page events wake only the current sampler and never overlap a read', async () => {
  const delays: number[] = []
  const results: (RichActivity | null)[] = []
  const samples = [null, activity]
  let reads = 0
  const sampler = new RichPresenceSampler({
    read: async () => { reads++; return samples.shift() },
    emit: (value) => results.push(value),
    schedule: (_, delay) => { delays.push(delay); return 1 as unknown as ReturnType<typeof setTimeout> },
    cancel: () => {},
  })
  sampler.update(true, first)
  await tick()
  sampler.refresh(2)
  assert.equal(reads, 1)
  sampler.refresh(1)
  sampler.refresh(1)
  await tick()
  assert.equal(reads, 2)
  assert.deepEqual(delays, [350, 1000])
  assert.deepEqual(results, [activity])
  sampler.pause()
  sampler.refresh(1)
  assert.equal(reads, 2)
})
