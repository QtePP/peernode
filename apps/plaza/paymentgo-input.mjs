// The Plaza owns the board. A sandboxed runtime gets only a read-only, non-UI projection.
import { closeSync, fchmodSync, fsyncSync, lstatSync, openSync, readFileSync, realpathSync,
  renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { isAbsolute, join, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'

const schema = 'peernode.paymentgo-input/1'
const owned = stat => !process.geteuid || (stat.uid === process.geteuid() && !(stat.mode & 0o077))

// An explicit local import binds one runtime directory. Paths never come from
// request bodies, the public state or the contents of a task.
export function inputDirectory(dataDir, configured) {
  if (configured) return configured
  const dir = join(dataDir, 'workspaces')
  const file = join(dir, 'paymentgo-binding.json')
  const meta = lstatSync(file)
  if (!lstatSync(dir).isDirectory() || !meta.isFile() || meta.nlink !== 1 || !owned(meta) || meta.size > 4096)
    throw Error('Invalid PaymentGo binding')
  const { input } = JSON.parse(readFileSync(file, 'utf8'))
  if (typeof input !== 'string' || !isAbsolute(input) || !input.endsWith(join('integrations', 'peernode', 'input')))
    throw Error('Invalid PaymentGo binding')
  return input
}

export function bindInputDirectory(dataDir, input) {
  const file = join(dataDir, 'workspaces', 'paymentgo-binding.json')
  try {
    writeFileSync(file, JSON.stringify({input}) + '\n', {flag: 'wx', mode: 0o600})
  } catch (error) {
    if (error.code !== 'EEXIST') throw error
  }
  if (inputDirectory(dataDir) !== input) throw Error('A different PaymentGo runtime is already bound')
}

export function publishPaymentGo(inputDir, doc) {
  if (!inputDir || !isAbsolute(inputDir)) throw Error('PaymentGo input directory is not configured')
  const dir = realpathSync(inputDir)
  const st = lstatSync(inputDir)
  if (dir !== resolve(inputDir) || !st.isDirectory() || !owned(st)) throw Error('Use a private input directory')
  if (doc.schema !== 'peernode.paymentgo/1' || doc.runtime !== 'paymentgo' || doc.synthetic !== true ||
      !Number.isSafeInteger(doc.revision) || doc.revision < 1) throw Error('Unexpected task source')
  const projection = {
    schema, runtime: 'paymentgo', synthetic: true, revision: doc.revision, updatedAt: doc.updatedAt,
    items: doc.items.map(({id, title, next, stage, health}) => ({ id, title, next, stage, health })),
  }
  const data = JSON.stringify(projection) + '\n'
  if (Buffer.byteLength(data) > 65536) throw Error('Input exceeds the runtime limit')
  const file = join(dir, 'paymentgo.json')
  try {
    const meta = lstatSync(file)
    if (!meta.isFile() || !owned(meta) || meta.nlink !== 1 || meta.size > 65536) throw Error('Unexpected runtime file')
    const old = readFileSync(file, 'utf8')
    if (old === data) return true
    const previous = JSON.parse(old)
    if (previous?.schema !== schema || previous.runtime !== 'paymentgo' || !Number.isSafeInteger(previous.revision) ||
        previous.revision >= doc.revision) throw Error('Refusing to overwrite a different or newer projection')
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
  const temp = join(dir, '.paymentgo-' + randomUUID())
  const fd = openSync(temp, 'wx', 0o600)
  try {
    try {
      writeFileSync(fd, data)
      if (process.platform !== 'win32') fchmodSync(fd, 0o600)
      fsyncSync(fd)
    } finally { closeSync(fd) }
    renameSync(temp, file)
  } catch (error) {
    try { unlinkSync(temp) } catch {}
    throw error
  }
  return true
}
