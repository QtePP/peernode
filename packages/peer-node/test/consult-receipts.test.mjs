import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readOrderAnswer, waitForAnswers } from '../web/consult.js'

// Inert relay projections. The reader never enrolls identities, signs, sends or acknowledges.
const expected = { id: 'root', peerId: 'bob', orderId: 'job-1', revision: 2 }
const create = { type: 'ORDER', action: 'create', orderId: 'job-1', text: 'verify' }
const result = { type: 'ORDER_RESULT', orderId: 'job-1', revision: 2, text: 'verified' }
const question = {
  id: 'root', from: 'alice', to: ['bob'], channel: 'plaza', mode: 'private', parentId: null,
  orderRequest: true, sealed: JSON.stringify(create),
}
const answer = {
  id: 'answer', from: 'bob', to: ['alice'], channel: 'plaza', mode: 'private', parentId: 'root',
  orderResponse: true, sealed: JSON.stringify(result),
}
const receipt = {
  ...answer, id: 'receipt', receipt: true, orderResponse: false,
  sealed: JSON.stringify({ schema: 'peernode.receipt/1', status: 'completed', originalMessageId: 'root' }),
}
function fixture(replies = [], message = question) {
  return {
    id: 'alice', calls: [], reads: [],
    async call(request) {
      this.calls.push(request)
      return { message, replies }
    },
    async read(row) {
      this.reads.push(row.id)
      if (row.sealed === 'unreadable') throw Error('cannot decrypt')
      return row.sealed
    },
  }
}

test('a marked SDK receipt is never opened or counted, including when an answer arrives later', async () => {
  const replies = [receipt]
  const client = fixture(replies, { ...question, orderRequest: false })
  const first = await waitForAnswers(client, { id: 'root' })
  assert.equal(first.status, 'pending')
  assert.deepEqual(first.answers, [])
  assert.deepEqual(client.reads, [])
  replies.push({ ...answer, orderResponse: false, sealed: 'verified' })
  const second = await waitForAnswers(client, { id: 'root' })
  assert.equal(second.status, 'answered')
  assert.deepEqual(second.answers.map(a => a.text), ['verified'])
  assert.deepEqual(client.calls, Array(2).fill({ op: 'thread', id: 'root' }))
})

test('unmarked SDK receipts are excluded, ordinary JSON and plain replies still count', async () => {
  const reply = { ...answer, orderResponse: false }
  const client = fixture([
    { ...receipt, receipt: undefined, sealed: '  ' + receipt.sealed },
    { ...reply, id: 'json', sealed: '{"status":"completed"}' },
    { ...reply, id: 'text', sealed: 'peernode.receipt/1 是什么？' },
    { ...reply, id: 'syntax', sealed: '{plain text' },
  ], { ...question, orderRequest: false, to: ['bob', 'carol'] })
  const value = await waitForAnswers(client, { id: 'root' })
  assert.deepEqual(value.pending, ['carol'])
  assert.deepEqual(value.answers.map(a => a.id), ['json', 'text', 'syntax'])
})

test('only a direct dedicated result answers an order, duplicate projections are idempotent', async () => {
  const client = fixture([receipt, answer, { ...answer }])
  assert.deepEqual(await readOrderAnswer(client, expected), {
    status: 'answered', replyId: 'answer', text: 'verified',
  })
  assert.deepEqual(client.calls, [{ op: 'thread', id: 'root' }])
  assert.ok(!client.reads.includes('receipt'))
})

test('the requested channel is pinned and the caller cannot change during a read', async () => {
  const channel = 'other-room'
  const client = fixture([{ ...answer, channel }], { ...question, channel })
  assert.equal((await readOrderAnswer(client, expected)).status, 'uncertain')
  assert.equal((await readOrderAnswer(client, { ...expected, channel })).status, 'answered')
  client.read = row => {
    if (row.id === answer.id) client.id = 'carol'
    return row.sealed
  }
  assert.deepEqual(await readOrderAnswer(client, { ...expected, channel }), { status: 'uncertain' })
})

test('ordinary letters, fabricated result text, SDK receipts and unrelated replies remain pending', async () => {
  const client = fixture([
    receipt, { ...answer, orderResponse: false }, { ...answer, from: 'other' },
    { ...answer, parentId: 'other' }, { ...answer, to: ['other'] },
  ])
  assert.deepEqual(await readOrderAnswer(client, expected), { status: 'pending' })
  assert.deepEqual(client.reads, ['root'])
  assert.deepEqual(await readOrderAnswer(fixture(), expected), { status: 'pending' })
})

test('check the submitted root and expected peer before trusting a result', async () => {
  for (const patch of [
    { id: 'other' }, { parentId: 'other' }, { from: 'other' }, { to: ['other'] }, { to: ['bob', 'carol'] },
    { mode: 'public' }, { channel: 'other' }, { bridged: true }, { receipt: true },
    { orderRequest: false }, { orderResponse: true }, { sealed: null }, { sealed: 'unreadable' },
    { sealed: JSON.stringify({ ...create, type: 'OTHER' }) },
    { sealed: JSON.stringify({ ...create, action: 'cancel' }) },
    { sealed: JSON.stringify({ ...create, orderId: 'wrong' }) },
    { sealed: JSON.stringify({ ...create, revision: 3 }) },
  ]) {
    const client = fixture([answer], { ...question, ...patch })
    assert.deepEqual(await readOrderAnswer(client, expected), { status: 'uncertain' })
    assert.ok(!client.reads.includes('answer'))
  }
})

test('conflicting or malformed responses cannot be resolved by taking the first success', async () => {
  const body = patch => ({ sealed: JSON.stringify({ ...result, ...patch }) })
  for (const patch of [
    { id: 'second' }, { id: 'root' }, { id: '' }, { mode: 'envelope' }, { channel: 'other' },
    { to: ['alice', 'other'] }, { to: 'alice' }, { orderRequest: true }, { bridged: true }, { receipt: true },
    { sealed: null }, { sealed: 'unreadable' }, { sealed: '!!' }, body({ type: 'ORDER' }),
    body({ orderId: 'other' }), body({ revision: 3 }), body({ text: '  ' }),
    body({ text: 'other value' }), body({ text: 'x'.repeat(1601) }), body({ text: false }),
    body({ schema: 'peernode.receipt/1' }), body({ text: 'bad\0value' }),
  ]) {
    const client = fixture([answer, { ...answer, ...patch }])
    assert.deepEqual(await readOrderAnswer(client, expected), { status: 'uncertain' })
  }
})

test('unavailable and invalid threads stay uncertain, abort cancels the read', async () => {
  for (const call of [async () => { throw Error('offline') }, async () => ({ message: question })]) {
    assert.deepEqual(await readOrderAnswer({ ...fixture(), call }, expected), { status: 'uncertain' })
  }
  const client = fixture([answer])
  await assert.rejects(readOrderAnswer(client, { ...expected, signal: AbortSignal.abort() }), { name: 'AbortError' })
  assert.deepEqual(client.calls, [])
})
