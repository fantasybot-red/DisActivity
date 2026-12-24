import type { PendingAuth } from '../lib/pkce.ts'
import type { ConnectionState, Settings, SnapshotUser } from '../shared/types.ts'

export interface Credentials {
  accessToken: string
  refreshToken: string | null
  /** epoch ms */
  expiresAt: number
  scope: string
  clientId: string
}

export interface Status {
  connection: ConnectionState
  error: string | null
}

/** Everything persisted in chrome.storage.local (one key per field). */
export interface Stored {
  settings: Settings
  credentials: Credentials | null
  user: SnapshotUser | null
  pending: PendingAuth | null
  /** The user wants the gateway connected (survives worker restarts). */
  desired: boolean
  status: Status
  showOnUnfocus: boolean
}

export const STORED_KEYS: ReadonlyArray<keyof Stored> = [
  'settings',
  'showOnUnfocus',
  'credentials',
  'user',
  'pending',
  'desired',
  'status',
]

export interface StorageLike {
  get(keys: string[]): Promise<Record<string, unknown>>
  set(items: Record<string, unknown>): Promise<void>
  remove(keys: string[]): Promise<void>
}

const CONNECTIONS: readonly ConnectionState[] = ['disconnected', 'authorizing', 'connecting', 'connected', 'error']

function rec(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : null
}

function str(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

export function parseSettings(value: unknown): Settings {
  const r = rec(value)
  return r ? { clientId: str(r.clientId).trim(), clientSecret: str(r.clientSecret).trim() } : { clientId: '', clientSecret: '' }
}

export function parseCredentials(value: unknown): Credentials | null {
  const r = rec(value)
  if (!r || typeof r.accessToken !== 'string' || !r.accessToken) return null
  if (typeof r.expiresAt !== 'number' || typeof r.clientId !== 'string') return null
  return {
    accessToken: r.accessToken,
    refreshToken: typeof r.refreshToken === 'string' && r.refreshToken ? r.refreshToken : null,
    expiresAt: r.expiresAt,
    scope: str(r.scope),
    clientId: r.clientId,
  }
}

export function parseUser(value: unknown): SnapshotUser | null {
  const r = rec(value)
  if (!r || typeof r.id !== 'string' || typeof r.username !== 'string') return null
  return { id: r.id, username: r.username, avatar: typeof r.avatar === 'string' ? r.avatar : null }
}

export function parsePending(value: unknown): PendingAuth | null {
  const r = rec(value)
  if (!r) return null
  if (
    typeof r.state !== 'string' ||
    typeof r.verifier !== 'string' ||
    typeof r.clientId !== 'string' ||
    typeof r.redirectUri !== 'string' ||
    typeof r.createdAt !== 'number' ||
    typeof r.expiresAt !== 'number'
  ) {
    return null
  }
  return {
    state: r.state,
    verifier: r.verifier,
    clientId: r.clientId,
    redirectUri: r.redirectUri,
    createdAt: r.createdAt,
    expiresAt: r.expiresAt,
  }
}

export function parseStatus(value: unknown): Status {
  const r = rec(value)
  if (!r || !CONNECTIONS.includes(r.connection as ConnectionState)) return { connection: 'disconnected', error: null }
  return {
    connection: r.connection as ConnectionState,
    error: typeof r.error === 'string' ? r.error : null,
  }
}

export async function loadStored(storage: StorageLike): Promise<Stored> {
  const raw = await storage.get([...STORED_KEYS])
  return {
    settings: parseSettings(raw.settings),
    credentials: parseCredentials(raw.credentials),
    user: parseUser(raw.user),
    pending: parsePending(raw.pending),
    desired: raw.desired === true,
    status: parseStatus(raw.status),
    showOnUnfocus: raw.showOnUnfocus !== false,
  }
}
