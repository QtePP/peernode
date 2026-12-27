import test from 'node:test'
import assert from 'node:assert/strict'
import os from 'node:os'
import { mkdtemp, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { createIdentity } from '../../peer-node/web/identity.js'
import {
  HUMAN_BINDING_SCHEMA,
  bindHumanIdentity,
  buildHumanContextPrompt,
  ensureBotIdentity,
  exportHumanPassportJwe,
  loadHumanBinding,
} from '../src/human-identity.mjs'

test('bindHumanIdentity creates, exports .jwe, and restores exact same human peerId', async () => {
  const tmpDir = await mkdtemp(join(os.tmpdir(), 'peer-bot-sdk-human-'))
  try {
    const bindingFile = join(tmpDir, 'human.json')
    const rawKeyFile = join(tmpDir, 'human-nika.json')
    const jweFile = join(tmpDir, 'human-nika.jwe')
    const passphrase = 'correct-horse-battery-staple-2026'

    // Step 1a: Create & bind initial human identity
    const initial = await bindHumanIdentity({
      name: '尼卡',
      nationality: '人国',
      createIfMissing: true,
      bindingFile,
      saveIdentityTo: rawKeyFile,
    })

    assert.equal(initial.schema, HUMAN_BINDING_SCHEMA)
    assert.equal(initial.kind, 'human')
    assert.equal(initial.runtime, 'earth')
    assert.equal(initial.name, '尼卡')
    assert.match(initial.peerId, /^n_[A-Za-z0-9_-]{43}$/)

    // File permissions should be 0600 on POSIX
    if (process.platform !== 'win32') {
      const info = await stat(bindingFile)
      assert.equal(info.mode & 0o077, 0)
    }

    // Step 1b: Export .jwe passport and restore on another binding path
    const token = await exportHumanPassportJwe(rawKeyFile, passphrase, jweFile)
    assert.ok(token.split('.').length === 5, 'expected compact JWE token')

    const restoredBindingFile = join(tmpDir, 'restored-human.json')
    const restored = await bindHumanIdentity({
      name: '尼卡',
      nationality: '人国',
      jweFile,
      passphrase,
      bindingFile: restoredBindingFile,
    })

    assert.equal(restored.peerId, initial.peerId, 'restored .jwe must preserve exact human peerId')

    const reloaded = await loadHumanBinding(restoredBindingFile)
    assert.equal(reloaded.peerId, initial.peerId)
    assert.equal(reloaded.name, '尼卡')

    const prompt = buildHumanContextPrompt(reloaded)
    assert.ok(prompt.includes(initial.peerId))
    assert.ok(prompt.includes('尼卡'))
    assert.ok(prompt.includes('人国'))
  } finally {
    await rm(tmpDir, { recursive: true, force: true })
  }
})

test('bindHumanIdentity accepts existing in-memory identity and ensureBotIdentity persists stably', async () => {
  const tmpDir = await mkdtemp(join(os.tmpdir(), 'peer-bot-sdk-botid-'))
  try {
    const existing = await createIdentity()
    const binding = await bindHumanIdentity({
      name: '测试用户',
      identity: existing,
      bindingFile: join(tmpDir, 'human.json'),
    })
    assert.equal(binding.peerId, existing.id)

    const botKeyPath = join(tmpDir, 'bots', 'feiyu.json')
    const first = await ensureBotIdentity(botKeyPath)
    const second = await ensureBotIdentity(botKeyPath)
    assert.equal(first.id, second.id, 'subsequent loads must reuse the same persistent bot peerId')
  } finally {
    await rm(tmpDir, { recursive: true, force: true })
  }
})
