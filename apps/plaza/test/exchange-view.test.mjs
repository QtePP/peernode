import assert from 'node:assert/strict'
import {test} from 'node:test'
import {privateExchanges} from '../public/network/exchanges.js'

test('the viewer requests one pair on demand, declines other pairs and clears on hide',async t=>{
  const page=new EventTarget()
  const original=globalThis.fetch
  globalThis.document=page;globalThis.window=page
  const rows=[['a','b'],['b','a'],['a','c']].map(([from,to],i)=>({
    ref:String(i+1).repeat(64),from,to,at:10+i,source:'dsh',available:true
  }))
  const version='b'.repeat(64),ops=[]
  let authorized=true
  globalThis.fetch=async(url,options)=>{
    assert.equal(url,'/api/local-dialogue')
    assert.equal(options.mode,'same-origin')
    assert.equal(options.cache,'no-store')
    const data=JSON.parse(options.body)
    ops.push(data.op)
    const response=data.op==='exchanges'?{version,rows,actors:[],sources:[]}:
      {version,entries:rows.map((x,i)=>({ref:x.ref,text:'test-'+i}))}
    return {ok:true,json:async()=>response}
  }
  const interval=setInterval
  globalThis.setInterval=()=>{}
  t.after(()=>{globalThis.fetch=original;globalThis.setInterval=interval;delete globalThis.document;delete globalThis.window})
  const view=privateExchanges({owner:()=>authorized,changed:()=>{}})
  t.after(()=>view.reset())
  await view.sync()
  assert.deepEqual(ops,['exchanges'])
  const [a,b,c]=view.rows.map(x=>x.id)
  await view.open(a)
  assert.deepEqual(ops,['exchanges','exchange-body'])
  assert.equal(view.body(a).text,'test-0')
  assert.equal(view.body(b).text,'test-1')
  assert.equal(view.body(c),undefined)
  page.hidden=true;page.dispatchEvent(new Event('visibilitychange'))
  assert.equal(view.body(a),undefined)
  assert.equal(view.body(b),undefined)
  authorized=false
  assert.equal(view.rows.length,0)
})
