import { matchWebsite } from '../lib/premid.ts'

const NO_WINDOW = -1

type ActiveTab = Pick<chrome.tabs.Tab, 'id' | 'windowId' | 'url' | 'pendingUrl' | 'incognito'>

interface TrackerDeps {
  getActiveTab(): Promise<ActiveTab | null | undefined>
  emit(url: string | null, tabId?: number): void
  paused?(reason: 'blur' | 'reload'): void
  resumed?(): void
}

/** Observes only the active tab of the focused normal window. No tab data is stored. */
export class Tracker {
  private enabled = false
  private revision = 0
  private windowId: number | undefined
  private blurred = false
  private tabId: number | undefined
  private url: string | null = null
  private publishedTabId: number | undefined

  private readonly deps: TrackerDeps

  constructor(deps: TrackerDeps) {
    this.deps = deps
  }

  setEnabled(enabled: boolean): void {
    if (enabled === this.enabled) return
    this.enabled = enabled
    this.invalidate()
    if (enabled) this.refresh()
  }

  onFocusChanged(windowId: number): void {
    this.revision++
    this.blurred = windowId === NO_WINDOW
    if (this.blurred) {
      this.deps.paused?.('blur')
      return
    }
    if (this.windowId !== windowId) this.beginSwitch()
    this.windowId = windowId
    this.refresh()
  }

  onTabActivated({ windowId }: { windowId: number }): void {
    if (this.blurred || (this.windowId !== undefined && this.windowId !== windowId)) return
    this.beginSwitch()
    this.refresh()
  }

  onTabUpdated(tabId: number, change: { url?: string; status?: string }, tab: { active: boolean; windowId: number; url?: string; pendingUrl?: string }): void {
    if (this.blurred) {
      if (tabId === this.publishedTabId && (tab.pendingUrl || (change.url && change.url !== this.url))) this.invalidate()
      return
    }
    if (!this.enabled || !tab.active || (this.windowId !== undefined && this.windowId !== tab.windowId)) return
    if (this.tabId !== undefined && tabId !== this.tabId) return
    if (change.url === undefined && change.status === undefined) return
    const navigation = tab.pendingUrl || change.url || tab.url
    if (navigation && navigation !== this.url) {
      if (matchWebsite(navigation)) this.beginSwitch()
      else this.invalidate()
    }
    // Chrome can report a committed URL together with loading. Don't wait
    // for complete to publish the site; the reader checks document readiness.
    if (change.status === 'loading' && !change.url) {
      if (!navigation || navigation === this.url) this.beginSwitch()
      // A status-only event can arrive after activation or a URL event.
      // Recheck the committed tab rather than cancelling its read until complete.
      if (!tab.url || tab.pendingUrl) return
    }
    this.refresh()
  }

  onTabRemoved(tabId: number, windowId?: number): void {
    if (tabId !== this.tabId && tabId !== this.publishedTabId && !(this.tabId === undefined && windowId === this.windowId)) return
    this.invalidate()
    this.refresh()
  }

  onTabReplaced(_addedTabId: number, removedTabId: number): void {
    if (this.tabId !== undefined && removedTabId !== this.tabId) return
    this.invalidate()
    this.refresh()
  }

  onWindowRemoved(windowId: number): void {
    if (this.windowId !== undefined && windowId !== this.windowId) return
    this.windowId = undefined
    this.invalidate()
    this.refresh()
  }

  // A popup can open before Chrome delivers a focus or activation event.
  async reconcile(): Promise<void> {
    if (!this.enabled) return
    const revision = this.revision
    const tab = await this.deps.getActiveTab().catch(() => null)
    if (revision !== this.revision || !tab || tab.incognito || tab.pendingUrl) return
    this.blurred = false
    this.accept(tab)
  }

  private accept(tab: ActiveTab): void {
    this.windowId = tab.windowId
    this.tabId = tab.id
    if (tab.pendingUrl) {
      if (matchWebsite(tab.pendingUrl)) this.deps.paused?.('reload')
      else this.publish(null)
      return
    }
    const url = tab.url
    this.publish(url && /^https?:\/\//i.test(url) ? url : null, tab.id)
    this.deps.resumed?.()
  }

  private beginSwitch(): void {
    this.revision++
    this.tabId = undefined
    if (this.enabled) this.deps.paused?.('reload')
  }

  private invalidate(): void {
    this.revision++
    this.tabId = undefined
    this.publish(null)
  }

  private refresh(): void {
    if (!this.enabled || this.blurred) return
    const ticket = ++this.revision
    void this.deps.getActiveTab().then((tab) => {
      if (ticket !== this.revision) return
      if (tab === undefined) {
        this.deps.paused?.('blur')
        return
      }
      if (!tab || tab.incognito || (this.windowId !== undefined && tab.windowId !== this.windowId)) {
        this.publish(null)
        return
      }
      this.accept(tab)
    }, () => {
      if (ticket === this.revision) this.publish(null)
    })
  }

  private publish(url: string | null, tabId?: number): void {
    const id = url ? tabId : undefined
    if (url === this.url && id === this.publishedTabId) return
    this.url = url
    this.publishedTabId = id
    this.deps.emit(url, id)
  }
}
