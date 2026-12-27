// Synthetic directory only. PN_OFFLINE_UI=1 additionally checks the complete
// page in an isolated browser with all network requests intercepted.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {readFile} from 'node:fs/promises'
import {botDirectory,recipientPage,relayMention} from '../public/dialogue.js'

const cards=Array.from({length:4680},(_,i)=>{
  const address='n_'+String(i+1).padStart(43,i===1?'a':'A')
  return {address,registered:true,name:i<2?'同名协调员':'验收成员 '+i,
    task:i<2?'独立复核':'任务 '+i,state:'observed',runtime:i<100?'codex':'dsh',
    owner:i===0,historical:i>=120,archived:i>=200,canSend:false,
    cardUrl:'http://127.0.0.1:3889/#card='+address}
})
// A different valid address with the same lowercase representation.
cards[1].address=cards[0].address.toLowerCase()
cards[1].cardUrl='http://127.0.0.1:3889/#card='+cards[1].address
const directory=botDirectory(cards)

test('a private name or platform in the Plaza draft is not a recipient or a broadcast',()=>{
  for(const text of ['@Codex','＠DSH，','@local-codex','@大肥鱼','@同名协调员 你好','@'+cards[17].address,'@验收成员 4679']){
    assert.equal(relayMention(text,directory),true)
  }
  for(const text of ['Codex','@Codex与本机运维','@DSH插件专家','@远端','user@example.invalid']){
    assert.equal(relayMention(text,directory),false)
  }
})

test('4,680 contacts are each selectable exactly once across the 117 recipient pages',()=>{
  assert.equal(directory.size,4680)
  const visited=new Set()
  for(let page=0;page<117;page++){
    const result=recipientPage(directory,'',page)
    assert.equal(result.count,4680)
    assert.equal(result.pages,117)
    assert.equal(result.page,page)
    assert.equal(result.bots.length,40)
    for(const item of result.bots)visited.add(item.address)
  }
  assert.deepEqual(visited,new Set(directory.keys()))
  assert.equal(recipientPage(directory,'Ｃｏｄｅｘ').count,100)
  assert.equal(recipientPage(directory,'DSH').count,4580)
  assert.equal(recipientPage(directory,'同名协调员 独立复核').count,2)
  for(const card of [cards[0],cards[1],cards.at(-1)]){
    const result=recipientPage(directory,card.address,11)
    assert.equal(result.count,1)
    assert.equal(result.page,0)
    assert.equal(result.bots[0].address,card.address)
  }
  assert.equal(recipientPage(directory,'未知角色').count,0)
})

test('sidebar and recipient picker page and verify contacts without sending, even on small screens',
  {skip:process.env.PN_OFFLINE_UI!=='1'},async t=>{
    const {chromium}=createRequire(import.meta.url)('playwright')
    const browser=await chromium.launch({executablePath:process.env.CHROMIUM_BIN})
    t.after(()=>browser.close())
    const page=await browser.newPage({viewport:{width:1400,height:900},serviceWorkers:'block'})
    page.setDefaultTimeout(6500)
    const q=css=>page.locator(css)
    const errors=[],lookups=[]
    page.on('pageerror',e=>errors.push(e.stack || e.message))
    const origin='http://127.0.0.1:1',version='a'.repeat(64)
    const agents=[{id:'human-nika',name:'本人',type:'human'},{id:'cloud-nika',name:'远端',type:'cloud'},
      {id:'local-codex',name:'Codex (本机)',type:'local'},{id:'local-dsh',name:'DSH (本机)',type:'local'},
      {id:'old-source',name:'旧资料',type:'local',historyOnly:true,canReceive:false}]
    const archive='archive-'+'f'.repeat(24)
    const index={version,bots:cards,ownerAddress:cards[0].address,
      entries:[['a'.repeat(64),1,'input',false]],members:[],sessions:[],
      saved:{actors:[{id:archive,name:'同名协调员',signed:false,runtime:'dsh'}],letters:[],
        history:[['c'.repeat(64),2,'answer',false,'dsh',archive,'human-nika']]}}
    await page.context().route('**/*',async route=>{
      const req=route.request(),url=new URL(req.url()),path=url.pathname==='/'?'/index.html':url.pathname
      if(url.origin===origin && req.method()==='GET'){
        if(/^\/(?:network\/)?[\w.-]+\.(?:js|css|html)$/.test(path)){
          const kind=path.endsWith('.js')?'javascript':path.endsWith('.css')?'css':'html'
          return route.fulfill({contentType:'text/'+kind+'; charset=utf-8',body:await readFile(new URL('../public'+path,import.meta.url))})
        }
        if(['/api/posts','/api/bounties','/api/agents','/api/rooms','/api/state'].includes(path)){
          return route.fulfill({json:{agents,rooms:[],channels:[],posts:[],bounties:[],messages:[],hops:[]}})
        }
        if(path==='/api/stream')return route.fulfill({status:204})
      }
      if(url.origin===origin && req.method()==='POST' && path==='/api/local-dialogue'){
        const payload=req.postDataJSON()
        if(payload.op==='exchanges')return route.fulfill({json:{version,actors:[],rows:[],sources:[]}})
        if(payload.op==='index')return route.fulfill({json:payload.version===version?{version}:index})
        if(payload.op==='recipient' && payload.version===version){
          lookups.push(payload.address)
          return route.fulfill({json:{version,recipient:cards.find(x=>x.address===payload.address)}})
        }
      }
      errors.push(req.method()+' '+path)
      return route.abort()
    })
    await page.goto(origin+'/')
    await q('#pnSessions').waitFor({state:'attached'})
    assert.equal(await q('#pnSessions>summary span').textContent(),'4680')
    assert.equal(await q('#pnSessions details').count(),80)
    assert.equal(await q('#composerAs option[value="old-source"]').count(),0)
    assert.equal(await q('#flowCanvas [data-dot^="local-"]').count(),0)
    assert.match(await q('#flowLegend').innerText(),/签名节点\s*4680/)
    await q('#pnSource').selectOption('unbound')
    await q('#flowCanvas [data-dot="'+archive+'"]').press('Enter')
    assert.equal(await q('#pnFirst').inputValue(),archive)
    assert.equal(await q('#chatStream article').count(),1)
    assert.equal(await q('#chatStream button[data-agent="'+archive+'"]').count(),0)
    assert.equal(await q('#pnCardTarget').count(),0)
    await q('#pnSource').selectOption('')
    await q('#netNodes').click()
    await q('#pnSessions>summary').click()
    assert.equal(await q('#pnSessions output').innerText(),'1 / 59')
    await q('#pnSessions nav button').last().click()
    assert.equal(await q('#pnSessions output').innerText(),'2 / 59')
    assert.equal(await q('#pnSessions code').first().textContent(),cards[80].address)
    for(const card of [cards[0],cards[1],cards.at(-1)]){
      await q('#pnMemberSearch').fill(card.address)
      assert.equal(await q('#pnSessions details').count(),1)
      assert.equal(await q('#pnSessions code').textContent(),card.address)
    }
    await q('#pnSessions details summary').click()
    await q('#pnSessions [data-bot]').click()
    await q('#pnCardTarget a').waitFor()
    assert.equal(await q('#pnCardTarget a').getAttribute('href'),cards.at(-1).cardUrl)
    await q('#modalClose').click()
    await page.setViewportSize({width:355,height:780})
    await q('#netWrite').click()
    await q('#composerInput').fill('@同名协调员 合成草稿')
    await q('#btnSend').click()
    assert.equal(await q('#composerInput').inputValue(),'@同名协调员 合成草稿')
    await q('#composerInput').fill('')
    await q('#pnBotPicker').click()
    assert.equal(await q('#pnBotResults button').count(),40)
    assert.equal(await q('#pnBotPages output').textContent(),'1 / 117')
    await q('#pnBotPages button').last().click()
    assert.equal(await q('#pnBotPages output').textContent(),'2 / 117')
    await q('#pnBotResults button').first().click()
    await q('#pnCardTarget a').waitFor()
    assert.equal(await q('#pnCardTarget a').getAttribute('href'),cards[40].cardUrl)
    await q('#pnBotBack').click()
    assert.equal(await q('#pnBotPages output').textContent(),'2 / 117')
    await q('#pnBotQuery').fill(cards[1].address)
    assert.equal(await q('#pnBotResults button').count(),1)
    assert.equal(await q('#pnBotResults button').getAttribute('data-bot'),cards[1].address)
    assert.equal(await q('#pnBotPages').isVisible(),false)
    await q('#modalClose').click()
    await q('#composerAs').selectOption('cloud-nika')
    assert.equal(await q('#pnSessions,#pnBotDialog,#flowCanvas [data-dot^="n_"]').count(),0)
    assert.equal(await page.evaluate(id=>document.body.innerHTML.includes(id),cards.at(-1).address),false)
    assert.deepEqual(lookups,[cards.at(-1).address,cards[40].address])
    assert.deepEqual(errors,[])
  })
