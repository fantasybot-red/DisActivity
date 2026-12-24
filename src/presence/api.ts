/*
 * SPDX-License-Identifier: MPL-2.0
 *
 * Minimal local subset of the PreMiD Presence API, written for this extension
 * so adapted PreMiD activities (see ./presence.ts) can run unchanged in
 * shape: on('UpdateData', ...), setActivity(PresenceData), clearActivity().
 * Not copied from PreMiD. PreMiD's Presence takes a clientId; this one
 * deliberately does not: the extension owns the Discord application.
 * Credit/licence: public/PreMiD-NOTICE.txt, public/PreMiD-LICENSE.txt.
 */
import type { RichActivity } from '../shared/types.ts'

/** Same field names as PreMiD's PresenceData; timestamps are unix SECONDS. */
export interface PresenceData {
  details?: string
  state?: string
  startTimestamp?: number
  endTimestamp?: number
}

const MAX_TEXT = 128

function clean(value: unknown): string {
  if (typeof value !== 'string') return ''
  // Strip control/bidi-override characters, collapse whitespace, cap to Discord's limit.
  const text = value
    .replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  return Array.from(text).slice(0, MAX_TEXT).join('')
}

function toMs(seconds: unknown): number | undefined {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds <= 0) return undefined
  const ms = Math.round(seconds * 1000)
  return Number.isSafeInteger(ms) && ms > 0 ? ms : undefined
}

/** PresenceData (seconds) -> RichActivity (ms). Null when there is nothing to show. */
export function toRichActivity(data: PresenceData | null): RichActivity | null {
  if (!data) return null
  const details = clean(data.details)
  if (!details) return null
  const activity: RichActivity = { details, state: clean(data.state) }
  const start = toMs(data.startTimestamp)
  const end = toMs(data.endTimestamp)
  if (start !== undefined) activity.startTimestamp = start
  // An end that is not after the start cannot be rendered; drop it.
  if (end !== undefined && (start === undefined || end > start)) activity.endTimestamp = end
  return activity
}

export class Presence {
  #handlers: Array<() => void> = []
  #data: PresenceData | null = null

  on(event: 'UpdateData', callback: () => void): void {
    if (event !== 'UpdateData' || typeof callback !== 'function') {
      throw new TypeError('Only on("UpdateData", fn) is supported')
    }
    this.#handlers.push(callback)
  }

  setActivity(data: PresenceData): void {
    this.#data = { ...data }
  }

  clearActivity(): void {
    this.#data = null
  }

  /** Run the UpdateData handlers once; fail closed (no activity) if one throws. */
  update(): RichActivity | null {
    this.#data = null
    try {
      for (const handler of this.#handlers) handler()
    } catch {
      this.#data = null
    }
    return toRichActivity(this.#data)
  }
}
