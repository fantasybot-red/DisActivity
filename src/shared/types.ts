export interface Settings {
  clientId: string
  clientSecret: string
}

export type ConnectionState =
  | 'disconnected'
  | 'authorizing'
  | 'connecting'
  | 'connected'
  | 'error'

export interface SnapshotUser {
  id: string
  username: string
  avatar: string | null
}

export interface RichActivity {
  type?: 0 | 2 | 3 | 5
  thumbnail?: string
  buttons?: { label: string; url: string }[]
  details: string
  state: string
  sampledAt?: number
  playbackRate?: number
  startTimestamp?: number
  endTimestamp?: number
}

export interface Snapshot {
  settings: Pick<Settings, 'clientId'>
  hasClientSecret: boolean
  connection: ConnectionState
  error: string | null
  user: SnapshotUser | null
  hasCredentials: boolean
  redirectUri: string
  showOnUnfocus: boolean
  activityName: string | null
  activityTitle: string | null
  activityState: string | null
  activityType: 0 | 2 | 3 | 5 | null
  activityImage: string | null
  activitySampledAt: number | null
  activityPlaybackRate: number
  activityStart: number | null
  activityEnd: number | null
  activityButtons: { label: string; url: string }[]
}

export type DiagnosticLevel = 'info' | 'warn' | 'error'

export type DiagnosticDetails = Record<string, string | number | boolean | null>

/** One sanitized debug-log entry. Never contains tokens, URLs, titles or IDs. */
export interface DiagnosticEntry {
  id: string
  /** Epoch ms. */
  time: number
  level: DiagnosticLevel
  event: string
  message: string
  details?: DiagnosticDetails
}

export interface Diagnostics {
  enabled: boolean
  entries: DiagnosticEntry[]
}
