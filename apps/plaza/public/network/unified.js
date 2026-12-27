// Local owner view. Do not persist the index, a draft or the selected identity.
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c])
const options={
  tasks:[['','全部来源'],['project','项目任务'],['paymentgo','PaymentGo · 合成'],['run','专用工单'],['receipts','有关联记录']],
  people:[['','全部成员'],['team','工程师'],['runtime','运行端'],['unbound','待核对'],['online','中继在线']],
  receipts:[['','全部回执'],['pending','待签收'],['executed','有执行记录'],['answered','有直接回复'],['unlinked','未关联任务'],['public','公开发布']]
}
const words={project:'项目',paymentgo:'PaymentGo',run:'运行记录',direct:'定向通信',individual:'个体委托',duplex:'会话唤醒',order:'角色工单',public:'公开消息'}
const modes={verified:'地址已核实',conflict:'地址冲突',unbound:'未绑定'}
const boards={signed:'已绑定签名',absent:'未列入',unknown:'未核实','via-swarm':'普通工蜂'}
const technical={sdk:'SDK 回执',pong:'PONG 连通回执',technical:'协议回执',bridge:'桥接回执'}
const pad=x=>String(x).padStart(2,'0')
function time(n,full=false){
  if(!Number.isSafeInteger(n)||n<1)return '—'
  const t=new Date(n)
  return pad(t.getMonth()+1)+'/'+pad(t.getDate())+' '+pad(t.getHours())+':'+pad(t.getMinutes())+(full?':'+pad(t.getSeconds()):'')
}
const svg=path=>'<svg aria-hidden="true" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linejoin="round" stroke-linecap="round"><path d="'+path+'"/></svg>'
const icons={
  tasks:svg('M7 5H4v15h16V5h-3 M8 3h8v4H8z M8 13l3 3 5-6'),
  people:svg('M12 16c0-3-9-3-9 0v3h10M5 8a3 3 0 1 0 6 0a3 3 0 1 0-6 0M15 5a3 3 0 1 1 0 6m1 3q5 0 5 4v1h-4'),
  receipts:svg('M3 5h18v14H3zM3 6l9 7 9-7 M12 16h5'),
  refresh:svg('M4 11a8 8 0 0 1 14-4l2 2m0-5v5h-5m5 4a8 8 0 0 1-14 4l-2-2m5 0H4v5'),
  find:svg('M16 9a7 7 0 1 1-14 0a7 7 0 1 1 14 0m-2 5 7 7'),
  back:svg('M20 12H4l7-7m-7 7 7 7')
}
const pair=r=>(r.from||'未关联发件人')+(r.mode==='public'?' · 公开发布':' → '+(r.to||'未关联收件人'))
const exec=r=>({done:'执行完成',active:'执行中',blocked:'执行受阻'})[r.execution]||'执行未核实'
const delivery=r=>r.mode==='public'?'公开发布':r.ackedAt?'收件已签收':r.deliveredAt?'待签收':'投递未核实'
function summary(r){
  if(r.mode==='public')return '公开发布'
  if(r.ambiguous)return '回复待核对'
  if(r.execution==='blocked')return '执行受阻'
  if(r.replySeq)return r.replyAckedAt?'回程已签收':'有直接回复'
  if(r.execution)return exec(r)
  return delivery(r)
}
const flag=(text,tone='')=>'<span class="uw-flag '+tone+'">'+esc(text)+'</span>'
const row=(key,value)=>'<dt>'+esc(key)+'</dt><dd>'+esc(value)+'</dd>'
const tone=r=>r.execution==='blocked'||(!r.ackedAt&&r.deliveredAt)?'amber':r.execution==='done'||r.replyAckedAt?'green':''
const missingLabel='未知'
const jobStages={delivered:'已投递',notified:'已通知原会话',running:'原会话执行中',replied:'已回复，待核验',verified:'执行结果已核实',held:'等待核对'}
const positive=n=>Number.isSafeInteger(n)&&n>0
const nonempty=s=>typeof s==='string'&&s.trim().length>0
function jobView(r){
  const j=r?.job
  if(!j||!Object.hasOwn(jobStages,j.stage))return ''
  const x=j.result
  const valid=j.stage==='verified'&&j.nativeVerified===true&&x&&nonempty(x.phase)&&nonempty(x.health)&&
    typeof x.same==='boolean'&&positive(x.replySeq)&&positive(x.technicalSeq)&&x.replySeq!==x.technicalSeq&&
    Number.isSafeInteger(x.elapsedMs)&&x.elapsedMs>=0&&nonempty(x.advice)
  const stage=j.stage==='verified'&&!valid?'held':j.stage
  const status='<div class="uw-job-head"><strong>'+esc(j.title)+'</strong><span data-job-stage="'+stage+'">'+jobStages[stage]+'</span></div>'
  const a=valid&&j.audit
  const seconds=v=>(v/1000).toFixed(3)+' 秒'
  const metrics=a?'<dl>'+row('本单原生执行',a.model+' · 第 '+a.turn+' 轮')+
    row('入库至启动',a.startDelayMs+' 毫秒')+row('原会话耗时',seconds(a.nativeMs))+
    row('入库至回程签收',seconds(a.endToEndMs))+
    (a.recovered?row('回执情况','原单恢复 · 一次执行、一次回信'):'')+'</dl>':''
  const output=valid?'<div data-job-result>'+metrics+'<dl>'+row('业务阶段',x.phase)+row('任务状态',x.health)+
    row('输入投影',x.same?'一致':'不一致')+row('业务直回','#'+x.replySeq)+row('技术回执','#'+x.technicalSeq)+
    row('原业务回信用时',x.elapsedMs+' 毫秒')+'</dl><b>处置建议</b><p>'+esc(x.advice)+'</p></div>':
    '<p>请刷新协作台核对原信进度，勿重复派单。</p>'
  return '<section class="uw-job">'+status+'<small>'+esc(j.id)+' · 原信 #'+esc(r.seq)+' · '+time(j.jobAt,true)+'</small>'+
    (j.note?'<p>'+esc(j.note)+'</p>':'')+output+'</section>'
}
const ownerOnly='请回到本机本人视图核对身份。'
function steps(r){
  const entries=[
    ['中继入库',r.at,words[r.kind]||'消息',true],
    [delivery(r),r.ackedAt||r.deliveredAt,r.mode==='public'?'没有定向收件人':r.ackedAt?'已收到签收凭证':r.deliveredAt?'已投递到指定信箱':'等待投递凭证',!!r.ackedAt],
    [exec(r),r.executedAt,r.source==='orders'?'本机工单与执行记录匹配':r.source==='turns'?'中继处理轮记录':'缺少可核对的执行记录',r.execution==='done'],
  ]
  const audit=r.job?.nativeVerified&&r.job?.stage==='verified'&&r.job?.audit
  if(audit){
    entries.splice(1,2,
      ['原会话启动',audit.startedAt,'按本笔已授权的地址与任务唤醒',true],
      ['执行完成',audit.endedAt,'核对原生模型回合，未重复执行',true],
      [delivery(r),r.ackedAt,audit.recovered?'首次校验暂停，原单恢复后提交回执':'中继已确认提交',true])
  }
  if(r.receiptSeq)entries.push([(technical[r.receiptKind]||'技术回执')+' #'+r.receiptSeq,r.receiptAt,'单独记录，不计作业务回复',true])
  entries.push([r.replySeq?'直接回复 #'+r.replySeq:r.ambiguous?'多条回复待核对':'尚无直接回复',r.replyAt,r.replySeq?'原信、方向与收件地址吻合':'等待唯一的反向关联',!!r.replySeq])
  if(r.replySeq)entries.push([r.replyAckedAt?'回程已签收':'回程待签收',r.replyAckedAt,r.replyExecution==='done'?'原发件端另有处理记录':'签收与后续处理分别核实',!!r.replyAckedAt])
  return '<ol class="uw-steps">'+entries.map(([title,at,hint,ok])=>
    '<li class="'+(ok?'confirmed':'')+'"><b>'+esc(title)+'</b><time>'+time(at,true)+'</time><p>'+esc(hint)+'</p></li>').join('')+'</ol>'
}
const routePattern=/^#work(?:\/(tasks|people|receipts)(?:\/([a-zA-Z0-9_:-]{1,64}))?)?$/
export function mountWorkspace({root,nav,owner,card,canCard,payment,stream,board}){
  const local=window===window.top&&location.protocol==='http:'&&['localhost','127.0.0.1','[::1]'].includes(location.hostname)
  const $=q=>root.querySelector(q)
  nav.hidden=!local
  root.hidden=true
  const narrow=matchMedia('(max-width: 760px)')
  let tab='tasks',selection='',filter='',search='',expanded=false,limit=60
  let model=null,active=false,controller=null,epoch=0,holder=null,proof=null,notice='',busy=false,failed=false
  let people=[],receipts=new Map(),members=new Map(),tasks=new Map()
  // An unconfirmed response is never permission to repeat the same job.
  // Keep only its identifier in this page, not the preview or result.
  const attempted=new Set()
  let review=null,expiry
  function clearOffer(){
    review=null
    clearTimeout(expiry)
  }
  function availableOffer(t){
    const o=model?.offer
    if(!o||!t||t.ref!==o.ref||!nonempty(t.revision)||t.revision!==o.revision||
       model.tasks.filter(i=>i.ref===o.ref).length!==1||!nonempty(o.id)||!/^PN-ENG-[A-Za-z0-9_-]{1,80}$/.test(o.id)||
       ![o.title,o.sender,o.summary].every(nonempty)||!positive(o.until)||o.until<=Date.now()||
       !/^[a-f0-9]{12}$/.test(o.memberId)||model.receipts.some(r=>r.job?.id===o.id))return null
    const target=members.get(o.memberId)
    if(target?.binding!=='verified'||!model.members.includes(target)||!nonempty(target.name)||
       !/^n_[\w-]{43}$/.test(target.address)||people.filter(m=>m.id===o.memberId||m.address===target.address).length!==1)return null
    return {o,target}
  }
  function dispatchView(t){
    const available=availableOffer(t)
    if(!available)return ''
    const {o,target}=available
    if(attempted.has(o.id))return '<p>派单状态待核对，请先查原编号 '+esc(o.id)+'，勿重发。</p>'
    clearTimeout(expiry)
    expiry=setTimeout(()=>{
      if(active&&tab==='tasks'&&selection===t.ref&&model?.offer===o&&!busy){
        clearOffer()
        notice='本次授权已过期，未派单。'
        details(t)
      }
    },Math.min(2147483647,o.until-Date.now()+1))
    if(review?.o!==o)return '<section class="uw-job"><div class="uw-job-head"><strong>'+esc(o.title)+'</strong>'+
      '<button type="button" class="uw-primary" data-dispatch>预览派单</button></div>'+
      '<small>仅此一笔 · '+esc(target.name)+' · 授权截至 '+time(o.until,true)+'</small></section>'
    return '<section class="uw-job"><h3>确认本次派单</h3><dl>'+row('编号',o.id)+row('任务',o.title)+
      row('来源',t.id+' · 版本 '+o.revision)+row('发件方',o.sender)+row('工程师',target.name+' · '+target.id)+
      row('有效期至',time(o.until,true))+'</dl><b>任务内容</b><p class="uw-scope">'+esc(o.summary)+'</p>'+
      '<p>确认后将向指定工程师投递一次，并请求唤醒原会话。</p>'+
      '<button type="button" class="uw-primary" data-confirm-dispatch>确认派单</button> '+
      '<button type="button" data-cancel-dispatch>取消</button></section>'
  }
  function dispatch(confirm){
    if(tab!=='tasks'||!active||!local||!holder||owner()!==holder||busy||document.hidden)return
    const task=tasks.get(selection)
    const available=availableOffer(task)
    if(!available||attempted.has(available.o.id)){clearOffer();details(task);return}
    const {o,target}=available
    if(!confirm){
      review={o,target,holder,task};proof=null;notice=''
      details(task);$('[data-cancel-dispatch]')?.focus()
      return
    }
    if(review?.o!==o||review.target!==target||review.holder!==holder||review.task!==task)return
    attempted.add(o.id)
    clearOffer()
    void call({op:'dispatch',ref:o.ref,recipient:o.memberId,job:o.id,taskRevision:o.revision})
    details(task)
  }
  const key=item=>tab==='tasks'?item.ref:tab==='people'?item.id:String(item.seq)
  const person=id=>members.get(id)?.name||missingLabel
  const listed=()=>tab==='people'?people:model[tab]
  const manual=t=>(model.links||[]).filter(l=>l.ref===t.ref)
  const autoTask=r=>model.tasks.find(t=>t.seqs.includes(r.seq))
  const tagged=r=>(model.links||[]).filter(l=>l.seq===r.seq)
  function visible(item){
    if(filter){
      if(tab==='people'){
        if(filter==='team'&&!model.members.includes(item)||filter==='runtime'&&!model.runtimes.includes(item)&&!item.displayOnly||
          filter==='unbound'&&item.binding==='verified'||filter==='online'&&item.online!==true)return false
      }else if(tab==='tasks'){
        if(filter==='receipts'?!item.seqs.length&&!manual(item).length:item.source!==filter)return false
      }else if((filter==='answered'&&!item.replySeq)||(filter==='pending'&&(!item.deliveredAt||item.ackedAt))||
        (filter==='executed'&&!item.execution)||(filter==='unlinked'&&(autoTask(item)||tagged(item).length))||
        (filter==='public'&&item.mode!=='public'))return false
    }
    const q=search.trim().toLocaleLowerCase()
    if(!q)return true
    if(tab==='receipts'&&/^#?\d+$/.test(q))return [item.seq,item.replySeq,item.receiptSeq].includes(Number(q.replace('#','')))
    const values=tab==='people'?[item.name,item.role,item.runtime,modes[item.binding],boards[item.board],...(item.previousNames||[])]:
      tab==='tasks'?[item.id,item.title,item.label,item.summary,item.next,...item.roles.flatMap(r=>[r.role,r.name])]:
      [item.from,item.to,item.kind,item.taskId,summary(item),exec(item)]
    return values.filter(Boolean).some(v=>String(v).toLocaleLowerCase().includes(q))
  }
  function listRow(item){
    let title,sub,mark
    if(tab==='tasks'){
      const n=item.seqs.length+manual(item).length
      title=item.title
      sub=words[item.source]+' · '+item.id+(n?' · '+n+' 笔':'')
      mark=flag(item.label,item.status==='done'?'green':['paused','review','attention'].includes(item.status)?'amber':'')
    }else if(tab==='people'){
      title=item.name
      sub=item.displayOnly?item.runtime+' · 名册参考':item.previousNames?item.runtime:item.runtime+' · '+item.role
      mark=item.binding!=='verified'?flag(modes[item.binding],'amber'):flag(item.online?'中继在线':'已核实',item.online?'green':'')
    }else{
      title='#'+item.seq+'  '+pair(item)
      sub=time(item.at)+' · '+(item.taskId||words[item.kind]||'往来')
      mark=flag(summary(item),tone(item))
    }
    return '<button type="button" class="uw-entry" data-item="'+esc(key(item))+'" aria-current="'+(selection===key(item))+'"><span>'+esc(title)+'</span>'+mark+'<small>'+esc(sub)+'</small></button>'
  }
  const traceButton=(r,label='')=>r?'<button type="button" class="uw-trace" data-trace="'+r.seq+'"><b>#'+r.seq+
    '</b><span>'+esc(pair(r))+'<small>'+time(r.at)+(label?' · '+esc(label):'')+'</small></span>'+flag(summary(r),tone(r))+'<i>›</i></button>':''
  const jump=(attr,id,label)=>'<button type="button" class="uw-link" data-'+attr+'="'+esc(id)+'">'+esc(label)+' <span>›</span></button>'
  function taskView(t){
    const linked=manual(t)
    const assignees=t.roles.map(a=>'<li>'+(a.member?jump('person',a.member,a.name):'<b>'+esc(a.name)+'</b>')+'<span>'+esc(a.role)+'</span></li>').join('')
    const jobs=t.seqs.map(seq=>jobView(receipts.get(seq))).join('')
    const native=t.seqs.map(s=>traceButton(receipts.get(s))).join('')
    const tags=linked.map(l=>traceButton(receipts.get(l.seq))+
      '<div class="uw-tag"><span>本人标注</span><button data-remove="'+l.seq+'" aria-label="取消关联 #'+l.seq+'">取消关联</button></div>').join('')
    const form=!t.revision||model.links===null?'':proof?
      '<div class="uw-confirm"><b>原信 #'+proof.seq+' · '+esc(pair(receipts.get(proof.seq)))+'</b><p>仅更改本机标注。任务状态和签收记录保持原样。</p><button class="uw-primary" data-confirm>'+ (proof.op==='attach'?'确认关联':'确认取消')+'</button><button data-cancel>返回</button></div>':
      '<form class="uw-attach"><label>关联原信编号<input aria-label="关联原信编号" name="seq" inputmode="numeric" maxlength="16" placeholder="如 700" required></label><button>核对编号</button></form>'
    return '<header><span>'+esc(words[t.source])+' · '+esc(t.id)+'</span>'+flag(t.label)+'</header><h2>'+esc(t.title)+'</h2><p class="uw-intro">'+esc(t.summary)+'</p>'+
      '<dl>'+row(t.status==='done'?'结果':'进度',t.next)+row('更新',time(t.updatedAt,true))+'</dl>'+
      dispatchView(t)+jobs+
      (t.synthetic?'<button data-payment class="uw-primary">打开 PaymentGo 任务</button>':'')+
      (assignees?'<h3>分工</h3><ul class="uw-roles">'+assignees+'</ul>':'')+
      '<h3>关联回执 <small>'+esc(t.seqs.length+linked.length)+'</small></h3>'+
      (native+tags||'<p>尚无已核实的原信关联。</p>')+form
  }
  function memberView(m){
    const confirmed=m.binding==='verified'&&m.address
    if(m.displayOnly)return '<header><span>'+esc(m.runtime)+'</span>'+flag('名册参考')+'</header><h2>'+esc(m.name)+'</h2>'+
      '<dl>'+row('签名地址',esc(m.address.slice(0,12))+'…')+row('原登记名',esc(m.previousNames?.[0]||missingLabel))+'</dl>'+
      '<p class="uw-hint">仅显示已有身份。此处不开放收发或执行权限。</p>'
    const related=model.tasks.filter(t=>t.roles.some(a=>a.member===m.id))
    const mail=model.receipts.filter(r=>r.fromId===m.id||r.toId===m.id)
    return '<header><span>'+esc(m.runtime)+'</span>'+flag(modes[m.binding],confirmed?'green':'amber')+'</header><h2>'+esc(m.name)+'</h2><p class="uw-intro">'+esc(m.role)+'</p>'+
      '<dl>'+row('签名地址',confirmed?m.address.slice(0,12)+'…':'未核实')+row('项目名册',boards[m.board]||missingLabel)+
      row('中继租约',m.online===null?missingLabel:m.online?'有效':'未见有效租约')+
      row('原生父级',person(m.nativeParent))+row('登记人',person(m.registrar))+row('已证实创建者',person(m.creator))+row('队长',person(m.teamLead))+'</dl>'+
      (confirmed&&canCard(m.address)?'<button type="button" class="uw-primary" data-card>核对名片与写信</button>':'')+
      '<p class="uw-hint">登记与在线状态不会授予执行权。</p>'+
      (related.length?'<h3>项目分工</h3>'+related.map(t=>jump('task',t.ref,t.title)).join(''):'')+
      '<h3>相关往来 <small>'+mail.length+'</small></h3>'+(mail.slice(0,20).map(r=>traceButton(r)).join('')||'<p>当前范围内暂无关联记录。</p>')+
      (mail.length>20?jump('lookup',m.name,'搜索全部相关记录'):'')
  }
  function receiptView(r){
    const linked=autoTask(r),manuals=tagged(r).map(l=>tasks.get(l.ref)).filter(Boolean)
    const peer=id=>id&&members.has(id)?jump('person',id,person(id)):''
    return '<header><span>中继 #'+r.seq+' · '+esc(words[r.kind]||'通信')+'</span>'+flag(summary(r),tone(r))+'</header>'+
      '<h2>'+esc(pair(r))+'</h2><p class="uw-intro">'+time(r.at,true)+' · '+esc(r.mode==='private'?'签名私信':r.mode==='envelope'?'定向信封':'公开频道')+
      (r.parentSeq?' · 来源 #'+r.parentSeq:'')+'</p>'+
      '<div class="uw-peers">'+peer(r.fromId)+peer(r.toId)+'</div>'+jobView(r)+steps(r)+
      (r.mirror?'<section class="uw-mirror"><b>广场 #'+r.mirror.seq+'</b><span>'+esc(r.mirror.queued?'待取件':r.mirror.acked?'广场已签收':'观察记录')+'</span><p>广场和中继的回执分别核对。</p></section>':'')+
      '<h3>所属任务</h3>'+(linked?jump('task',linked.ref,linked.title):r.taskId?'<p>'+esc(r.taskId)+' · 任务源暂不可用</p>':'')+
      manuals.map(t=>jump('task',t.ref,t.title+' · 本人标注')).join('')+
      (!r.taskId&&!manuals.length?'<p>未关联。可在任务详情中输入原信编号添加本机标注。</p>':'')+
      '<p class="uw-hint">中继处理轮和工单记录可证明程序执行。模型使用与人工验收需另行核对。</p>'
  }
  function details(y){
    const d=$('[data-detail]')
    if(!d)return
    const entry=y?(tab==='tasks'?taskView(y):tab==='people'?memberView(y):receiptView(y)):'<p class="uw-nothing">选择一项查看详情</p>'
    d.innerHTML='<button data-back class="uw-back">'+icons.back+'返回列表</button>'+entry+'<p class="uw-note" role="status">'+esc(notice)+'</p>'
    d.scrollTop=0
    root.classList.toggle('uw-expanded',expanded&&!!y)
    for(const node of d.querySelectorAll('button,input'))node.disabled=busy
  }
  function path(){
    if(!active || !model || (selection && !/^[a-zA-Z0-9_:-]{1,64}$/.test(selection)))return
    const url='#work/'+tab+(selection?'/'+selection:'')
    if(location.hash!==url)history.replaceState(history.state,'',url)
  }
  function draw(resetScroll=false){
    if(!model)return
    clearOffer()
    const candidates=listed().filter(visible)
    let current=candidates.find(i=>key(i)===selection)
    const missing=selection&&!current
    if(!current&&!missing){selection=candidates.length?key(candidates[0]):'';current=candidates[0];proof=null}
    if(current)limit=Math.max(limit,candidates.indexOf(current)+1)
    const list=$('[data-rows]')
    list.innerHTML=candidates.length?candidates.slice(0,limit).map(listRow).join('')+(limit<candidates.length?'<button class="uw-next" data-next>显示更多</button>':''):'<p class="uw-nothing">没有匹配的记录</p>'
    if(resetScroll)list.scrollTop=0
    $('[data-size]').textContent=String(candidates.length)
    details(current)
    if(missing){
      $('[data-detail] .uw-nothing').textContent='未找到此编号的可见记录。请核对原信编号、当前身份和数据来源。'
      root.classList.toggle('uw-expanded',expanded)
    }
  }
  function render(){
    const sources=model.sources
    const warning=[]
    if(!sources.board)warning.push('项目任务源不可用')
    if(!sources.swarm)warning.push('项目名册不可用')
    if(!sources.paymentgo)warning.push('PaymentGo 不可用')
    if(!sources.directory)warning.push('部分身份待核对')
    if(!sources.gateway)warning.push('网关未确认')
    if(sources.registration===false)warning.push('自动登记需核对')
    if(sources.registration===null)warning.push('自动登记状态未知')
    if(sources.host===null)warning.push('运行时未确认')
    if(model.links===null)warning.push('本人标注暂不可用')
    if(!sources.vm||!sources.orders||!sources.duplex)warning.push('部分执行记录不可用')
    root.innerHTML='<div class="uw-wrap"><header class="uw-head"><h1>协作台</h1><span class="uw-time">'+time(model.checkedAt)+' 核对</span>'+
      (warning.length?'<span class="uw-warn" role="status">'+esc(warning.join(' · '))+'</span>':'')+
      '<button aria-label="刷新协作台" title="刷新协作台" data-refresh>'+icons.refresh+'</button></header>'+
      '<div class="uw-tabs" role="group" aria-label="协作内容">'+[['tasks','任务',model.tasks.length],['people','成员',people.length],['receipts','回执',model.receipts.length]].map(([id,name,n])=>
      '<button data-tab="'+id+'" aria-pressed="'+(tab===id)+'">'+icons[id]+name+' <small>'+n+'</small></button>').join('')+
      '<button data-board>本地看板</button></div>'+
      '<div class="uw-body"><section class="uw-master"><div class="uw-tools"><label>'+icons.find+'<input type="search" autocomplete="off" aria-label="搜索协作记录" placeholder="'+
      (tab==='receipts'?'原信或回信编号、成员':tab==='tasks'?'任务名、编号或分工':'名称、职责或运行时')+'" value="'+esc(search)+'"></label>'+
      '<div><select aria-label="筛选协作记录">'+options[tab].map(([v,name])=>'<option value="'+v+'"'+(v===filter?' selected':'')+'>'+name+'</option>').join('')+'</select>'+
      '<span>当前可见 <b data-size></b></span></div></div><div data-rows></div></section><article tabindex="-1" data-detail></article></div></div>'
    draw(true)
    const selected=$('[data-item][aria-current=true]')
    if(selected&&selected.offsetTop>$('[data-rows]').clientHeight)selected.scrollIntoView({block:'nearest'})
  }
  function goto(next,id='',q=''){
    tab=next;filter='';search=q;selection=String(id);proof=null;notice='';limit=60;expanded=!!id
    if(model){render();path()}
    if(expanded&&narrow.matches)$('[data-detail]')?.focus({preventScroll:true})
  }
  function empty(label,button=''){
    root.classList.remove('uw-expanded')
    root.innerHTML='<div class="uw-empty"><h2>'+esc(label)+'</h2>'+button+'</div>'
  }
  function reset(){
    clearOffer()
    epoch++;controller?.abort();controller=null;holder=null;model=null;busy=false;proof=null;notice='';failed=false
    people=[];receipts.clear();members.clear();tasks.clear();root.replaceChildren()
  }
  async function call(payload,dispatched=null){
    const h=owner()
    if(!h||!active||!local||busy||document.hidden)return
    clearOffer()
    const iteration=++epoch
    holder=h;busy=true
    controller=new AbortController()
    const timer=setTimeout(()=>controller?.signal===signal&&controller.abort(),14000)
    const signal=controller.signal
    if(!model)empty('正在核对本机协作数据…')
    root.setAttribute('aria-busy','true')
    try{
      const response=await fetch('/api/local-workspace',{method:'POST',mode:'same-origin',redirect:'error',cache:'no-store',
        credentials:'omit',headers:{'Content-Type':'application/json','PeerNode-View':'workspace'},body:JSON.stringify({...payload,owner:h}),signal})
      if(!response.ok)throw Error(String(response.status))
      const d=await response.json()
      if(!active||iteration!==epoch||owner()!==h||document.hidden)return
      failed=false;busy=false
      if(payload.op==='dispatch'){
        if(d.schema!=='peernode.dispatch/1'||!positive(d.seq))throw Error('unconfirmed')
        goto('receipts',d.seq)
        return call({op:'snapshot'},{job:payload.job,seq:d.seq})
      }
      if(payload.op==='prepare'){
        if(!/^[0-9a-f]{64}$/.test(d.revision))throw Error('stale')
        const {seq,ref}=payload
        if(tab!=='tasks'||selection!==ref)return
        const op=manual(tasks.get(ref)).some(l=>l.seq===seq)?'detach':'attach'
        if(op!==d.intent)throw Error('409')
        proof={seq,ref,revision:d.revision,op}
        notice='';details(tasks.get(ref));$('[data-confirm]')?.focus();return
      }
      if(d.schema!=='peernode.workspace/1'||d.grantsExecution!==false||!Array.isArray(d.tasks)||!Array.isArray(d.receipts))throw Error('unavailable')
      model=d
      people=[...d.members,...d.runtimes,...(d.displayContacts||[]).filter(p=>p.displayOnly===true&&p.grantsExecution===false)]
      members=new Map(people.map(p=>[p.id,p]))
      receipts=new Map(d.receipts.map(r=>[r.seq,r]))
      tasks=new Map(d.tasks.map(t=>[t.ref,t]))
      notice=payload.op==='attach'?'已保存本人标注。':payload.op==='detach'?'已取消关联。':''
      if(dispatched)notice='原信 #'+dispatched.seq+' 已投递。请刷新核对执行与回信。'
      proof=null;render()
    }catch(err){
      if(iteration!==epoch||!active)return
      reset();failed=true
      if(payload.op==='dispatch'||dispatched){
        const label=dispatched?'原信 #'+dispatched.seq+' 已投递，回执暂不可用':'派单结果未确认'
        empty(label+'。请先查原编号 '+esc(dispatched?.job||payload.job)+'，勿重发。','<button class="uw-primary" data-refresh>刷新记录</button>')
        return
      }
      empty(err.message==='409'?'任务或回执有变化，请重新核对':'暂时无法读取协作数据','<button class="uw-primary" data-refresh>重试</button>')
    }finally{
      clearTimeout(timer)
      if(iteration===epoch){busy=false;controller=null}
      if(iteration===epoch||!busy)root.removeAttribute('aria-busy')
    }
  }
  function sync(){
    if(!active||document.hidden)return
    const h=owner()
    if(!h||holder&&holder!==h){if(holder){search='';selection='';expanded=false;filter=''}reset();empty(ownerOnly,'<button data-stream>返回信息流</button>')}
    if(h&&!busy&&!model&&!failed)void call({op:'snapshot'})
  }
  function show(enable,hash=''){
    reset()
    active=!!enable&&local
    root.hidden=!active
    const route=routePattern.exec(hash)
    goto(route?.[1]||'tasks',route?.[2]||'')
    if(active)sync()
  }
  function prepare(seq){
    const t=tasks.get(selection)
    if(!t||!receipts.has(seq)||t.seqs.includes(seq)&&!manual(t).some(l=>l.seq===seq)){
      notice=t?.seqs.includes(seq)?'此回执已有核实关联。':'未找到可见原信，请核对编号。'
      details(t);return
    }
    void call({op:'prepare',ref:t.ref,taskRevision:t.revision,seq})
  }
  root.addEventListener('input',event=>{
    if(event.target.type!=='search'||busy||!model)return
    search=event.target.value;selection='';limit=60;proof=null;notice='';draw(true)
  })
  root.addEventListener('change',event=>{
    if(event.target.tagName!=='SELECT'||busy||!model)return
    filter=event.target.value;selection='';limit=60;proof=null;notice='';draw(true)
  })
  root.addEventListener('submit',event=>{
    event.preventDefault()
    if(!busy&&model&&event.target.matches('.uw-attach'))prepare(Number(new FormData(event.target).get('seq')))
  })
  root.addEventListener('click',e=>{
    const b=e.target.closest('button')
    if(!b||!active||busy)return
    const d=b.dataset
    if('stream' in d)return stream()
    if(!holder&&owner()&&'refresh' in d)return call({op:'snapshot'})
    if(!model||owner()!==holder)return sync()
    if('refresh'in d)return call({op:'snapshot'})
    if('board'in d)return board()
    if(d.tab)return goto(d.tab)
    if('dispatch'in d||'confirmDispatch'in d)return dispatch('confirmDispatch'in d)
    if('cancelDispatch'in d){clearOffer();details(tasks.get(selection));$('[data-dispatch]')?.focus();return}
    if('back'in d){clearOffer();expanded=false;root.classList.remove('uw-expanded');history.replaceState(history.state,'','#work/'+tab);$('[aria-current=true]')?.focus({preventScroll:true});return}
    if('next'in d){limit+=60;return draw()}
    if(d.item){
      selection=d.item;expanded=true;proof=null;notice='';draw();path()
      if(narrow.matches)$('[data-detail]').focus({preventScroll:true})
      return
    }
    if(d.trace)return goto('receipts',d.trace)
    if(d.task)return goto('tasks',d.task)
    if(d.person)return goto('people',d.person)
    if(d.lookup)return goto('receipts','',d.lookup)
    if('card'in d){
      const m=members.get(selection)
      if(m?.binding==='verified'&&m.address&&canCard(m.address))card(m.address)
    }
    if('payment'in d&&tasks.get(selection)?.source==='paymentgo')payment(tasks.get(selection).id)
    if(d.remove)prepare(Number(d.remove))
    if('cancel'in d){proof=null;details(tasks.get(selection))}
    if('confirm'in d&&proof&&proof.ref===selection)void call(proof)
  })
  function hidePrivate(){
    if(active){reset();empty('回到本机后重新核对身份')}
  }
  window.addEventListener('pagehide',hidePrivate)
  window.addEventListener('pageshow',sync)
  document.addEventListener('visibilitychange',()=>document.hidden?hidePrivate():sync())
  return {show,reset,sync,local,matches:h=>routePattern.test(h)}
}
