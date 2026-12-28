import { test } from 'node:test'
import assert from 'node:assert/strict'

const text = '只核对本次的 3 条记录。'
const model = 'gateway-test'
const answer = '核对通过'
const rows = {
  codex: { path:'/responses', fields:{input:[{type:'message',role:'user',content:[{type:'input_text',text}]}]} },
  dsh: { path:'/chat/completions', fields:{ messages:[{role:'system', content:'PRIVATE_SETUP'},
    {role:'user',content:[{type:'text',text}]}] } },
  claude: { path:'/v1/messages?beta=true', key:'x-api-key', fields:{messages:[{role:'user',content:[
    {type:'text',text:'<system-reminder>PRIVATE_ENV</system-reminder>'},{type:'text',text}]}]} },
  antigravity: { path:'/v1beta/models/'+model+':streamGenerateContent?alt=sse',key:'x-goog-api-key',
    fields:{contents:[{role:'user',parts:[{text:'<USER_REQUEST>\n'+text+'\n</USER_REQUEST>\nPRIVATE_META'}]}]} },
}
async function connected(t,kind,complete) {
  const { openTextGateway }=await import('./text-gateway.mjs')
  const service=await openTextGateway({kind,text,model,complete})
  t.after(()=>service.close())
  const row=rows[kind]
  const content={stream:true,model,metadata:{value:'PRIVATE_META'},...row.fields}
  async function request({data=content,path=row.path,key=service.localKey,headers={}}={}){
    return fetch(service.url+path,{method:'POST',body:JSON.stringify(data),
      headers:{'Content-Type':'application/json', ...row.key?{[row.key]:key}:{Authorization:'Bearer '+key},...headers}})
  }
  return {service,request,content}
}

for (const kind of Object.keys(rows)) {
  test(kind+' transmits only the approved user text, refuses an unbound caller and invokes once',async t=>{
    const calls=[]
    const {service,request,content}=await connected(t,kind,async payload=>{
      calls.push(payload)
      return {text:answer,model,usage:{input:12,output:3,total:15}}
    })
    if (kind==='claude') assert.equal((await fetch(service.url,{method:'HEAD'})).status,204)
    for (const args of [{key:'wrong'}, {path:'/models'}, {headers:{Origin:'https://third-party.invalid'}},
      {data:JSON.parse(JSON.stringify(content).replace(text,'unapproved'))}]) {
      assert.ok(!(await request(args)).ok)
    }
    assert.equal(calls.length,0)
    const resp=await request()
    assert.equal(resp.status,200)
    assert.match(resp.headers.get('content-type'),/^text\/event-stream/)
    const output=await resp.text()
    assert.match(output,new RegExp(answer))
    assert.match(output,new RegExp({codex:'response.completed',dsh:'DONE',claude:'message_stop',antigravity:'finishReason'}[kind]))
    assert.doesNotMatch(output,/PRIVATE_/)
    assert.ok(!(await request()).ok)
    assert.equal(calls.length,1)
    assert.deepEqual(Object.keys(calls[0]).sort(),['model','signal','text'])
    assert.equal(calls[0].text,text)
    assert.equal(calls[0].model,model)
    assert.ok(calls[0].signal instanceof AbortSignal)
    assert.equal(service.status().completed,true)
    assert.doesNotMatch(JSON.stringify(service.status()),/核对|PRIVATE_/)
  })
}

test('upstream failures and model mismatches do not produce a completion or reveal a credential', async t=>{
  for(const result of [null,{text:'ok',model:'wrong'},{text:' ',model},{text:answer,model,usage:{input:-1,output:3}}]){
    const {service,request}=await connected(t,'dsh',async()=>{
      if (!result) throw Error('PRIVATE_FAILURE')
      return result
    })
    const resp=await request()
    assert.equal(resp.status,502)
    assert.doesNotMatch(await resp.text(),/ok|PRIVATE_FAILURE|核对/)
    assert.equal(service.status().completed,false)
    await service.close()
  }
})
