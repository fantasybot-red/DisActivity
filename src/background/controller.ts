/**
 * Background controller: OAuth, token lifecycle, gateway connection and
 * presence. All environment access (storage, network, sockets, timers, tabs,
 * alarms) is injected so the logic is testable under node:test.
 *
 * Concurrency model: there is no global mutex around network calls. Instead
 * every long-running operation captures `epoch` + an AbortSignal. Anything that
 * invalidates in-flight work (disconnect, new authorization, settings change,
 * fatal error) calls `invalidate()` synchronously, which bumps the epoch,
 * aborts the signal and closes the socket. After every `await`, operations
 * compare their epoch before mutating state, and state mutation + persistence
 * ordering is synchronous (cache first, then an ordered write chain). A stale
 * request therefore can never restore credentials after a disconnect, and
 * disconnect never waits for the network.
 */
import { buildClearPresence, buildPresence } from '../lib/activity.ts'
import {
  ALARM_RECOVER,
  ALARM_REFRESH,
  AUTH_STATE_TTL_MS,
  GATEWAY_URL,
  RECONNECT_BASE_MS,
  RECONNECT_MAX_MS,
  RECOVER_PERIOD_MINUTES,
  TOKEN_REFRESH_MARGIN_MS,
} from '../lib/constants.ts'
import { classifyAssetKinds, classifyErrorKind } from '../lib/diagnostics.ts'
import { bearer, isSnowflake } from '../lib/discord-api.ts'
import type { DiscordApi, TokenSet } from '../lib/discord-api.ts'
import { FatalError, SupersededError, UserError } from '../lib/errors.ts'
import { GatewayConnection, backoffDelay } from '../lib/gateway.ts'
import type { Clock, CloseInfo, ReadyInfo, SocketFactory } from '../lib/gateway.ts'
import {
  buildAuthorizeUrl,
  checkPending,
  createCodeChallenge,
  createCodeVerifier,
  createState,
  parseCallback,
} from '../lib/pkce.ts'
import type { PendingAuth } from '../lib/pkce.ts'
import { matchWebsite } from '../lib/premid.ts'
import { AssetCache } from './asset-cache.ts'
import { isCommand, isDiagnosticCommand } from '../shared/messages.ts'
import type { CommandResponse, SnapshotCommand } from '../shared/messages.ts'
import type {
  ConnectionState,
  Settings,
  RichActivity,
  Snapshot,
} from '../shared/types.ts'
import { loadStored } from './storage.ts'
import type { Credentials, StorageLike, Stored } from './storage.ts'

export interface AlarmsLike {
  create(name: string, info: { when?: number; delayInMinutes?: number; periodInMinutes?: number }): void | Promise<void>
  clear(name: string): void | Promise<unknown>
}

export interface ControllerDeps {
  storage: StorageLike
  assetCache?: AssetCache
  api: DiscordApi
  clock: Clock
  random: () => number
  socketFactory: SocketFactory
  alarms: AlarmsLike
  openTab(url: string): Promise<void>
  /** `chrome.runtime.getURL('callback.html')` */
  redirectUri: string
  /** Optional sanitized debug hook (allowlisted events only). */
  diagnostic?: (event: string, details?: Record<string, unknown>) => void
}

const STABLE_SESSION_MS = 60_000
const MAX_SECRET_LENGTH = 256

function hasApplication(settings: Settings): boolean {
  const secret = settings.clientSecret.trim()
  return isSnowflake(settings.clientId) && secret.length > 0 && secret.length <= MAX_SECRET_LENGTH
}
/** Discord limits presence updates; tab-driven updates are coalesced to this. */
export const PRESENCE_MIN_INTERVAL_MS = 1_500

function sameActivity(next: RichActivity | null, prev: RichActivity | null): boolean {
  if (next === prev) return true
  if (!next || !prev) return false
  if (next.details !== prev.details || next.state !== prev.state || next.type !== prev.type ||
    next.playbackRate !== prev.playbackRate || next.thumbnail !== prev.thumbnail ||
    JSON.stringify(next.buttons) !== JSON.stringify(prev.buttons)) return false
  if (next.endTimestamp === undefined || prev.endTimestamp === undefined) return next.endTimestamp === prev.endTimestamp
  return Math.abs(next.endTimestamp - prev.endTimestamp) < 1250 &&
    Math.abs((next.startTimestamp ?? 0) - (prev.startTimestamp ?? 0)) < 1250
}

export class Controller {
  private readonly d: ControllerDeps
  private s!: Stored
  private loaded = false

  private epoch = 0
  private abort = new AbortController()
  private gw: GatewayConnection | null = null
  private connecting = false
  private retryTimer: unknown = null
  private attempt = 0
  private refreshing: Promise<string> | null = null
  private triedRefreshAfter4004 = false
  private refreshFailures = 0
  private writeChain: Promise<void> = Promise.resolve()
  private presenceSeq = 0
  private focused = true
  private readonly assetCache: AssetCache
  private website: ReturnType<typeof matchWebsite> = null
  private tabStart: number | undefined
  private publishedTabStart: number | undefined
  private lastSendAt = 0
  private publishedWebsite: typeof this.website = null
  private richActivity: RichActivity | null = null
  private publishedRich: RichActivity | null = null
  private resolvedImage: { url: string; value: string; expiresAt: number } | null = null
  private applyTimer: unknown = null
  private readonly listeners = new Set<() => void>()
  private lastHidden: string | null = null

  constructor(deps: ControllerDeps) {
    this.d = deps
    this.assetCache = deps.assetCache ?? new AssetCache(undefined, () => deps.clock.now())
  }

  private log(event: string, details?: Record<string, unknown>): void {
    try {
      this.d.diagnostic?.(event, details)
    } catch {
      /* diagnostics must never affect behaviour */
    }
  }

  // ---- lifecycle ----------------------------------------------------------

  /** Loads persisted state and resumes the desired connection. */
  async init(): Promise<void> {
    this.s = await loadStored(this.d.storage)
    this.loaded = true
    this.log('init')
    const s = this.s
    const patch: Partial<Stored> = {}
    if (!hasApplication(s.settings) && (s.pending || s.credentials || s.desired || s.status.connection !== 'disconnected')) {
      Object.assign(patch, this.resetPatch(), { status: { connection: 'disconnected', error: null } })
      this.stopAlarms()
      await this.commitSafe(patch)
      return
    }
    if (s.pending && this.d.clock.now() > s.pending.expiresAt) {
      patch.pending = null
      s.pending = null
    }
    if (s.desired && s.credentials) {
      patch.status = { connection: 'connecting', error: null }
    } else {
      if (s.desired) patch.desired = false
      if (s.pending) {
        patch.status = { connection: 'authorizing', error: null }
      } else if (s.status.connection !== 'error') {
        patch.status = { connection: 'disconnected', error: null }
      }
    }
    if (Object.keys(patch).length > 0) await this.commitSafe(patch)
    this.notify()
    if (this.s.desired && this.s.credentials) {
      this.ensureAlarms()
      this.scheduleRefreshAlarm(this.s.credentials)
      void this.connect()
    }
  }

  async onAlarm(name: string): Promise<void> {
    if (!this.loaded) return
    if (name !== ALARM_RECOVER && name !== ALARM_REFRESH) return
    if (!this.s.desired || !this.s.credentials) return
    // Both alarms first make sure the token is fresh, even while a session is
    // connected, then make sure a connection exists.
    await this.maintainToken()
    if (name === ALARM_RECOVER && this.s.desired && this.s.credentials) {
      if (!this.gw && !this.connecting && this.retryTimer === null) void this.connect()
    }
  }

  /**
   * Refreshes the token if due. Transient failures re-arm the refresh alarm
   * (bounded delay) instead of waiting for a reconnect; fatal ones stop.
   */
  private async maintainToken(): Promise<void> {
    const creds = this.s.credentials
    if (!creds || !this.tokenNeedsRefresh(creds)) return
    const epoch = this.epoch
    try {
      await this.refreshCredentials(epoch, this.abort.signal)
    } catch (error) {
      if (epoch !== this.epoch || error instanceof SupersededError) return
      if (error instanceof FatalError || error instanceof UserError) {
        await this.fatalStop(error.message, error instanceof FatalError && error.clearCredentials)
        return
      }
      this.refreshFailures += 1
      const retryMs = Math.min(60_000, 30_000 * this.refreshFailures)
      void this.d.alarms.create(ALARM_REFRESH, { when: this.d.clock.now() + retryMs })
    }
  }

  /** Entry point for validated runtime messages. */
  async handle(command: unknown): Promise<CommandResponse> {
    try {
      if (!isCommand(command) || isDiagnosticCommand(command)) throw new UserError('Unknown command.')
      return { ok: true, snapshot: await this.run(command) }
    } catch (error) {
      if (error instanceof SupersededError) return { ok: false, error: 'The operation was cancelled.' }
      if (error instanceof UserError || error instanceof FatalError) return { ok: false, error: error.message }
      return { ok: false, error: 'Something went wrong. Try again.' }
    }
  }

  private run(command: SnapshotCommand): Promise<Snapshot> {
    switch (command.type) {
      case 'getSnapshot':
        return Promise.resolve(this.snapshot())
      case 'saveSettings':
        return this.saveSettings(command.settings)
      case 'startAuth':
        return this.startAuth()
      case 'disconnect':
        return this.disconnect()
      case 'completeAuth':
        return this.completeAuth(command.callbackUrl)
      case 'setShowOnUnfocus':
        return this.setShowOnUnfocus(command.enabled)
    }
  }

  /** Subscribes to state changes (badge updates). Returns an unsubscribe. */
  onChange(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => void this.listeners.delete(listener)
  }

  private notify(): void {
    for (const listener of this.listeners) {
      try {
        listener()
      } catch {
        /* listeners must not break state transitions */
      }
    }
  }

  /** Whether a presence is currently published (for the toolbar badge). */
  get presenceShown(): boolean {
    return this.publishedWebsite !== null
  }

  get activityName(): string | null {
    return this.publishedWebsite?.name ?? null
  }

  get connected(): boolean {
    return this.gw?.isReady === true
  }

  get activityStart(): number | null {
    if (!this.publishedWebsite) return null
    return this.publishedRich?.startTimestamp ?? (this.publishedRich?.endTimestamp === undefined ? this.publishedTabStart ?? null : null)
  }

  get publishedActivity(): RichActivity | null {
    return this.publishedRich
  }

  // ---- snapshot -----------------------------------------------------------

  snapshot(): Snapshot {
    this.expirePending()
    const s = this.s
    return {
      showOnUnfocus: s.showOnUnfocus,
      activityName: this.activityName,
      activityTitle: this.publishedRich?.details ?? null,
      activityState: this.publishedRich?.state || null,
      activityType: this.publishedWebsite ? (this.publishedRich ? this.publishedRich.type ?? 3 : 0) : null,
      activityImage: this.publishedRich?.thumbnail ?? (this.publishedWebsite?.logo || null),
      activitySampledAt: this.publishedRich?.sampledAt ?? null,
      activityPlaybackRate: this.publishedRich?.playbackRate ?? 1,
      activityStart: this.activityStart,
      activityEnd: this.publishedRich?.endTimestamp ?? null,
      activityButtons: this.publishedRich?.buttons?.map((button) => ({ ...button })) ?? [],
      settings: { clientId: s.settings.clientId },
      hasClientSecret: Boolean(s.settings.clientSecret.trim()),
      connection: s.status.connection,
      error: s.status.error,
      user: s.user ? { ...s.user } : null,
      hasCredentials: s.credentials !== null,
      redirectUri: this.d.redirectUri,
    }
  }

  // ---- commands -----------------------------------------------------------

  async saveSettings(input: Settings): Promise<Snapshot> {
    const clientId = typeof input?.clientId === 'string' ? input.clientId.trim() : ''
    const clientSecret = typeof input?.clientSecret === 'string' ? input.clientSecret.trim() : ''
    if (!isSnowflake(clientId)) throw new UserError('Application ID must be 17-20 digits.')
    if (!clientSecret) throw new UserError('Client secret is required.')
    if (clientSecret.length > MAX_SECRET_LENGTH) throw new UserError('Client secret is too long.')

    this.invalidate()
    this.stopAlarms()
    await this.commit({
      ...this.resetPatch(),
      settings: { clientId, clientSecret },
      status: { connection: 'disconnected', error: null },
    })
    this.notify()
    return this.snapshot()
  }

  async startAuth(): Promise<Snapshot> {
    const clientId = this.s.settings.clientId
    if (!hasApplication(this.s.settings)) throw new UserError('Set your application ID and client secret before authorizing.')

    // A new authorization replaces any pending/expired one and stops any live
    // session so stale work cannot complete into the new flow.
    this.invalidate()
    this.stopAlarms()
    const epoch = this.epoch

    const verifier = createCodeVerifier()
    const challenge = await createCodeChallenge(verifier)
    if (epoch !== this.epoch) throw new SupersededError()

    const now = this.d.clock.now()
    const pending: PendingAuth = {
      state: createState(),
      verifier,
      clientId,
      redirectUri: this.d.redirectUri,
      createdAt: now,
      expiresAt: now + AUTH_STATE_TTL_MS,
    }
    const url = buildAuthorizeUrl({
      clientId,
      redirectUri: this.d.redirectUri,
      state: pending.state,
      codeChallenge: challenge,
    })
    await this.commit({
      ...this.resetPatch(),
      pending,
      status: { connection: 'authorizing', error: null },
    })
    // A disconnect / settings change / newer startAuth during the write wins:
    // do not open a tab for an authorization that was already invalidated.
    if (epoch !== this.epoch) throw new UserError('Authorization was cancelled.')
    this.log('auth_started')
    try {
      await this.d.openTab(url)
    } catch {
      this.log('auth_failed', { reason: 'tab' })
      if (epoch === this.epoch) {
        await this.commitSafe({ pending: null, status: { connection: 'error', error: 'Could not open the Discord authorization tab.' } })
      }
      throw new UserError('Could not open the Discord authorization tab.')
    }
    return this.snapshot()
  }

  async completeAuth(callbackUrl: string): Promise<Snapshot> {
    const result = parseCallback(callbackUrl, this.d.redirectUri)
    const pending = this.s.pending

    // An unrelated error callback must never consume the current attempt, even
    // if that attempt has expired or its settings have changed.
    if (result.kind === 'error' && pending && result.state !== pending.state) {
      throw new UserError('Ignored an authorization error that does not belong to this session.')
    }

    const check = checkPending(pending, result.state, this.s.settings.clientId, this.d.clock.now())
    if (!check.ok || !pending || pending.redirectUri !== this.d.redirectUri) {
      const reason = check.ok ? 'state-mismatch' : check.reason
      this.log('auth_failed', { reason: reason === 'expired' ? 'expired' : reason === 'none' ? 'none' : 'mismatch' })
      if (reason === 'expired' || reason === 'client-changed') {
        await this.commitSafe({
          pending: null,
          status: { connection: 'disconnected', error: reason === 'expired' ? 'Authorization expired. Start again.' : null },
        })
      }
      throw new UserError(
        reason === 'expired'
          ? 'Authorization expired. Start again.'
          : reason === 'none'
            ? 'No authorization is in progress. Start it from the extension.'
            : 'This callback does not match the current authorization.',
      )
    }

    if (result.kind === 'error') {
      const message = result.error === 'access_denied' ? 'Discord authorization failed: access_denied' : 'Discord authorization failed.'
      this.log('auth_failed', { reason: 'denied' })
      await this.commitSafe({ pending: null, status: { connection: 'error', error: 'Discord authorization failed.' } })
      throw new UserError(message)
    }

    // Consume exactly once, before any network work.
    const epoch = this.epoch
    const signal = this.abort.signal
    await this.commit({ pending: null, status: { connection: 'connecting', error: null } })
    if (epoch !== this.epoch) throw new UserError('Authorization was cancelled.')

    let tokens: TokenSet
    try {
      tokens = await this.d.api.exchangeCode({
        clientId: pending.clientId,
        clientSecret: this.s.settings.clientSecret,
        code: result.code,
        verifier: pending.verifier,
        redirectUri: pending.redirectUri,
        signal,
      })
    } catch (error) {
      if (epoch !== this.epoch || error instanceof SupersededError) throw new UserError('Authorization was cancelled.')
      this.log('auth_failed', { reason: 'exchange' })
      const message = error instanceof UserError || error instanceof FatalError ? error.message : 'Could not complete sign-in. Try again.'
      await this.commitSafe({ status: { connection: 'error', error: message } })
      throw new UserError(message)
    }
    if (epoch !== this.epoch) throw new UserError('Authorization was cancelled.')

    let user = null
    try {
      user = await this.d.api.getUser(tokens.accessToken, signal)
    } catch (error) {
      if (epoch !== this.epoch || error instanceof SupersededError) throw new UserError('Authorization was cancelled.')
      // Profile is optional here; READY will provide it.
    }
    if (epoch !== this.epoch) throw new UserError('Authorization was cancelled.')

    const credentials: Credentials = {
      accessToken: tokens.accessToken,
      refreshToken: tokens.refreshToken,
      expiresAt: tokens.expiresAt,
      scope: tokens.scope,
      clientId: pending.clientId,
    }
    await this.commit({
      credentials,
      user,
      desired: true,
      status: { connection: 'connecting', error: null },
    })
    // Disconnect raced the write: its later commit already cleared everything;
    // do not recreate alarms or connect.
    if (epoch !== this.epoch) throw new UserError('Authorization was cancelled.')
    this.attempt = 0
    this.log('auth_completed')
    this.ensureAlarms()
    this.scheduleRefreshAlarm(credentials)
    void this.connect()
    return this.snapshot()
  }

  async disconnect(): Promise<Snapshot> {
    // Synchronous invalidation: in-flight exchange/refresh/connect are aborted
    // and can no longer write, so nothing here waits on the network.
    this.invalidate()
    this.stopAlarms()
    await this.commit({ ...this.resetPatch(), status: { connection: 'disconnected', error: null } })
    return this.snapshot()
  }

  async setShowOnUnfocus(enabled: boolean): Promise<Snapshot> {
    await this.persist({ showOnUnfocus: enabled })
    this.s.showOnUnfocus = enabled
    if (!this.focused) void this.applyPresence()
    return this.snapshot()
  }

  setFocused(focused: boolean): void {
    if (this.focused === focused) return
    this.focused = focused
    if (this.loaded && !this.s.showOnUnfocus) void this.applyPresence()
  }

  updateRichActivity(activity: RichActivity | null): void {
    let next = this.connected && this.website ? activity : null
    // Bundled browsing scripts often initialize a new start time on every read.
    // Don't replace a real media timeline or a countdown with the tab clock.
    if (next?.type === 0 && next.endTimestamp === undefined && this.tabStart !== undefined &&
      next.startTimestamp !== undefined && Math.abs(next.startTimestamp - this.d.clock.now()) < 2000) {
      next = { ...next, startTimestamp: this.tabStart }
    }
    const prev = this.richActivity
    if (sameActivity(next, prev)) return
    this.richActivity = next
    void this.applyPresence()
  }

  // Stop queued sends from the old document without withdrawing the visible status.
  pausePresenceUpdates(): void {
    this.presenceSeq++
    this.clearApplyTimer()
    this.richActivity = this.website === this.publishedWebsite && this.tabStart === this.publishedTabStart ? this.publishedRich : null
  }

  resumePresenceUpdates(): void {
    // A reload can interrupt a queued site change without emitting a new URL.
    if (this.website && (this.website !== this.publishedWebsite || this.tabStart !== this.publishedTabStart) && this.applyTimer === null) void this.applyPresence()
  }

  updateActiveTab(url: string | null, openedAt?: number): void {
    const website = url ? matchWebsite(url) : null
    const start = website ? openedAt ?? this.tabStart ?? this.d.clock.now() : undefined
    if (website === this.website && start === this.tabStart) return
    this.tabStart = start
    this.website = website
    this.richActivity = null
    this.log('context_updated', { trackable: website !== null })
    void this.applyPresence()
  }

  // ---- connection ---------------------------------------------------------

  private async connect(): Promise<void> {
    if (!this.s.desired || !this.s.credentials) return
    if (this.gw || this.connecting) return
    const epoch = this.epoch
    const signal = this.abort.signal
    this.connecting = true
    try {
      if (this.s.status.connection !== 'connecting') {
        await this.commitSafe({ status: { connection: 'connecting', error: this.s.status.error } })
        if (epoch !== this.epoch) return
      }
      const token = await this.freshAccessToken(epoch, signal)
      if (epoch !== this.epoch) return
      this.openGateway(token, epoch)
    } catch (error) {
      await this.onConnectError(error, epoch)
    } finally {
      if (epoch === this.epoch) this.connecting = false
    }
  }

  private async onConnectError(error: unknown, epoch: number): Promise<void> {
    if (epoch !== this.epoch || error instanceof SupersededError) return
    if (error instanceof FatalError) return this.fatalStop(error.message, error.clearCredentials)
    if (error instanceof UserError) return this.fatalStop(error.message, false)
    await this.scheduleRetry('Could not reach Discord. Retrying...')
  }

  private openGateway(accessToken: string, epoch: number): void {
    const gw: GatewayConnection = new GatewayConnection({
      url: GATEWAY_URL,
      token: bearer(accessToken),
      factory: this.d.socketFactory,
      clock: this.d.clock,
      random: this.d.random,
      onReady: (info) => this.onGatewayReady(gw, epoch, info),
      onClose: (info) => void this.onGatewayClose(gw, epoch, info),
    })
    this.gw = gw
    this.log('gateway_connecting')
    gw.start()
  }

  private onGatewayReady(gw: GatewayConnection, epoch: number, info: ReadyInfo): void {
    if (gw !== this.gw || epoch !== this.epoch) return
    this.triedRefreshAfter4004 = false
    this.log('gateway_ready')
    // A new session starts with nothing shown; context is applied after READY.
    this.publishedWebsite = null
    this.publishedRich = null
    this.lastSendAt = 0
    const patch: Partial<Stored> = { status: { connection: 'connected', error: null } }
    if (info.user) patch.user = info.user
    void this.commitSafe(patch).then(() => {
      if (gw === this.gw && epoch === this.epoch) return this.applyPresence()
    })
  }

  private async onGatewayClose(gw: GatewayConnection, epoch: number, info: CloseInfo): Promise<void> {
    if (gw !== this.gw || epoch !== this.epoch) return
    this.gw = null
    this.resolvedImage = null
    this.log('gateway_closed', { code: info.code, fatal: info.fatal, authFailed: info.authFailed })
    if (info.readyMs >= STABLE_SESSION_MS) this.attempt = 0
    this.publishedWebsite = null
    this.publishedRich = null
    this.notify()
    const creds = this.s.credentials

    if (info.authFailed) {
      if (creds?.refreshToken && !this.triedRefreshAfter4004) {
        // The token may have been revoked/expired server-side: rotate once.
        this.triedRefreshAfter4004 = true
        await this.commitSafe({ credentials: { ...creds, expiresAt: 0 } })
        if (epoch !== this.epoch) return
        await this.scheduleRetry('Refreshing the Discord session...', 0)
        return
      }
      return this.fatalStop('Discord rejected the access token. Authorize again.', true)
    }
    if (info.fatal) {
      return this.fatalStop(
        `Discord closed the connection (code ${info.code}). Check the application settings (OAuth2, Social SDK) and authorize again.`,
        false,
      )
    }
    await this.scheduleRetry(info.local ? 'Connection lost. Reconnecting...' : `Disconnected from Discord (code ${info.code}). Reconnecting...`)
  }

  private async scheduleRetry(message: string, forcedDelay?: number): Promise<void> {
    if (this.retryTimer !== null || !this.s.desired) return
    const epoch = this.epoch
    this.attempt += 1
    const delay = forcedDelay ?? backoffDelay(this.attempt, this.d.random, RECONNECT_BASE_MS, RECONNECT_MAX_MS)
    this.retryTimer = this.d.clock.setTimeout(() => {
      this.retryTimer = null
      if (epoch === this.epoch) void this.connect()
    }, delay)
    this.log('retry_scheduled', { attempt: this.attempt, delayMs: delay })
    await this.commitSafe({ status: { connection: 'connecting', error: message } })
  }

  /** Stop retrying; keep or discard credentials; surface a helpful error. */
  private async fatalStop(message: string, clearCredentials: boolean): Promise<void> {
    this.invalidate()
    this.stopAlarms()
    const patch: Partial<Stored> = {
      desired: false,
      pending: null,
      status: { connection: 'error', error: message },
    }
    if (clearCredentials) {
      patch.credentials = null
      patch.user = null
    }
    await this.commitSafe(patch)
  }

  // ---- tokens -------------------------------------------------------------

  private tokenNeedsRefresh(creds: Credentials): boolean {
    return this.d.clock.now() >= creds.expiresAt - TOKEN_REFRESH_MARGIN_MS
  }

  private async freshAccessToken(epoch: number, signal: AbortSignal): Promise<string> {
    const creds = this.s.credentials
    if (!creds) throw new FatalError('Not authorized.', false)
    if (!this.tokenNeedsRefresh(creds)) return creds.accessToken
    if (!creds.refreshToken && this.d.clock.now() < creds.expiresAt) return creds.accessToken
    return this.refreshCredentials(epoch, signal)
  }

  /** Single-flight refresh; rotates the refresh token. */
  private refreshCredentials(epoch: number, signal: AbortSignal): Promise<string> {
    if (this.refreshing) return this.refreshing
    const creds = this.s.credentials
    if (!creds) return Promise.reject(new FatalError('Not authorized.', false))
    if (!creds.refreshToken) {
      return Promise.reject(new FatalError('Your Discord session expired. Authorize again.', true))
    }
    const refreshToken = creds.refreshToken
    this.log('refresh_started')
    const promise = (async () => {
      const tokens = await this.d.api.refresh({
        clientId: creds.clientId,
        clientSecret: this.s.settings.clientSecret,
        refreshToken,
        accessToken: creds.accessToken,
        signal,
      })
      // Stale result (disconnect / new auth happened meanwhile): discard.
      if (epoch !== this.epoch || !this.s.credentials) throw new SupersededError()
      const next: Credentials = {
        accessToken: tokens.accessToken,
        refreshToken: tokens.refreshToken ?? refreshToken,
        expiresAt: tokens.expiresAt,
        scope: tokens.scope || creds.scope,
        clientId: creds.clientId,
      }
      await this.commit({ credentials: next })
      if (epoch !== this.epoch) throw new SupersededError()
      this.refreshFailures = 0
      this.scheduleRefreshAlarm(next)
      this.log('refresh_succeeded')
      return next.accessToken
    })()
    this.refreshing = promise
    const release = () => {
      if (this.refreshing === promise) this.refreshing = null
    }
    promise.then(release, (error: unknown) => {
      release()
      if (!(error instanceof SupersededError)) this.log('refresh_failed', { errorKind: classifyErrorKind(error) })
    })
    return promise
  }

  // ---- presence -----------------------------------------------------------

  private async applyPresence(): Promise<void> {
    const website = this.focused || this.s.showOnUnfocus ? this.website : null
    // A repeat notification for the same site must not cancel its logo update.
    const rich = website ? this.richActivity : null
    if (website && website === this.publishedWebsite && this.tabStart === this.publishedTabStart && sameActivity(rich, this.publishedRich)) return

    // Every call takes a ticket; anything older (late async work, queued
    // timers) sees a newer ticket and is discarded instead of restoring state.
    const seq = ++this.presenceSeq
    this.clearApplyTimer()
    const gw = this.gw
    const sessionId = gw?.sessionId
    if (!gw || !gw.isReady || !sessionId) {
      this.notify()
      return
    }
    const epoch = this.epoch
    const signal = this.abort.signal
    const stale = () => seq !== this.presenceSeq || gw !== this.gw || epoch !== this.epoch || !gw.isReady

    if (!website) {
      this.resolvedImage = null
      const reason = this.focused ? 'no_context' : 'unfocused'
      if (reason !== this.lastHidden) {
        this.lastHidden = reason
        this.log('presence_hidden', { reason })
      }
      // Hiding is never rate limited or delayed.
      if (this.presenceShown) {
        gw.sendPresence(buildClearPresence())
      }
      this.publishedWebsite = null
      this.publishedRich = null
      this.notify()
      return
    }

    const wait = this.presenceDelay()
    if (wait > 0) {
      this.applyTimer = this.d.clock.setTimeout(() => {
        this.applyTimer = null
        if (!stale()) void this.applyPresence()
      }, wait)
      return
    }

    const clientId = this.s.settings.clientId
    const createdAt = this.d.clock.now()
    const tabStart = this.tabStart
    const payload = (image?: string) => buildPresence({ name: website.name, image, clientId, sessionId, createdAt, tabStart, rich })
    // Publish the activity immediately; a Discord asset request can take seconds.
    const preferred = rich?.thumbnail || website.logo
    const cached = this.resolvedImage
    const existing = cached && cached.url === preferred && cached.expiresAt > createdAt ? cached.value : undefined
    if (!gw.sendPresence(payload(existing))) {
      this.log('presence_failed', { errorKind: 'other' })
      return
    }
    this.lastHidden = null
    this.log('presence_sent', { imagesCount: existing ? 1 : 0 })
    this.publishedTabStart = tabStart
    this.publishedWebsite = website
    this.publishedRich = rich
    this.lastSendAt = createdAt
    this.notify()

    if (existing) return
    for (const url of [rich?.thumbnail, website.logo]) {
      if (!url || stale()) continue
      let image: string | undefined
      try {
        image = await this.assetCache.get(clientId, url)
        if (stale()) return
        if (!image) {
          this.log('assets_resolving', { provider: 'discord', count: 1 })
          const accessToken = await this.freshAccessToken(epoch, signal)
          if (stale()) return
          const assets = await this.d.api.resolveExternalAssets({ clientId, accessToken, urls: [url], signal })
          if (epoch !== this.epoch) return
          image = assets.get(url)
          if (image) {
            void this.assetCache.set(clientId, url, image, () => epoch === this.epoch)
            this.log('assets_resolved', { count: 1, assetKind: classifyAssetKinds([image]) })
          }
        }
      } catch (error) {
        if (!stale()) this.log('assets_failed', { errorKind: classifyErrorKind(error) })
        continue
      }
      if (stale()) return
      if (!image) continue
      this.resolvedImage = { url, value: image, expiresAt: this.d.clock.now() + 60_000 }
      const enriched = payload(image)
      const sendImage = () => {
        if (!stale() && gw.sendPresence(enriched)) this.lastSendAt = this.d.clock.now()
      }
      const wait = this.presenceDelay()
      if (wait > 0) {
        this.applyTimer = this.d.clock.setTimeout(() => {
          this.applyTimer = null
          sendImage()
        }, wait)
      } else {
        sendImage()
      }
      return
    }
  }

  private presenceDelay(): number {
    return this.lastSendAt ? this.lastSendAt + PRESENCE_MIN_INTERVAL_MS - this.d.clock.now() : 0
  }

  private clearApplyTimer(): void {
    if (this.applyTimer !== null) {
      this.d.clock.clearTimeout(this.applyTimer)
      this.applyTimer = null
    }
  }

  // ---- internals ----------------------------------------------------------

  /** Invalidates every in-flight operation. Synchronous. */
  private invalidate(): void {
    this.epoch += 1
    this.abort.abort()
    this.abort = new AbortController()
    const gw = this.gw
    this.gw = null
    this.resolvedImage = null
    this.connecting = false
    this.refreshing = null
    this.attempt = 0
    this.refreshFailures = 0
    this.triedRefreshAfter4004 = false
    this.presenceSeq += 1
    this.clearApplyTimer()
    this.publishedWebsite = null
    this.publishedRich = null
    this.richActivity = null
    this.website = null
    this.tabStart = undefined
    this.lastSendAt = 0
    if (this.retryTimer !== null) {
      this.d.clock.clearTimeout(this.retryTimer)
      this.retryTimer = null
    }
    gw?.close()
    this.notify()
  }

  private resetPatch(): Partial<Stored> {
    return { credentials: null, user: null, pending: null, desired: false }
  }

  private expirePending(): void {
    const pending = this.s.pending
    if (pending && this.d.clock.now() > pending.expiresAt) {
      void this.commitSafe({
        pending: null,
        status: { connection: 'disconnected', error: 'Authorization expired. Start again.' },
      })
    }
  }

  /**
   * Updates the in-memory state synchronously, then persists in order. The
   * returned promise rejects with a UserError when this write fails; the chain
   * itself stays usable so later writes can recover.
   */
  private commit(patch: Partial<Stored>): Promise<void> {
    Object.assign(this.s, patch)
    return this.persist(patch)
  }

  private persist(patch: Partial<Stored>): Promise<void> {
    const items = { ...patch }
    const write = this.writeChain.then(() => this.d.storage.set(items))
    this.writeChain = write.then(
      () => undefined,
      () => undefined,
    )
    return write.catch(() => {
      throw new UserError('Could not save changes to extension storage. Try again.')
    })
  }

  /** Like commit() for event paths that cannot report to a caller. Never rejects. */
  private async commitSafe(patch: Partial<Stored>): Promise<boolean> {
    try {
      await this.commit(patch)
      return true
    } catch {
      return false
    }
  }

  private ensureAlarms(): void {
    void this.d.alarms.create(ALARM_RECOVER, {
      delayInMinutes: RECOVER_PERIOD_MINUTES,
      periodInMinutes: RECOVER_PERIOD_MINUTES,
    })
  }

  private scheduleRefreshAlarm(creds: Credentials): void {
    if (!creds.refreshToken) return
    const when = Math.max(this.d.clock.now() + 5_000, creds.expiresAt - TOKEN_REFRESH_MARGIN_MS)
    void this.d.alarms.create(ALARM_REFRESH, { when })
  }

  private stopAlarms(): void {
    void this.d.alarms.clear(ALARM_RECOVER)
    void this.d.alarms.clear(ALARM_REFRESH)
  }
}

export type { ConnectionState }
