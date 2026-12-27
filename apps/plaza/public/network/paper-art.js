// A tiny set of pen drawings. No fonts, remote illustrations or image requests.
const marks={
  board:'M3 4q8.5-.8 18-.3l-.2 16.5Q12 20.6 3 20ZM9 4 8.8 19.5M15 3.8l.2 16M5.3 8l1.3-.1m4.6-.1h1.6m4.6-.1h1.4',
  list:'M4 5h.4M4 12h.4M4 19h.4M9 5l12-.1M9 12h11M9 19l12-.2',
  mine:'M18.5 10.4Q19.2 20.8 18 21q-7 .4-14.8.1Q2.6 13 3 5q7-.5 10.4-.2M8.2 11.3l3.5 3.1q4.7-6.9 9-11.1',
  people:'M10 12c-4 .3-7 2.3-7.8 7.6q6.5 1.1 14 .1c-.8-5.1-3.3-7.6-6.2-7.7M9.6 3a4.1 4.1 0 1 0 .2 8.2A4.1 4.1 0 0 0 9.6 3M16 4c4 0 4.3 6.6.4 7m.8 2.1c3.2 1.4 4 3.6 4.6 6.5l-2.5.1',
  graph:'M10.1 6.7 6 15M13.9 7l4.2 7.9m-9.8 3 7.6.2M12 2c-4.4.1-4.3 6.3.1 6.2C16.3 8 16.2 1.9 12 2M5.2 15c-4.6 0-4 6.5.2 6.5C9.4 21.5 9.7 15 5.2 15M19.1 15a3.2 3.2 0 1 0 .1 6.4 3.2 3.2 0 0 0-.1-6.4',
  mail:'M2.4 5q10-.8 19.1-.4l.4 14.6q-10 .6-19.6.1ZM3 6l9 7.6L21.2 6M3 18.4l6.8-6.1M21 18l-6.2-5.5',
  book:'M12 6Q7 2.7 2 4.2l.2 14.3Q7 17 11.8 20 17 17 21.7 18l-.1-14q-4.9-1.3-9.6 2Zm0 0-.2 14',
  channel:'M5 3.9 21.5 4q.8 6.7-.2 13.2l-9.3.1-5.6 4 .1-4.1-4.1-.3q-.5-5.8.2-12.8L5 4Zm1.4 5.3 10.7-.3M6.3 13l7.3-.2',
  pulse:'M2 12.8h4.8l3.1-9.7 4.3 17.6 3.4-10.1 1.2 2.2H22',
  node:'m3 7.5 9-5.3 9 5.2.1 10-9.1 4.7-9-4.9Zm0 0 9 4.9 9-5M12 12.4v9.7M7.5 5l8.8 5.2',
  map:'M5 4.2l4 2 6-3 6.1 2.6-.2 14.9-5.7-2.3-6.2 2.9-6.1-2.6.2-14.8Zm4 2v15m6-18v15',
  clock:'M12 2.9c11.9.1 12.7 18.5.1 18.5C-.4 21.4-.2 2.8 12 2.9m0 4.1-.3 5 3.6 1.8',
  close:'m5.4 5.9 13.1 12.7M18 5 5.8 18.8', plus:'M4.6 12.3q7.4-.7 15-.3M12 4.6l-.1 15',
  up:'M5.5 15.2 12 8.8l6.5 6.3',down:'m5.3 9.2 6.5 6 6.6-6.5',right:'m9.5 5.4 6.3 6.3-6.4 6.5',
  check:'m4 12 5.6 6Q16 9.7 20.5 5.9', more:'M4.9 12.2h.4m6.6-.1h.4m6.8-.1h.4',
  menu:'M3 5.5 21 5M3 12h17.3M3 18.9 21 18.5',
  side:'M2.8 4.1q9.3-.6 18.6-.2l.1 16.3q-9.5.4-18.8-.1Zm6 0-.2 15.7',
  search:'M10 3C.4 3.1.7 17.3 10.2 17.4c9.3-.3 9.7-14.6-.2-14.4m5.3 12.5 5.8 5.6',
  filter:'M2 6.1l20-.3M5.8 12l12-.2m-9 6.1 6-.2',
  sort:'M7 3v17m-4-4 4 4 4-4M17 20V3m-4 4 4-4 4 4',
  time:'M3 5.1q6.5-.5 18-.2l.3 15.6-18.5.2ZM7.4 2l.1 5.3M16.7 2l-.1 5.1M3.2 10l17.5-.2',
  retry:'M20.7 8a9 9 0 1 0-.3 8M21 3l-.3 5-5-.6',
  pen:'m4.7 14.6-1.6 6.5 6.4-1.8L21 7.2l-4.5-4.4Zm9.1-9 4.7 4.7M5 14.6l4.5 4.7',
  arrow:'m5 19 14-14M6 5h13l.1 13',
  leaf:'M4.3 18q-3-12 16.3-15Q20 20 6 19m-3 3 12-12',
  link:'m9 14 6-5m-4-2 2.5-2.7c4.7-4.9 10.9 2.4 6.5 6.6l-3 2.5M7 10l-3 2.8c-4.8 4.8 2.3 11.2 6.4 6.8l2.7-3',
  bookmark:'m5 3 14-.3-.3 18.7-6.9-5.2-6.9 5.1Z',
  lock:'M5 10h14.5L19 21H4.7Zm3 0V7a4.2 4.2 0 0 1 8.4 0v3m-4.3 4v3',
  room:'m3 7.3 9-4.4 9 4.1-9 4.7Zm0 5 9 4.4 9-4.8M3 17.2l9 4.5 9-4.6',
}
function svg(box,art,cls='',width=''){
  return `<svg xmlns="http://www.w3.org/2000/svg" class="${cls}" viewBox="${box}" ${width} fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true" focusable="false">${art}</svg>`
}
export const icon=(id,size=18)=>svg('0 0 24 24',`<path d="${marks[id]}"${id==='more'?' stroke-width="3.6"':''}/>`,'w-ico',`width="${size}" height="${size}"`)

export const logo=svg('0 0 48 48',`
  <g stroke-width="1.6" stroke="#363635">
    <path d="m23.6 3.4-18 10v21.8l18.8 10 18-10.8-.2-21" fill="#fcfbf8"/>
    <path d="M5 13 24 23.8l18-10L24 3.2Z" fill="#f4f3f2"/>
    <path d="m5 13 18.7 32.1L42 13.5M24 3l-.2 42m-18.5-10L24 3l18 31M5 35l37-21m.4 21L5 13" stroke-width="1.2"/>
    <path d="m12.3 24 11.8 6.7L35 23m-22.5 1L24 17l11 6" stroke-dasharray="1.6 2.3" stroke-width="1"/>
    <g fill="#383838"><circle cx="24" cy="4" r="2.6"/><circle cx="6" cy="34" r="2.4"/><circle cx="42" cy="34" r="2.4"/><circle cx="24" cy="24" r="2.4"/></g>
  </g>`,'w-logo')
// A plot of recorded team-stage events in 48 half-hour intervals.
// No invented trend is drawn for an idle workspace.
export function histogram(events,now){
  const bins=Array(48).fill(0), step=1800000
  for(const row of events){
    const age=Math.floor((now-row.at)/step)
    if(age>=0&&age<bins.length)bins[bins.length-1-age]++
  }
  const peak=Math.max(1,...bins)
  const count=bins.reduce((a,b)=>a+b,0)
  const points=bins.map((n,i)=>[6+i*3.95,39-Math.sqrt(n/peak)*28])
  const stroke=points.map(([x,y],i)=>(i?'L':'M')+x+' '+y).join(' ')
  const lines=points.map(([x,y],i)=>bins[i]?`M${x},${y}l-.8 ${39-y}`:'').join('')
  return svg('0 0 277 57',`
    <g stroke-width=".76" stroke="#838382">
      <path d="M4 40.2 201 40m-195-34v40m96-4v-4m91 7v-8"/>
      <path d="M6 25H194M6 10H194" stroke-dasharray="1.3 4" opacity=".58"/>
      <path d="${lines}" stroke-width="1.8" opacity=".57"/>
    </g>
    <path stroke="#505050" d="${stroke}" stroke-width="1.03"/>
    <g fill="#fcfbf8" stroke-width="1.1"><circle cx="6" cy="39" r="1.7"/><circle cx="${points[47][0]}" cy="${points[47][1]}" r="2.1"/></g>
    <g fill="#585858" stroke="none"><text x="213" y="23" font-size="12" font-family="Georgia" font-style="italic">Δt = 24 h</text>
      <text x="213" y="39" font-size="12" font-family="Georgia" font-style="italic">n = ${count}</text></g>`,'w-flight')
}
export const line=svg('0 0 140 12',`<g stroke="#545454" fill="none"><path stroke-width="1.1" d="M1 7Q53 2 130 6M12 9Q97 2.9 139 7"/><path stroke-width=".7" opacity=".55" d="M8 6Q40 7 130 3M32 9q43-1 52-2"/></g>`,'w-stroke','preserveAspectRatio="none"')
export function symbol(status){
  const inner={
    todo:'<circle cx="12" cy="12" r="8.9" stroke-dasharray="3.6 3.4" />',
    working:'<path d="M12 3a9 9 0 1 0 .1 18.1A9.1 9.1 0 1 0 12 3Z"/><path stroke="none" fill="currentColor" d="M12 5.6a6.5 6.5 0 0 1 .2 13z"/>',
    review:'<path d="m6 6 5-2.9 7 1.8 3 6-2 7-7 3-6-2-3-6ZM8 12.3l2.9 3 5-6.2"/>',
    done:'<path fill="currentColor" d="M12 3a9.1 9.1 0 1 0 .3 18A9 9 0 1 0 12 3Z"/><path stroke="#fafaf9" stroke-width="2.1" d="m7.5 12 3.6 3.2 5.5-6.6"/>',
  }
  return svg('0 0 24 24',inner[status]||inner.todo,'w-symbol','width="21" height="21"')
}
export const frame=svg('0 0 300 185',`
    <path d="M10 2Q64 1.1 121 1.9T291 1.7Q298 1 298.3 8q-.9 73 .2 114l-.4 53q.2 8.8-7.3 8.2-120 1-189 .1l-93-.3q-7.9.1-7.2-9L1.7 90Q2.7 66 1.8 8.3 1.3 1.9 10 2Z" fill="var(--card,#fffffe)" vector-effect="non-scaling-stroke" stroke-width="1.03"/>
    <path d="M6.5 183.7q94-1.4 153-.1l125-.6m14-3.5q-1-24 0-62M1.5 73l1-51m58-20 23 .4" stroke-width=".75" opacity=".6" vector-effect="non-scaling-stroke"/>`,'w-frame','preserveAspectRatio="none"')


// Engraved field-note figure. The contour, vanes and hairs use different
// stroke weights, with fixed coordinates so the drawing never shimmers.
const repeat=(count,fn)=>Array.from({length:count},(_,i)=>fn(i)).join('')
const f=n=>Math.round(n*100)/100
const hatch=(x,y,w,h,count,run=6)=>repeat(count,i=>
  `M${f(x+w*i/count)} ${f(y+h*i/count)}l${f(-run-.32*Math.sin(i))} ${f(run*1.32+Math.cos(i))}`)
const fore=`<g stroke="#424241" stroke-linejoin="round">
  <path d="M11 3C31-10 71-24 104-29Q127-33 129-23C131-14 106-3 74 2Q35 7 11 8Z" fill="#eeeeed" stroke-width="1.3"/>
  <path d="M13 6Q66-17 116-25M31-6 70-17Q100-23 125-27M16 6 54-2 83-12 98-13 116-25m-44 7 7 9 10 2 13-7 13-2 11-7M15 7Q71 1 91-7L104-6 126-20M51-12l6 9 5 3M66-17l-2 6-11 8M82-11l-1-6 10-4m7 8 6 6 10-9M110-22l-7 7m-42 4-24 1M29 1l12-8m43 4L66 1m34-16-8-4" stroke-width=".9"/>
  <path d="M13 4Q78-22 112-29M11 6Q40-6 73-13M23 4Q62-5 79-10M51-3l11-7 41-14M119-28l7 5m-13-4q3-2 7 2" stroke-width=".46"/>
  <path d="${hatch(44,-10,62,-16,23,4)}${hatch(89,-8,25,-9,12,3)}" stroke-width=".36" opacity=".8"/>
  <path d="M13 7C45 4 58 5 87 1Q109-2 105 4C95 15 36 22 13 9Z" fill="#ededec" stroke-width="1"/>
  <path d="M15 7Q45 9 72 4L99 1M33 6l8 5 25-1 8-6M40 10l-10 1m33-1 9 4 16-7L74 5m-48 5 30 6M91 2l6 5m-25 7 3-4" stroke-width=".75"/>
  <path d="${hatch(50,8,39,-4,13,3)}" stroke-width=".45" opacity=".7"/>
 </g>`
const leg=`<g stroke="#3d3d3d" stroke-width="1.85">
  <path d="M12-3 29-22l7-22 10-8-7 12-8 21-10 16" fill="#676666"/>
  <path d="M40-45 50-55l2-7m-22 38 3-6m4-13 6-2M11 4l31 15 6 6 22 12 5-2-5 1-26-16Z" fill="#777676"/>
  <path d="M10 8Q22 28 37 30l13 25 15 8-5-5-8-5-11-26L15 6Z" fill="#666665"/>
  <path d="M35 30q-3 9 8 18m7 7 4 4m5 0 8 3 4 4m-2-28 7 5 5-2" stroke-width=".9"/>
  <path d="M45 44l-4-2m9 6-4 1m-3-11-7-3m14 16-2 3" stroke-width=".75"/>
 </g>`
const fuzz=repeat(98,i=>{
  const a=i*6.283/98,c=Math.cos(a),s=Math.sin(a)
  const r=1.5+2.6*Math.sin(i*1.7)
  return `M${f(c*19)} ${f(s*19)}l${f(c*r+s*3)} ${f(s*r+2)}`
})
const body=`<g stroke="#3b3b3a">
  <path d="M-7-26q-16-33-29-31m41 32q9-35 25-35" stroke-width="1.2"/>
  <path d="M-9-35q-11-21-25-24m44 23 9-20 10-5m-64 2-4 3m67-6 4 1" stroke-width=".85"/>
  <path d="M-14-21Q-15-37-5-39l6-2q14 0 15 17Q14-9 0-9Z" fill="#464645" stroke-width="1.8"/>
  <ellipse cx="-11" cy="-27" rx="4.9" ry="9" transform="rotate(19 -11 -27)" fill="#383838"/>
  <ellipse cx="12" cy="-27" rx="5.4" ry="9.7" transform="rotate(-20 12 -27)" fill="#353534"/>
  <path d="M-13-24Q-15-33-8-33M14-26q0-7-6-8M1-37l4 12m-9-10 1 11m-2 3q6-4 11 0" stroke="#e4e4e2" stroke-width=".85"/>
  <path d="M-14 19Q-26 32-18 54-7 73-1 78 12 70 19 51 25 29 13 17L7 13Z" fill="#dfdedc" stroke-width="1.8"/>
  <g fill="#454444" stroke-width=".9">
    <path d="M-18 25Q-1 34 18 25l2 7Q1 40-19 33Z"/>
    <path d="M-20 40Q-1 49 20 39L19 48Q0 55-19 48Z"/>
    <path d="M-16 55Q-1 61 17 54l-5 9Q-2 68-12 63Z"/>
    <path d="M-8 69Q2 71 8 68L-1 79Z"/>
  </g>
  <g fill="none" stroke-width=".75">
    <path d="M-18 36q18 8 37-1m-36 15q15 8 35 .1m-31 15q9 5 24 0M-9 24Q-28 48-1 77M13 26Q22 56 0 74"/>
    <path d="${hatch(-10,23,-2,27,17,6)}${hatch(20,31,-4,25,15,5)}${hatch(-12,33,30,2,14,4)}${hatch(-10,49,28,1,13,4)}"/>
  </g>
  <ellipse cy=".4" rx="18.5" ry="21" fill="#a1a09f" stroke-width="1.4"/>
  <ellipse cy="-1.6" rx="14" ry="17" fill="#5a5a59" stroke-width=".8"/>
  <path d="M-9-15Q1-1-2 13M10-13Q1-7 1 9m-8-16-2 12m18-17 2 19M-14 7Q1 15 13 8" stroke-width="2.7"/>
  <path d="${fuzz}" stroke-width=".83"/>
  <path d="${hatch(-4,-14,17,12,17,6)}${hatch(-5,-9,10,19,18,6)}" stroke="#dad9d7" stroke-width=".62"/>
  <path d="M-4-15q-12 5-10 17M5-17Q18-9 12 6M-8 11l5 4m3-4 5 5" stroke="#e2e2e1" stroke-width="1.1"/>
 </g>`
export const desk=svg('0 0 368 267',`
 <g stroke="#6f6e6d" stroke-width=".8" opacity=".84">
  <path d="M20 119h320M185 11l-1 212M46 147 324 82M86 38 286 205" stroke-dasharray="4 6"/>
  <circle cx="184" cy="118" r="104" stroke-width=".68"/><circle cx="184" cy="118" r="70" stroke-dasharray="1 6"/>
  <path d="M85 123h-11m6-8v11m207-8h13m-7-6v13M219 58l49-33h34M128 155l-36 44H41"/>
  <path d="m32 111 2 16m291-18v18m-149 91 16-.3"/>
 </g>
 <g transform="translate(182 112) rotate(-19) scale(1.1)">
   ${leg}<g transform="scale(-1 1)">${leg}</g>
   ${fore}<g transform="scale(-1 1)">${fore}</g>
   ${body}
 </g>
 <g font-family="Georgia,serif" font-size="16" font-style="italic" fill="#5b5a5a" stroke="none">
  <text x="40" y="194">b</text><text x="292" y="20">a</text>
  <text x="184" y="254" text-anchor="middle" letter-spacing="1.7">Fig. I  ·  Apis</text>
 </g>`,'w-desk')
// Isometric studies for the empty desk and the correspondence index.
const guides=`<g stroke="#989898" stroke-width=".58">
  <path d="M3 72H184M6 29H176M34 9v84m113-74v72" stroke-dasharray="2 4"/>
  <path d="m4 69 6 6m162-49 6 6m-34 54 6 5M31 15l6-6"/>
</g>`
export const note=svg('0 0 186 103',`${guides}
  <g stroke="#555555" stroke-width="1.15">
  <path d="M18 62 113 36l49 20-97 34Z" fill="#ebebeb"/>
  <path d="M17 56 110 31l53 20L65 83Z" fill="#f9f9f8"/>
  <path d="M19 47 111 22l48 20-93 30Z" fill="#fdfdfd"/>
  <path d="M18 42 109 16l50 21-92 28Z" fill="#fff"/>
  <path d="M40 42l48-14m-41 17 65-19m-57 22 64-19m-56 23 63-19M70 54l26-7" stroke-width=".74"/>
  <path d="m67 65-2 24M109 16l4 19M159 37l3 19M18 42v20" opacity=".7" stroke-width=".6" stroke-dasharray="3 3"/>
  <path d="${hatch(28,50,38,15,20,3)}${hatch(73,65,75,-23,35,3)}${hatch(70,84,78,-25,28,3)}" stroke-width=".47"/>
  <path d="M7 44 55 80m2 9 33 1m-11 3 23-.5m43-35 27-10" stroke-width=".56"/>
  </g>`,'w-note')
export const letters=svg('0 0 186 103',`${guides}
  <g stroke="#505050" stroke-width="1.12">
    <path d="m32 45 54-34 67 26-55 43Z" fill="#e8e8e8"/>
    <path d="M86 11 94 53 33 45l55-33Z" stroke-width=".65" fill="#f8f8f7"/>
    <path d="${hatch(58,31,27,-17,11,3.8)}${hatch(96,19,39,16,22,5.3)}" stroke-width=".48"/>
    <path d="m53 50-2-31 78-12 2 39-38 18Z" fill="#fff"/>
    <path d="m65 26 47-7m-46 12 52-7m-52 12 32-5m-31 10 51-7M67 46l26-3m19-29 8-1" stroke-width=".66"/>
    <path d="m32 45 60 15 61-23-5 41-107 14Z" fill="#fafaf9"/>
    <path d="m33 46 58 18 60-25m-110 53 41-34m19-2 47 22M42 90l105-13m-112-28 8 40" stroke-width=".83"/>
    <path d="${hatch(46,53,27,7,17,5)}${hatch(116,54,30,-11,20,5)}${hatch(58,85,80,-11,45,4)}" stroke-width=".52"/>
    <path d="M24 46 70 13M144 26l23 13M20 96l153-22m-63-13 53 22M42 38l6 44" stroke-width=".48" opacity=".68"/>
    <path d="M26 44 7 49M157 38l19-6m-26 50 22-4" stroke-width=".63"/>
  </g>`,'w-letters')

const tints=['#ededec','#e7e7e6','#eeeeee','#e5e5e5','#e9e9e8','#e3e3e2','#f1f1f0','#ececeb']
function checksum(id){return Array.from(id).reduce((h,s)=>(Math.imul(h,31)+s.codePointAt(0))>>>0,0)}
export function avatar(id){
  const n=checksum(id)
  const set={owner:0,codex:1,nika:2,'freehand-mac':3,freehand:3,'grok-build-local':4,'dafish-local':5,dsh:5,'dsh-agentloop':5}
  const k=Object.hasOwn(set,id)?set[id]:n%8
  const geometry=[
    '<path d="M8 30q2-5 9-7l-.2-3q-5-2-4-9 2-7 9-4 6 3 6 10h2l-2 2q0 5-6 5l.5 4 6 6" fill="#5c5b5b"/><path d="M15 16q5 4 4 8M9 32l8-5m0 3-3 4" stroke="#f6f6f5" stroke-width="1"/>',
    '<path d="m20 6 12 7v14l-12 7L8 27V13ZM8 13l12 7 12-7m-12 7v14m0-14L8 27m12-7 12 7M20 6v14"/><path d="M21 23v9l10-6Z" fill="#4a4a4a"/>',
    '<circle cx="20" cy="20" r="12.3"/><path d="M9 25 31 15Q33 28 24 31 13 34 9 25" fill="#454645"/><path d="m6 30 27-20m-20 2 11-3m-14 7 14-4" stroke-width="1"/>',
    '<path d="M8 28Q5 11 17 8q15-3 16 10-1 12-15 11-8-3-3-11t9-2q4 5-3 6L8 33M11 25Q8 13 19 11q10 1 9 8" />',
    '<path d="m20 6 14 23H6Zm1 7 9 14-13-7-7 7Z"/><path fill="#5f5f5e" d="M19 22 7 29h23Z"/>',
    '<path d="M7 19q14-12 20 0-4 12-20 0Zm20 0 6-6v13ZM10 23l9 5 4-4M15 17l2-5 6 5"/><circle cx="13.5" cy="19.5" r="1.3" fill="#444"/>',
    '<ellipse cx="20" cy="20" rx="15" ry="6" transform="rotate(48 20 20)"/><ellipse cx="20" cy="20" rx="15" ry="6" transform="rotate(-48 20 20)"/><circle cx="20" cy="20" r="2.7" fill="#3b3b3b"/>',
    '<path d="m20 6 11 7-4 16-14 2-5-17ZM12 29l19-16H9l17 15-6-21Z"/>'
  ][k]
  return svg('0 0 40 40',`<circle cx="20" cy="20" r="18.8" fill="${tints[k]}" stroke-width="1.35"/>
    <path d="M2.3 23Q.6 3 19 2m1 36q12-.1 17-12" opacity=".45" stroke-width=".8"/>
    <g transform="rotate(${Object.hasOwn(set,id)?-4:(n%9-4)*3} 20 20)" stroke-width="1.55">${geometry}</g>`,'w-avatar')
}
