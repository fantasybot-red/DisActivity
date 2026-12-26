import { DISCORD_ORIGIN } from '../lib/constants.ts'

// Session rules use the installed extension ID, which differs between unpacked builds.
export function discordHeaderRules(extensionId: string, version: string): chrome.declarativeNetRequest.Rule[] {
  const targets: chrome.declarativeNetRequest.RuleCondition[] = [
    { urlFilter: `|${DISCORD_ORIGIN}/`, resourceTypes: ['xmlhttprequest', 'image'] },
    { requestDomains: ['discordapp.com', 'discordapp.net'], resourceTypes: ['image'] },
  ]
  return targets.map((target, index) => ({
    id: index + 1,
    condition: { ...target, initiatorDomains: [extensionId] },
    action: {
      type: 'modifyHeaders',
      requestHeaders: [
        { header: 'Origin', operation: 'remove' },
        { header: 'User-Agent', operation: 'set', value: `DisActivty/${version}` },
      ],
    },
  }))
}

export async function installDiscordHeaders(): Promise<void> {
  const addRules = discordHeaderRules(chrome.runtime.id, chrome.runtime.getManifest().version)
  await chrome.declarativeNetRequest.updateSessionRules({
    removeRuleIds: addRules.map(rule => rule.id),
    addRules,
  })
}
