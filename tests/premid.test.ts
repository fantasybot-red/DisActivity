import assert from 'node:assert/strict'
import { test } from 'node:test'
import catalog from '../src/data/premid.json' with { type: 'json' }
import { matchWebsite } from '../src/lib/premid.ts'

test('loads shipped PreMiD website names, exact host aliases and logos', () => {
  assert.match(catalog.revision, /^[a-f0-9]{40}$/)
  assert.ok(catalog.websites.length > 1_000)
  assert.deepEqual(Object.keys(catalog.websites[0]).sort(), ['hosts', 'logo', 'name'])
  const youtube = matchWebsite('https://www.YouTube.com/watch?v=private')
  assert.equal(youtube?.name, 'YouTube')
  assert.match(youtube?.logo ?? '', /^https:\/\/cdn\.rcd\.gg\/PreMiD\/websites\//)
  assert.equal(matchWebsite('http://studio.youtube.com./'), youtube)
  assert.equal(matchWebsite('https://youtube.com/watch?v=private'), youtube)
  assert.equal(matchWebsite('https://www.twitch.tv/'), matchWebsite('https://www.twitch.tv/anything'))
  assert.equal(matchWebsite('https://www.twitch.tv/')?.name, 'Twitch')
})

test('rejects unsupported, deceptive, private and malformed URLs', () => {
  for (const url of ['https://www.youtube.com.evil.invalid/', 'https://fake.www.youtube.com/',
    'https://www.youtube.com@other.invalid/', 'https://user@www.youtube.com/',
    'https://www.youtube.com:8080/', 'https://127.0.0.1/', 'https://localhost/',
    'chrome://settings/', 'ftp://www.youtube.com/', 'https://', 'not a URL']) {
    assert.equal(matchWebsite(url), null, url)
  }
})
