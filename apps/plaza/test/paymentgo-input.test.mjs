import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { bindInputDirectory, inputDirectory, publishPaymentGo } from '../paymentgo-input.mjs'

function input(t) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'plaza-input-')))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return { dir, file: join(dir, 'paymentgo.json') }
}
const row = {id: 'PG-251', title: '首发卡片', next: '核对原型', stage: 'design', health: 'attention'}
const task = {
  schema: 'peernode.paymentgo/1', synthetic: true, runtime: 'paymentgo', revision: 1,
  updatedAt: 100, items: [{...row, owner: 'fixture', business: 'mock', criteria: ['read'], notes: 'not for runtime'}],
}

test('local binding survives a Plaza restart and cannot silently change runtime targets', t => {
  const {dir} = input(t)
  mkdirSync(join(dir, 'workspaces'), {mode:0o700})
  const target = join(dir, 'integrations/peernode/input')
  bindInputDirectory(dir, target)
  bindInputDirectory(dir, target)
  assert.equal(inputDirectory(dir), target)
  assert.throws(() => bindInputDirectory(dir, join(dir, 'other/integrations/peernode/input')), /already bound/)
  assert.equal(inputDirectory(dir), target)
})

test('publishes only a narrow runtime input and never rolls it back to a prior revision', t => {
  const {dir, file} = input(t)
  assert.equal(publishPaymentGo(dir, task), true)
  const get = () => JSON.parse(readFileSync(file, 'utf8'))
  assert.deepEqual(get(), {...task, schema:'peernode.paymentgo-input/1', items:[row]})
  if (process.platform !== 'win32') assert.equal(statSync(file).mode & 0o777, 0o600)
  assert.equal(publishPaymentGo(dir, task), true)
  assert.throws(() => publishPaymentGo(dir, {...task, items:[]}), /different or newer/)
  assert.equal(publishPaymentGo(dir, {...task, revision:2}), true)
  assert.throws(() => publishPaymentGo(dir, task), /different or newer/)
  assert.throws(() => publishPaymentGo(dir, {...task, synthetic:false}), /Unexpected/)
  assert.equal(get().revision, 2)
})

test('publishing refuses unconfigured, non-private and linked destinations', {skip:process.platform === 'win32'}, t => {
  const {dir, file} = input(t)
  assert.throws(() => publishPaymentGo('', task), /not configured/)
  chmodSync(dir, 0o755)
  assert.throws(() => publishPaymentGo(dir, task), /private input/)
  chmodSync(dir, 0o700)
  symlinkSync(join(dir, 'other'), file)
  assert.throws(() => publishPaymentGo(dir, task), /Unexpected runtime file/)
})
