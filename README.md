# DisActivity

DisActivity is a Chrome extension that shows what you’re doing in your active tab as Discord Rich Presence. Connect your own Discord application once, then click the toolbar icon to preview the activity sent to Discord.

**Sharing starts automatically when you connect.** Depending on the site, your activity can include a video title, channel, artist, playback progress, links, search terms, page titles, or account names. Choose **Disconnect** to stop sharing.

## Install

Use Chrome 120 or newer. You don’t need to build DisActivity locally.

1. Download `crx-disactivity-*.zip` from [GitHub Releases](https://github.com/fantasybot-red/DisActivity/releases) and extract it to a permanent folder.
2. Open `chrome://extensions` and turn on **Developer mode**.
3. Click **Load unpacked** and select the extracted folder containing `manifest.json`.
4. Pin **DisActivity** to the toolbar. Setup opens on first install. Click the toolbar icon to reopen it.

For updates, replace the files in the same folder and click **Reload** on the extension card. Moving the folder can change the extension ID and your OAuth redirect URL.

## Connect Discord

1. Create or select an application in the [Discord Developer Portal](https://discord.com/developers/applications). Make sure it has **Social SDK** access.
2. In DisActivity, copy the **Redirect URL**. In the portal, go to **OAuth2 → Redirects → Add Redirect**, paste the exact URL, and save changes.
3. Enter the **Application ID** and **Client Secret** in DisActivity. Both are required. Click **Save and authorize** and complete Discord’s consent flow.
4. Open a supported website and click the DisActivity icon. The preview shows the site, activity details, artwork, progress, and links when available.

Use a dedicated application you control. DisActivity stores the client secret and OAuth tokens locally without encryption. Anyone with access to your browser profile may be able to read them. Never enter a bot token or Discord account token.

## When you switch apps

**Show status when Chrome loses focus** is the only setting. It’s on by default.

- **On:** Discord keeps showing your last activity while you use another app. DisActivity pauses page reads until you return to Chrome.
- **Off:** DisActivity clears your status when Chrome loses focus and restores it when you return.

When you switch between supported pages, DisActivity replaces the old status without clearing it first. Rapid changes are grouped so the latest activity wins. Closing the tracked tab or switching to an unsupported, internal, or incognito page clears the previous activity. The last activity is kept in memory, not restored from a browsing history after a worker restart.

## Website support and privacy

DisActivity builds [PreMiD Activities](https://github.com/PreMiD/Activities) from a pinned Git submodule and loads the matching local bundle only when you visit a supported site. It uses **your** Discord application ID for every site. Chrome grants access to HTTPS sites through `https://*/*`; the worker checks the active site against the catalog before reading its top frame. No executable code is downloaded at runtime.

- **YouTube** uses the bundled PreMiD activity when its DOM reader recognizes the public player, with a local fallback. On eligible videos, DisActivity adds a thumbnail, a watch link, and a channel link when available, without playlist or tracking parameters.
- **Netflix** uses the bundled PreMiD activity for browsing and a local playback reader for the title, episode, timer, and **Watch on Netflix** link. It does not call Netflix’s private metadata API.
- **Other supported sites** can use a bundled website activity, player metadata, or both. If the activity supplies buttons, DisActivity passes through up to two HTTPS links to that service, with query strings and fragments removed. When no details are available, Discord shows the site name and, when accepted, its logo. Do not rely on the extension to identify all private content.
- **The popup is a preview.** Discord controls how artwork, buttons, and timestamps appear to other users. If your profile shows nothing, check Discord’s activity privacy settings and Chrome’s site access for DisActivity.

## Releases

Pushing a `v*` tag, such as `v1.0.1`, runs the [release workflow](.github/workflows/release.yml). GitHub Actions checks out the pinned PreMiD submodule, builds and tests the extension, and attaches the ZIP to the GitHub Release. Set the package version in `package.json` and `package-lock.json` before tagging so the ZIP filename matches the release.

## Development

For an optional local development build, use Node.js 24 LTS:

```sh
git submodule update --init --recursive
npm ci
npm run build
npm test
```

The build regenerates the website catalog and local bundles from `vendor/PreMiD-Activities`, then writes an unpacked extension to `dist/` and a distributable `release/crx-disactivity-<version>.zip`. Run `npm run bundle:premid` to regenerate just the catalog and bundles.

To update the source, check out a reviewed upstream commit in `vendor/PreMiD-Activities`, stage the new pin with `git add vendor/PreMiD-Activities`, then rebuild and test. The build requires a clean submodule checkout matching that pin.

The compiler groups compatible `presence.ts` scripts into 32 local bundles. Chrome loads the matching bundle on demand and reuses the selected reader for that document. The runtime supports asynchronous `UpdateData`, `setActivity`, `clearActivity`, default settings, English strings, and bundled PreMiD helpers. It does not reproduce the full PreMiD runtime. See [excluded activities](scripts/unsupported-activities.json) for scripts requiring other capabilities. Review source changes before distributing a new snapshot; the compiler’s filter is not a security sandbox.

## Credits and licensing

DisActivity uses the [MIT license](LICENSE). The Discord connection is based on [Discord-OAuth2-RPC](https://github.com/aiko-chan-ai/Discord-OAuth2-RPC). PreMiD-derived code and metadata are covered by [MPL 2.0](public/PreMiD-LICENSE.txt). See the [catalog attribution](public/PreMiD-CATALOG.txt) and [source notices](public/PreMiD-NOTICE.txt).
