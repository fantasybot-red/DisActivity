import { matchWebsite } from '../lib/premid.ts'

const NO_WINDOW = -1

type ActiveTab = Pick<chrome.tabs.Tab, 'id' | 'windowId' | 'url' | 'pendingUrl' | 'incognito'>

interface TrackerDeps {
  getActiveTab(): Promise<ActiveTab | null | undefined>
  emit(url: string | null, tabId?: number): void
  paused?(reason: 'blur' | 'reload'): void
  resumed?(fromEvent: boolean): void
}

/** Observes only the active tab of the focused normal window. No tab data is stored. */
export class Tracker {
  private enabled = false
  private revision = 0
  private windowId: number | undefined
  private blurred = false
  private reconciling = false
  private eventRead: number | undefined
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
    if (!this.enabled) return
    if (this.blurred || this.windowId !== windowId) {
      // Activation and focus events can arrive out of order. Only a browser
      // query, not the event's window ID, can confirm what is now focused.
      this.refresh()
      return
    }
    this.beginSwitch()
    this.refresh()
  }

  onTabUpdated(tabId: number, change: { url?: string; status?: string }, tab: { active: boolean; windowId: number; url?: string; pendingUrl?: string }): void {
    if (this.blurred) {
      if (tabId === this.publishedTabId && (tab.pendingUrl || (change.url && change.url !== this.url))) this.invalidate()
      if (tab.active && (change.url !== undefined || change.status !== undefined)) this.refresh()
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

  // Repair missed focus/navigation events without needing a popup. Event reads
  // always take priority over this periodic check.
  async reconcile(): Promise<void> {
    if (!this.enabled || this.reconciling || this.eventRead === this.revision) return
    this.reconciling = true
    const revision = this.revision
    try {
      const tab = await this.deps.getActiveTab()
      if (revision === this.revision) this.accept(tab, false)
    } catch {
      if (revision === this.revision) this.pauseForBlur()
    } finally {
      this.reconciling = false
    }
  }

  private accept(tab: ActiveTab | null | undefined, fromEvent: boolean): void {
    if (tab === undefined) {
      this.pauseForBlur()
      return
    }
    this.blurred = false
    if (!tab || tab.incognito) {
      this.tabId = undefined
      this.publish(null)
      return
    }
    this.windowId = tab.windowId
    this.tabId = tab.id
    if (tab.pendingUrl) {
      if (matchWebsite(tab.pendingUrl)) this.deps.paused?.('reload')
      else this.publish(null)
      return
    }
    const url = tab.url && /^https?:\/\//i.test(tab.url) ? tab.url : null
    if (!fromEvent && url && (url !== this.url || tab.id !== this.publishedTabId)) {
      this.deps.paused?.('reload')
    }
    this.publish(url, tab.id)
    this.deps.resumed?.(fromEvent)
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

  private pauseForBlur(): void {
    if (this.blurred) return
    this.blurred = true
    this.deps.paused?.('blur')
  }

  private refresh(): void {
    if (!this.enabled) return
    const ticket = ++this.revision
    this.eventRead = ticket
    void this.deps.getActiveTab().then((tab) => {
      if (ticket === this.revision) this.accept(tab, true)
    }, () => {
      if (ticket === this.revision) this.pauseForBlur()
    }).finally(() => {
      if (this.eventRead === ticket) this.eventRead = undefined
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
