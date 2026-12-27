import { test } from 'node:test'
import assert from 'node:assert/strict'
import { streamMessage, participantNames, matchesPair, relationships, newTurnParts, columns } from '../public/relations.js'

const directory = new Map([['me','Me'],['one','Same'],['two','Same'],['unused','Idle']])
const question = {from:'me',to:'one',body:'q'}
const answer = {from:'one',to:'me',body:'a'}
const other = {from:'me',to:'two',body:'q'}
const message = {id:'e',visibility:'envelope',senderId:'one',to:['me']}

test('only the authorized owner and explicit parties enter the stream',()=>{
  assert.equal(streamMessage(message,'me'),true)
  for(const who of [null,undefined,'*','two']) assert.equal(streamMessage(message,who),false)
  for(const fields of [{redacted:true},{cipher:{}},{ciphertext:'x'},{encrypted:true},
    {source:'seed'},{source:'demo'},{seeded:true},{source:'simulate'},{source:'simulation'},
    {decryptedFor:'one'},{visibility:'encrypted'},{visibility:'unknown'}]){
    assert.equal(streamMessage({...message,...fields},'me'),false)
  }
  const encrypted = {...message,visibility:'encrypted',decryptedFor:'me'}
  assert.equal(streamMessage(encrypted,'me'),true)
  assert.equal(streamMessage({...encrypted,to:['two']},'me'),false)
  assert.equal(streamMessage({...message,to:['two'],mentions:['me']},'me'),false)
  for(const flags of [{redacted:true},{cipher:{}},{visibility:'encrypted'}]){
    const text=JSON.stringify({schema:'peernode.plaza-mirror/1',...flags})
    assert.equal(streamMessage({...message,text},'me'),false)
  }
})

test('same name, distinct addresses and no inference from hardware, nicknames or unbound sessions',()=>{
  const id='n_'+'a'.repeat(43), pending='n_'+'b'.repeat(43)
  const rows=[{parts:[question,other,...[id,pending,'host'].map(to=>({from:'me',to}))]}]
  const agents=[...directory].map(([id,name])=>({id,name,type:id==='me'?'human':'bot'}))
  agents.push({id:'host',type:'machine',name:'Same'})
  const names=participantNames(rows,agents,[{address:id,registered:true,name:'Same'}],
    [{address:pending,status:'pending',nickname:'Same'}])
  assert.equal(names.size,4)
  assert.ok(names.has(id))
  assert.equal(new Set(names.values()).size,4)
  assert.equal(names.has('host')||names.has('unused')||names.has(pending),false)
})

test('an actual reverse reply hop can identify a reply without a to list',()=>{
  const reply={...message,id:'r',replyTo:'e',to:[],visibility:'public'}
  const hop={messageId:'r',via:'reply',from:'one',to:'me'}
  assert.equal(streamMessage(reply,'me',[hop]),true)
  assert.equal(streamMessage(reply,'me'),false)
  for (const change of [{messageId:'else'},{via:'mention'},{from:'two'},{to:'two'}]) {
    assert.equal(streamMessage(reply,'me',[{...hop,...change}]),false)
  }
})

test('one-way and roundtrip filters work in either order, independently of display names',()=>{
  assert.ok(matchesPair(question,'one','me'))
  assert.ok(matchesPair(answer,'one','me'))
  assert.ok(matchesPair(question,'','one'))
  assert.ok(matchesPair(answer,'me',''))
  assert.ok(!matchesPair(other,'me','one'))
  assert.ok(!matchesPair({from:'me',to:null},'me',''))
  const rows=[{parts:[question,answer]},{parts:[question]},{parts:[other]}]
  const {edges,counts}=relationships(rows,directory)
  assert.deepEqual(edges[0],{left:'me',right:'one',count:2,forward:2,backward:1})
  assert.deepEqual(edges[1],{left:'me',right:'two',count:1,forward:1,backward:0})
  assert.equal(counts.get('me'),3)
  assert.equal(counts.size,3)
  assert.deepEqual(relationships(rows,directory,'one','me').edges,[edges[0]])
})

test('no invented relationships from co-recipients, observers, hosts or idle registrations',()=>{
  const rows=[{observer:'unused',parts:[question,other,other]},
    {parts:[{from:'me',to:'host'},{from:'me',to:'me'},{from:null,to:'one'}]}]
  const {edges,counts}=relationships(rows,directory)
  assert.equal(edges.length,2)
  assert.equal(edges[1].forward,1)
  assert.equal(counts.get('me'),1)
  assert.equal(counts.has('unused'),false)
  assert.equal(relationships(rows,directory,'one','two').edges.length,0)
  assert.equal(relationships(rows,directory,'me','one').edges.length,1)
})

test('a split answer survives a shared turn id, including late roundtrip and retry',()=>{
  const seen=new Set()
  assert.deepEqual(newTurnParts(seen,[question],'t','human_to_bot'),[question])
  assert.deepEqual(newTurnParts(seen,[answer],'t','receipt'),[answer])
  assert.deepEqual(newTurnParts(seen,[question,answer],'t','roundtrip'),[answer])
  assert.deepEqual(newTurnParts(seen,[answer],'t','bot_to_human'),[])
  assert.deepEqual(newTurnParts(seen,[other],'t','human_to_bot'),[other])
  assert.deepEqual(newTurnParts(seen,[answer],'new','bot_to_human'),[answer])
})

test('layout keeps each endpoint once even with cycles and disconnected pairs',()=>{
  const edges=[['a','b'],['b','c'],['c','a'],['b','d'],['d','a'],['e','f']].map(([left,right])=>({left,right}))
  const [hubs,leaves]=columns(edges)
  assert.deepEqual([...hubs,...leaves].sort(),['a','b','c','d','e','f'])
  assert.ok(edges.every(e=>hubs.includes(e.left)||hubs.includes(e.right)))
  assert.deepEqual(columns([]),[[],[]])
})
