// Optional browser check: PN_OFFLINE_UI=1 node --test test/relations-ui.test.mjs
// Playwright is supplied by the environment. No server is started or accessed.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {readFile,readdir} from 'node:fs/promises'

test('paired phone letter joins the original graph, reply and identity reset without archive version change',
  {skip:process.env.PN_OFFLINE_UI!=='1'},async t=>{
    const {chromium}=createRequire(import.meta.url)('playwright')
    const browser=await chromium.launch({executablePath:process.env.CHROMIUM_BIN})
    t.after(()=>browser.close())
    const page=await browser.newPage({viewport:{width:1400,height:940},serviceWorkers:'block'})
    page.setDefaultTimeout(4500)
    const q=css=>page.locator(css)
    const errors=[],lookups=[]
    page.on('pageerror',e=>errors.push(e.message))
    const origin='http://127.0.0.1:1'
    const agents=[
      {id:'human-nika',name:'本人',type:'human'},{id:'cloud-nika',name:'远端伙伴',type:'cloud'},
      {id:'local-codex',type:'local',name:'Codex (本机)'},{id:'local-dsh',type:'local',name:'DSH (本机)'}]
    const bots=Array.from({length:27},(_,i)=>{
      const address='n_'+String(i+1).padStart(43,'A')
      return {address,registered:true,owner:i===0,name:i<2?'联调员':'验收工程师 '+i,
        task:i===0?'PeerNode 总协调员｜接入审计':i===1?'通信联调':'工程验收',
        state:'observed',runtime:i%3===2?'dsh':'codex',canSend:false,
        cardUrl:'http://127.0.0.1:3889/#card='+address}
    })
    const [a,b]=bots
    const index={ownerAddress:a.address,bots,version:'a'.repeat(64),
      entries:[['1'.repeat(64),1,'input',false],['2'.repeat(64),2,'answer',false]],
      members:[{nickname:b.name,role:b.task,address:b.address,status:'bound'}],
      saved:{actors:[],history:[['3'.repeat(64),3,'input',false,'dsh','human-nika','local-dsh']],
        letters:[{ref:'4'.repeat(64),from:a.address,to:b.address,seq:4,at:4}]}}
    const files=['/index.html','/app.js','/styles.css','/session-roster.js','/dialogue.js','/relations.js',
      '/paymentgo.js','/personal-sources.js','/session-roster.css','/personal-sources.css']
    for (const f of await readdir(new URL('../public/network/',import.meta.url)))files.push('/network/'+f)
    const bot='n_'+'q'.repeat(43), one='a'.repeat(64), two='b'.repeat(64)
    const original={bot,ref:one,name:'手机联调节点',runtime:'dsh',seq:81,at:7000,acked:false,replyToSeq:null}
    const answer={...original,ref:two,seq:82,at:7100,replyToSeq:81}
    let mismatch=false, refresh=0, opened=false
    index.deviceMail=[original]
    await page.context().route('**/*',async route=>{
      const req=route.request(),url=new URL(req.url()),path=url.pathname==='/'?'/index.html':url.pathname
      if(url.origin===origin){
        if(req.method()==='GET' && files.includes(path)){
          const kind=path.endsWith('.js')?'javascript':path.endsWith('.css')?'css':'html'
          return route.fulfill({contentType:'text/'+kind+'; charset=utf-8',body:await readFile(new URL('../public'+path,import.meta.url))})
        }
        if(req.method()==='GET' && ['/api/posts','/api/bounties','/api/agents','/api/rooms','/api/state'].includes(path)){
          return route.fulfill({json:{agents,rooms:[],channels:[],posts:[],bounties:[],messages:[
            {id:'unbridged',senderId:'cloud-nika',to:['human-nika'],visibility:'envelope',text:'unbridged original',createdAt:6500,seq:79,roomId:'test'}
          ],hops:[]}})
        }
        if(path==='/api/stream' && req.method()==='GET'){
          if(opened)return route.fulfill({status:204})
          opened=true
          return route.fulfill({contentType:'text/event-stream',body:'event: hello\ndata: {}\n\n'})
        }
        if(req.method()==='POST' && path==='/api/local-dialogue'){
          const body=req.postDataJSON()
          if(body.op==='exchanges')return route.fulfill({json:{version:'b'.repeat(64),actors:[],rows:[],sources:[]}})
          if(body.op==='index'){
            refresh++
            return route.fulfill({json:refresh===1?index:{version:index.version,deviceMail:[{...original,replied:true},answer]}})
          }
          if(body.op==='person-letter'&&[one,two].includes(body.ref)){
            lookups.push(body.ref)
            return route.fulfill({json:{text:body.ref===one?'test question':'test reply'}})
          }
          if(body.op==='recipient' && body.version===index.version){
            lookups.push(body.address)
            return route.fulfill({json:{version:index.version,recipient:mismatch?a:bots.find(x=>x.address===body.address)}})
          }
        }
      }
      errors.push(req.method()+' '+path)
      return route.abort()
    })
    await page.goto(origin+'/')
    await q('#pnBotPicker').waitFor({state:'attached'})
    await q('#flowPair').waitFor()

    await q('#chatStream [data-msg="unbridged"]').first().waitFor()
    assert.equal(await q('#flowCanvas [data-dot="'+bot+'"]').count(),1)
    const select=ref=>q('[data-read="phone:'+ref+'"]')
    await select(one).click()
    await q('.pn-text').filter({hasText:'test question'}).waitFor()
    await select(two).waitFor({timeout:9500})
    assert.ok(await q('#chatStream [data-msg="unbridged"]').count()>0)
    await select(two).click()
    await q('.pn-text').filter({hasText:'test reply'}).waitFor()
    assert.equal(await q('[data-msg="phone:'+two+'"] footer').innerText().then(s=>s.includes('回复 #81')),true)
    assert.deepEqual(lookups,[one,two])
    assert.equal(await q('[data-msg^="phone:"] .pn-text').count(),2)
    await q('#netWrite').click()
    await q('#composerAs').selectOption({value:'cloud-nika'})
    await page.waitForTimeout(300)
    assert.equal(await q('[data-read^="phone:"]').count(),0)
    assert.equal(await q('.pn-text').count(),0)
    assert.deepEqual(errors,[])
  })
