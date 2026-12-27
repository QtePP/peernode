import crypto from 'node:crypto'
import os from 'node:os'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { createIdentity, publicIdentity, verifyIdentity } from '../../peer-node/web/identity.js'
import { lockIdentity, unlockIdentity } from '../../peer-node/web/passport.js'
import { loadIdentity } from '../../peer-node/lib/key-file.mjs'

export const HUMAN_BINDING_SCHEMA = 'peernode.human-binding/1'
export const DEFAULT_HUMAN_RUNTIME = 'earth'
export const DEFAULT_HUMAN_ORIGIN = 'earth'
export const DEFAULT_HUMAN_NATIONALITY = '人国'

const PEER_ID_RE = /^n_[A-Za-z0-9_-]{43}$/

export function getDefaultPeerNodeHome() {
  return process.env.PEERNODE_HOME
    ? resolve(process.env.PEERNODE_HOME)
    : join(os.homedir(), '.peernode')
}

export function getDefaultHumanBindingPath() {
  if (process.env.PEERNODE_HUMAN_BINDING) {
    return resolve(process.env.PEERNODE_HUMAN_BINDING)
  }
  return join(getDefaultPeerNodeHome(), 'human.json')
}

async function writeAtomicJson(filePath, data, mode = 0o600) {
  const abs = resolve(filePath)
  await mkdir(dirname(abs), { recursive: true, mode: 0o700 })
  const tmp = `${abs}.tmp.${process.pid}.${crypto.randomUUID().slice(0, 8)}`
  await writeFile(tmp, JSON.stringify(data, null, 2) + '\n', { mode })
  await rename(tmp, abs)
  return abs
}

/**
 * Loads the globally bound human node profile from ~/.peernode/human.json (or custom path).
 * Returns null if not yet bound.
 */
export async function loadHumanBinding(bindingFile = getDefaultHumanBindingPath()) {
  const abs = resolve(bindingFile)
  if (!existsSync(abs)) return null
  const raw = await readFile(abs, 'utf8')
  const parsed = JSON.parse(raw)
  if (!parsed || typeof parsed !== 'object') {
    throw new Error(`Invalid human binding file: ${abs}`)
  }
  const peerId = String(parsed.peerId || parsed.id || '').trim()
  if (!PEER_ID_RE.test(peerId)) {
    throw new Error(`Invalid human peerId in ${abs}: expected n_<43 base64url chars>`)
  }
  return {
    schema: HUMAN_BINDING_SCHEMA,
    peerId,
    name: String(parsed.name || 'Human').trim(),
    kind: 'human',
    runtime: DEFAULT_HUMAN_RUNTIME,
    origin: String(parsed.origin || DEFAULT_HUMAN_ORIGIN).trim(),
    nationality: parsed.nationality ? String(parsed.nationality).trim() : DEFAULT_HUMAN_NATIONALITY,
    relayUrl: parsed.relayUrl ? String(parsed.relayUrl).trim() : 'http://127.0.0.1:3889',
    identityFile: parsed.identityFile ? resolve(parsed.identityFile) : null,
    boundAt: parsed.boundAt || new Date().toISOString(),
  }
}

/**
 * Step 1 of the unified 2-step binding:
 * Bind the local machine's human node identity once (~/.peernode/human.json),
 * reusing an existing identity JSON, restoring from a 3889 .jwe passport, or generating a new identity.
 */
export async function bindHumanIdentity(options = {}) {
  const name = String(options.name || '').trim()
  if (!name) throw new Error('bindHumanIdentity requires options.name')

  const bindingFile = resolve(options.bindingFile || getDefaultHumanBindingPath())
  let identity = null
  let identityFile = options.identityFile ? resolve(options.identityFile) : null

  if (options.jweFile || options.jweToken) {
    const passphrase = String(options.passphrase || '')
    if (!passphrase) throw new Error('Restoring from .jwe requires options.passphrase')
    const token = options.jweToken || (await readFile(resolve(options.jweFile), 'utf8')).trim()
    identity = await unlockIdentity(token, passphrase)
    const targetIdentityFile = resolve(
      options.saveIdentityTo || join(dirname(bindingFile), 'human-identity.key.json')
    )
    identityFile = await writeAtomicJson(targetIdentityFile, identity, 0o600)
  } else if (options.identity) {
    await verifyIdentity(publicIdentity(options.identity))
    identity = options.identity
    if (options.saveIdentityTo) {
      identityFile = await writeAtomicJson(options.saveIdentityTo, identity, 0o600)
    }
  } else if (identityFile) {
    identity = await loadIdentity(identityFile)
  } else if (options.peerId) {
    const peerId = String(options.peerId).trim()
    if (!PEER_ID_RE.test(peerId)) {
      throw new Error(`Invalid human peerId "${peerId}"`)
    }
    identity = { id: peerId }
  } else if (options.createIfMissing) {
    identity = await createIdentity()
    const targetIdentityFile = resolve(
      options.saveIdentityTo || join(dirname(bindingFile), 'human-identity.key.json')
    )
    identityFile = await writeAtomicJson(targetIdentityFile, identity, 0o600)
  } else {
    throw new Error(
      'bindHumanIdentity requires one of: identityFile, jweFile/jweToken, identity, peerId, or createIfMissing: true'
    )
  }

  const binding = {
    schema: HUMAN_BINDING_SCHEMA,
    peerId: identity.id,
    name,
    kind: 'human',
    runtime: DEFAULT_HUMAN_RUNTIME,
    origin: String(options.origin || DEFAULT_HUMAN_ORIGIN).trim(),
    nationality: String(options.nationality || DEFAULT_HUMAN_NATIONALITY).trim(),
    relayUrl: String(options.relayUrl || 'http://127.0.0.1:3889').trim(),
    identityFile,
    boundAt: new Date().toISOString(),
  }

  await writeAtomicJson(bindingFile, binding, 0o600)
  return binding
}

/**
 * Exports an existing human identity JSON file into an encrypted .jwe passport
 * that can be restored in the 3889 web UI ("已有节点，从加密文件恢复").
 */
export async function exportHumanPassportJwe(identityFile, passphrase, outFile = null) {
  const identity = await loadIdentity(resolve(identityFile))
  const token = await lockIdentity(identity, passphrase)
  if (outFile) {
    const abs = resolve(outFile)
    await mkdir(dirname(abs), { recursive: true, mode: 0o700 })
    await writeFile(abs, token + '\n', { mode: 0o600 })
  }
  return token
}

/**
 * Builds the canonical system prompt snippet injected into every underlying Agent
 * so Codex, DSH, Freehand, and others share the exact same human identity anchor.
 */
export function buildHumanContextPrompt(human) {
  if (!human || !human.peerId) return ''
  const domain = human.nationality || human.origin || DEFAULT_HUMAN_NATIONALITY
  return `你当前服务的人类公民是 ${human.peerId}（${human.name} · ${domain}）。所有跨节点协作与回执均归属该人类节点。`
}

/**
 * Ensures a persistent Bot keypair exists on disk (mode 0600, atomic write).
 */
export async function ensureBotIdentity(identityFile) {
  const abs = resolve(identityFile)
  if (existsSync(abs)) {
    return loadIdentity(abs)
  }
  const identity = await createIdentity()
  await writeAtomicJson(abs, identity, 0o600)
  return identity
}
