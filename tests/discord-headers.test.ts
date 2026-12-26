import assert from 'node:assert/strict'
import { test } from 'node:test'
import manifest from '../manifest.config.ts'
import { discordHeaderRules, installDiscordHeaders } from '../src/background/discord-headers.ts'
import { GATEWAY_URL } from '../src/lib/constants.ts'

test('Discord HTTP rules use the installed version and do not affect the SDK socket or normal tabs', () => {
  const id = 'a'.repeat(32)
  const rules = discordHeaderRules(id, manifest.version)
  assert.ok(manifest.permissions?.includes('declarativeNetRequestWithHostAccess'))
  for (const { condition, action } of rules) {
    assert.deepEqual(condition.initiatorDomains, [id])
    assert.ok(!condition.resourceTypes?.includes('websocket'))
    assert.ok(!condition.resourceTypes?.includes('main_frame'))
    assert.ok(!condition.urlFilter?.includes(new URL(GATEWAY_URL).hostname))
    assert.deepEqual(action.requestHeaders, [
      { header: 'Origin', operation: 'remove' },
      { header: 'User-Agent', operation: 'set', value: `DisActivty/${manifest.version}` },
    ])
  }
  assert.ok(rules.some(({ condition }) => condition.urlFilter === '|https://discord.com/' && condition.resourceTypes?.includes('xmlhttprequest')))
})

test('worker replaces its session rules using the real extension ID and version', async (t) => {
  let update: chrome.declarativeNetRequest.UpdateRuleOptions | undefined
  const id = 'b'.repeat(32)
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'chrome')
  Object.defineProperty(globalThis, 'chrome', { configurable: true, value: {
    runtime: { id, getManifest: () => ({ version: manifest.version }) },
    declarativeNetRequest: { async updateSessionRules(options: chrome.declarativeNetRequest.UpdateRuleOptions) { update = options } },
  } })
  t.after(() => previous ? Object.defineProperty(globalThis, 'chrome', previous) : Reflect.deleteProperty(globalThis, 'chrome'))
  await installDiscordHeaders()
  const rules = discordHeaderRules(id, manifest.version)
  assert.deepEqual(update, { addRules: rules, removeRuleIds: rules.map(rule => rule.id) })
})
