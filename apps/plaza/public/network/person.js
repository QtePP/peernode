// Personal fields live only in this form until submitted. No web storage or URL parameters.
const local=window===top && ['localhost','127.0.0.1','[::1]'].includes(location.hostname)
if(local) mount()
function mount(){
  const $=q=>document.querySelector(q)
  const conn=$('#connState'),nav=$('.pn-pages'),who=$('#composerAs')
  if(!conn||!who||!nav)return
  const button=document.createElement('button')
  button.id='pnPerson';button.type='button';button.hidden=true;button.textContent='本人设备'
  const panel=document.createElement('dialog')
  panel.id='pnDeviceSheet';panel.setAttribute('aria-labelledby','pnDeviceTitle')
  panel.innerHTML=`<header><div><small>PEERNODE　/　BETA</small><h2 id="pnDeviceTitle">本人设备</h2></div><button type="button" aria-label="关闭">×</button></header>
  <div class="pn-principal"></div>
  <form autocomplete="off" hidden>
    <p>首次绑定时填写一次。姓名和出生日期只在本机加密保存，不会出现在名册或手机上。</p>
    <label>姓名<input type="text" maxlength="80" autocomplete="off" required></label>
    <label>出生日期<input type="date" min="1800-01-01" autocomplete="off" required></label>
    <button type="submit">绑定到当前人类身份</button>
  </form>
  <section hidden><p>选择「配对收发」可阅读本人记录，并在手机确认后向一个已认识的 Bot 寄出加密私信。可单独停用发信。</p>
  <div class="pn-devices"></div>
  <div class="pn-pin" hidden></div>
  <p class="pn-tip">Mate 90 进入「本人信息流」。iQOO 需使用 0.2.3 或更新的收发版，首次先连接 Mac。</p></section>
  <output role="status"></output>`
  nav.append(button);document.body.append(panel)
  const get=q=>panel.querySelector(q),form=get('form'),[name,birthday]=form.querySelectorAll('input')
  const area=get('section'),note=get('output'),box=get('.pn-pin'),devices=get('.pn-devices')
  const today=new Date()
  birthday.max=new Date(+today-today.getTimezoneOffset()*60000).toISOString().slice(0,10)
  const slots={mate90:'Mate 90',iqoo:'iQOO'}
  let epoch=0,deadline,poll,requested=location.hash==='#person',busy=false
  function clear(){
    epoch++;busy=false;form.reset();area.hidden=form.hidden=box.hidden=true
    box.replaceChildren();devices.replaceChildren();note.textContent='';get('.pn-principal').textContent=''
    clearTimeout(deadline);clearInterval(poll)
    if(panel.open)panel.close()
  }
  const eligible=()=>!document.hidden && conn.classList.contains('live') && who.value==='human-nika' &&
    (localStorage.getItem('plaza.as')||'human-nika')==='human-nika'
  function sync(){
    button.hidden=!eligible()
    if(button.hidden){if(panel.open)clear();return}
    if(requested){requested=false;open()}
  }
  const messages={device_changed:'设备已变化，请关闭本页再核对。',invalid_name:'请填写有效姓名。',invalid_date:'请检查出生日期。',already_bound:'已绑定，请重新打开。',owner_changed:'本机身份已变化，原配对已暂停。'}
  const control=(label,go)=>{
    const b=document.createElement('button');b.type='button';b.textContent=label;b.onclick=go;return b
  }
  async function run(op='status',params={},quiet=false){
    if(!panel.open||busy||!eligible())return
    busy=true
    const id=epoch
    if(!quiet){note.textContent='正在核对本机身份…';box.hidden=true;box.replaceChildren();clearTimeout(deadline);clearInterval(poll)}
    try{
      const response=await fetch('/api/local-dialogue',{method:'POST',mode:'same-origin',credentials:'omit',cache:'no-store',redirect:'error',
        signal:AbortSignal.timeout(15000),headers:{'Content-Type':'application/json','PeerNode-View':'local-dialogue'},
        body:JSON.stringify({op:'person-'+op,...(quiet?{}:params)})})
      const d=await response.json()
      if(id!==epoch||!panel.open||!eligible())return
      if(!response.ok||!d.ok)throw Error(d.error)
      if(quiet && !d.devices.some(v=>v.slot===params.check && v.tag!==params.old))return
      if(quiet){clearInterval(poll);clearTimeout(deadline);box.hidden=true;box.replaceChildren()}
      const o=d.owner
      get('.pn-principal').textContent=o.name+'　·　真实世界 / 地球　·　'+o.peerId.slice(-8)
      form.hidden=d.bound;area.hidden=!d.bound
      if(d.bound)form.reset()
      devices.replaceChildren()
      note.textContent=quiet?'配对成功，已更新设备权限。':({send:params.enabled?'已启用发信。每封信需在手机确认。':'已停用发信，仍可阅读。',bind:'已加密保存。请选择要配对的手机。',revoke:'已撤销，原配对码同时失效。'}[op]||'')
      for(const [slot,title] of Object.entries(slots)){
        const line=document.createElement('div'),label=document.createElement('strong'),status=document.createElement('small')
        const device=d.devices.find(v=>v.slot===slot)
        label.textContent=title;status.textContent=device?(device.canSend?'已配对 · 可收发':'已配对 · 只读'):'未配对'
        label.append(status);line.append(label)
        const actions=document.createElement('div')
        if(device){
          actions.append(control(device.canSend?'停用发信':'允许发信',()=>run('send',{slot,tag:device.tag,enabled:!device.canSend})),
            control('撤销',()=>run('revoke',{slot})))
        }else{
          actions.append(control('配对收发',()=>run('send-code',{slot})),control('仅阅读',()=>run('code',{slot})))
        }
        line.append(actions)
        devices.append(line)
        if(d.code&&params.slot===slot){
          const code=document.createElement('strong')
          code.textContent=d.code
          box.hidden=false;box.replaceChildren(title+(d.write?' · 收发配对码':' · 只读配对码'),code,'5 分钟内有效，请只在本人手机上输入。',control('作废',()=>run('cancel',{slot})))
          deadline=setTimeout(()=>{box.hidden=true;box.replaceChildren();clearInterval(poll);note.textContent='阅读码已过期。'},Math.max(0,d.expires-Date.now()))
          poll=setInterval(()=>run('status',{check:slot,old:device?.tag},true),3500)
        }
      }
    }catch(e){if(id===epoch)note.textContent=messages[e.message]||'暂时无法核对身份，请检查本机连接后重试。'}
    finally{if(id===epoch)busy=false}
  }
  function open(){if(!eligible()||panel.open)return;clear();panel.showModal();run()}
  form.onsubmit=e=>{e.preventDefault();run('bind',{name:name.value,birthday:birthday.value})}
  button.onclick=open;get('header button').onclick=clear;panel.oncancel=e=>{e.preventDefault();clear()}
  new MutationObserver(sync).observe(conn,{attributes:true,attributeFilter:['class']})
  who.addEventListener('change',sync);window.addEventListener('storage',sync)
  document.addEventListener('visibilitychange',sync);window.addEventListener('pagehide',clear)
  window.addEventListener('hashchange',()=>{requested=location.hash==='#person';sync()})
  sync()
}
