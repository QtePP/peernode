// Optional browser check: PN_OFFLINE_UI=1 node --test test/relations-ui.test.mjs
// Playwright is supplied by the environment. No server is started or accessed.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {readFile,readdir} from 'node:fs/promises'

test('unified paper graph, picker, relay card and authorization changes use exact synthetic IDs',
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
    let mismatch=false
    await page.context().route('**/*',async route=>{
      const req=route.request(),url=new URL(req.url()),path=url.pathname==='/'?'/index.html':url.pathname
      if(url.origin===origin){
        if(req.method()==='GET' && files.includes(path)){
          const kind=path.endsWith('.js')?'javascript':path.endsWith('.css')?'css':'html'
          return route.fulfill({contentType:'text/'+kind+'; charset=utf-8',body:await readFile(new URL('../public'+path,import.meta.url))})
        }
        if(req.method()==='GET' && ['/api/posts','/api/bounties','/api/agents','/api/rooms','/api/state'].includes(path)){
          return route.fulfill({json:{agents,rooms:[],channels:[],posts:[],bounties:[],messages:[],hops:[]}})
        }
        if(path==='/api/local-board' && req.method()==='POST')
          return route.fulfill({json:{revision:1, bots:[{id:'fixture',name:'测试助手',runtime:'Codex',enabled:true,revision:1}],tasks:[]}})
        if(path==='/api/stream' && req.method()==='GET')return route.fulfill({status:204})
        if(req.method()==='POST' && path==='/api/local-dialogue'){
          const body=req.postDataJSON()
          if(body.op==='exchanges')return route.fulfill({json:{version:'b'.repeat(64),actors:[],rows:[],sources:[]}})
          if(body.op==='index')return route.fulfill({json:index})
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
    assert.equal(await q('#pnFirst option').count(),4)
    assert.equal(await q('#flowPair small').innerText(),'2 组')
    assert.equal(await q('#flowCanvas [data-dot="'+a.address+'"]').count(),1)
    assert.equal(await q('#pnSessions details').count(),26)
    assert.equal(await q('#pnTeam .pn-person').count(),1)
    assert.equal(await q('#composerAs option[value^="local-"]').count(),0)
    assert.equal(await q('#chatStream .pn-legacy').count(),1)
    await q('#pnSource').selectOption('legacy')
    assert.equal(await q('#chatStream article').count(),1)
    assert.equal(await q('#flowPair small').innerText(),'0 组')
    await q('#pnSource').selectOption('')
    assert.equal(await q('#flowCanvas [data-dot^="local-"]').count(),0)
    assert.equal(await q('#flowCanvas [data-dot^="n_"]').count(),bots.length)
    await q('#flowCanvas [data-dot="'+b.address+'"]').press('Enter')
    assert.equal(await q('#pnFirst').inputValue(),b.address)
    await q('#chatStream .pn-party[data-agent="'+b.address+'"]').click()
    await q('#pnCardTarget a').waitFor()
    assert.equal(await q('#pnCardTarget a').getAttribute('href'),b.cardUrl)
    await q('#pnBotRecords').click()
    assert.equal(await q('#pnFirst').inputValue(),b.address)
    assert.equal(await q('#chatStream article').count(),1)
    await q('#netWrite').click()
    await q('#pnBotPicker').click()
    await q('#pnBotQuery').fill(a.address)
    await q('#pnBotResults button').click()
    await q('#pnCardTarget a').waitFor()
    assert.equal(await q('#pnCardTarget a').getAttribute('href'),a.cardUrl)
    await q('#modalClose').click()
    await q('#netWrite').click()
    mismatch=true
    await page.setViewportSize({width:355,height:780})
    await q('#chatStream .pn-party[data-agent="'+b.address+'"]').click()
    await q('#pnCardTarget').filter({hasText:'地址未核实'}).waitFor()
    assert.equal(await q('#pnCardTarget a').count(),0)
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true)
    await q('#modalClose').click()
    // On a narrow screen the expanded writer takes the entire pane. Closing
    // a profile dialog does not dismiss a draft. Return to the map explicitly.
    assert.equal(await q('#netWrite').getAttribute('aria-expanded'),'true')
    await q('#pnCollapse').click()
    assert.equal(await q('#flowCanvas .map-base:visible').count(),1)
    await q('nav [data-page="board"]').click()
    await q('#boardPage [data-pb="settings"]').waitFor()
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true)
    await q('nav [data-page="stream"]').click()
    assert.equal(await q('#flowCanvas .map-base:visible').count(),1)
    assert.equal(await q('#boardPage [data-pb="settings"]').isVisible(),false)
    await q('#netWrite').click()
    await q('#composerAs').selectOption('cloud-nika')
    assert.equal(await q('#pnBotPicker').isVisible(),false)
    assert.equal(await q('#flowCanvas [data-dot^="n_"],#pnTeam,#pnSessions,#pnBotDialog,#chatStream article').count(),0)
    assert.equal(await page.evaluate(id=>document.body.innerHTML.includes(id),a.address),false)
    assert.deepEqual(lookups,[b.address,a.address,b.address])
    assert.deepEqual(errors,[])
  })
