/** JSON-safe snapshot of the active media player. Never contains URLs or video IDs. */
export interface PageSample {
  kind: 'watch' | 'shorts' | 'audio'
  title: string
  channel: string
  channelPath?: string
  paused: boolean
  live: boolean
  /** Seconds; null when unknown or infinite (JSON turns Infinity into null). */
  duration: number | null
  /** Seconds. */
  currentTime: number
  playbackRate: number
}
