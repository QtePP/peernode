import {test} from 'node:test'
import assert from 'node:assert/strict'
import {botDirectory,dialogueIndex,verifiedCard} from '../public/dialogue.js'
import {participantNames,relationships,rosterPage} from '../public/relations.js'

const address=letter=>'n_'+letter.repeat(43)
const bot=(letter,fields={})=>({address:address(letter),name:'联调员',runtime:'codex',task:'接入审计',
  registered:true,state:'observed',canSend:false,cardUrl:'http://127.0.0.1:3889/#card='+address(letter),...fields})
const owner=bot('A',{owner:true}), colleague=bot('B'), another=bot('C',{runtime:'dsh',task:'另一个角色'})
const me='human-nika',peer='cloud-nika',version='a'.repeat(64)
const labels={input:'指令',answer:'答复'}
const agents=[{id:me,name:'我',type:'human'},{id:peer,name:'远程伙伴',type:'cloud'},
  {id:'local-codex',type:'local',name:'Codex (本机)'},{id:'local-dsh',type:'local',name:'DSH (本机)'}]
const index={version,ownerAddress:owner.address,bots:[owner,colleague,another],
  entries:[['1'.repeat(64),1,'input',false],['2'.repeat(64),2,'answer',false]],
  letters:[{ref:'3'.repeat(64),peer,outgoing:true,available:false,at:3,seq:3}],
  saved:{actors:[],history:[['4'.repeat(64),4,'answer',false,'codex',colleague.address,me],
    ['5'.repeat(64),5,'input',false,'dsh',me,'local-dsh']],
    letters:[{ref:'6'.repeat(64),from:owner.address,to:colleague.address,seq:6,at:6},
      {ref:'7'.repeat(64),from:'local-codex',to:another.address,seq:7,at:7}]}}
test('explicit owner and saved participants keep their addresses, direction and role',()=>{
  const {rows,bots,actors}=dialogueIndex(index,agents,labels)
  const visible=participantNames(rows,agents,[],[],actors)
  assert.equal(bots.size,3)
  assert.equal(agents.length,4)
  assert.deepEqual(rows.map(r=>r.parts[0]).slice(0,4).map(p=>[p.from,p.to]),[
    [me,owner.address],[owner.address,me],[owner.address,peer],[colleague.address,me]])
  assert.match(visible.get(owner.address),/联调员 · 接入审计/)
  assert.notEqual(visible.get(owner.address),visible.get(colleague.address))
  assert.ok(rows[4].legacy && rows[6].legacy)
  assert.ok(!visible.has('local-codex')&&!visible.has('local-dsh'))
  const {edges,counts}=relationships(rows,visible)
  assert.equal(counts.has(another.address),false)
  assert.equal(edges.length,4)
  assert.equal(relationships(rows,visible,me,owner.address).edges[0].count,2)
  assert.equal(relationships(rows,visible,owner.address,colleague.address).edges[0].count,1)
})
test('old, absent or conflicting bindings never select another bot by name or platform',()=>{
  for(const patch of [{ownerAddress:null},{bots:[]},{ownerAddress:colleague.address},
    {bots:[owner,owner,colleague]},{bots:[{...owner,runtime:'dsh'}]},{bots:[owner,{...colleague,owner:true}]}]){
    const projection=dialogueIndex({...index,...patch},agents,labels)
    assert.equal(projection.ownerAddress,null)
    assert.ok(projection.rows.slice(0,3).every(row=>row.legacy))
    const names=new Map([...agents.map(a=>[a.id,a.name]),[owner.address,'误归属']])
    assert.equal(relationships(projection.rows.slice(0,3),names).edges.length,0)
  }
})
test('registered contact lookup rejects stale, ambiguous, changed or redirected cards',()=>{
  const bots=botDirectory([owner,colleague,another,another,bot('X',{registered:false}),bot('Y',{runtime:'constructor'}),bot('Z',{name:'a\nb'})])
  assert.deepEqual([...bots.keys()],[owner.address,colleague.address])
  const selected=bots.get(owner.address)
  const check=(recipient,v=version)=>verifiedCard({version:v,recipient},version,selected)
  assert.equal(check(owner),owner.cardUrl)
  for(const change of [{address:colleague.address},{task:'换头衔'},{name:'换名'},{runtime:'dsh'},
    {cardUrl:another.cardUrl},{cardUrl:'https://example.invalid/#card='+owner.address},{registered:false}]){
    assert.equal(check({...owner,...change}),null)
  }
  assert.equal(check(owner,'0'.repeat(64)),null)
})
test('all pages retain exact contacts once, with search by title and pinned participants',()=>{
  const bots=botDirectory([owner,colleague,another])
  const options={owner:owner.address,size:2}
  const first=rosterPage(agents,bots,options)
  assert.deepEqual(first.ids,[owner.address,me])
  assert.equal(first.pages,3)
  const all=Array.from({length:first.pages},(_,page)=>rosterPage(agents,bots,{...options,page}).ids).flat()
  assert.equal(new Set(all).size,5)
  assert.equal(all.length,5)
  assert.deepEqual(rosterPage(agents,bots,{query:'ｄｓｈ 另一个角色'}).ids,[another.address])
  assert.deepEqual(rosterPage(agents,bots,{query:colleague.address}).ids,[colleague.address])
  assert.deepEqual(rosterPage(agents,bots,{query:'本机'}).ids,[])
  assert.deepEqual(rosterPage(agents,bots,{...options,focus:[another.address]}).ids,[another.address,owner.address])
})
