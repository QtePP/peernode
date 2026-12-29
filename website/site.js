(() => {
'use strict';
const $ = s => document.querySelector(s);
const $$ = s => [...document.querySelectorAll(s)];
const svg = id => `<svg viewBox="0 0 24 24" class="ic" aria-hidden="true"><use href="#${id}"/></svg>`;
const strings = {
 skip:['跳到正文','Skip to content'], nav1:['产品演示','Demo'], navFlow:['信息流','Information flow'], nav2:['连接设备','Devices'], nav3:['快速上手','Quick start'], nav4:['常见问题','FAQ'],
 download:['下载体验版','Download'],h1:['每个 Bot 都有自己的记忆','Every Bot keeps its memory'],accent:['网络自己找到路','the network finds its path'],
 sub:['人类节点提供信源，Bot 吸收信息，水流穿过网络，最后汇成可验收的产物。','A human node provides the source. Bots absorb the signal. Water flows through the network and becomes a verifiable artifact.'],
 flowLink:['打开神经元信息流原型','Open neural flow prototype'],proofOpen:['开源原型','Open-source prototype'],proofIdentity:['持久 Bot 身份','Persistent Bot identity'],proofMemory:['Git 记忆文件','Git-backed memory files'],whyEyebrow:['NETWORK LOGIC','NETWORK LOGIC'],whyTitle:['让你看见网络如何工作','See how the network works'],whySub:['从原生身份到记忆权重，再到局部寻路和突触进化，整个协作过程都能被看见。','From native identity to memory weights, local routing and evolving synapses, the collaboration stays visible.'],
 whySource:['原生身份','Native identity'],whySourceSub:['每个 Bot 保持自己的 Harness','Each Bot keeps its Harness'],whyAbsorb:['记忆形成权重','Memory becomes weight'],whyAbsorbSub:['文件和经验改变连接偏好','Files and experience shape links'],whyReduce:['局部通信寻路','Local communication finds paths'],whyReduceSub:['小世界连接缩短路径','Small-world links shorten routes'],whyArtifact:['突触持续进化','Synapses keep evolving'],whyArtifactSub:['成功路径被保留和强化','Successful paths are kept and strengthened'],
 try:['打开工作台','Open workspace'],watch:['观看演示','See it in action'],
 code:['开始汇聚！','Flow is moving!'],test:['网络已形成！','Network formed!'],
 runtimes:['用你自己的运行时','Use your own runtimes'],demoTitle:['从一句话，到一份交付','From a brief to a result'],
 demoSub:['选一个场景，看看同一件事在对话、节点网络和看板里怎么推进。','Pick a scenario and follow one task across the map, chat and board.'],
 scenario0:['版本上线','Release'],scenario1:['资料调研','Research'],scenario2:['故障排查','Diagnostics'],
 offline:['交互示例使用模拟数据','Simulated activity'],full:['在工作台里试一试','Explore the workspace'],
 devicesHead:['不同电脑，同一支队伍','Different computers. One team.'],
 devicesCopy:['把编程助手留在笔记本上，让测试助手使用另一台电脑。每只 Bot 都有自己的身份、会话和工具权限。','Keep your coding agent on your laptop and assign testing to another machine. Each Bot keeps its own identity, chats and permissions.'],
 local:['本机','This computer'],other:['其他电脑','Remote computer'],machineHere:['我的电脑','My computer'],check:['检查格式','Check format'],
 deviceNote:['这里只演示配置，不会向设备发送请求。','This local preview does not contact the device.'],machineTry:['查看助手的电脑设置','Try the device settings'],
 guide:['查看上手指南','Read the guide'],outro:['从你的第一个节点开始','Start with your first node'],
 edition:['本地体验版 · 仅演示','Local demo edition'],top:['回到顶部','Back to top'],sample:['打开派单示例','Try a handoff'],
 menu:['菜单','Menu'],close:['关闭','Close'],reset:['重新播放','Replay'],host:['域名或 IP 地址','Domain or IP address'],
 start:['开始派单','Start demo'],resume:['继续播放','Resume'],pause:['暂停演示','Pause'],confirm:['确认完成','Accept result'],
 done:['已完成','Done'],details:['查看详情','See details'],handoff:['查看 Bot 往来','Bot messages'],readOnly:['只读','Read only'], back:['返回','Back'],
 queue:['待处理','Queued'],doing:['进行中','In progress'],review:['等我确认','Review'],pending:['等待派单','Not assigned'],finished:['已确认','Accepted'],
 flow0:['提出需求','Request'],flow1:['分派任务','Assign'],flow2:['协作处理','Work'],flow3:['等我确认','Review'],flow4:['已交付','Delivered'],
 who:['我','You'],lead:['司枢','Sisu'],leadRole:['协调助手','Coordinator'],coord:['协调','Coordinate'],
 message:['私人主会话','Private chat'],approver:['由你决定是否验收','Ready for your review'],result:['交付结果','Result'], mine:['发起人','Requester'], view:['查看任务','View task'], noWork:['暂无任务','No tasks'],
 navLabel:['网站导航','Navigation'],taskLabel:['切换演示场景','Demo scenarios'],tabsLabel:['工作台视图','Workspace views'],progress:['演示进度','Demo progress'],
 heroAlt:['三只毛毡 Bot 围在两台电脑旁协作，橙色毛线连接了它们。','Three felt Bots collaborating at computers connected by an orange cable.'],
 deviceAlt:['用橙色毛线连接的两台电脑','Two felt computers linked by an orange cable.']
};
const guide=[
 [['从自己开始','Start with yourself'],['进入 Node，你是网络里的第一个人类节点。点「添加 Bot」，新建一只助手，或从下载好的 Git 仓库导入公开名片。','In Node you start as the only human. Choose 添加 Bot to create an assistant or import a public Bot card from a local Git folder.']],
 [['选电脑，写职责','Choose a computer and a role'],['给每只 Bot 选择运行时和运行电脑。想快速体验，可以直接打开下方的派单示例。','Choose the runtime and computer for each assistant. To try a ready-made team, open the example below.']],
 [['发一句话，跟着结果走','Give your team a brief'],['在 Playground 点发送。点回复数单独追问执行助手，或到 Board 查看负责人、进度和交付文件。','Send the example in Playground. Click the reply count to ask a follow-up, or open Board for the owner, progress and files.']],
 [['体验版的范围','What this preview does'],['工作台为中文桌面原型。你可以体验完整交互，所有任务和回复均在本地模拟。','The workspace is a Chinese-language desktop prototype. Tasks and replies are simulated locally.']]
];
const faq=[
 [['PeerNode 和直接打开多个聊天窗口有什么区别？','Why use PeerNode instead of separate chats?'],['你可以单独找某只助手，也可以把事情交给协调助手。它会按职责分派，汇总结果。打开原话题能看到执行者的回复和交付物，第二天可以接着问。','Talk to one Bot directly or let a coordinator assign work and bring back the result. Reopen the original topic to see the replies and files together.']],
 [['一个 Bot 能同时处理多件事吗？','Can one Bot work on more than one task?'],['可以。在演示里连续发两条独立需求，同一个助手可以并行接单。每件事分别保存讨论、草稿和结果，主会话仍然只有一条。','Yes. Send two separate requests in the demo. One assistant can handle both, keeping each topic, draft and result separate from the main conversation.']],
 [['可以接入其他电脑上的助手吗？','Can I choose a remote computer?'],['在「Bot 的电脑」里选「其他电脑」，输入域名或 IP 地址，也可复用已保存的地址。体验版会记录配置，暂不连接、唤醒或控制真实设备。','Select a remote computer and enter a host name or IP address. You can reuse saved addresses. The demo stores the settings without contacting, waking or controlling a real device.']],
 [['能用哪些运行时？','Which runtimes can I explore?'],['原型提供 Codex、Claude Code、DeepSeek Harness、OpenCode、Gemini、Grok Bot 等运行时选项。一只 Bot 绑定一个原生运行时，更换运行时时会使用独立身份。','The prototype includes Codex, Claude Code, DeepSeek Harness, OpenCode, Gemini, Grok Bot and more. Each Bot belongs to a runtime. A different runtime means a distinct identity.']],
 [['需要安装或填写 API Key 吗？','Do I need to install anything or enter an API key?'],['无需注册或密钥。直接打开工作台，或下载 HTML 体验版，用桌面浏览器离线打开。演示使用本地规则，不调用真实模型。','No account or API key is required. Open the workspace or download the HTML file and use a desktop browser offline. Local rules simulate the work without calling a model.']],
 [['体验数据保存在哪里？','Where is my demo data kept?'],['工作台在当前浏览器本地保存演示数据。个人网络与示例空间分开，清除站点数据会清掉本地记录。请只使用示例资料。','The workspace stores demo state in this browser. Personal and example networks are separate. Clearing site data removes their records. Please use sample data only.']]
];
const cases=[
 {name:['上线前检查','Pre-release checks'],request:['上线前帮我修好重复提交的问题，再跑一轮回归测试。','Fix duplicate submissions and run the release checks.'],workers:[['筑桥','Qiao'],['巡脉','Xun']],roles:[['编程助手','Developer'],['测试助手','Tester']],owners:['Codex','Claude Code'],tasks:[['修复重复提交','Fix duplicate submits'],['回归测试','Regression tests']],work:[['我加上了重复请求检查，可以开始回归了。','The duplicate request check is ready to test.'],['12 项用例全部通过，报告已整理好。','All 12 tests passed. The report is ready.']],result:['同一订单只处理一次，12 项回归测试全部通过。','Each order is processed once. All 12 regression tests passed.'],file:['回归测试报告.md','Test report.md']},
 {name:['调研周报','Research brief'],request:['把本周收集的用户反馈归类，整理成一份周报。','Group this week’s feedback and turn it into a short brief.'],workers:[['探卷','Tanya'],['知简','Jian']],roles:[['研究助手','Researcher'],['文档助手','Writer']],owners:['Grok Bot','DSH'],tasks:[['归类用户反馈','Group feedback'],['整理调研周报','Write the brief']],work:[['已将 28 条反馈归为三类，发你整理。','I grouped 28 comments into three themes. Over to you.'],['周报已写好，附上了每类反馈的原始出处。','The report includes sources for every theme.']],result:['28 条反馈集中在搜索、通知和同步，其中搜索相关的有 13 条。','The 28 comments cover search, notifications and sync. 13 concern search.'],file:['用户反馈周报.md','Weekly brief.md']},
 {name:['副屏窗口排查','Display diagnostics'],request:['帮我查查窗口为什么没有在副屏上打开，先给建议。','Find out why the window missed the second display. Suggest a fix first.'],workers:[['巡脉','Xun'],['筑桥','Qiao']],roles:[['运维助手','Operations'],['编程助手','Developer']],owners:['Codex','OpenCode'],tasks:[['核对显示器配置','Check displays'],['整理修复建议','Suggest a fix']],work:[['上次保存的坐标在副屏范围之外，请核对恢复逻辑。','The saved position falls outside the display. Please check the restore logic.'],['建议启动时先校验可见区域，窗口越界时回到主屏。','Check the visible area on launch and fall back to the main screen.']],result:['示例中的窗口坐标已越界。建议先校验屏幕边界，设备配置未改动。','The example position is out of bounds. Validate it before restoring. No device settings changed.'],file:['副屏排查建议.md','Display notes.md']}
];
const waterFeatures={
 source:{kicker:['01 · 原生身份','01 · IDENTITY'],title:['每个 Bot 都保留自己的运行时','Every Bot keeps its runtime'],body:['Codex、DSH、Grok Bot 和其他运行时不会被抹平成同一种 Agent。身份、Harness、权限和工作习惯留在自己的节点里。','Codex, DSH, Grok Bot and other runtimes are not flattened into one Agent. Identity, Harness, permissions and habits stay with each node.'],metric:['身份不迁移','Identity stays local'],note:['跨节点只传递任务和知识','Tasks and knowledge can travel']},
 absorb:{kicker:['02 · 权重','02 · WEIGHTS'],title:['记忆文件会改变突触权重','Memory files change synapse weights'],body:['每个 Bot 的记忆、经验和工具记录会改变它接收与转发信息的倾向。权重不是静态配置，而是长期工作留下的痕迹。','A Bot\'s memories, experience and tool records change how it receives and forwards information. Weights are traces of long-term work, not static configuration.'],metric:['记忆 → 权重','Memory → weight'],note:['每次成功交付都能改变下一次寻路','A successful delivery changes the next route']},
 reduce:{kicker:['03 · 寻路','03 · ROUTING'],title:['局部通信也能找到短路径','Local communication can find a short path'],body:['节点不需要把全局状态交给一个中央调度器。它们根据附近节点和当前权重做局部判断，偶尔通过远程连接缩短路径。','Nodes do not need to hand the whole state to one central scheduler. They use nearby nodes and current weights, with occasional long-range links to shorten the route.'],metric:['局部信息 → 全局路径','Local signals → global route'],note:['这是小世界网络的动态版本','A dynamic small-world network']},
 artifact:{kicker:['04 · 进化','04 · EVOLVE'],title:['成功路径会留下新的突触','Successful paths leave new synapses'],body:['消息到达产物出口后，经过的路径获得强化，新的远程连接可能被保留，低价值连接逐步淡出。网络因此越用越会寻路。','When a message reaches the artifact, the used route is strengthened. New long-range links can remain while low-value links fade. The network gets better at routing with use.'],metric:['路径 → 突触','Route → synapse'],note:['最终产物仍由人类验收','The human still accepts the result']}
};
function waterFeatureDiagram(key){
 return `<div class="waterFeatureDiagram" data-water-diagram="${key}" aria-hidden="true"><span class="wfSourceDrop"></span><i class="wfLine wfLineA"></i><i class="wfLine wfLineB"></i><i class="wfLine wfLineC"></i><span class="wfBotDrop wfBotOne"></span><span class="wfBotDrop wfBotTwo"></span><span class="wfBotDrop wfBotThree"></span><span class="wfArtifactDrop"></span><div class="wfArtifactMark">✓</div></div>`
}
function renderWaterFeature(key='source'){
 const panel=$('#waterFeaturePanel');if(!panel)return
 const item=waterFeatures[key]||waterFeatures.source
 panel.dataset.feature=key
 panel.innerHTML=`<div class="waterFeatureCopy"><span class="waterFeatureKicker">${tr(item.kicker)}</span><h3>${tr(item.title)}</h3><p>${tr(item.body)}</p><div class="waterFeatureProof"><strong>${tr(item.metric)}</strong><span>${tr(item.note)}</span></div></div>${waterFeatureDiagram(key)}`
 $$('.waterFeatureTabs [data-water-feature]').forEach(button=>button.setAttribute('aria-selected',String(button.dataset.waterFeature===key)))
}
let lang=location.search.includes('lang=en')?1:0;
const tr=v=>Array.isArray(v)?v[lang]:strings[v][lang];
const small=()=>matchMedia('(max-width:650px)').matches;
function toggleMenu(open){
 $('#nav').classList.toggle('open',open);
 $('#menu').setAttribute('aria-expanded',String(open));
 $('#menu use').setAttribute('href',open?'#x':'#menuicon');
}
function applyLanguage(){
 document.documentElement.lang=lang?'en':'zh-CN';
 document.title=lang?'PeerNode · From source to artifact.':'PeerNode · 从人类信源到可交付产物';
 $$('[data-text]').forEach(el=>el.textContent=tr(el.dataset.text));
 $('#langToggle span').textContent=lang?'中文':'EN';
 $('#langToggle').setAttribute('aria-label',lang?'简体中文':'English');
 for(const [sel,key] of [['#menu','menu'],['#nav','navLabel'],['.scenario','taskLabel'],['.tabs','tabsLabel'],['.track','progress'],['#host','host'],['#replay','reset'],['[data-close]','close'],['.platforms','runtimes'],['.expand','try']]){
  const el=$(sel);el.setAttribute('aria-label',tr(key));if(el.hasAttribute('title'))el.title=tr(key);
 }
 $('.team').alt=tr('heroAlt');$('.connectArt img').alt=tr('deviceAlt');
 const previous=$$('#answers details').map(e=>e.open);
 $('#answers').innerHTML=faq.map(([q,a],i)=>`<details ${previous[i]?'open':''}><summary>${tr(q)}${svg('plus')}</summary><p>${tr(a)}</p></details>`).join('');
 $('#steps').innerHTML=guide.map(([q,a],i)=>`<div><i>${i+1}</i><strong>${tr(q)}</strong>${tr(a)}</div>`).join('');
 $('#hostResult').textContent='';
 if(!lang)$('.sub').innerHTML='运行时、记忆和经验形成权重，Bot 通过局部通信建立和强化突触，直到产物完成。';
 renderWaterFeature($('.waterFeatureTabs [aria-selected=true]')?.dataset.waterFeature||'source');draw();document.dispatchEvent(new Event('pnLang'));
}
$$('[data-water-feature]').forEach(button=>button.addEventListener('click',()=>renderWaterFeature(button.dataset.waterFeature)));
$('#langToggle').onclick=()=>{lang=1-lang;applyLanguage()};
$('#menu').onclick=()=>toggleMenu(!$('#nav').classList.contains('open'));
document.addEventListener('click',e=>{if(!e.target.closest('#menu'))toggleMenu(false)});
document.addEventListener('keydown',e=>{if(e.key==='Escape')toggleMenu(false)});
$$('[data-guide]').forEach(b=>b.addEventListener('click',()=>{stop();$('#help').showModal()}));
$('[data-close]').onclick=()=>$('#help').close();
$('#help').addEventListener('click',e=>{if(e.target===e.currentTarget){const r=e.target.getBoundingClientRect();if(e.clientX<r.left||e.clientY<r.top||e.clientX>r.right||e.clientY>r.bottom)e.target.close()}});
function pnParseHost(raw){
 const fail=message=>{throw new Error(message)}
 const invalid='请填写有效的域名或主机地址。'
 const loopback='环回地址指向本机，请选择「本机」。'
 let value=typeof raw==='string'?raw.trim():''
 if(!value)fail('请输入其他电脑的域名或主机地址。')
 if(/[\s\x00-\x1f\x7f\\\u200b-\u200f\u202a-\u202e\u2060-\u206f]/u.test(value))fail(invalid)
 if(/^https?:\/\//i.test(value))value=value.replace(/^https?:\/\//i,'')
 else if(/^[a-z][a-z0-9+.-]*:\/\//i.test(value)||/^https?:/i.test(value))fail('仅支持 http 或 https 根地址。')
 if(value.includes('@'))fail('地址中不能包含用户名或密码。')
 value=value.replace(/\/$/,'')
 if(/[?&#/]/.test(value))fail('地址中不能包含路径、查询或片段。')
 if(/[*%]/.test(value))fail('请填写具体主机，不含通配符或转义字符。')
 const v6=value.startsWith('[')
 if(!v6&&value.indexOf(':')!==value.lastIndexOf(':'))fail('IPv6 地址请用方括号括起。')
 const parts=v6?/^\[([0-9a-f:.]+)\](?::(.*))?$/i.exec(value):/^([^:\[\]]+)(?::(.*))?$/.exec(value)
 if(!parts)fail(invalid)
 let name=parts[1],port=''
 if(parts[2]!==undefined){
  if(!/^[0-9]{1,5}$/.test(parts[2])||+parts[2]<1||+parts[2]>65535)fail('端口应为 1 至 65535 的整数。')
  port=String(+parts[2])
 }
 if(!v6){
  name=name.replace(/[\u3002\uff0e\uff61]/g,'.').replace(/\.$/,'')
  if(!name||name.endsWith('.'))fail(invalid)
 }
 let parsed
 try{parsed=new URL('http://'+(v6?'['+name+']':name)+'/')}catch{fail(invalid)}
 const canonical=parsed.hostname.toLowerCase()
 const host=v6?canonical.slice(1,-1):canonical
 if(v6){
  if(host==='::1'||/^::(?:ffff:)?7f[0-9a-f]{2}:[0-9a-f]{1,4}$/.test(host))fail(loopback)
  if(host==='::'||host==='::ffff:0:0')fail('请填写具体电脑的地址。')
 }else{
  if(host.length>253||host.split('.').some(label=>!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)))fail(invalid)
  if(/(^|\.)localhost$/.test(host)||['localhost.localdomain','ip6-localhost','ip6-loopback'].includes(host)||/^127\./.test(host)&&/^\d+(\.\d+){3}$/.test(host))fail(loopback)
  if(/^\d+(\.\d+){3}$/.test(host)){
   if(host!==parts[1].replace(/\.$/,''))fail('IPv4 地址请使用四段十进制数字，不带前导零。')
   if(host==='0.0.0.0')fail('请填写具体电脑的地址。')
  }
 }
 return {address:canonical+(port?':'+port:''),host,port}
}
$$('[data-loc]').forEach(el=>el.onclick=()=>{
 const here=el.dataset.loc==='here';
 $$('[data-loc]').forEach(b=>b.setAttribute('aria-pressed',String(el===b)));
 $('#deviceHere').hidden=!here;$('#deviceRemote').hidden=here;
 if(!here)$('#host').focus({preventScroll:true});
});
$('#host').oninput=()=>{$('#hostResult').textContent='';$('#host').removeAttribute('aria-invalid')};
$('#hostForm').onsubmit=e=>{
 e.preventDefault();
 const result=$('#hostResult');
 try{
  const {address}=pnParseHost($('#host').value);
  result.textContent=lang?'Valid address · '+address:'格式有效 · '+address;
  result.classList.remove('err');$('#host').setAttribute('aria-invalid','false');
 }catch(err){
  result.textContent=lang?'Enter a remote hostname or IP with an optional port.':err.message;
  result.classList.add('err');$('#host').setAttribute('aria-invalid','true');
 }
};


// The tour is a local, finite timeline. All three views read the same work item.
const pnShowcase = (() => {
  const stage = $('#stage'), shell = $('.showcase'), player = $('#player'), track = $('.track');
  const less = matchMedia('(prefers-reduced-motion: reduce)');
  const scenes = [
    [0,'node',2000],[1,'node',1900],[1,'chat',1450],[2,'chat',1950],
    [2,'board',1450],[2,'board',1350],[3,'board',0],[4,'board',0]
  ];
  const chapterFrames = [0,1,3,6,7];
  let use = 0, frame = 0, pane = 'node', focus = '', playing = false;
  let timer = 0, until = 0, remaining = null;
  const phase = () => scenes[frame][0];
  const item = () => cases[use];
  const name = i => i === 2 ? tr('lead') : tr(item().workers[i]);
  const role = i => i === 2 ? tr('leadRole') : tr(item().roles[i]);
  const tag = i => i === 2 ? 'DSH' : item().owners[i];
  const task = i => i === 2 ? tr(item().name) : tr(item().tasks[i]);
  const state = i => phase() >= 4 ? tr('finished') : phase() === 3 ? tr('review') :
    !phase() ? tr('pending') : i===2 ? tr('coord') : i===1 && frame < 5 ? tr('queue') : i===0 && frame>=5 ? tr('done') : tr('doing');
  const put = (id,label,cls='pnD-action',attrs='') => `<button class="${cls}" type="button" data-d-act="${id}" ${attrs}>${label}</button>`;
  const caption = () => lang
    ? `${name(0)} will handle “${task(0)}”, then ${name(1)} will take “${task(1)}”.`
    : `先由${name(0)}负责「${task(0)}」，再交给${name(1)}完成「${task(1)}」。`;
  const file = () => put('result',svg('folder')+tr(item().file)+svg('go'),'pnD-file');
  const face = (i,size=30) => {
    const bodies = [
      '<path fill="#6177cb" d="M8 49Q4 36 19 15Q32-5 45 15Q58 34 56 48Q54 59 32 59Q11 59 8 49Z"/><path fill="#ffc64f" d="M15 19Q17 7 30 5Q45 5 48 18L49 22L15 24Z"/><path fill="#ffdb82" d="M14 23L49 20" stroke="#edac35" stroke-width="6" stroke-linecap="round"/><circle cx="30" cy="6" r="5" fill="#ffdc86"/>',
      '<rect x="9" y="9" width="46" height="50" rx="22" fill="#349d8a"/><path d="M8 39Q4 4 32 4Q59 4 56 39" stroke="#334745" stroke-width="4" fill="none"/><g stroke="#334745" stroke-width="2" fill="#ffecc5"><rect x="2" y="29" width="11" height="19" rx="5"/><rect x="51" y="29" width="11" height="19" rx="5"/></g>',
      '<path stroke="#bb5017" stroke-width="3" d="M31 16L27 5"/><circle cx="26" cy="5" r="4.7" fill="#ffc765"/><path d="M6 28Q6 12 23 11L42 10Q58 10 59 29L58 42Q56 59 39 59L22 58Q6 58 5 43Z" fill="#f58438"/><path d="M7 35L12 34M52 35L58 33M29 35Q32 32 35 35" stroke="#593828" stroke-width="2.7"/><g fill="#ffa75f" stroke="#593828" stroke-width="2.7"><circle cx="20" cy="35" r="9"/><circle cx="44" cy="35" r="9"/></g>'
    ];
    return `<svg class="pnD-face" width="${size}" height="${size}" viewBox="0 0 64 64" aria-hidden="true">${bodies[i]}<g class="pnD-eyes" fill="#212029"><ellipse cx="${i===2?21:24}" cy="35" rx="2.6" ry="4.6"/><ellipse cx="${i===2?43:40}" cy="35" rx="2.6" ry="4.6"/></g></svg>`;
  };
  const userFace = `<svg class="pnD-face" width="30" height="30" viewBox="0 0 36 36" aria-hidden="true"><circle cx="18" cy="18" r="17" fill="#ffe0b8"/><path d="M6 29C7 20 29 20 30 29Q18 40 6 29Z" fill="#79ae92"/><circle cx="18" cy="15" r="9" fill="#fff7e9"/><path d="M8 17Q4 5 17 4Q29 3 28 18Q23 10 17 10Q16 13 8 17Z" fill="#302f2c"/><path stroke="#282621" stroke-width="2" stroke-linecap="round" d="M14 15v1m7-1v1"/></svg>`;
  const line = (d,color,delay,on) => `<path d="${d}" stroke="${color}" fill="none" stroke-opacity="${on ? .66 : .32}" stroke-dasharray="5 6" vector-effect="non-scaling-stroke" stroke-width="1.55"/>${on && !less.matches ? `<circle r="6" fill="${color}" opacity="0"><animate attributeName="opacity" values="0;1;1;0" keyTimes="0;.08;.9;1" dur="1.6s" begin="${delay}s" repeatCount="indefinite"/><animateMotion path="${d}" begin="${delay}s" dur="1.6s" repeatCount="indefinite"/></circle>`:''}`;
  const network = () => {
    const p = phase(), active=p<3;
    const nodes=[0,1,2].map(i=>put('node'+i,
      `<span class="pnD-orb">${face(i,i===2?74:59)}</span><b>${name(i)}</b><small>${role(i)} · ${tag(i)}</small>`,
      'pnD-node pnD-bot'+i,`aria-label="${name(i)} · ${role(i)} · ${tr('details')}"`)).join('');
    return `<section class="pnD-map"><svg class="pnD-lines" viewBox="0 0 1000 400" preserveAspectRatio="none" aria-hidden="true">
      ${line('M500 47 Q515 105 500 170','#ed7537',0,active)}
      ${line('M500 170 Q326 113 180 253','#5877ca',.15,p>0&&active)}
      ${line('M500 170 Q682 118 820 253','#259479',.5,p>0&&active)}
      ${line('M180 253 Q515 373 820 253','#b88a40',.35,p>=2&&active)}
      ${p>=3?line('M820 253 Q694 174 500 170','#259479',0,p===3):''}
      </svg><div class="pnD-prompt">${userFace}<span>${tr(item().request)}</span></div>${nodes}
      <div class="pnD-strip">${p>=3?file():p===0?`<span class="pnD-hint">${tr(['点击节点，认识这支团队','Select a node to meet the team'])}</span>`:put('handoff',svg('msg')+tr('handoff')+svg('go'))}</div></section>`;
  };
  const chatLine = (i,body,delay=0) => `<div style="--delay:${delay}ms" class="pnD-comment">${face(i,32)}<div><b>${name(i)}</b><p>${body}</p></div></div>`;
  const chat = () => {
    const p=phase();
    const summary=!p?tr('pending'):p===1?caption():p===2?tr(item().work[0]):tr(item().result);
    return `<section class="pnD-chat"><aside>${[2,0,1].map(i=>put('node'+i,face(i,33)+`<span><b>${name(i)}</b><small>${role(i)}</small></span>`,'pnD-person')).join('')}</aside>
      <div class="pnD-conversation"><div class="pnD-chatTitle">${face(2,24)} ${name(2)} <small>${tr('message')}</small></div>
      <div class="pnD-sent">${tr(item().request)}</div>
      ${chatLine(2,p===2?caption():summary,playing?160:0)}
      ${p===2?chatLine(0,summary,playing?360:0):''}
      <div class="pnD-buttons">${p?put('handoff',svg('msg')+tr('handoff')+svg('go')):''}${p>=3?file():p?put('result',svg('kanban')+tr('view')):''}</div></div></section>`;
  };
  function board(){
    const count=frame<3?0:frame===3?20:frame===4?34:frame===5?66:100;
    const lane=phase()<=1?0:phase()-1;
    const card=put('result',`<span class="pnD-id">PN–0${use+1} ${svg('up')}</span><b>${task(2)}</b>
      <span class="pnD-lineInfo">${phase()===4?tr('finished'):phase()===3?tr('approver'):frame>=5?task(1):frame>=3?task(0):state(0)}</span>
      <span class="pnD-meter"><i style="width:${count}%"></i></span>
      <span class="pnD-staff">${face(0,24)}${face(1,24)}<span>${name(0)} · ${name(1)}</span><em>${count}%</em></span>`,'pnD-card');
    return `<section class="pnD-board">${['queue','doing','review','done'].map((str,i)=>`<div class="pnD-lane ${lane===i?'is-active':''}"><h3><i></i> ${tr(str)}<small>${Number(i===lane)}</small></h3>${i===lane?card:''}</div>`).join('')}
      <div class="pnD-boardNote">${phase()>=3?`<strong>${svg('check')} ${tr(item().result)}</strong> ${file()}`:`<div class="pnD-prompt">${userFace} ${tr(item().request)}</div>`}</div></section>`;
  }
  function expanded(){
    const p=phase(),c=item();
    let text='',header='';
    if(focus==='handoff'){
      header='A2A · '+tr('readOnly');
      text=chatLine(2,caption())+(p>=2?chatLine(0,tr(c.work[0]),70):'')+(p>=3?chatLine(1,tr(c.work[1]),140):'');
    }else if(focus==='result'){
      header=p>=3?tr('result'):task(2);
      text=`<div class="pnD-read"><h3>${p>=3?tr(c.file):tr(c.request)}</h3>
      ${[0,1].map(i=>`<div class="pnD-item">${face(i,30)} <div><b>${name(i)} · ${task(i)}</b><p>${p>=3||(!i&&p===2)?tr(c.work[i]):state(i)}</p></div></div>`).join('')}
      ${p>=3?`<p class="pnD-recap">${tr(c.result)}</p>`:''}</div>`;
    }else{
      const i=Number(focus.slice(-1));
      header=role(i);
      text=`<div class="pnD-who">${face(i,74)}<strong>${name(i)}</strong><small>${tag(i)}</small><p>${i===2?caption():task(i)+' · '+state(i)}</p>${p?put('handoff',tr('handoff')+svg('go')):''}</div>`;
    }
    return `<section class="pnD-detail"><header>${put('back',svg('go')+tr('back'),'pnD-back')}<b>${header}</b></header><div class="pnD-sheet">${text}</div></section>`;
  }
  const readFrame = () => phase() >= 3 ? (phase()===3?'confirm':'reset') : playing?'pause':(frame===0&&remaining===null?'start':'resume');
  function controls(){
    const action=readFrame();
    player.innerHTML=svg(({pause:'pause',confirm:'check',reset:'again'})[action]||'play')+`<span>${tr(action)}</span>`;
    player.classList.toggle('pnD-accept',action==='confirm');
    shell.classList.toggle('pnD-paused',!playing);
    $$('.track button').forEach((btn,i)=>{
      const current=phase()===i;
      btn.textContent=tr('flow'+i);
      const wait=i===4&&phase()<4;
      btn.title=wait?tr(['确认后交付','Accept the result to finish']):btn.textContent;
      btn.setAttribute('aria-label',btn.title);
      btn.classList.toggle('seen',i<phase());
      if(current)btn.setAttribute('aria-current','step');else btn.removeAttribute('aria-current');
    });
    const flow=$('.pnD-lines');
    if(flow?.pauseAnimations){if(playing)flow.unpauseAnimations();else flow.pauseAnimations()}
  }
  function paint(){
    const before=$('.pnD-card')?.getBoundingClientRect();
    const last=document.activeElement?.closest('[data-d-act]')?.dataset.dAct;
    const previousPane=stage.dataset.pane;
    const fromDetail=!!stage.querySelector('.pnD-detail');
    shell.dataset.use=String(use);
    stage.dataset.pane=pane;
    $$('.tabs button').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.pane===pane)));
    $$('.scenario button').forEach(b=>b.setAttribute('aria-pressed',String(+b.dataset.use===use)));
    stage.innerHTML = focus?expanded():({node:network,chat,board})[pane]();
    stage.scrollTop=0;
    controls();
    if(last){
      const next=focus?$('.pnD-back'):stage.querySelector('[data-d-act="'+last+'"]')||$('.tabs [aria-pressed=true]');
      next?.focus({preventScroll:true});
    }
    if(!stage.firstElementChild?.animate||less.matches||document.hidden)return;
    const after=$('.pnD-card')?.getBoundingClientRect();
    if(before&&after){
      $('.pnD-card').animate([{transform:`translate(${before.x-after.x}px,${before.y-after.y}px) rotate(-1.5deg)`},{transform:'translate(0,-4px) rotate(.5deg)',offset:.8},{transform:'none'}],{duration:440,easing:'cubic-bezier(.24,.86,.32,1)'});
    }else if(pane!==previousPane||fromDetail||focus){
      stage.firstElementChild.animate([{opacity:.35,transform:'translateY(9px)'},{opacity:1,transform:'none'}],{duration:290,easing:'ease-out'});
    }
  }
  function pause(){
    if(!playing)return;
    clearTimeout(timer);playing=false;
    remaining=Math.max(0,until-performance.now());
    controls();
  }
  function seek(n,auto=false){
    clearTimeout(timer);
    frame=n;pane=scenes[n][1];focus='';remaining=null;
    playing=auto&&n<6;
    paint();if(playing)schedule();
  }
  function schedule(){
    const delay=remaining??scenes[frame][2];
    remaining=null;
    until=performance.now()+delay;
    timer=setTimeout(()=>seek(frame+1,true),delay);
  }
  function watch(){
    seek(0,true);
    const sticky=$('.header')?.getBoundingClientRect().height||0;
    const rect=$('.appFrame').getBoundingClientRect();
    const extra=Math.max(0,(innerHeight-sticky-rect.height)/2);
    window.scrollTo({top:scrollY+rect.top-sticky-extra,behavior:less.matches?'instant':'smooth'});
  }
  function play(){
    if(playing)return pause();
    if(phase()===3)return seek(7);
    if(phase()===4)return seek(0,true);
    if(focus||pane!==scenes[frame][1]){focus='';pane=scenes[frame][1];playing=true;paint()}else {playing=true;controls()}
    schedule();
  }
  track.innerHTML=chapterFrames.map((_,i)=>`<button type="button" data-d-step="${i}"></button>`).join('');
  track.addEventListener('click',e=>{
    const target=e.target.closest('[data-d-step]');
    if(!target)return;
    const next=+target.dataset.dStep;
    seek(next===4&&phase()<4?6:chapterFrames[next]);
  });
  player.addEventListener('click',play);
  $('#replay').addEventListener('click',()=>seek(0,true));
  $$('[data-watch]').forEach(button=>button.addEventListener('click',watch));
  $$('[data-use]').forEach(button=>button.addEventListener('click',()=>{
    use=+button.dataset.use;seek(0,playing);
  }));
  $$('.tabs [data-pane]').forEach(button=>button.addEventListener('click',()=>{
    pause();pane=button.dataset.pane;focus='';paint();
  }));
  stage.addEventListener('click',e=>{
    const btn=e.target.closest('[data-d-act]');
    if(!btn)return;
    pause();focus=btn.dataset.dAct==='back'?'':btn.dataset.dAct;paint();
  });
  document.addEventListener('keydown',e=>{
    if(e.key==='Escape' && focus && !$('#help').open){focus='';paint()}
  });
  $('[data-open-app]').addEventListener('click',()=>{
    pause();
    location.href=({node:'workbench.html#demo',chat:'workbench.html#dispatch',board:'workbench.html#demo-board'})[pane];
  });
  document.addEventListener('visibilitychange',()=>{if(document.hidden)pause()});
  if("IntersectionObserver" in window){
    let entered = false, autoResume = false;
    const area = $(".appFrame");
    const observer = new IntersectionObserver(([entry])=>{
      if (entry.intersectionRatio>0.55){
        if (!entered && !less.matches && frame===0 && !playing && !focus && pane==="node" && remaining===null && !$("#help").open)play();
        else if(autoResume && !less.matches && !playing && !focus && !$("#help").open)play();
        autoResume=false; entered=true;
      }else if(entered && !entry.isIntersecting && playing){
        pause();autoResume=true
      }
    },{threshold:[0,.56]});
    observer.observe(area);
    area.addEventListener("click",()=>{entered=true;autoResume=false},{capture:true});
    document.querySelector("[data-watch]").addEventListener("click",()=>{autoResume=false});
  }
  return {paint,pause};
})();
function draw(){pnShowcase.paint()}
function stop(){pnShowcase.pause()}


// Reveal each story only when it reaches the viewport.
const safeMotion=matchMedia('(prefers-reduced-motion: reduce)');
const heroFlow=$('.connectArt svg');
if('IntersectionObserver'in window){
 const seen=new WeakSet();
 const inView=new IntersectionObserver(entries=>{
  for(const entry of entries){
   const el=entry.target;
   if(el.matches('.connectInner')&&heroFlow){
    if(entry.isIntersecting&&!safeMotion.matches)heroFlow.unpauseAnimations?.();else heroFlow.pauseAnimations?.();
   }
   if(!entry.isIntersecting||seen.has(el)||safeMotion.matches)continue;
   seen.add(el);
   if(!el.animate||document.hidden)continue;
   const targets=el.matches('.platforms')?el.querySelectorAll('.logos>span'):
    el.matches('#product')?el.querySelectorAll('.eyebrow,h2,.support,.scenario,.showcase'):
    el.matches('.waterWhy')?el.querySelectorAll('.waterWhyHead,.waterFeatureShell'):
    el.matches('.connectInner')?el.querySelectorAll('.connectArt,.connectText>.eyebrow,.connectText>h2,.support,.machine,.link'):
    el.matches('#faq')?el.querySelectorAll('.questionTitle,details'):el.querySelectorAll('h2,.btn');
   targets.forEach((item,i)=>{
     const dz=item.classList.contains('connectArt')?50:18;
     item.animate([{opacity:.48,transform:'translateY('+dz+'px)'},{opacity:1,transform:'none'}],{duration:620,delay:i*68,easing:'cubic-bezier(.18,.75,.25,1)',fill:'backwards'})
   })
  }
 },{threshold:.12});
 $$('.platforms,#product,.waterWhy,.connectInner,#faq,.outro').forEach(el=>inView.observe(el));
}
function syncPulse(){
 if(!heroFlow)return;
 if(safeMotion.matches||document.hidden){
  heroFlow.pauseAnimations?.()
 }else if($('.connectArt').getBoundingClientRect().top<innerHeight&&$('.connectArt').getBoundingClientRect().bottom>0)heroFlow.unpauseAnimations?.()
}
safeMotion.addEventListener?.('change',syncPulse);
document.addEventListener('visibilitychange',syncPulse);
$('#answers').addEventListener('toggle',e=>{
 if(e.target.tagName==='DETAILS'&&e.target.open&&!safeMotion.matches){
   const p=e.target.querySelector('p');
   p.animate?.([{opacity:0,transform:'translateY(-6px)'},{opacity:1,transform:'none'}],{duration:260,easing:'ease-out'});
 }
},true);

renderWaterFeature('source');applyLanguage();
})();
