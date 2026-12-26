import { defineManifest } from '@crxjs/vite-plugin'
import pkg from './package.json' with { type: 'json' }

export default defineManifest({
  manifest_version: 3,
  name: "DisActivity",
  description: pkg.description,
  version: pkg.version,
  // chrome.alarms 30s minimum period (Chrome 120) and WebSocket traffic
  // keeping the service worker alive (Chrome 116) are both relied upon.
  minimum_chrome_version: '120',
  icons: {
    16: 'public/icons/disactivity-16.png',
    32: 'public/icons/disactivity-32.png',
    48: 'public/icons/disactivity-48.png',
    128: 'public/icons/disactivity-128.png',
  },
  action: {
    default_icon: {
      16: 'public/icons/disactivity-16.png',
      32: 'public/icons/disactivity-32.png',
    },
    default_popup: 'src/popup/index.html',
    default_title: 'DisActivity: open popup',
  },
  // `tabs` lets the worker match the active tab URL to the bundled catalog.
  permissions: ['storage', 'alarms', 'tabs', 'scripting', 'declarativeNetRequestWithHostAccess'],
  host_permissions: ['https://*/*'],
  background: {
    service_worker: 'src/background/index.ts',
    type: 'module',
  },
  // The OAuth redirect is a navigation initiated by a web page (discord.com)
  // to chrome-extension://<id>/callback.html. Chrome blocks web-origin ->
  // extension navigations unless the target is web accessible, so callback.html
  // is exposed narrowly to discord.com only. use_dynamic_url stays false so the
  // extension ID (and therefore the registered redirect URI) is stable.
  web_accessible_resources: [
    {
      resources: ['callback.html'],
      matches: ['https://discord.com/*'],
      use_dynamic_url: false,
    },
  ],
})
