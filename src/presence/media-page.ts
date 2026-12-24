// SPDX-License-Identifier: MPL-2.0
// Spotify playback selectors adapted from PreMiD Activities websites/S/Spotify/presence.ts.
import type { PageSample } from './types.ts'

/** Serialized by Chrome. Only inspect the current player, never arbitrary page text. */
export function readMediaPage(expectedUrl: string): PageSample | null {
  if (window.top !== window || document.hidden || location.href !== expectedUrl || location.protocol !== 'https:') return null
  const session = navigator.mediaSession
  const text = (selector: string) => document.querySelector(selector)?.textContent?.trim()
  const players = Array.from(document.querySelectorAll<HTMLMediaElement>('video, audio'))
    .filter((player) => player.readyState >= 1 && !player.ended && !player.srcObject)
  const player = players.find((item) => !item.paused && !item.muted) ?? players.find((item) => !item.paused)
    ?? players.find((item) => item.currentTime > 0)
  let title = session?.metadata?.title?.trim()
  let channel = session?.metadata?.artist?.trim() || session?.metadata?.album?.trim()
  let audio = player?.tagName === 'AUDIO'
  let live = player?.duration === Infinity
  let paused = player?.paused ?? session?.playbackState === 'paused'
  let duration = player?.duration ?? NaN
  let currentTime = player?.currentTime ?? 0

  if (location.hostname === 'open.spotify.com') {
    audio = true
    const control = document.querySelector('[data-testid="control-button-playpause"]')
    if (!control) return null
    title = text('[data-testid="context-item-link"], [data-testid="nowplaying-track-link"]') || title
    channel = text('[data-testid="context-item-info-artist"], [data-testid="track-info-artists"], [data-testid="context-item-info-show"]') || channel
    if (!player) {
      const seconds = (value?: string) => value?.split(':').reduce((time, part) => time * 60 + Number(part), 0) ?? NaN
      duration = seconds(text('[data-testid="playback-duration"]'))
      currentTime = seconds(text('[data-testid="playback-position"]'))
      paused = session?.playbackState === 'paused' || control.getAttribute('aria-label') === 'Play'
    }
  } else {
    if (!player && (!session?.metadata || session.playbackState === 'none')) return null
    if (location.hostname === 'www.twitch.tv' || location.hostname === 'twitch.tv') {
      title = text('[data-a-target="stream-title"]') || title
      channel = text('[data-a-target="user-display-name"], .channel-info-content h1') || channel
      live = live || !!document.querySelector('[data-a-target="player-overlay-live-indicator"]')
    }
    title ||= player?.getAttribute('title')?.trim()
    if (!title && player && document.querySelector('meta[property="og:type"][content^="video."]')) {
      title = document.querySelector<HTMLMetaElement>('meta[property="og:title"]')?.content.trim()
    }
  }
  if (!title || /https?:\/\//i.test(title) || (channel && /https?:\/\//i.test(channel))) return null
  return {
    kind: audio ? 'audio' : 'watch', title: title.slice(0, 256),
    channel: (channel || (audio ? 'Music' : 'Video')).slice(0, 256), paused, live,
    duration: !live && Number.isFinite(duration) ? duration : null,
    currentTime, playbackRate: player?.playbackRate ?? 1,
  }
}
