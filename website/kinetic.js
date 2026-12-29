/* PeerNode hero. A small, readable self-organizing network animation. */
(() => {
window.addEventListener('error',e=>document.documentElement.dataset.kineticError=[e.message,e.filename,e.lineno,e.colno,e.error&&e.error.stack].filter(Boolean).join(' | '));window.addEventListener('unhandledrejection',e=>document.documentElement.dataset.kineticError=String(e.reason||'rejection'));
'use strict'
const root=document.querySelector('.scene'),canvas=document.getElementById('motion'),ctx=canvas.getContext('2d')
const art=root.querySelector('img'),toolbar=document.querySelector('.kineticControls')
const title=document.querySelector('.paint [data-text]'),paint=title.parentElement
const toggle=document.getElementById('motionToggle'),restart=document.getElementById('motionReplay'),scrub=document.getElementById('seek'),speed=document.getElementById('rate')
const reduce=matchMedia('(prefers-reduced-motion: reduce)')
const TAU=Math.PI*2,duration=14
const clamp=(x,a=0,b=1)=>Math.min(b,Math.max(a,x)),smooth=x=>x*x*(3-2*x),S=(x,a,b)=>smooth(clamp((x-a)/(b-a)))
const ink='#243e49',teal='#299aaa',cyan='#49c1c7',muted='#8a9ca1',gold='#d49a2c',orange='#eb6024'
const modes=[['输入信源','source signals.'],['局部扩散','local spread.'],['形成突触','learn synapses.'],['输出产物','ship an artifact.']]
const sources=[
 {x:108,y:90,label:'Human',c:'#4d5b61'},
 {x:108,y:198,label:'Channel',c:'#68777b'},
 {x:108,y:306,label:'Device',c:'#748084'},
 {x:246,y:38,label:'Codex',c:'#536e77'}
]
const neurons=[
 {x:380,y:105,label:'Memory',c:'#5b6b72'},
 {x:410,y:205,label:'Reason',c:'#46737d'},
 {x:380,y:305,label:'Tools',c:'#638083'},
 {x:570,y:112,label:'Context',c:'#5b7378'},
 {x:585,y:270,label:'Evidence',c:'#53767c'},
 {x:760,y:194,label:'PeerNode',c:'#3c6872'}
]
const edges=[
 [0,0],[0,1],[1,1],[1,2],[2,2],[3,0],
 [0,3],[1,3],[2,4],[3,4],[3,5],[4,5]
]
let W=1200,H=400,scale=1,ratio=1,margin=0,stageTime=0,clock=0,raf=0,playing=false,userPaused=reduce.matches,available=false,visible=true,focused=true,compact=false,rateValue=1,lastRange=-1
function resize(){const rect=root.getBoundingClientRect(),cw=canvas.getBoundingClientRect().width;W=matchMedia('(max-width:650px)').matches?600:1200;H=matchMedia('(max-width:650px)').matches?418:400;scale=rect.width/W;ratio=Math.min(2.25,devicePixelRatio||1);margin=(cw/scale-W)/2;canvas.width=Math.round(cw*ratio);canvas.height=Math.round(rect.height*ratio);if(available)safeRender(stageTime)}
function word(text,x,y,size=13,color=ink,weight=600){ctx.font=`${weight} ${size}px -apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei",sans-serif`;ctx.textAlign='center';ctx.textBaseline='middle';ctx.fillStyle=color;ctx.fillText(text,x,y)}
function round(x,y,w,h,r,fill,stroke,weight=1.4){ctx.beginPath();if(ctx.roundRect)ctx.roundRect(x,y,w,h,r);else ctx.rect(x,y,w,h);if(fill){ctx.fillStyle=fill;ctx.fill()}if(stroke){ctx.strokeStyle=stroke;ctx.lineWidth=weight;ctx.stroke()}}
function neuron(x,y,r,color,active=false,phase=0){const pulse=1+(active?.06*Math.sin(phase*TAU):.02*Math.sin(phase*TAU));r*=pulse;ctx.save();for(let i=0;i<6;i++){const a=i*TAU/6;ctx.beginPath();ctx.moveTo(x+Math.cos(a)*r*.65,y+Math.sin(a)*r*.65);ctx.lineTo(x+Math.cos(a)*r*1.55,y+Math.sin(a)*r*1.55);ctx.strokeStyle=active?cyan+'aa':muted+'55';ctx.lineWidth=active?1.4:.8;ctx.stroke()}ctx.beginPath();ctx.arc(x,y,r*1.55,0,TAU);ctx.strokeStyle=active?cyan+'88':muted+'55';ctx.lineWidth=1.4;ctx.stroke();const g=ctx.createRadialGradient(x-r*.35,y-r*.5,r*.1,x+r*.3,y+r*.3,r*1.1);g.addColorStop(0,'#fff');g.addColorStop(.22,active?'#b5f5f1':'#d6e2e3');g.addColorStop(.7,color);g.addColorStop(1,'#304750');ctx.fillStyle=g;ctx.shadowColor='#1d536044';ctx.shadowBlur=active?13:6;ctx.shadowOffsetY=4;ctx.beginPath();ctx.arc(x,y,r,0,TAU);ctx.fill();ctx.shadowColor='transparent';ctx.beginPath();ctx.arc(x,y,r*.24,0,TAU);ctx.fillStyle=active?'#f5e2a1':'#f3f7f2';ctx.fill();ctx.restore()}
function sourceNode(s,active,phase){ctx.save();ctx.beginPath();ctx.arc(s.x,s.y,10+2*Math.sin(phase*TAU),0,TAU);ctx.fillStyle=s.c;ctx.fill();ctx.strokeStyle=active?cyan+'aa':'#fff';ctx.lineWidth=active?2:1;ctx.stroke();if(!matchMedia('(max-width:650px)').matches)word(s.label,s.x,s.y+22,10,s.c,550);ctx.restore()}
function artifact(x,y,active,phase){const w=72,h=42;round(x-w/2,y-h/2,w,h,12,'#fffdf3',active?gold:'#819091',1.6);ctx.beginPath();ctx.arc(x-w*.25,y,4,0,TAU);ctx.fillStyle=active?gold:'#6f7b7c';ctx.fill();ctx.beginPath();ctx.moveTo(x-w*.04,y);ctx.lineTo(x+w*.08,y+h*.17);ctx.lineTo(x+w*.3,y-h*.2);ctx.strokeStyle=active?gold:'#6f7b7c';ctx.lineWidth=2.5;ctx.stroke();word('产物',x,y+37,11,ink,650)}
function curvePoint(a,b,bend,t){const cx=(a.x+b.x)/2+(a.y-b.y)*bend,cy=(a.y+b.y)/2+(b.x-a.x)*bend,u=1-t;return {x:u*u*a.x+2*u*t*cx+t*t*b.x,y:u*u*a.y+2*u*t*cy+t*t*b.y}}
function trail(a,b,bend,p,color,scaleFactor=1){if(p<=0)return;for(let i=8;i>=0;i--){const f=Math.max(0,p-i*.035),q=curvePoint(a,b,bend,Math.min(1,f)),z=curvePoint(a,b,bend,Math.max(0,f-.12)),r=(1-i/9)*4*scaleFactor;ctx.beginPath();ctx.moveTo(z.x,z.y);ctx.lineTo(q.x,q.y);ctx.strokeStyle=color+Math.round((1-i/9)*145).toString(16);ctx.lineWidth=Math.max(.6,r);ctx.lineCap='round';ctx.stroke();ctx.beginPath();ctx.arc(q.x,q.y,Math.max(1.5,r*.55),0,TAU);ctx.fillStyle=color;ctx.fill()}}
function line(a,b,color,active=false){ctx.beginPath();ctx.moveTo(a.x,a.y);ctx.lineTo(b.x,b.y);ctx.strokeStyle=active?color+'a8':color+'34';ctx.lineWidth=active?1.8:1;ctx.setLineDash(active?[]:[4,8]);ctx.stroke();ctx.setLineDash([])}
function movingPacket(a,b,bend,p,color,size=3){const head=curvePoint(a,b,bend,p);ctx.save();for(let i=7;i>=0;i--){const f=Math.max(0,p-i*.025),q=curvePoint(a,b,bend,f),r=size*(1-i/9);ctx.globalAlpha=Math.max(0,.15+(1-i/9)*.78);ctx.beginPath();ctx.arc(q.x,q.y,Math.max(.8,r),0,TAU);ctx.fillStyle=color;ctx.fill()}ctx.restore()}
function drawBackground(){ctx.fillStyle='#f8fcfc';ctx.fillRect(0,0,W,H);for(let y=20;y<H;y+=18)for(let x=20;x<W;x+=18){ctx.beginPath();ctx.arc(x,y,1,0,TAU);ctx.fillStyle='#9bb0b322';ctx.fill()}ctx.strokeStyle='#b9dce055';ctx.lineWidth=1;ctx.strokeRect(14,14,W-28,H-28)}
function draw(t){const cycle=t%duration,sourcePhase=S(cycle,0,1.5),spread=S(cycle,1,4.4),learn=S(cycle,3.8,7.2),merge=S(cycle,6.2,9.5),out=S(cycle,8.8,11.3),back=S(cycle,10.8,13.2);const activeInternal=spread>0&&merge<1;drawBackground();
 for(const [si,ni] of [[0,0],[0,1],[1,1],[1,2],[2,2],[3,0]])line(sources[si],neurons[ni],muted,false)
 for(const e of [[0,3],[1,3],[2,4],[3,4],[3,5],[4,5]]){const a=neurons[e[0]],b=neurons[e[1]];line(a,b,muted,learn>0)}
 // Slime fronts enter from all sources and branch locally.
 for(const [i,s] of sources.entries()){const target=neurons[i%3],p=sourcePhase>.1?clamp((cycle-i*.13)/2.1):0;trail(s,target,(i%2?.12:-.12),p, i%2?cyan:teal,.78);if(spread>0){const n=neurons[(i+1)%neurons.length];trail(target,n,(i%2?.1:-.1),clamp((cycle-1.1-i*.12)/3.1),cyan,.68)}}
 // Edge growth leaves an extra local connection and a small bright soma.
 for(let i=0;i<neurons.length-1;i++){const a=neurons[i],b=neurons[i+1];const p=clamp((cycle-3.6-i*.15)/2.4);if(p>0){const q=curvePoint(a,b,i%2?.09:-.09,p);ctx.beginPath();ctx.moveTo(a.x,a.y);ctx.quadraticCurveTo((a.x+b.x)/2,(a.y+b.y)/2-16,q.x,q.y);ctx.strokeStyle=cyan+Math.round(p*150).toString(16);ctx.lineWidth=.8+p*1.2;ctx.stroke()}}
 // Core routes converge without becoming a single central dispatcher.
 const core=neurons[5];for(const n of neurons.slice(1,5)){const p=merge>0?merge:0;trail(n,core,(n.y<core.y?.1:-.1),p,cyan,.95)}
 const flowPaths=[[sources[0],neurons[0],-.12,teal],[sources[1],neurons[1],.12,cyan],[sources[2],neurons[2],-.12,teal],[neurons[0],neurons[3],-.1,cyan],[neurons[1],neurons[5],.1,cyan],[neurons[2],neurons[4],-.1,cyan]];
 for(const [a,b,bend,color] of flowPaths){const p=(cycle*.13+flowPaths.indexOf(flowPaths.find(x=>x[0]===a&&x[1]===b))*.17)%1;if(cycle>1&&cycle<11.5)movingPacket(a,b,bend,p,color,compact?2.2:3.4)}
 const outputA=core,outputB={x:W*.9,y:H*.52};if(out>0)trail(outputA,outputB,.03,out,gold,1.08);if(back>0)trail(outputB,core,-.03,back,teal,.65);if(out>.12)movingPacket(outputA,outputB,.03,(out*.9)%1,gold,compact?2.6:4)
 for(const s of sources)sourceNode(s,sourcePhase>.15,cycle/4);for(const [i,n] of neurons.entries())neuron(n.x,n.y,Math.min(W,H)*.027,n.c,activeInternal&&i<5,cycle/4+i*.13);artifact(outputB.x,outputB.y,out>.7,cycle/4);word('多个信源 → 局部扩散 → 突触进化 → 产物输出',W/2,H-24,compact?10:12,teal,600)}
function headline(t){const which=t<3.2?0:t<7?1:t<10.5?2:3;const text=modes[which][0];if(title.textContent!==text){title.textContent=text;title.setAttribute('aria-label',text)}paint.style.setProperty('--word-color',[orange,'#4165c2','#20816c',orange][which])}
function render(t){ctx.setTransform(1,0,0,1,0,0);ctx.clearRect(0,0,canvas.width,canvas.height);ctx.setTransform(scale*ratio,0,0,scale*ratio,margin*ratio,0);headline(t);draw(t)}
function safeRender(t){try{render(t)}catch(e){document.documentElement.dataset.kineticError='render:'+String(e&&e.message||e)+'|'+String(e&&e.stack||'');console.error(e);playing=false}}
function controls(){toggle.querySelector('use').setAttribute('href',userPaused?'#play':'#pause');rate.textContent=rateValue+'×'}
function tick(ms){if(!playing)return;const delta=clock?Math.min(.08,(ms-clock)/1000):0;clock=ms;stageTime+=delta*rateValue;if(stageTime>=duration)stageTime-=duration;safeRender(stageTime);raf=requestAnimationFrame(tick)}
toggle.onclick=()=>{userPaused=!userPaused;update()};restart.onclick=()=>{stageTime=0;userPaused=false;update();safeRender(0)};speed.onclick=()=>{rateValue=rateValue===1?1.5:rateValue===1.5?2:.5;controls()};scrub.oninput=()=>{stageTime=+scrub.value/1000*duration;userPaused=true;update();render(stageTime)}
function update(){controls();const should=available&&visible&&focused&&!userPaused;if(should===playing)return;playing=should;clock=0;if(playing)raf=requestAnimationFrame(tick);else{cancelAnimationFrame(raf);safeRender(stageTime)}}
document.addEventListener('visibilitychange',()=>{focused=!document.hidden;update()});reduce.addEventListener?.('change',e=>{userPaused=e.matches;update()});new ResizeObserver(resize).observe(root);new IntersectionObserver(entries=>{visible=entries[0].isIntersecting;update()},{rootMargin:'32px'}).observe(root)
function resize(){const rect=root.getBoundingClientRect(),cw=canvas.getBoundingClientRect().width;compact=matchMedia('(max-width:650px)').matches;W=compact?600:1200;H=compact?418:400;scale=rect.width/W;ratio=Math.min(2.25,devicePixelRatio||1);margin=(cw/scale-W)/2;canvas.width=Math.round(cw*ratio);canvas.height=Math.round(rect.height*ratio);if(available)safeRender(stageTime)}
function mount(){if(available)return;available=true;resize();root.classList.add('ready');toolbar.hidden=false;controls();update()}if(art.complete)mount();else art.addEventListener('load',mount,{once:true});window.qaFrame=n=>{userPaused=true;update();stageTime=n;render(n);return JSON.stringify([W,H,n])}
})()
