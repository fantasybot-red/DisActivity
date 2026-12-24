/*
 * SPDX-License-Identifier: MPL-2.0
 *
 * Page reader adapted from the YouTube presence of PreMiD Activities
 * (websites/Y/YouTube/presence.ts and video_sources/{default,shorts,
 * mobile_default,mobile_shorts}.ts), commit ad41ac651c1aa5ad7e1c985d801f4d6b0bdb1c36:
 * https://github.com/PreMiD/Activities/tree/ad41ac651c1aa5ad7e1c985d801f4d6b0bdb1c36/websites/Y/YouTube
 * Copyright PreMiD contributors. Modified: reduced to /watch and /shorts player
 * state, no page writes, no network, no video IDs or URLs in the result.
 * Source form of this file is this file. See public/PreMiD-LICENSE.txt and
 * public/PreMiD-NOTICE.txt. This Source Code Form is subject to the terms of the
 * Mozilla Public License, v. 2.0 (https://mozilla.org/MPL/2.0/).
 */
import type { PageSample } from './types.ts'

/**
 * Injected with chrome.scripting.executeScript({ func }) (isolated world), so it
 * is serialized with toString(): it must only use DOM globals and its own scope.
 * Read-only. Returns null unless a normal, public, non-ad YouTube player is active.
 */
export function readYouTubePage(expectedUrl?: string): PageSample | null {
  try {
    const loc = location
    if (expectedUrl !== undefined && loc.href !== expectedUrl) return null
    const host = loc.hostname.toLowerCase()
    if (loc.protocol !== 'https:' || loc.port) return null
    if (host !== 'youtube.com' && host !== 'www.youtube.com' && host !== 'm.youtube.com') return null
    if (window.top !== window || document.hidden) return null

    const watch = /^\/watch\/?$/.test(loc.pathname)
    const shorts = /^\/shorts\/[^/]+\/?$/.test(loc.pathname)
    if (!watch && !shorts) return null

    const first = (root: ParentNode, selectors: string[]): Element | null => {
      for (const selector of selectors) {
        const found = root.querySelector(selector)
        if (found) return found
      }
      return null
    }
    const text = (element: Element | null): string =>
      ((element && element.textContent) || '').replace(/\s+/g, ' ').trim().slice(0, 256)

    let video: HTMLVideoElement | null
    let title = ''
    let channel = ''
    let channelLink: Element | null = null
    if (watch) {
      video = first(document, ['#movie_player video.html5-main-video', '.html5-video-player video.html5-main-video', 'video.video-stream']) as HTMLVideoElement | null
      video = Array.from(document.querySelectorAll<HTMLVideoElement>('.video-stream')).find((item) => !item.paused && item.duration) ?? video
      title = text(first(document, [
        'ytd-watch-metadata h1',
        '#above-the-fold #title h1',
        '#title h1 yt-formatted-string',
        'h1.ytd-watch-metadata',
        'h1 yt-formatted-string.ytd-video-primary-info-renderer',
        'h2[class*=video-information-title]',
      ]))
      channelLink = first(document, [
        'ytd-watch-metadata #owner ytd-channel-name a',
        '#owner #channel-name a',
        '#upload-info #channel-name',
        'ytd-watch-metadata ytd-channel-name a',
        'a.ytd-video-description-infocards-section-renderer #title',
        '[class*=owner-channel-name]',
      ])
      channel = text(channelLink)
    } else {
      const reel = first(document, ['ytd-reel-video-renderer[is-active]', '.ytShortsCarouselCarouselItem[aria-hidden=false] shorts-video'])
      if (!reel) return null
      video = reel.querySelector('video')
      title = text(first(reel, ['h2.ytShortsVideoTitleViewModelShortsVideoTitle', 'yt-shorts-video-title-view-model h2', '.title']))
      channelLink = first(reel, ['.ytReelChannelBarViewModelChannelName a', 'yt-reel-channel-bar-view-model a', 'ytd-channel-name #text'])
      channel = text(channelLink)
    }
    const metadata = typeof navigator !== 'undefined' ? navigator.mediaSession?.metadata : null
    title ||= metadata?.title?.trim().slice(0, 256) ?? ''
    channel ||= metadata?.artist?.trim().slice(0, 256) ?? ''
    if (!video || !title) return null
    channel ||= 'YouTube'

    // Ads and not-yet-valid players.
    const player = video.closest('.html5-video-player')
    if (player && (player.classList.contains('ad-showing') || player.classList.contains('ad-interrupting'))) return null
    const overlay = document.querySelector('.ytp-ad-player-overlay') ?? document.querySelector('.ytp-ad-player-overlay-layout')
    if (overlay && overlay.getClientRects().length > 0) return null
    if (video.readyState < 1) return null
    const duration = video.duration
    const currentTime = video.currentTime
    if (typeof duration !== 'number' || Number.isNaN(duration) || duration <= 0) return null
    if (typeof currentTime !== 'number' || !Number.isFinite(currentTime) || currentTime < 0) return null

    // Private/unlisted, when the page says so (PreMiD checks the Unlisted badge).
    const unlistedPath = 'M9 18c.226 0 .448-.012.667-.037A8.001 8.001 0 018.07 16H7a4 4 0 110-8h2a4 4 0 014 4 2 2 0 001.668 1.973A5.999 5.999 0 009 6H7a6 6 0 100 12h2Zm8 0a6 6 0 100-12h-2c-.225 0-.448.012-.667.036A8 8 0 0115.93 8H17a4 4 0 110 8h-2a4 4 0 01-4-4 2 2 0 00-1.668-1.973A6 6 0 0015 18h2Z'
    const hidden = /^(unlisted|private)$/i
    for (const badge of Array.from(document.querySelectorAll('ytd-watch-metadata [aria-label], ytd-watch-metadata badge-shape, ytd-watch-metadata ytd-badge-supported-renderer'))) {
      if (hidden.test((badge.getAttribute('aria-label') || '').trim()) || hidden.test(text(badge))) return null
    }
    for (const path of Array.from(document.querySelectorAll('ytd-watch-metadata badge-shape path, ytd-watch-metadata ytd-badge-supported-renderer path'))) {
      if (path.getAttribute('d') === unlistedPath) return null
    }

    const channelPath = channelLink?.getAttribute('href')?.split(/[?#]/)[0]
    const live = !Number.isFinite(duration)
      || !!document.querySelector('.ytp-live, .ytwPlayerTimeDisplayContentLiveDot')
    const rate = Number.isFinite(video.playbackRate) && video.playbackRate > 0 ? video.playbackRate : 1
    return {
      kind: watch ? 'watch' : 'shorts',
      title,
      channel,
      ...(channelPath && /^\/(?:@|channel\/|c\/|user\/)[a-zA-Z0-9._-]{1,100}$/.test(channelPath) ? { channelPath } : {}),
      paused: !!video.paused || !!video.ended,
      live,
      duration: Number.isFinite(duration) ? duration : null,
      currentTime,
      playbackRate: rate,
    }
  } catch {
    return null
  }
}
