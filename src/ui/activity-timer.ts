interface ActivityTiming {
  activityStart?: number | null
  activityEnd?: number | null
  activitySampledAt?: number | null
  activityPlaybackRate?: number | null
}

type TimerDisplay =
  | { kind: 'progress'; elapsed: string; total: string; percent: number }
  | { kind: 'single'; text: string }

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

function formatTime(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000))
  const hours = Math.floor(seconds / 3600)
  const minutes = Math.floor(seconds / 60) % 60
  const secs = String(seconds % 60).padStart(2, '0')
  return hours ? `${hours}:${String(minutes).padStart(2, '0')}:${secs}` : `${minutes}:${secs}`
}

export function getActivityTimer(timing: ActivityTiming, now: number): TimerDisplay | null {
  if (!isFiniteNumber(now)) return null

  const { activityStart: start, activityEnd: end, activitySampledAt: sample, activityPlaybackRate: rate } = timing
  const hasStart = isFiniteNumber(start)
  const hasEnd = isFiniteNumber(end)
  if (!hasStart && !hasEnd) return null

  // Old snapshots only had timestamps. Use normal clock time if the playback sample is unusable.
  const adjustedNow = isFiniteNumber(sample) && sample > 0 && sample <= now && isFiniteNumber(rate) && rate > 0
    ? now + (now - sample) * (rate - 1)
    : now
  const position = isFiniteNumber(adjustedNow) ? adjustedNow : now

  if (hasStart && hasEnd) {
    const total = end - start
    if (!isFiniteNumber(total) || total <= 0) return null
    const elapsed = Math.max(0, Math.min(total, position - start))
    return { kind: 'progress', elapsed: formatTime(elapsed), total: formatTime(total), percent: elapsed / total * 100 }
  }

  const time = hasStart ? now - start : (end ?? now) - now
  if (!isFiniteNumber(time)) return null
  return { kind: 'single', text: `${formatTime(time)} ${hasStart ? 'elapsed' : 'left'}` }
}
