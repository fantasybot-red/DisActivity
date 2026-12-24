import assert from 'node:assert/strict'
import { test } from 'node:test'
import { getActivityTimer } from '../src/ui/activity-timer.ts'

const start = 1_767_225_600_000
const now = start + 1_069_000
const timestamps = { activityStart: start, activityEnd: start + 1_452_000 }
const expected = { kind: 'progress', elapsed: '17:49', total: '24:12', percent: 1_069_000 / 1_452_000 * 100 }

test('old snapshots still show 17:49 elapsed out of 24:12', () => {
  assert.deepEqual(getActivityTimer(timestamps, now), expected)
})

test('invalid or incomplete samples fall back to the normal clock', () => {
  for (const fields of [
    { activityPlaybackRate: 2 },
    { activitySampledAt: now - 1000 },
    { activitySampledAt: NaN, activityPlaybackRate: 2 },
    { activitySampledAt: now - 1000, activityPlaybackRate: Infinity },
    { activitySampledAt: now - 1000, activityPlaybackRate: 0 },
    { activitySampledAt: now + 1000, activityPlaybackRate: 2 },
  ]) {
    assert.deepEqual(getActivityTimer({ ...timestamps, ...fields }, now), expected)
  }
})

test('a valid sample preserves playback speed, clamped to the end', () => {
  const timing = { ...timestamps, activitySampledAt: now - 1000, activityPlaybackRate: 2 }
  assert.equal(getActivityTimer(timing, now)?.kind, 'progress')
  assert.deepEqual(getActivityTimer(timing, now), { ...expected, elapsed: '17:50', percent: 1_070_000 / 1_452_000 * 100 })
  assert.deepEqual(getActivityTimer(timing, now + 500_000), { ...expected, elapsed: '24:12', percent: 100 })
})

test('invalid timestamps cannot appear in the timer, but valid single timestamps still work', () => {
  assert.equal(getActivityTimer({}, now), null)
  assert.equal(getActivityTimer(timestamps, NaN), null)
  assert.equal(getActivityTimer({ activityStart: NaN, activityEnd: Infinity }, now), null)
  assert.equal(getActivityTimer({ activityStart: now, activityEnd: now - 1000 }, now), null)
  assert.deepEqual(getActivityTimer({ activityStart: start, activityEnd: NaN }, now), { kind: 'single', text: '17:49 elapsed' })
  assert.deepEqual(getActivityTimer({ activityStart: Infinity, activityEnd: timestamps.activityEnd }, now), { kind: 'single', text: '6:23 left' })
})
