// SPDX-License-Identifier: MPL-2.0
// Adapted from PreMiD Activities websites/N/Netflix/presence.ts: local player data only.
import type { PageSample } from './types.ts'

export function readNetflixPage(expectedUrl: string): PageSample | null {
  if (window.top !== window || document.hidden || location.href !== expectedUrl ||
    !/^https:\/\/(www\.)?netflix\.com\/watch\/\d+\/?(?:[?#]|$)/.test(location.href)) return null
  const video = document.querySelector<HTMLVideoElement>('.watch-video video, .watch-video--player-view video, video')
  if (!video || video.readyState < 1 || video.ended) return null
  const metadata = navigator.mediaSession?.metadata
  const heading = document.querySelector('[data-uia="video-title"], .video-title')
  const title = heading?.querySelector('h4, h1')?.textContent?.trim() || metadata?.title?.trim()
  if (!title || title === 'Netflix') return null
  const episode = Array.from(heading?.querySelectorAll('span') ?? [])
    .map((node) => node.textContent?.trim()).filter(Boolean).join(' ')
  return {
    kind: 'watch', title: title.slice(0, 256), channel: (episode || metadata?.artist || 'Netflix').slice(0, 256),
    paused: video.paused, live: video.duration === Infinity,
    currentTime: video.currentTime, playbackRate: video.playbackRate,
    duration: Number.isFinite(video.duration) ? video.duration : null,
  }
}
