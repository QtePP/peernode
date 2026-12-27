import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createCore } from './core.mjs'
import { sanitizeSummary, isGrokBotPair } from './grok-mirror.mjs'

// Fixture manifest: no real identities, keys or machine paths.
const manifestFile = new URL('./fixtures/grok-mirror-manifest.json', import.meta.url).pathname

test('sanitizeSummary redacts secret patterns and caps length', () => {
  const s = sanitizeSummary('hello Bearer abcdef123456 and sk-ABCDEFGH1234 ghp_abcdefghijklmnopqrstuvwxyz12 token=supersecret password: hunter2')
  for (const leak of ['abcdef123456', 'sk-ABCDEFGH1234', 'ghp_abcdefghijklmnopqrstuvwxyz12', 'supersecret', 'hunter2']) assert.ok(!s.includes(leak), leak)
  assert.ok(s.includes('[REDACTED]'))
  assert.equal(sanitizeSummary('x'.repeat(1000)).length, 280)
})

test('isGrokBotPair only matches two distinct Grok Bot nodes', async () => {
  const m = JSON.parse(await readFile(manifestFile, 'utf8'))
  const grok = m.nodes.find(n => n.slug === 'bot-dbd17b4d')
  const other = m.nodes.find(n => n.slug === 'bot-nika-core')
  const human = m.nodes.find(n => n.slug === 'human-nika')
  const isHuman = n => n.kind === 'human' || n.runtime === '真实世界 · 地球'
  assert.equal(isGrokBotPair(grok, other, isHuman), true)
  assert.equal(isGrokBotPair(human, grok, isHuman), false)
  assert.equal(isGrokBotPair(grok, grok, isHuman), false)
})

test('bot<->bot report_turn writes one sanitized mirror, dedupes the reverse report, never calls relay', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'grok-mirror-'))
  let relayCalls = 0
  const core = createCore({ stateDir: dir, manifestFile, relayUrl: 'http://127.0.0.1:9', plazaUrl: 'http://127.0.0.1:9',
    fetchImpl: async () => { relayCalls++; throw new Error('no network') } })
  const turnId = 'unit-grok-mirror-' + Date.now()
  const first = await core.reportTurn({ fromNode: 'bot-dbd17b4d', toNode: 'bot-nika-core', direction: 'bot_to_human',
    summary: '[unit] 筑桥→司枢 Bearer abcdef123456 token=zzz', turnId, observerSlug: 'bot-dbd17b4d' })
  assert.equal(first.ok, true)
  assert.equal(first.mirrorOnly, true)
  assert.equal(first.deduplicated, false)
  assert.equal(first.from.slug, 'bot-dbd17b4d')
  assert.equal(first.to.slug, 'bot-nika-core')
  assert.ok(!first.summary.includes('abcdef123456') && !first.summary.includes('zzz'))
  const second = await core.reportTurn({ fromNode: 'bot-nika-core', toNode: 'bot-dbd17b4d',
    summary: 'receiver side report', turnId, observerSlug: 'bot-nika-core' })
  assert.equal(second.deduplicated, true)
  assert.equal(second.mirrorId, first.mirrorId)
  assert.equal(second.from.slug, 'bot-dbd17b4d')
  const lines = (await readFile(join(dir, 'grok-bot-mirrors.jsonl'), 'utf8')).trim().split('\n')
  assert.equal(lines.length, 1)
  assert.equal(relayCalls, 0)
  await assert.rejects(core.reportTurn({ fromNode: 'bot-dbd17b4d', toNode: 'bot-nika-core', summary: 'x' }), /turnId/)
})

test('human<->bot report_turn keeps the existing delivery path (not mirror)', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'grok-mirror-h-'))
  const core = createCore({ stateDir: dir, manifestFile, relayUrl: 'http://127.0.0.1:9', plazaUrl: 'http://127.0.0.1:9' })
  const r = await core.reportTurn({ humanSlug: 'human-nika', botSlug: 'bot-dbd17b4d', userMessage: 'unit', turnId: 'unit-human-' + Date.now() }).catch(e => ({ thrown: e.message }))
  assert.notEqual(r.mirrorOnly, true)
  await assert.rejects(readFile(join(dir, 'grok-bot-mirrors.jsonl'), 'utf8'))
})
