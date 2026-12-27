const paths={
  network:'M6 8l5-4 7 4 1 8-7 4-8-5zM6 8l6 5 6-5M12 13v7M4 15l8-2 7 3',
  chat:'M4 4h16v12H11l-5 4v-4H4zM8 9h8m-8 3h5',
  people:'M15 20v-2a5 5 0 0 0-5-5H7a5 5 0 0 0-5 5v2M12 7a3.5 3.5 0 1 1-7 0 3.5 3.5 0 0 1 7 0M16 4a3.5 3.5 0 0 1 0 7m1 3a5 5 0 0 1 5 5v1',
  close:'m6 6 12 12M6 18 18 6',send:'m3 11 18-8-8 18-2-8zM11 13 21 3',
  search:'M17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0m-2 5 6 6',
  arrow:'M3 12h18m-6-6 6 6-6 6',back:'M21 12H3m6-6-6 6 6 6',chevron:'m9 5 7 7-7 7',
  plus:'M5 12h14M12 5v14',minus:'M5 12h14',fit:'M4 9V4h5m6 0h5v5m0 6v5h-5m-6 0H4v-5M15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0',
  lock:'M5 10h14v11H5zM8 10V7a4 4 0 0 1 8 0v3m-4 5v2',copy:'M8 9h12v12H8zM4 15H3V3h12v2',
  down:'m6 9 6 6 6-6',play:'m7 4 12 8-12 8z',pause:'M8 5v14m8-14v14',
  time:'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0M12 7v5l3 2',
  refresh:'M20 7v5h-5m-11 5v-5h5M20 12a8 8 0 0 0-14-5m-2 5a8 8 0 0 0 14 5',
  pulse:'M2 12h5l3-8 4 16 3-8h5',home:'M3 12h5l6-8 6 8H9l5 8 6-8',
  filter:'M3 6h18m-15 6h12m-9 6h6',box:'M4 6h16v13H4zM4 7l8 6 8-6',
  check:'m3 12 5 5 12-12',expand:'M4 9V4h5M15 4h5v5m0 6v5h-5M9 20H4v-5',
  next:'m5 5 10 7-10 7zm13 0v14',prev:'m19 5-10 7 10 7zM6 5v14',
  reset:'M3 6v6h6M4 12a8 8 0 1 1 2 6',eye:'M2 12Q12-3 22 12 12 27 2 12M15 12a3 3 0 1 0-6 0 3 3 0 0 0 6 0',
}
export const icon=(name,size=17)=>`<svg width="${size}" height="${size}" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.7"><path d="${paths[name]}"/></svg>`
const h=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]))
const key=(id,ic,title,extra='')=>`<button type="button" data-cmd="${id}" aria-label="${title}" title="${title}" ${extra}>${icon(ic)}</button>`
const select=(name,title,opts,ic)=>`<label class="f-select" title="${title}">${icon(ic,15)}<select aria-label="${title}" data-select="${name}">${opts.map(o=>`<option value="${h(o[0])}">${h(o[1])}</option>`).join('')}</select>${icon('down',13)}</label>`

export const intro=`
  <div class="f-work">
    <section class="f-stage" aria-label="信息流图">
      <div class="f-overview"><div class="f-statistics" id="flowTotals"></div>
        <div class="peer-switch"><button type="button" id="flowPair" hidden></button><button id="exitPair" type="button" data-cmd="map" aria-label="退出双方往来" title="回到全图" hidden>${icon('close',15)}</button></div>
        <div class="f-filter">
        ${select('period','时间范围',[['0','全部时间'],['24','近 24 小时'],['6','近 6 小时'],['1','近 1 小时']],'time')}
        ${select('kind','通信类型',[['all','全部通信'],['dsh','DSH 内部'],['grok','Grok Bot 内部'],['codex','Codex 内部'],['between','智能体之间'],['human','人和助手'],['dshAll','DSH 相关'],['grokAll','Grok Bot 相关'],['build','Grok Build'],['wire','定向信件'],['read','有正文']],'filter')}
        </div></div>
      <div class="f-map" id="flowCanvas">
        <canvas class="map-base" aria-hidden="true"></canvas><canvas class="map-live" aria-hidden="true"></canvas>
        <div class="map-hits" role="group" aria-label="圆点表示独立个体，菱形表示未绑定会话"></div><div class="map-tip" hidden></div>
      </div>
      <div class="f-quiet" id="flowNotice" hidden></div>
      <div class="f-scope" id="flowScope" hidden></div>
      <div class="f-zoom">
        ${key('in','plus','放大')}<output id="flowZoom">100%</output>${key('out','minus','缩小')}
        ${key('fit','fit','还原视图')}${key('expand','expand','隐藏或显示右栏')}
      </div>
      <div class="f-legend" id="flowLegend"></div>
      <div class="f-timeline">
        <div class="f-time-head"><span id="flowPlayLabel">历史回放</span><span id="flowCursor"></span>
          <button data-cmd="reset" type="button">${icon('reset',14)}全部记录</button></div>
        <div class="f-ruler">
          <button type="button" id="flowPlay" data-cmd="play" title="回放通信历史" aria-label="回放通信历史">${icon('play',19)}</button>
          <div class="f-track"><div id="flowBins"></div>
            <input type="range" id="flowRange" min="0" max="1000" value="1000" aria-label="按时间浏览投递记录">
            <div class="f-stamps" id="flowStamps"></div>
          </div>
          <button type="button" data-cmd="speed" id="flowSpeed" title="回放速度">1×</button>
        </div>
      </div>
    </section>
    <aside class="f-pane" aria-label="节点和通信记录">
      <div class="f-pane-tabs"><button type="button" data-cmd="history" class="active">收发记录</button><button type="button" data-cmd="dsh">DSH 内部</button><button type="button" data-cmd="grok">Grok Bot 内部</button><button type="button" data-cmd="codex">Codex 内部</button>${key('refresh','refresh','刷新最新记录')}</div>
      <div class="f-search">${icon('search',17)}<input type="search" autocomplete="off" aria-label="搜索节点或信封编号" placeholder="搜索节点、角色或 #编号" id="flowFind">${key('clear','close','清除搜索')}</div>
      <div id="flowSelection"></div>
      <div id="flowPairInfo" hidden></div>
      <div id="flowRecent" hidden></div>
      <div id="flowListTitle" class="f-caption"></div>
      <div id="flowList" tabindex="0" aria-label="收发详情"></div>
      <div id="flowFooter" class="f-footer">${icon('lock',13)}<span id="flowPrivacy"></span>
        <button data-cmd="source" aria-expanded="false" aria-controls="flowSource" type="button">记录来源</button>
        <div class="f-source" id="flowSource" hidden></div></div>
    </aside>
  </div>
  <div id="flowToast" role="status" hidden></div>
`
