/* A 14-second miniature stage. All geometry and timing are in logical scene units.
   No external animation engine, telemetry, video, or network connection. */
(() => {
'use strict';
const root=document.querySelector('.scene'), canvas=document.getElementById('motion'), ctx=canvas.getContext('2d');
const art=root.querySelector('img'), toolbar=document.querySelector('.kineticControls');
const title=document.querySelector('.paint [data-text]'),paint=title.parentElement;
const $=s=>document.querySelector(s);
const toggle=$('#motionToggle'),restart=$('#motionReplay'),scrub=$('#seek'),speed=$('#rate');
const reduce=matchMedia('(prefers-reduced-motion: reduce)');
const TAU=Math.PI*2,sin=Math.sin,cos=Math.cos,pi=Math.PI;
const clamp=v=>Math.min(1,Math.max(0,v)),smooth=v=>v*v*(3-2*v),S=(v,a,b)=>smooth(clamp((v-a)/(b-a)));
const mix=(a,b,k)=>a+(b-a)*k;
const easeOut=v=>1-(1-clamp(v))**3;
const elastic=v=>v>=1?1:v<=0?0:1-Math.exp(-6*v)*cos(10*v);
const pop=(time,start,len=.62)=>elastic((time-start)/len);
const palette=['#536cc8','#ec6529','#188572','#916ac1','#dd8751','#368cbb'];
const ink='#2c302f',orange='#eb6024';
const modes=[['吸收信息','absorb signal.'],['降低不确定性','reduce uncertainty.'],['汇成产物','become an artifact.'],['继续回流','flow back.']];
const crew=[
 ['codex','Codex','#547bd6','#d6e6fc','#6586ca','编写代码','Writing code'],
 ['claude','Claude Code','#ec8255','#ffe2c6','#ee9c76','审查变更','Reviewing'],
 ['deepseek','DSH','#278d83','#d5eee6','#76c1b2','整理资料','Researching'],
 ['gemini','Gemini','#9067c4','#eee0ff','#b097d5','对比数据','Comparing'],
 ['opencode','OpenCode','#ebac33','#fff1c8','#f2c76e','执行测试','Testing'],
 ['grok','Grok Bot','#517587','#d5eaef','#769aaa','汇总报告','Reporting']
];
const marks=crew.map(([key])=>document.querySelector('.logos .'+key+' img'));
const duration=14,pt=(x,y)=>({x,y});
let en=false,W=1200,H=400,margin=0,ratio=1,scale=1,half=600,mini=false,now=0,stageTime=0;
let userPaused=reduce.matches,visible=true,focused=true,playing=false,clock=0,raf=0,rate=1,available=false,loop=0;
let mouse={x:-2000,y:-2000},hot=-1,hits=[],bursts=[],lift=crew.map(()=>0),prevTitle='',lastRange=-1;
const speech=[['代码写好了！','Code is ready!'],['测试通过！','Tests passed!']];
const greet=[['我来写代码！','I’ll code it!'],['我来测试！','I’ll test it!']];
const roles=[['我来查资料！','I’ll research!'],['我做分析！','I’ll analyze!']];
const ready=[['整理好了！','Notes ready!'],['报告完成！','Report ready!']];
const value=a=>a[en?1:0];
function round(x,y,w,h,r,color,stroke,weight=1.6){
 const k=Math.min(r,w/2,h/2);ctx.beginPath();
 if(ctx.roundRect)ctx.roundRect(x,y,w,h,k);
 else{ctx.moveTo(x+k,y);ctx.arcTo(x+w,y,x+w,y+h,k);ctx.arcTo(x+w,y+h,x,y+h,k);ctx.arcTo(x,y+h,x,y,k);ctx.arcTo(x,y,x+w,y,k);ctx.closePath()}
 if(color){ctx.fillStyle=color;ctx.fill()}
 if(stroke){ctx.lineWidth=weight;ctx.strokeStyle=stroke;ctx.stroke()}
}
function dot(x,y,r,c,outline,w=1.5){
 if(r<=0)return;
 ctx.beginPath();ctx.arc(x,y,r,0,TAU);ctx.fillStyle=c;ctx.fill();
 if(outline){ctx.lineWidth=w;ctx.strokeStyle=outline;ctx.stroke()}
}
function line(path,c,w=2){
 ctx.strokeStyle=c;ctx.lineWidth=w;ctx.beginPath();ctx.moveTo(...path[0]);
 for(const p of path.slice(1)){if(p.length===2)ctx.lineTo(...p);else if(p.length===4)ctx.quadraticCurveTo(...p);else ctx.bezierCurveTo(...p)}
 ctx.stroke()
}
function word(str,x,y,size=14,bold=600,color=ink,align='center'){
 ctx.fillStyle=color;ctx.font=bold+' '+size+'px -apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei",sans-serif';ctx.textBaseline='middle';ctx.textAlign=align;ctx.fillText(str,x,y)
}
function at(x,y,s=1,r=0,o=1){
 ctx.save();ctx.translate(x,y);ctx.rotate(r);ctx.scale(s,s);ctx.globalAlpha*=clamp(o)
}
function end(){ctx.restore()}
function star(x,y,r,c,angle=0){
 if(r<.25)return;
 at(x,y,r,angle);ctx.beginPath();ctx.moveTo(0,-1.35);
 for(let j=0;j<4;j++){ctx.quadraticCurveTo(.075,-.13,1.08,0);ctx.rotate(pi/2)}
 ctx.fillStyle=c;ctx.fill();end()
}
function stars(t,motion){
 const pos=mini?[[45,188,10],[523,67,9],[196,80,10],[558,343,10],[119,27,5]]:[[393,61,17],[79,336,14],[1142,86,12],[753,329,9],[1094,337,6],[270,286,7]];
 pos.forEach(([x,y,r],i)=>{star(x+7*sin(t*1.6+i*1.7),y+6*cos(t*1.8+i),r*(.88+.24*sin(3.3*t+i*2.4))*(1-.55*motion),['#f9ad26','#8092e2','#f3a62a','#2f9c7b'][i%4],sin(t*1.35)*.23)})
}
function paper(x,y,s,angle,c){
 at(x,y,s,angle);
 ctx.beginPath();ctx.moveTo(16,0);ctx.lineTo(-12,-11);ctx.lineTo(-7,0);ctx.lineTo(-12,11);ctx.closePath();ctx.fillStyle='#fffdf3';ctx.fill();ctx.strokeStyle=c;ctx.lineWidth=2;ctx.stroke();
 line([[-6,0],[14,0],[-8,5]],c,1.5);end()
}
function spark(x,y,progress,index,amount=15,dist=88){
 if(progress<=0||progress>=1)return;
 const speed=easeOut(progress),fade=1-S(progress,.53,1);
 for(let i=0;i<amount;i++){
  const a=(i*.618+index*.2)*TAU,spread=dist*(.45+.5*((i*31)%19)/19)*speed;
  const px=x+cos(a)*spread,py=y+sin(a)*spread+progress**2*35,sz=(3+(i%4))*fade;
  const c=palette[(i+index)%palette.length];
  if(i%4===0)star(px,py,sz*1.22,c,progress*4);
  else if(i%3===0)dot(px,py,sz*.7,c);
  else{at(px,py,1,a+progress*6);round(-sz/2,-sz*.75,sz,sz*1.8,1.2,c);end()}
 }
}
function say(x,y,s,rot,txt,icon,fade=1){
 if(s<.01)return;
 at(x,y,s,rot,fade);ctx.font='600 18px -apple-system,BlinkMacSystemFont,"PingFang SC",sans-serif';
 let w=ctx.measureText(txt).width+64;
 round(-w/2+1,-20,w,47,15,ink);
 round(-w/2,-24,w,47,15,'#fffefa',ink,1.8);
 at(-w/2+24,0,1);
 if(icon===0){line([[-5,-6],[-11,0],[-5,6]],'#446acf',2.5);line([[5,-6],[11,0],[5,6]],'#446acf',2.5);line([[2,-9],[-2,9]],'#446acf',2.4)}
 else if(icon===1){dot(0,0,10,'#fff','#198974',2.3);line([[-5,0],[-1,4],[5,-4]],'#198974',2.2)}
 else{paper(0,0,.83,-.46,orange)}
 end();word(txt,14,.5,18,590);end()
}
function face(index,x,y,r,emphasis){
 const c=crew[index],t=now+index*1.8;
 at(x,y,r/50,sin(t*1.2)*.045);
 dot(0,4,50,'#30271912');dot(0,0,50,c[3],c[2],2.2);
 ctx.save();ctx.clip();
 const sceneCycle=index%3;
 dot(index%2?27:-23,-25,11,'#fff4aa');
 for(let j=0;j<4;j++){
  const px=(((t*5+j*42)%169)+169)%169-80;
  const py=-20+sin(j+index)*11;
  dot(px,py,6,'#ffffffc2');dot(px+6,py+2,4,'#ffffffc2');round(px-8,py,21,6,3,'#ffffffc2')
 }
 if(sceneCycle===0){
  ctx.fillStyle=c[4];ctx.beginPath();ctx.moveTo(-65,27);ctx.lineTo(-38,-3);ctx.lineTo(-11,13);ctx.lineTo(12,-9);ctx.lineTo(60,28);ctx.lineTo(60,51);ctx.lineTo(-65,51);ctx.fill();
 }else if(sceneCycle===1){
  for(let j=-3;j<=3;j++){const h=18+sin(j*23+index)*16;round(j*19-8,4-h,15,61,2,c[4]);for(let k=0;k<3;k++)round(j*19-5,8-h+7*k,4,3,1,'#fff9ca')}
 }else{
  dot(-35,37,38,c[4]);dot(24,43,44,c[4]);line([[33,20],[31,-5]],'#426e61',2);dot(30,-3,8,'#56a986');dot(26,-10,5,'#64b08d')
 }
 round(-52,23,104,39,1,'#fffcf2');
 const bounce=2*sin(t*3.8)+emphasis*3;
 at(-4,-2-bounce,1,-.055+sin(t*1.5)*.06);
 line([[-3,-18],[-5,-29]],ink,2.4);
 dot(-5,-30,4.4,c[2],ink,1.5);
 if(index%2===0)round(-27,-19,54,42,16,c[2],ink,2);
 else dot(0,3,25.4,c[2],ink,1.9);
 round(-20,-9,40,22,11,'#242b32');
 const pupil=clamp((mouse.x-x)/145+.5)*4-2;
 const eye=sin(t*2.27)>0.963?1.3:9;
 for(const z of [-8,8])round(z-2.5+pupil,2-eye/2,5,eye,2.5,'#fffeec');
 if(index===1||index===3){
  line([[-25,-3],[-24,-33,24,-33,25,-3]],ink,3.5);
  for(let j of [-27,25])round(j-3,-5,7,15,3.5,'#fff4cc',ink,1.7);
 }
 end();round(-24,18,15,10,5,c[2],ink,1.4);
 if(index%2){round(1,7,32,21,3,'#fffaf0',ink,1.7);line([[7,14],[25,14]],c[2],2);line([[7,20],[18,20]],c[2],2)}
 else{round(-4,11,38,19,3,'#ebedf2',ink,1.8);dot(15,20,2.4,c[2]);round(-8,28,45,3,1.5,ink)}
 ctx.restore();dot(0,0,50,'transparent',c[2],2);
 const logo=marks[index];dot(31,32,15,'white',ink,1.5);
 if(logo?.naturalWidth)ctx.drawImage(logo,21,22,20,20);
 else word(c[1][0],31,32,13);
 end()
}
function pill(x,y,text,bg=ink,fg='white',size=14){
 ctx.font='540 '+size+'px -apple-system,BlinkMacSystemFont,"PingFang SC",sans-serif';
 const width=ctx.measureText(text).width+22;
 round(x-width/2,y-size*.5-6,width,size+12,15,bg);word(text,x,y,size,540,fg)
}
function output(type,x,y,s,rot,progress){
 if(s<.02)return;at(x,y,s,rot);
 const c=palette[type%palette.length],dark=type%3===0;
 round(-54,-37,112,85,9,'#221f19');round(-56,-43,112,87,9,dark?'#292e36':'#fffef8',ink,2.5);
 for(let i=0;i<3;i++)dot(-45+i*8,-33,2.6,['#ee7754','#f1bd48','#5eb58e'][i]);
 if(dark){
  for(let n=0;n<6;n++){
   let l=[60,32,48,58,32,52][n]*S(progress,0.09*n,0.09*n+.24);
   if(l>1)round(-39+([0,1,2,2,1,0][n])*8,-21+n*9,l,4.4,2,['#80acf7','#ffa986','#7bd8aa'][n%3]);
  }
 }else if(type%3===1){
  for(let n=0;n<4;n++){
   const yy=-20+n*14;
   dot(-36,yy,5.5,n>=3&&progress<.75?'#ddd':'#299579');
   if(progress>n*.21)line([[-39,yy],[-37,yy+2],[-33,yy-3]],'white',1.6);
   round(-23,yy-2,49+(n%3)*7,4,2,'#526267')
  }
 }else{
  for(let n=0;n<5;n++){
   const hh=[16,32,24,42,51][n]*S(progress,.04*n,.04*n+.5);
   if(hh>1)round(-41+n*17,31-hh,11,hh,2,[c,'#ffaf40','#62a7e2'][n%3])
  }
 }
 end()
}
function bez(a,b,h,k){
 const q=1-k;return pt(q*q*a.x+2*q*k*h.x+k*k*b.x,q*q*a.y+2*q*k*h.y+k*k*b.y)
}
function flight(a,b,h,phase,index,back=false){
 const c=palette[index%palette.length],k=clamp(phase);
 if(k<=0||k>=1)return;
 const p=bez(a,b,h,k),angle=Math.atan2((1-k)*(h.y-a.y)+k*(b.y-h.y),(1-k)*(h.x-a.x)+k*(b.x-h.x));
 for(let j=1;j<=12;j++){
  const f=k-j*.017,pp=bez(a,b,h,clamp(f));
  if(f<=0)continue;
  const size=(1-j/14)*(back?6:4);ctx.globalAlpha=(1-j/15)*.84;
  round(pp.x-size/2,pp.y-size/2+sin(j*32+index)*2,size,size,1,c)
 }
 ctx.globalAlpha=1;
 if(back){at(p.x,p.y,1,angle*.13);round(-12,-9,24,18,4,'white',c,2);line([[-7,-2],[6,-2]],c,2);line([[-7,3],[1,3]],c,2);end()}
 else paper(p.x,p.y,.88,angle,c)
}


// Three visual beats: delegate, fan out, collect. The title shares the stage clock.
function headline(t){
 const which=t<1.55?0:t<4.8?1:t<9.35?2:t<12.5?3:0;
 const changeAt=[12.5,1.55,4.8,9.35][which],key=which+'-'+en;
 const str=value(modes[which]);
 if(prevTitle!==key||title.textContent!==str||!title.firstElementChild){
  title.replaceChildren();
  for(const ch of (en?[str]:Array.from(str))){
   const span=document.createElement('span');span.textContent=ch;span.className='word';span.setAttribute('aria-hidden','true');title.append(span)
  }
  title.setAttribute('aria-label',str);
  title.parentElement.parentElement.setAttribute('aria-label',value(['让你的 AI 助手','Your AI agents, '])+str);
  prevTitle=key;
 }
 const p=t<1.55?t+1:t-changeAt, endAt=t<1.55?1.55:[15,4.8,9.35,12.5][which];
 const tone=[orange,'#4165c2','#20816c',orange][which];
 if(paint.dataset.tone!==tone){paint.style.setProperty('--word-color',tone);paint.dataset.tone=tone}
 if(p>.76&&endAt-t>.32&&title.dataset.done===key)return;
 title.dataset.done=(p>.76&&endAt-t>.32)?key:'';
 [...title.children].forEach((char,i)=>{
   const k=clamp((p-i*.05)/.5),fall=S(t,endAt-.21+i*.021,endAt+.005);
   char.style.transform=`translateY(${((1-elastic(k))*.55-fall*.48).toFixed(3)}em) rotate(${(1-k)*6-fall*4}deg)`;
   char.style.opacity=clamp(k*3)*(1-fall);
 });
 const bar=paint.querySelector('.underline');
 bar.style.clipPath='inset(0 '+(100*(1-S(p,0,.55)))+'% 0 0)';
}
const networkMode=true;
const netNodes=[
 {x:110,y:205,c:'#2d6cdf',r:30,label:'人类',en:'Human',kind:'source'},
 {x:360,y:92,c:'#159fbd',r:22,label:'Codex',en:'Codex',kind:'bot'},
 {x:360,y:205,c:'#6d65cf',r:22,label:'DSH',en:'DSH',kind:'bot'},
 {x:360,y:318,c:'#1c9a83',r:22,label:'Grok',en:'Grok',kind:'bot'},
 {x:675,y:205,c:'#3b7fb9',r:27,label:'共识',en:'Consensus',kind:'sink'},
 {x:1008,y:205,c:'#e2a42f',r:31,label:'产物',en:'Artifact',kind:'product'}
];
const netEdges=[[0,1],[0,2],[0,3],[1,4],[2,4],[3,4],[4,5]];
const netParticles=Array.from({length:28},(_,i)=>({edge:i%netEdges.length,phase:(i*.137)%1,speed:.11+(i%5)*.018,c:i%3}));

function netPoint(a,b,t){return {x:a.x+(b.x-a.x)*t,y:a.y+(b.y-a.y)*t}}
function water3D(x,y,r,c,o=1,kind='particle',energy=.8){
 ctx.save();ctx.globalAlpha=o;
 const wobble=kind==='particle'?1:1+.035*Math.sin((now+x*.01)*2.2);
 ctx.translate(x,y);ctx.scale(wobble,wobble);
 if(kind!=='particle'){
  ctx.beginPath();ctx.arc(0,0,r+7+Math.sin(now*2.1+x)*1.2,0,TAU);ctx.strokeStyle=c+'42';ctx.lineWidth=1.6;ctx.stroke();
 }
 ctx.shadowColor='#1c687b33';ctx.shadowBlur=kind==='particle'?3:11;ctx.shadowOffsetY=kind==='particle'?1:5;
 ctx.beginPath();ctx.moveTo(0,-r*1.34);ctx.bezierCurveTo(r*.82,-r*.58,r*1.01,r*.18,0,r*1.12);ctx.bezierCurveTo(-r*1.01,r*.18,-r*.82,-r*.58,0,-r*1.34);ctx.closePath();
 const g=ctx.createRadialGradient(-r*.36,-r*.62,r*.08,r*.24,r*.34,r*1.46);
 g.addColorStop(0,'#ffffffd8');g.addColorStop(.13,'#e6fbff');g.addColorStop(.3,c);g.addColorStop(.74,c);g.addColorStop(1,'#084f7ecc');
 ctx.fillStyle=g;ctx.fill();ctx.shadowColor='transparent';
 ctx.beginPath();ctx.moveTo(0,-r*1.32);ctx.lineTo(r*.78,-r*.48);ctx.lineTo(r*.12,r*.14);ctx.lineTo(-r*.12,r*.14);ctx.closePath();ctx.fillStyle='#ffffff20';ctx.fill();
 ctx.beginPath();ctx.moveTo(-r*.98,r*.16);ctx.lineTo(-r*.12,r*.14);ctx.lineTo(0,r*1.1);ctx.lineTo(-r*.7,r*.65);ctx.closePath();ctx.fillStyle='#063f8a22';ctx.fill();
 ctx.beginPath();ctx.ellipse(-r*.28,-r*.53,r*.2,r*.11,-.52,0,TAU);ctx.fillStyle='#ffffffd0';ctx.fill();
 ctx.beginPath();ctx.ellipse(r*.1,-r*.78,r*.07,r*.04,-.52,0,TAU);ctx.fillStyle='#ffffffa0';ctx.fill();
 if(kind!=='particle'){
  const eyeH=Math.max(3.5,r*.17),eyeW=Math.max(2.2,r*.075);
  ctx.fillStyle='#fff7d7';ctx.beginPath();ctx.roundRect(-r*.36,-r*.02,eyeW,eyeH,eyeW/2);ctx.roundRect(r*.23,-r*.02,eyeW,eyeH,eyeW/2);ctx.fill();
  if(kind==='source'){ctx.beginPath();ctx.arc(0,r*.32,r*.09,0,TAU);ctx.fillStyle='#ffffffb5';ctx.fill()}
  if(kind==='bot'&&energy>.7){ctx.beginPath();ctx.arc(0,r*1.28,r*.08,0,TAU);ctx.fillStyle='#fff1a8';ctx.fill()}
 }
 ctx.restore()
}
function waterDot(x,y,r,c,o=1){water3D(x,y,r,c,o,'particle',.7)}

function artifact(x,y,r,c,o=1){
 ctx.save();ctx.globalAlpha=o;
 round(x-r*1.45,y-r*.76,r*2.9,r*1.52,12,'#fffefa',c,1.7);
 waterDot(x-r*.88,y,r*.30,c,.94);waterDot(x-r*.47,y-r*.22,r*.18,c,.62);
 ctx.beginPath();ctx.moveTo(x-r*.05,y);ctx.lineTo(x+r*.15,y+r*.18);ctx.lineTo(x+r*.58,y-r*.28);ctx.strokeStyle=c;ctx.lineWidth=2.4;ctx.lineCap='round';ctx.stroke();
 ctx.restore()
}
function networkRender(t){
 const cycle=((t%8)+8)%8,forward=cycle<4,phase=forward?cycle/4:(cycle-4)/4;
 const grow=S(t,0,.8),flow=forward?phase:1-phase;
 ctx.save();ctx.globalAlpha=grow;
 const nodes=netNodes.map((n,i)=>({x:mini?n.x*.5:n.x,y:mini?n.y*.95:n.y,c:n.c,label:n.label,en:n.en,kind:n.kind,r:(mini?.68:1)*n.r*(i===4?1+.11*S(phase,0,.9):1)}));
 for(const [a,b] of netEdges){
  const p=nodes[a],q=nodes[b];
  ctx.beginPath();ctx.moveTo(p.x,p.y);ctx.lineTo(q.x,q.y);ctx.strokeStyle=forward?'#5e9da987':'#687aa687';ctx.lineWidth=mini?1.2:1.8;ctx.setLineDash([4,8]);ctx.lineDashOffset=(forward?-1:1)*t*18;ctx.stroke();
 }
 ctx.setLineDash([]);
 for(const p of netParticles){
  const [a,b]=netEdges[p.edge],u=nodes[a],v=nodes[b];
  let q=(p.phase+flow*(.54+p.speed*.7))%1;if(q<0)q+=1;
  const pos=netPoint(u,v,q),rr=mini?4.1:6.3;
  waterDot(pos.x,pos.y,rr,[nodes[a].c,nodes[b].c,'#f4b044'][p.c],.48+.35*Math.sin(t*3+p.phase*9));
 }
 nodes.forEach((n,i)=>{
  if(n.kind==='product')artifact(n.x,n.y,n.r*.72,n.c,.98);
  else {const absorption=n.kind==='source'?1:.68+.32*(forward?S(phase,0,.9):S(1-phase,0,.9));water3D(n.x,n.y,n.r*.48,n.c,.98,n.kind==='sink'?'sink':n.kind,absorption)}
  if(!mini||i===0||i===4||i===5)word(en?n.en:n.label,n.x,n.y+n.r+24,mini?10:13,560,'#424c54');
 });
 const w=mini?170:252,h=mini?24:34,cx=mini?300:600,cy=mini?25:38;
 round(cx-w/2,cy-h/2,w,h,999,'#fffefa',forward?'#2f8490':'#596da5',1.2);
 word(forward?'百川东到海':'何时复西归',cx,cy,mini?10:14,620,forward?'#2f7180':'#596da5');
 const labelX=mini?300:600,labelY=mini?390:372;
 word(forward?(en?'Human source → artifact':'人类信源 → 产物'):(en?'Artifact → source':'产物回流 → 人类'),labelX,labelY,mini?10:12,560,forward?'#347d87':'#596da5');
 ctx.restore();
}

function render(time){
 en=document.documentElement.lang==='en';stageTime=time;
 const t=time;headline(t);if(networkMode){ctx.setTransform(1,0,0,1,0,0);ctx.clearRect(0,0,canvas.width,canvas.height);const pixel=scale*ratio;ctx.setTransform(pixel,0,0,pixel,margin*pixel,0);networkRender(t);return;}
 ctx.setTransform(1,0,0,1,0,0);ctx.clearRect(0,0,canvas.width,canvas.height);
 const pixel=scale*ratio;
 ctx.setTransform(pixel,0,0,pixel,margin*pixel,0);
 ctx.lineCap='round';ctx.lineJoin='round';
 const split=S(t,1.14,2.6)-S(t,11.85,13.3);
 const deliver=S(t,7.25,8.85)-S(t,11.85,13.16);
 const calm=1-S(t,1.1,1.64)+S(t,12.52,13.18);
 const center=half-(mini?0:295)*deliver;
 const groupW=(mini?552:861)-(mini?172:316)*split-(mini?50:114)*deliver;
 const groupH=groupW*802/1961;
 const cy=(mini?234:209)-(mini?37:4)*split-(mini?47:-4)*deliver;
 const A={x:center,y:cy},planes=[];
 hits=[];
 stars(t,split);
 const spots=mini?[[66,112],[67,320],[215,65],[534,112],[533,320],[385,65]]:
                     [[232,76],[83,188],[218,303],[962,76],[1117,188],[984,303]];
 const finalPts=mini?[[95,80],[50,184],[113,290],[505,80],[550,184],[487,290]]:
                       [[154,66],[50,191],[151,339],[460,64],[567,183],[455,337]];
 if(split>.001){
  for(let j=0;j<6;j++){
   const start=1.49+[0,.36,.81,.2,.62,1.03][j];
   const born=pop(t,start,.9);
   const fade=1-S(t,11.85+j*.071,12.52+j*.06);
   const opacity=S(t,start-.03,start+.22)*fade*(mini?1-deliver:1-.16*deliver);
   if(opacity<=.002)continue;
   const p=spots[j],q=finalPts[j],phase=t*1.63+j*2.2;
   const a=pt(A.x+(j<3?-1:1)*groupW*.29,A.y+groupH*.055);
   const b=pt(mix(a.x,mix(p[0],q[0],deliver),born)+sin(phase)*4,mix(a.y,mix(p[1],q[1],deliver),born)+cos(phase)*6);
   const h=pt(mix(a.x,b.x,.46),mix(a.y,b.y,.71)+[-44,-54,53,-44,44,54][j]*(mini?.7:1));
   const r=(mini?35:44)*(1-.23*deliver)*born*(1+lift[j]*.18);
   if(r<.1)continue;
   const nodeColor=crew[j][2];
   at(0,0,1,0,opacity);
   ctx.setLineDash([5,7]);ctx.lineDashOffset=-now*16;
   line([[a.x,a.y],[h.x,h.y,b.x,b.y]],nodeColor+'9c',2.1);
   end();
   const f=(t-start)*.81+.051*(t-start)**2;
   if(t<8.15){
    flight(a,b,h,f%1,j);
    if(f>.65)flight(b,a,h,(f-.65)%1,j,true);
    if(f>2.3)flight(b,a,h,(f-.24)%1,j,true);
   }
   planes.push({j,b,r,opacity,start,phase});hits.push({j,x:b.x,y:b.y,r:r+15});
   spark(b.x,b.y,(t-start-.16)/.73,j,12,78);
  }
 }
 // Threads become delivery paths, the outputs race along them and snap into place.
 if(deliver>.001){
  at(0,0,1,0,deliver);
  for(let i=0;i<3;i++){
   const ya=mini?156:176+i*25,xa=mini?280+16*i:437,xb=mini?137+i*161:820+112*i,yb=mini?306:150+i*41;
   const ctrl=pt(mini?xb-70:673,mini?211:67+i*132);
   ctx.setLineDash([4,8]);ctx.lineDashOffset=-t*38;
   line([[xa,ya],[ctrl.x,ctrl.y,xb,yb]],palette[i]+'95',2.3);
   ctx.setLineDash([]);
   const f=t-7.42-i*.18;
   if(f>0&&f<3.85)flight(pt(xa,ya),pt(xb,yb),ctrl,(f*1.65)%1,i,true);
  }
  end()
 }
 // Documents follow accelerating arcs around the team and dock at another assistant.
 if(t>2.75&&t<8.51){
  const routes=mini?[[0,3,0],[4,1,1],[3,0,0],[1,4,1],[0,3,0],[4,1,1]]:[[0,3,0],[5,2,1],[1,4,0],[2,5,1],[3,0,0],[4,1,1],[0,3,0],[5,2,1],[1,4,0]];
  routes.forEach(([l,r,lower],i)=>{
   const start=2.76+i*.65-i*i*.019,span=2.1-i*.094;
   const f=(t-start)/span;
   if(f<=0||f>=1)return;
   const src=planes.find(o=>o.j===l),dest=planes.find(o=>o.j===r);
   if(!src||!dest)return;
   const a=src.b,b=dest.b,go=a.x<b.x?1:-1;
   const ky=lower?(mini?372:354):(mini?41:47);
   const ctrl=pt(half,ky*2-(a.y+b.y)*.5);
   const advance=f=>clamp(f)*.5+smooth(clamp(f))*.5;
   const k=advance(f),pos=bez(a,b,ctrl,k);
   const sz=(mini?.51:.72)*S(f,.01,.22)*(1-S(f,.80,.99));
   for(let j=0;j<19;j++){
    const q=f-j*.009;
    if(q<0)break;
    const z=bez(a,b,ctrl,advance(q)),d=(1-j/20)*(mini?3:5.5);
    ctx.globalAlpha=.62-j*.03;
    round(z.x,z.y+6*sin(j*1.3+i),d,d,1,palette[l])
   }
   ctx.globalAlpha=1;
   output(i,pos.x,pos.y,sz,go*(.32*sin(f*6.28)-.085),clamp(.15+f*2));
   if(f>.79)spark(b.x,b.y,(f-.79)/.21,l,10,57)
  })
 }
 // Single undistorted illustration layer. Camera moves to leave space for the live handoffs.
 const warm=loop===0&&t<.65?.955+.045*elastic(t/.65):1;
 const w=groupW*warm,h=groupH*warm;
 if(art.naturalWidth){
  ctx.drawImage(art,A.x-w/2,A.y-h/2,w,h);
 }
 if(t<1.42&&t>.04&&loop===0){
  const from=pt(A.x+w*.17,A.y-h*.31),to=mini?pt(472,74):pt(1075,79);
  flight(from,to,pt(mix(from.x,to.x,.55),-27),clamp((t-.04)/1.33),1,false)
 }
 if(calm>.001){
  const initial=loop===0&&t<1.6,mid=mini?300:600;
  const leftPos=mini?[117,74]:[126,110];
  const rightPos=mini?[487,63]:[1076,78];
  const x0=leftPos[0],y0=leftPos[1]+sin(t*TAU/3.5)*3.4;
  const x1=rightPos[0],y1=rightPos[1]+cos(t*TAU/3.5)*3;
  at(0,0,1,0,calm);
  if(!mini){
   line([[126,151],[45,202,80,273,169,282]],'#464645',2.45);
   line([[152,269],[170,282],[151,296]],'#464645',2.45);
   line([[1067,128],[1168,156,1160,258,1065,287]],'#464645',2.45);
   line([[1076,270],[1064,287],[1084,293]],'#464645',2.45);
   line([[109,59],[104,43]],'#6484d4',4);line([[94,65],[80,58]],'#6484d4',4);
   line([[1080,333],[1092,325]],orange,4);line([[1086,345],[1101,345]],orange,4);
  }else{
   line([[89,110],[33,124,28,163,57,176]],'#565855',2);
   line([[43,176],[59,177],[58,163]],'#565855',2);
  }
  const a=pt(A.x+w*.185,A.y-h*.36),e=pt(x1-31,y1-10);
  const y=mini?5:3;
  ctx.setLineDash([5,8]);ctx.lineDashOffset=-now*24;
  line([[a.x,a.y],[mid+(mini?130:257),y-32,mid+(mini?225:385),y+98,mid+(mini?136:292),y+81],[mid+(mini?96:220),y+59,mid+(mini?156:311),y-32,e.x,e.y]],'#f88b3c',mini?2:2.5);ctx.setLineDash([]);
  end();
  const bubbles=t<1.65?(loop%2?roles:greet):(loop%2?ready:speech);
  const arrival=initial?(0.82+.18*elastic((t+.04)/.57)):1;
  const bubbleScale=mini?(en?.90:1):1.03;
  say(x0,y0,bubbleScale*arrival,-.113,value(bubbles[0]),0,calm);
  say(x1,y1,bubbleScale*(initial?.79+.21*pop(t,.13,.62):1),.10,value(bubbles[1]),1,calm);
 }
 // The avatars are independent vector characters with different tools, blinking eyes and reactions.
 for(const {j,b,r,opacity,start,phase} of planes){
  at(0,0,1,0,opacity);
  face(j,b.x,b.y,r,lift[j]);
  const label=crew[j][1],show=1-S(deliver,.01,.43);
  if(show&&r>30){
   at(b.x,b.y+r+(mini?17:14),1,0,show);
   word(label,0,0,mini?16:15,610,'#343431');end()
  }
  if(t>3.1&&t<7.9&&r>26){
   const prog=(t-start)*.41+j*.123;
   const fraction=prog%1;
   at(b.x,b.y,1,0,.87);
   ctx.beginPath();ctx.arc(0,0,r+6,-pi/2,-pi/2+TAU*fraction);ctx.lineWidth=3;ctx.strokeStyle=crew[j][2];ctx.stroke();end()
  }
  end()
 }
 if(deliver>.001){
  for(let i=0;i<3;i++){
   const det=[0,2,1][i];
   const begin=7.55+det*.53,k=S(t,begin,begin+.91);
   const p=pt(mini?115+185*i:731+178*i,mini?303+(i===1?-4:8):187+(i===1?-69:0));
   const origin=mini?pt(300,162):pt(490,213);
   const pos=bez(origin,p,pt((origin.x+p.x)/2,mini?192:23),k);
   const fade=1-S(t,11.90+.04*i,12.38+.085*i);
   const sz=(mini?1.20:1.38)*pop(t,begin,.85)*fade;
   output(i,pos.x,pos.y+3.5*sin(t*3+i),sz,(i-1)*.17+(i%2?1:-1)*(1-k)*.62+sin(t*2+i)*.024,clamp(.22+(t-begin)/1.24));
   if(sz>0){
    const label=value([[['代码变更','Code changes'],['验证清单','Checks'],['分析报告','Report']],[['调研摘要','Summary'],['资料清单','Sources'],['用户反馈','Feedback']]][loop%2][i]);
    const labelScale=S(t,begin+.72,begin+1.00)*fade;
    if(labelScale>.05){at(pos.x,pos.y+sz*51+19,labelScale);pill(0,0,label,ink,'#fff',mini?16:15);end()}
   }
   spark(p.x,p.y,(t-begin-.61)/.96,i,21,mini?65:112)
  }
  const finish=S(t,9.52,9.8)*(1-S(t,11.77,12.14));
  if(finish){
   const x=mini?304:907,y=mini?44:327;
   const bounce=pop(t,9.5,.68);
   say(x,y,1.08*bounce,-.055,value(['交付完成！','Delivered!']),1,finish);
   spark(x,y,(t-9.5)/1.25,3,43,mini?108:170)
  }
 }
 if(t>11.94&&t<13.94){
  const phase=clamp((t-11.94)/1.85);
  const a=mini?pt(420,310):pt(929,237),b=mini?pt(400,151):pt(767,58);
  const h=mini?pt(576,26):pt(1270,-68);
  flight(a,b,h,phase,1,false)
 }
 for(const b of bursts){
  const f=(now-b.at)/.95;
  spark(b.x,b.y,f,b.i,28,117)
 }
 bursts=bursts.filter(b=>now-b.at<1);
 if(hot!==-1){
  const hit=hits.find(p=>p.j===hot);
  if(hit){
   const name=crew[hot][en?6:5];
   pill(Math.max(75,Math.min(W-75,hit.x)),hit.y>H*.55?hit.y-hit.r-19:hit.y+hit.r+25,name,ink,'white',mini?19:15)
  }
 }
 const range=Math.round((t/duration)*1000);
 if(lastRange!==range){
  scrub.value=String(range);scrub.style.setProperty('--t',range/10+'%');
  lastRange=range
 }
}


function resize(){
 mini=matchMedia('(max-width:650px)').matches;
 W=mini?600:1200;H=mini?418:400;half=W/2;
 const rc=root.getBoundingClientRect(),cw=canvas.getBoundingClientRect().width;
 scale=rc.width/W;ratio=Math.min(2.25,devicePixelRatio||1);
 margin=(cw/scale-W)/2;
 canvas.width=Math.round(cw*ratio);canvas.height=Math.round(rc.height*ratio);
 if(available)render(stageTime)
}
function controls(){
 toggle.querySelector('use').setAttribute('href',userPaused?'#play':'#pause');
 const names=en?['Replay animation','Animation position','Animation speed','Resume animation','Pause animation']:['重播动画','动画进度','动画速度','继续动画','暂停动画'];
 [restart,scrub,speed,toggle].forEach((el,i)=>{
  const name=names[i===3&&!userPaused?4:i]+(i===2?' '+rate+'×':'');el.setAttribute('aria-label',name);el.title=name
 });
 speed.textContent=rate+'×'
}
function tick(ms){
 if(!playing)return;
 const delta=clock?Math.min(.08,(ms-clock)/1000):0;
 now+=delta*rate;clock=ms;
 for(let i=0;i<lift.length;i++)lift[i]+=((hot===i?1:0)-lift[i])*clamp(delta*14);
 stageTime+=delta*rate;
 if(stageTime>=duration){stageTime-=duration;loop++;hot=-1;canvas.style.cursor=''}
 render(stageTime);
 raf=requestAnimationFrame(tick);
}
function update(){
 const run=available&&visible&&focused&&!userPaused;
 controls();
 if(run===playing){if(available&&!playing)render(stageTime);return}
 playing=run;clock=0;
 if(playing)raf=requestAnimationFrame(tick);else{cancelAnimationFrame(raf);if(available)render(stageTime)}
}
toggle.onclick=()=>{userPaused=!userPaused;update()};
restart.onclick=()=>{userPaused=false;stageTime=now=loop=0;hot=-1;bursts=[];update();render(0)};
speed.onclick=()=>{rate=rate===1?1.5:rate===1.5?2:rate===2?.5:1;controls()};
scrub.oninput=()=>{stageTime=+scrub.value/1000*duration;now=stageTime;bursts=[];userPaused=true;update()};
function pointer(e){
 const r=canvas.getBoundingClientRect();
 return {x:(e.clientX-r.left)/scale-margin,y:(e.clientY-r.top)/scale}
}
function hitTest(p){return hits.find(u=>Math.hypot(p.x-u.x,p.y-u.y)<u.r)}
canvas.addEventListener('pointermove',e=>{
 mouse=pointer(e);hot=hitTest(mouse)?.j??-1;
 canvas.style.cursor=hot!==-1||Math.abs(mouse.x-half)<W*.38?'pointer':'';
 if(!playing&&available)render(stageTime)
});
canvas.addEventListener('pointerleave',()=>{hot=-1;mouse={x:-2000,y:-2000};if(!playing&&available)render(stageTime)});
canvas.addEventListener('click',e=>{
 const p=pointer(e),hit=hitTest(p);
 if(!hit&&Math.abs(p.x-half)>W*.38)return;
 if(userPaused&&reduce.matches)return;
 if(!hit&&stageTime<1.2)stageTime=1.2;
 if(!hit&&stageTime>10.7)stageTime=11.9;
 if(hit){lift[hit.j]=1;hot=hit.j}
 bursts.push({x:p.x,y:p.y,at:now,i:hit?.j??1});if(bursts.length>8)bursts.shift();
 userPaused=false;update()
});
document.addEventListener('visibilitychange',()=>{focused=!document.hidden;update()});
document.addEventListener('pnLang',()=>{if(available){prevTitle='';render(stageTime);controls()}});
reduce.addEventListener?.('change',e=>{userPaused=e.matches;if(e.matches)stageTime=0;update()});
new IntersectionObserver(entries=>{visible=entries[0].isIntersecting;update()},{rootMargin:'32px'}).observe(root);
new ResizeObserver(resize).observe(root);
function mount(){
 if(available||!art.naturalWidth)return;
 available=true;resize();root.classList.add('ready');toolbar.hidden=false;controls();update()
}
if(art.complete)mount();else art.addEventListener('load',mount,{once:true});
window.qaFrame=(n)=>{userPaused=true;update();stageTime=now=n;render(n);controls();return JSON.stringify({W,H,t:n,visible,playing,available,w:canvas.width,h:canvas.height})};
})();
