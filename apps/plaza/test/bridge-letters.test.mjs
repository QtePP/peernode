import {test} from 'node:test'
import assert from 'node:assert/strict'
import {bridgeLetters} from '../public/network/exchanges.js'
test('phone original and reply do not suppress unrelated observations or hijack navigation',()=>{
  const rows=[{phone:true,letter:{seq:1}},{phone:true,letter:{seq:2,replyToSeq:1}},{},{letter:{}},
    ...[undefined,null,'',' ',123,false].map(remoteId=>({letter:{remoteId}}))]
  const copy=bridgeLetters(rows)
  assert.equal(copy.size,0)
  assert.equal(copy.get(undefined),undefined)
  assert.equal([{message:{}},{message:{bridge3889:{}}}].filter(r=>!copy.has(r.message.bridge3889?.remoteId)).length,2)
})
test('only an exact bridge id selects the first canonical original, never the parent',()=>{
  const one={letter:{remoteId:'one'}},next={letter:{remoteId:'two',replyToSeq:1}}
  const copy=bridgeLetters([one,{letter:{remoteId:'one'}},next,{phone:true,letter:{replyToSeq:2}}])
  assert.equal(copy.size,2)
  assert.equal(copy.get('one'),one)
  assert.equal(copy.get('two'),next)
  assert.equal(copy.has('ONE'),false)
  assert.equal(copy.has(undefined),false)
})
