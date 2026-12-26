import type { RichActivity } from '../shared/types.ts'
import { MAX_FIELD_LENGTH } from './constants.ts'

interface PresenceActivity {
  application_id: string
  name: string
  details: string
  type: 0 | 2 | 3 | 5
  state?: string
  timestamps?: { start?: number; end?: number }
  session_id: string
  platform: 'desktop'
  created_at: number
  assets?: { large_image: string; large_text: string }
  buttons?: string[]
  metadata?: { button_urls: string[] }
}

export interface PresenceUpdate {
  activities: PresenceActivity[]
  afk: false
  since: 0
  status: 'online'
}

interface WebsitePresence {
  clientId: string
  sessionId: string
  name: string
  image?: string
  createdAt: number
  tabStart?: number
  rich?: RichActivity | null
}

export function buildPresence({ clientId, sessionId, name, image, createdAt, tabStart, rich }: WebsitePresence): PresenceUpdate {
  const label = name.slice(0, MAX_FIELD_LENGTH)
  return {
    ...buildClearPresence(),
    activities: [{
      application_id: clientId,
      name: label,
      details: rich?.details.slice(0, MAX_FIELD_LENGTH) || label,
      type: rich ? (rich.type ?? 3) : 0,
      ...(rich?.state ? { state: rich.state.slice(0, MAX_FIELD_LENGTH) } : {}),
      ...(rich && (rich.startTimestamp !== undefined || rich.endTimestamp !== undefined) ? {
        timestamps: { start: rich.startTimestamp, end: rich.endTimestamp },
      } : tabStart !== undefined ? { timestamps: { start: tabStart } } : {}),
      ...(rich?.buttons?.length ? {
        buttons: rich.buttons.map(({ label }) => label),
        metadata: { button_urls: rich.buttons.map(({ url }) => url) },
      } : {}),
      session_id: sessionId,
      platform: 'desktop',
      created_at: createdAt,
      ...(image ? { assets: { large_image: image, large_text: label } } : {}),
    }],
  }
}

export function buildClearPresence(): PresenceUpdate {
  return { activities: [], afk: false, since: 0, status: 'online' }
}

export function externalAssetValue(path: string): string {
  return path.startsWith('mp:') ? path : `mp:${path}`
}
