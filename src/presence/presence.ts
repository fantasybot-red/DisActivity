/*
 * SPDX-License-Identifier: MPL-2.0
 *
 * Adapted from the YouTube presence of PreMiD Activities
 * (websites/Y/YouTube/presence.ts), commit ad41ac651c1aa5ad7e1c985d801f4d6b0bdb1c36:
 * https://github.com/PreMiD/Activities/blob/ad41ac651c1aa5ad7e1c985d801f4d6b0bdb1c36/websites/Y/YouTube/presence.ts
 * Copyright PreMiD contributors. Modified: local Presence subset (no clientId,
 * no settings, strings, buttons, images or remote code), only the /watch and
 * /shorts video branch, details = title, state = channel, and timestamps from
 * getTimestampsFromMedia re-implemented below. Source form: this file. See
 * public/PreMiD-LICENSE.txt and public/PreMiD-NOTICE.txt. This Source Code Form
 * is subject to the terms of the Mozilla Public License, v. 2.0
 * (https://mozilla.org/MPL/2.0/).
 */
import type { RichActivity } from '../shared/types.ts'
import type { PageSample } from './types.ts'
import { Presence } from './api.ts'

export type { PageSample } from './types.ts'

const MAX_TEXT = 256

function text(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed && trimmed.length <= MAX_TEXT ? trimmed : null
}

/** Validate untrusted (page-originated) data; anything odd means no sample. */
export function parseSample(raw: unknown): PageSample | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null
  const r = raw as Record<string, unknown>
  if (r.kind !== 'watch' && r.kind !== 'shorts' && r.kind !== 'audio') return null
  const title = text(r.title)
  const channel = text(r.channel)
  if (!title || !channel) return null
  if (typeof r.paused !== 'boolean' || typeof r.live !== 'boolean') return null
  const { duration, currentTime, playbackRate } = r
  if (duration !== null && (typeof duration !== 'number' || !Number.isFinite(duration) || duration <= 0)) return null
  if (typeof currentTime !== 'number' || !Number.isFinite(currentTime) || currentTime < 0) return null
  if (typeof playbackRate !== 'number' || !Number.isFinite(playbackRate) || playbackRate <= 0 || playbackRate > 16) return null
  return { kind: r.kind, title, channel, paused: r.paused, live: r.live, duration, currentTime, playbackRate }
}

/**
 * Seek-aware window in unix seconds (PreMiD's getTimestampsFromMedia): the
 * start is when position 0 would have been, the end when the media finishes.
 */
function timestamps(sample: PageSample, nowMs: number): [number, number] | null {
  if (sample.duration === null || sample.currentTime > sample.duration) return null
  const start = (nowMs - sample.currentTime * 1000) / 1000
  const end = start + sample.duration
  return start > 0 && end > start ? [start, end] : null
}

export function mediaPresence(sample: unknown, now: number): RichActivity | null {
  if (typeof now !== 'number' || !Number.isFinite(now) || now <= 0) return null
  const media = parseSample(sample)
  if (!media) return null

  const presence = new Presence()
  presence.on('UpdateData', () => {
    const times = media.paused || media.live ? null : timestamps(media, now)
    const prefix = media.live ? 'Live · ' : media.paused ? 'Paused · ' : ''
    presence.setActivity({
      details: media.title,
      state: `${prefix}${media.channel}`,
      ...(times && { startTimestamp: times[0], endTimestamp: times[1] }),
    })
  })
  const activity = presence.update()
  if (activity && media.playbackRate !== 1 && activity.startTimestamp !== undefined) {
    activity.playbackRate = media.playbackRate
    activity.sampledAt = now
  }
  if (activity && media.kind === 'audio') activity.type = 2
  return activity
}
