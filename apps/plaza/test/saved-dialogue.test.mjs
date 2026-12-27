import {test} from 'node:test'
import assert from 'node:assert/strict'
import {savedDialogue} from '../public/dialogue.js'
test('owner history preserves direction and exact identities without adding recipients',()=>{
  const actors=[{id:'n_'+'a'.repeat(43),runtime:'dsh',signed:true,name:'A'},
    {id:'archive-'+'f'.repeat(24),runtime:'grok',signed:false,name:'A'}]
  const [bot,unbound]=actors.map(a=>a.id)
  const me='human-nika', agents=[{id:me,type:'human'}]
  const s=savedDialogue({actors,history:[
    ['1'.repeat(64),1,'input',true,'dsh',me,bot],
    ['2'.repeat(64),2,'answer',true,'grok',unbound,me],
    ['3'.repeat(64),3,'answer',true,'dsh',unbound,me],
    ['4'.repeat(64),4,'answer',true,'grok',unbound,'another-human']
  ],letters:[
    {ref:'5'.repeat(64),from:'local-codex',to:bot,seq:1,at:5},
    {ref:'6'.repeat(64),from:unbound,to:bot,seq:2,at:6}
  ]},agents,{input:'指令',answer:'答复'})
  assert.equal(s.actors.size,2)
  assert.equal(agents.length,1)
  assert.equal(s.rows.length,3)
  assert.deepEqual(s.rows.map(x=>x.available),[true,false,true])
  assert.ok(s.rows[1].unbound)
  assert.deepEqual(s.rows.map(x=>[x.parts[0].from,x.parts[0].to]),[[me,bot],[unbound,me],['local-codex',bot]])
})
