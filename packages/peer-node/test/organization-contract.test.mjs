import { test } from 'node:test'
import assert from 'node:assert/strict'
import { orderedStatus, fingerprint } from 'peer-node/organization'

const scope=fingerprint('independent synthetic verifier')
const ref=fingerprint('order 1')
const precedence=['A','B','C']
const policy=orderedStatus({scope,precedence})
const source=(value,i)=>({value,scope,ref,sender:fingerprint(i),verified:true,evidence:fingerprint([value,i])})
function setup(values){
  const packets=values.map(source)
  return {ref,senders:packets.map(x=>x.sender),packets,verify:row=>row,authorize:()=>true,signal:new AbortController().signal}
}

test('all 360 ordered status sequences of length 2 to 5 match an independent priority scan',async()=>{
  let checked=0
  for(let len=2;len<=5;len++)for(let n=0;n<3**len;n++){
    const values=n.toString(3).padStart(len,'0').split('').map(x=>precedence[+x])
    const options=setup(values)
    const result=await policy.combine(options)
    assert.equal(result.decision,values.includes('C')?'C':values.includes('B')?'B':'A')
    assert.deepEqual(await policy.combine({...options,packets:[...options.packets].reverse()}),result)
    checked++
  }
  assert.equal(checked,360)
})

test('an unverified, malformed or correct response does not propose a promotion',()=>{
  const input={verified:true,independent:true,reported:'C',values:['B','A'],evidence:fingerprint('local fixture')}
  const proposal=policy.propose(input)
  assert.equal(proposal.grantsExecution,false)
  assert.ok(Object.isFrozen(proposal.precedence))
  for(const bad of [{reported:'B'},{reported:'ZZ'},{independent:false},{verified:0},{values:['A']},
    {values:['B','unknown']},{values:[,'A']},{evidence:'raw'}])
    assert.throws(()=>policy.propose({...input,...bad}))
  for(const order of [['A','A'],['Z'],['X',null],['A',''],['','Z'],Array(33).fill('A'),Array(2)])
    assert.throws(()=>orderedStatus({scope,precedence:order}))
})

test('incomplete, repeated, wrong-order, unverified and revoked inputs all stop',async()=>{
  const base=setup(['C','B'])
  const [one,two]=base.packets
  for(const packets of [[one],[one,one],[one,{...two,ref:scope}],[one,{...two,scope:ref}],
    [one,{...two,verified:1}],[one,{...two,evidence:one.evidence}],[one,{...two,sender:ref}],
    [one,{...two,value:'X'}],[]])await assert.rejects(policy.combine({...base,packets}))
  let attempts=0
  await assert.rejects(policy.combine({...base,authorize:()=>++attempts<3}),/DENIED/)
  assert.equal(attempts,3)
})

test('a stalled verifier and loss of authorization cannot hold the client open',async()=>{
  for(const hook of ['verify','authorize']){
    const stop=new AbortController()
    const attempt=policy.combine({...setup(['A','A']),[hook]:()=>new Promise(()=>{}),signal:stop.signal})
    setImmediate(()=>stop.abort())
    await assert.rejects(attempt,/CANCELLED|aborted/i)
  }
  await assert.rejects(policy.combine({...setup(['A','A']),signal:AbortSignal.abort()}))
})

test('nonmatching inputs, hidden model cost, omitted stability, and reuse cannot authorize rollout',()=>{
  const sample=(split,i,base)=>({scope,caseId:fingerprint([i,split]),stage:'compare',split,
    version:base?policy.parent:policy.version,tokens:base?20:0,modelCalls:base?1:0,verified:true,
    independent:true,failStop:false,pass:true,correct:1,total:1,elapsedMs:10,duplicateCount:0,
    evidence:fingerprint([split,i,base])})
  const rows=['replay','blind'].flatMap((split,k)=>Array.from({length:k===0?12:9},(_,i)=>
    [sample(split,i,true),sample(split,i,false)]).flat())
  const stability={source:fingerprint(rows.map(x=>x.evidence)),n:42,passed:42,allStable:true,passStable:true,missing:0}
  assert.equal(policy.compare(rows,stability).eligible,true)
  assert.equal(policy.compare(rows,stability).grantsExecution,false)
  for(const fix of [{allStable:false},{passStable:false},{missing:1},{source:scope},{passed:38}]){
    assert.equal(policy.compare(rows,{...stability,...fix}).eligible,false)
  }
  for(const fix of [{independent:false},{caseId:scope},{tokens:1},{modelCalls:1},{verified:false},
    {failStop:true},{duplicateCount:1},{evidence:rows[0].evidence}]){
    const invalid=structuredClone(rows)
    Object.assign(invalid[1],fix)
    assert.throws(()=>policy.compare(invalid,stability))
  }
})
