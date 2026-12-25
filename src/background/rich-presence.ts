import { matchWebsite } from '../lib/premid.ts'
import type { RichActivity } from '../shared/types.ts'

interface RichPresenceDeps {
  read(tab: { id: number; url: string }): Promise<RichActivity | null | undefined>
  emit(activity: RichActivity | null): void
  schedule(fn: () => void, delayMs: number): ReturnType<typeof setTimeout>
  cancel(timer: ReturnType<typeof setTimeout>): void
}

/** One sampler for the focused tab, only while Discord is connected. */
export class RichPresenceSampler {
  private current: { id: number; url: string } | null = null
  private missing = false
  private timer: ReturnType<typeof setTimeout> | undefined
  private readonly deps: RichPresenceDeps

  constructor(deps: RichPresenceDeps) {
    this.deps = deps
  }

  pause(): void {
    this.current = null
    this.missing = false
    if (this.timer !== undefined) this.deps.cancel(this.timer)
    this.timer = undefined
  }

  update(enabled: boolean, tab: { id: number; url: string } | null): void {
    const target = enabled && tab && tab.url.startsWith('https://') && matchWebsite(tab.url) ? tab : null
    if (target?.id === this.current?.id && target?.url === this.current?.url) return
    this.pause()
    this.current = target ? { ...target } : null
    // The controller handles site changes. Don't downgrade a same-site switch
    // to site-only while the replacement document is still being sampled.
    if (this.current) void this.sample(this.current)
    else this.deps.emit(null)
  }

  /** Wake a sleeping sampler on page events without overlapping reads. */
  refresh(tabId?: number): void {
    if (!this.current || this.timer === undefined || (tabId !== undefined && this.current.id !== tabId)) return
    this.deps.cancel(this.timer)
    this.timer = undefined
    void this.sample(this.current)
  }

  private async sample(tab: NonNullable<typeof this.current>): Promise<void> {
    let activity: RichActivity | null | undefined = null
    try {
      activity = await this.deps.read(tab)
    } catch {
      // Page closed, navigated, or permission was revoked: use site-only presence.
    }
    if (tab !== this.current) return
    // Ignore an unfocused window. A page can also become hidden one sample
    // before Chrome reports blur, so confirm a missing player on the next read.
    const confirmMissing = activity === null && !this.missing
    if (activity !== undefined) {
      if (activity !== null || this.missing) this.deps.emit(activity)
      this.missing = activity === null
    }
    if (tab === this.current) {
      this.timer = this.deps.schedule(() => {
        this.timer = undefined
        if (tab === this.current) void this.sample(tab)
      }, confirmMissing ? 350 : 1000)
    }
  }
}
