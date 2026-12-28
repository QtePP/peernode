// PN_OFFLINE_UI=1 node --test test/bot-board-ui.test.mjs
// Like relations-ui.test.mjs this serves all fixtures in the browser, with no live server.
import test from 'node:test'
import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {readFile, readdir} from 'node:fs/promises'

const offline = {skip: process.env.PN_OFFLINE_UI !== '1'}
const agents = [{id:'human-nika', type:'human', name:'本人'}, {id:'outside', type:'cloud', name:'其他身份'}]
const bot = {id:'bot-a', name:'云杉', runtime:'Codex', enabled:true, revision:7}
const peer = {...bot, id:'bot-b', name:'清泉', runtime:'DSH'}
const item = (state, taskId, title, extra={}) => ({
  taskId, title, state, bid:bot.id, at:100, updated:300, revision:1, summary:'核对输入',
  participants:[{kind:'human',id:'person',name:'人类甲',role:'发起人'}, {kind:'bot',id:peer.id,role:'协作'}],
  percent:null, history:[], ...extra
})
const data = () => ({revision:11, bots:[bot,peer], tasks:[
  item('queued','1','排队任务'), item('running','2','执行任务',{percent:37}),
  item('blocked','3','等待依赖'), item('review','4','等待确认的包'),
  item('done','1','已完成的包',{bid:peer.id,percent:100,participants:[],result:'文档 <button>样例</button>'}),
  item('cancelled','5','取消的工作')
]})

async function open(t, snapshot, origin='http://127.0.0.1:31993') {
  const {chromium}=createRequire(import.meta.url)('playwright')
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_BIN})
  t.after(()=>browser.close())
  const page=await browser.newPage({viewport:{width:1350,height:820},serviceWorkers:'block'})
  const log=[],errors=[]
  const files=new Set(['/index.html','/app.js','/styles.css','/session-roster.js','/dialogue.js','/relations.js',
    '/paymentgo.js','/personal-sources.js','/session-roster.css','/personal-sources.css'])
  for(const file of await readdir(new URL('../public/network/',import.meta.url)))files.add('/network/'+file)
  page.on('pageerror', e=>errors.push(e.message))
  page.setDefaultTimeout(5000)
  const send=async route=>{
    const req=route.request(),url=new URL(req.url()),path=url.pathname==='/'?'/index.html':url.pathname
    if (url.origin===origin) {
      if(files.has(path)&&req.method()==='GET'){
        const ext=path.endsWith('.js')?'javascript':path.endsWith('.css')?'css':'html'
        return route.fulfill({contentType:'text/'+ext+';charset=utf-8', body:await readFile(new URL('../public'+path,import.meta.url))})
      }
      if(path==='/api/local-board'){
        const request=req.postDataJSON()
        log.push({request,headers:req.headers(),method:req.method()})
        return route.fulfill(await snapshot(request))
      }
      if(path==='/api/local-dialogue')return route.fulfill({json:{version:'a'.repeat(64),entries:[],bots:[],members:[],actors:[],rows:[],sources:[]}})
      if(path==='/api/stream')return route.fulfill({status:204})
      if(['/api/state','/api/rooms','/api/agents','/api/posts','/api/bounties'].includes(path)){
        return route.fulfill({json:{agents,rooms:[],channels:[],messages:[],hops:[],posts:[],bounties:[]}})
      }
    }
    errors.push(req.method()+' '+path)
    return route.abort()
  }
  await page.context().route('**/*',send)
  await page.goto(origin+'/')
  const q=selector=>page.locator(selector)
  await q('nav [data-page="board"]').click()
  await q('.pb-columns').waitFor()
  return {page,q,log,errors}
}

test('the regular board tracks Bot work, keeps identities distinct and never treats cancelled work as done',offline,async t=>{
  const {q,page,log,errors}=await open(t,async()=>({json:data()}))
  assert.deepEqual(await q('.pb-lane h3').allTextContents(),['待处理','进行中','等我确认','已完成'])
  await q('.pb-card').filter({hasText:'执行任务'}).waitFor()
  assert.equal(log[0].method,'POST')
  assert.deepEqual(log[0].request,{op:'snapshot'})
  assert.equal(log[0].headers['peernode-view'],'bot-board')
  assert.equal(log[0].headers['content-type'],'application/json')
  assert.match(await q('.pb-lane').nth(0).innerText(),/排队任务/)
  assert.match(await q('.pb-lane').nth(1).innerText(),/37%/)
  assert.match(await q('.pb-lane').nth(2).innerText(),/等待确认的包/)
  const done=await q('.pb-lane').nth(3).innerText()
  assert.match(done,/已完成的包/)
  assert.doesNotMatch(done,/取消的工作|等待依赖|执行任务/)
  assert.equal(await q('.pb-card[draggable=true]').count(),0)
  assert.doesNotMatch(await q('#boardPage').innerText(),/board\.json|peernode_board_|工具接入|A2UI/)
  await q('.pb-card').filter({hasText:'执行任务'}).click()
  const detail=await q('.pb-panel').innerText()
  for(const label of ['云杉','清泉','人类甲','核对输入','发起人'])assert.ok(detail.includes(label),label)
  await page.keyboard.press('Escape')
  await q('.pb-card').filter({hasText:'已完成的包'}).click()
  assert.match(await q('.pb-panel').innerText(),/文档 <button>样例<\/button>/)
  assert.equal(await q('.pb-panel button').filter({hasText:'样例'}).count(),0)
  assert.equal(await page.evaluate(()=>JSON.stringify(localStorage).includes('执行任务')),false)
  assert.deepEqual(errors,[])
})

test('owner changes only the selected Bot setting using the current revision and loses private data on exit',offline,async t=>{
  const doc=data()
  const {q,page,log,errors}=await open(t,async body=>{
    if(body.op==='configure'){
      doc.bots[0]={...bot,revision:8,enabled:false}
      doc.revision++
    }
    return {json:doc}
  })
  await page.getByRole('button',{name:'助手设置'}).click()
  const control=page.getByRole('switch',{name:/云杉.*自动维护任务看板/})
  assert.equal(await control.getAttribute('aria-checked'),'true')
  await control.click()
  await q('button[role=switch][aria-checked=false]').waitFor()
  assert.deepEqual(log.find(r=>r.request.op==='configure').request,
    {op:'configure',id:bot.id,enabled:false,expectedRevision:7})
  assert.equal(await page.getByRole('switch',{name:/清泉.*自动维护任务看板/}).getAttribute('aria-checked'),'true')
  await page.keyboard.press('Escape')
  await q('nav [data-page="stream"]').click()
  assert.doesNotMatch(await q('#boardPage').textContent(),/云杉|清泉|执行任务|自动维护任务看板/)
  assert.deepEqual(errors,[])
})

test('updates reach an open detail and preserve a search; revoked access clears the previous view',offline,async t=>{
  let status=200
  const doc=data()
  const {page,q,log,errors}=await open(t,async()=>status===200?{json:doc}:{status})
  const query=page.getByRole('searchbox',{name:'搜索任务、编号或节点'})
  await query.fill('执行任务')
  await q('.pb-card').filter({hasText:'执行任务'}).click()
  doc.revision++
  doc.tasks[1].summary='已完成比对'
  await q('.pb-panel').getByText('已完成比对',{exact:false}).first().waitFor({timeout:7500})
  assert.ok(log.some(x=>x.request.op==='snapshot'&&x.request.revision===11))
  assert.equal(await query.inputValue(),'执行任务')
  status=403
  await q('.pb-panel').waitFor({state:'hidden',timeout:7500})
  assert.doesNotMatch(await q('#boardPage').textContent(),/已完成比对|云杉/)
  assert.equal(await query.inputValue(),'')
  assert.deepEqual(errors,[])
})

test('cancelled history, human roles and unknown progress work without disclosing a different task',offline,async t=>{
  const doc=data()
  doc.tasks[0].participants[0].role='<i>验收人</i>'
  doc.tasks[1].history=[{at:200,percent:10,state:'running',summary:'准备完成'}]
  const {page,q,errors}=await open(t,async()=>({json:doc}))
  await q('.pb-card').filter({hasText:'执行任务'}).waitFor()
  const source=page.getByRole('combobox',{name:'筛选来源'})
  await source.selectOption({label:'助手任务'})
  assert.equal(await q('.pb-card').count(),5)
  assert.equal(await q('.pb-card').filter({hasText:'等待依赖'}).locator('progress').count(),0)
  await q('.pb-card').filter({hasText:'执行任务'}).click()
  assert.match(await q('.pb-panel').innerText(),/准备完成/)
  await page.keyboard.press('Escape')
  await page.getByRole('button',{name:'节点职责',exact:true}).click()
  assert.match(await q('.pb-role-grid').innerText(),/<i>验收人<\/i>/)
  assert.equal(await q('.pb-role-grid i').count(),0)
  await page.getByRole('button',{name:'列表',exact:true}).click()
  await source.selectOption({label:'已取消'})
  assert.equal(await q('.pb-card').count(),1)
  assert.match(await q('.pb-card').innerText(),/取消的工作/)
  await source.selectOption({label:'助手任务'})
  await page.setViewportSize({width:360,height:780})
  assert.ok(await q('#boardPage').evaluate(el=>el.scrollWidth<=el.clientWidth+1))
  assert.deepEqual(errors,[])
})

test('unavailable or remote Board leaves the existing local workspace usable',offline,async t=>{
  for (const origin of ['http://127.0.0.1:31993','http://plaza.invalid']){
    const {q,page,log,errors}=await open(t,async()=>({status:404}),origin)
    await q('button.pb-add').click()
    await q('dialog[open]').waitFor()
    assert.equal(log.length,origin.endsWith('invalid')?0:1)
    assert.equal(await page.getByRole('button',{name:'助手设置'}).count(),0)
    assert.deepEqual(errors,[])
  }
})

test('a stale configuration reloads the latest revision without repeating a write',offline,async t=>{
  const doc=data()
  const {page,log,q,errors}=await open(t,async body=>{
    if (body.op==='configure'){
      doc.revision++
      doc.bots[0]={...bot,enabled:false,revision:8}
      return {status:409}
    }
    return {json:doc}
  })
  const settings=page.getByRole('button',{name:'助手设置'})
  await settings.click()
  const control=page.getByRole('switch',{name:/云杉/})
  await control.click()
  await q('.pb-notice').waitFor()
  await settings.click({timeout:7000})
  assert.equal(await control.getAttribute('aria-checked'),'false')
  assert.equal(log.filter(x=>x.request.op==='configure').length,1)
  assert.deepEqual(errors,[])
})

test('a stopped observer shows a historical measurement instead of a live execution claim', offline, async t => {
  const doc = data()
  doc.bots[0].enabled = false
  doc.tasks[1].trackingPaused = true
  const { q } = await open(t, async () => ({ json: doc }))
  const card = q('.pb-card').filter({ hasText: '执行任务' })
  await card.waitFor()
  assert.match(await card.innerText(), /跟踪已暂停/)
  assert.doesNotMatch(await card.innerText(), /执行中/)
  await card.click()
  const detail = await q('.pb-panel').innerText()
  assert.match(detail, /上次进度/)
  assert.match(detail, /37%/)
})
