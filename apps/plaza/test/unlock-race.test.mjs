import test from 'node:test'
import assert from 'node:assert/strict'
import {privateExchanges} from '../public/network/exchanges.js'
const content=[['x','y'],['y','x'],['x','z']].map(([from,to],i)=>({source:'grok',ref:String(i+1).repeat(64),from,to,at:i+100,available:true,seq:i}))
function fixture(t){
  const win=new EventTarget(), origFetch=globalThis.fetch, interval=globalThis.setInterval
  let resolve,reads=0,owner='one',version='a'.repeat(64)
  globalThis.window=globalThis.document=win
  globalThis.setInterval=()=>{}
  globalThis.fetch=async(url,opt)=>{
    const query=JSON.parse(opt.body)
    if(query.op==='exchanges')return {ok:true,json:()=>({version,rows:content,actors:[],sources:[]})}
    assert.equal(query.op,'exchange-body')
    reads++
    return new Promise(done=>resolve=(n=3,ok=true)=>done({ok,json:async()=>({version:query.version,entries:content.slice(0,n).map(r=>({ref:r.ref,text:'test'+r.seq}))})}))
  }
  const view=privateExchanges({owner:()=>owner,changed:()=>{}})
  t.after(()=>{view.reset();globalThis.fetch=origFetch;globalThis.setInterval=interval;delete globalThis.document;delete globalThis.window})
  const body=i=>view.body('exchange:'+content[i].ref)
  return {view,body,read:()=>view.open('exchange:'+content[0].ref),finish:(...args)=>resolve(...args),
    hide:flag=>{win.hidden=flag;win.dispatchEvent(new Event('visibilitychange'))},
    count:()=>reads,version:()=>version='b'.repeat(64),switch:()=>{owner='two';view.reset()}}
}
test('returning to the same still-authorized page before response preserves the one pending read',async t=>{
  const f=fixture(t)
  await f.view.sync()
  for(let i=0;i<60;i++){
    const p=f.read()
    f.hide(true);assert.ok(!f.body(0)?.text);f.hide(false)
    await f.read()
    f.finish();await p
    assert.equal(f.body(0).text,'test0')
    assert.equal(f.body(1).text,'test1')
    assert.equal(f.body(2),undefined)
    assert.equal(f.count(),i+1)
    f.hide(true);f.hide(false)
    assert.ok(!f.body(0)?.text && !f.body(1)?.text)
    await new Promise(resolve=>setImmediate(resolve))
  }
})
for(const scenario of ['background','identity','filter','newVersion','empty','partial','denied']){
  test('read in flight / '+scenario, async t=>{
    const f=fixture(t)
    await f.view.sync()
    const p=f.read()
    if(scenario==='background')f.hide(true)
    if(scenario==='filter')f.view.close()
    if(scenario==='identity')f.switch()
    if(scenario==='newVersion'){f.version();await f.view.sync(true)}
    f.finish(scenario==='empty'?0:scenario==='partial'?1:3,scenario!=='denied')
    await p
    f.hide(false)
    assert.equal(f.count(),1)
    assert.equal(!!f.body(0)?.text,scenario==='partial')
    assert.ok(!f.body(1)?.text && !f.body(2)?.text)
    assert.ok(!f.body(0)?.loading)
    if(scenario==='partial')assert.equal(f.body(1)?.reason,'missing')
    if(scenario==='empty')assert.equal(f.body(0)?.reason,'missing')
    if(scenario==='background')assert.equal(f.body(0)?.reason,'hidden')
    if(scenario==='denied')assert.equal(f.body(0)?.reason,'failed')
  })
}
