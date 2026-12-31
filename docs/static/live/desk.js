
'use strict';
const $=sel=>document.querySelector(sel), main=$('main'), dialog=$('dialog'), body=$('#body');
const esc=x=>String(x??'').replace(/[&<>"']/g,k=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[k]));
const valid=Number.isFinite, fmt=(x,n=2)=>valid(x)?x.toFixed(n):'—', pct=(x,n=2,sign=true)=>valid(x)?`${sign&&x>0?'+':''}${fmt(x,n)}%`:'—';
const money=x=>!valid(x)?'—':Math.abs(x)>=1e12?fmt(x/1e12,3)+' 万亿':Math.abs(x)>=1e8?fmt(x/1e8)+' 亿':fmt(x/1e4,0)+' 万';
const color=x=>x>0?'up':x<0?'down':'', sign=(x,m=pct(x))=>`<span class="${color(x)}">${esc(m)}</span>`;
const tm=t=>t?esc(t.slice(11,19)):'—', md=t=>esc(t?.slice(5,10)??'—'), hm=t=>tm(t).slice(0,5);
const seal=t=>t?String(t).padStart(6,'0').replace(/(..)(..)(..)/,'$1:$2:$3'):'—';
const uniq=list=>[...new Set(list.filter(Boolean))], empty=text=>`<div class="empty">${esc(text)}</div>`;
const note=text=>`<div class="note">${text}</div>`, box=(k,v,h='')=>`<div class="box"><small>${k}</small><b>${v??'—'}</b>${h?`<small>${h}</small>`:''}</div>`;
const panel=(title,html,right='',cl='')=>`<section class="card pad ${cl}"><div class="top"><h2>${title}</h2>${right}</div>${html}</section>`;
const table=(headers,rows)=>`<div class="scroll"><table><thead><tr>${headers.map(k=>`<th>${k}</th>`).join('')}</tr></thead><tbody>${rows.join('')}</tbody></table></div>`;
const row=(items,attr='')=>`<tr ${attr}>${items.map(x=>`<td>${x??'—'}</td>`).join('')}</tr>`;
const act=(a,v='')=>`data-action="${a}" data-value="${esc(v)}"`;
const btn=(a,name,v='',cl='control')=>`<button class="${cl}" ${act(a,v)}>${name}</button>`;
const tabs=(key,list)=>`<div class="tabs">${list.map(([k,v])=>btn('tab',v,key+'/'+k,opt[key]===k?'on':'')).join('')}</div>`;
const q=c=>Z.quotes[c]||{}, n=c=>esc(q(c).name||c||'—'), detail=c=>A.details[c]||{};
const stock=c=>c?btn('stock',n(c),c,'stock'):'—', nameCell=c=>`<button class="name" ${act('stock',c)}>${n(c)}<small>${esc(c)}</small></button>`;
const chips=list=>(list||[]).map(stock).join('　')||'—';
const legend=`<div class="legend"><span><i></i>分时</span><span><i class="gold"></i>均价</span></div>`;
const stageName={off:'休市',pre:'盘前',auction:'试撮',wait:'开盘确认',am:'早盘',lunch:'午休',pm:'午盘',closing:'尾盘竞价',closed:'已收盘'};
const roleName={primary:'首选',backup:'备选',watch:'观察'}, kindName={paper:'模拟汇总'};
const opt={direction:'industries',period:'flow',order:'default',level:'主板',tier:'strength',pool:'zt',acct:'paper',page:0,query:''};
let Z,A,R,P,at='',modal='',selected='',timeline,validation,comparison,ws,ok=false,lastSeen=0,lastPing=0,serverOffset=0,version=-1,loading=false,pending=false,toastTimer,benchError='',auditBusy=false;
const route=()=>location.hash.slice(1)||'home';
// All files are relative to this Pages project. No RPC, login or order path.
if('serviceWorker' in navigator && window.isSecureContext){
 navigator.serviceWorker.register('./sw.js',{scope:'./',updateViaCache:'none'}).catch(()=>{});
}
// Display-only OHLC. Never reconstruct a candle from a return or previous close.
const KChart=(()=>{
  const up='#cf3c38', down='#00856a', flat='#657585';
  const price=x=>Number.isFinite(x)?x.toFixed(2):'—';
  const color=d=>d>0?up:d<0?down:flat;
  const money=x=>!(x>0)?'—':x>=1e8?price(x/1e8)+'亿':price(x/1e4)+'万';
  const valid=b=>!!b&&[b.open,b.high,b.low,b.close].every(n=>Number.isFinite(n)&&n>0)
    &&b.low<=Math.min(b.open,b.close)&&b.high>=Math.max(b.open,b.close);
  function history(code,dates,days,frame){
    const byDate=new Map(days.filter(d=>d.market_closed&&d.date<frame.date).map(d=>[d.date,d]));
    return dates.map(date=>{
      if(date===frame.date){
        const q=frame.quotes[code];
        if(!q||q.at?.slice(0,10)!==date||q.stale||q.conflict||q.suspended||q.volume===0||
          !(q.amount>0)||frame.phase==='auction')return {date};
        return {date,open:q.open,high:q.high,low:q.low,close:q.price,amount:q.amount,pct:q.pct,
          partial:!frame.closedVerified};
      }
      const d=byDate.get(date),t=d?.ticks?.[code];
      if(!t||!(t[2]>0))return {date};
      const [open,high,low]=d.ohl?.[code]||[];
      return {date,open,high,low,close:t[0],pct:t[1],amount:t[2]};
    });
  }
  function mount(el,series,trade){
    if(!el)return;
    el.replaceChildren();
    const count=series[0]?.bars.length;
    if(!count){el.textContent='暂无日线数据';return}
    const width=460,left=63,right=21,top=trade?34:14,bottom=trade?176:168;
    const vol=bottom+(trade?36:16),base=vol+38,step=(width-left-right)/count;
    const cx=i=>left+(i+.5)*step;
    const cards=series.map(({name,bars})=>{
      const panel=document.createElement('div');
      panel.className='kc';
      el.append(panel);
      const ok=bars.filter(valid);
      if(!ok.length){
        panel.textContent=name+' · 开高低收数据不完整，暂无日K';
        return null;
      }
      const hi=Math.max(...ok.map(b=>b.high)),lo=Math.min(...ok.map(b=>b.low));
      const pad=Math.max((hi-lo)*.075,hi===lo?hi*.015:.005);
      const y=p=>top+(hi+pad-p)/(hi-lo+2*pad)*(bottom-top);
      const peak=Math.max(1,...ok.map(b=>b.amount||0)),w=Math.min(25,step*.58);
      let svg='<rect class="kc-band" y="2" width="'+step+'" height="'+base+'" fill="#718f9317"/>';
      for(let k=0;k<=3;k++){
        const p=hi+pad-(hi-lo+2*pad)*k/3;
        svg+='<path d="M'+left+' '+y(p)+'H'+(width-right)+'" stroke="#e4e9e8"/>'+
          '<text x="'+(left-8)+'" y="'+(y(p)+4)+'" text-anchor="end">'+price(p)+'</text>';
      }
      svg+='<path d="M'+left+' '+base+'H'+(width-right)+'" stroke="#ccd5d4"/>'+
        '<text x="9" y="'+(vol+20)+'">成交额</text>';
      const labels=new Set(Array.from({length:Math.min(5,count)},(_,i)=>Math.round((count-1)*i/Math.max(1,Math.min(4,count-1)))));
      bars.forEach((b,i)=>{
        const x=cx(i);
        if(labels.has(i)&&/^\d{4}-\d{2}-\d{2}$/.test(b.date))
          svg+='<text x="'+x+'" y="'+(base+20)+'" text-anchor="middle">'+b.date.slice(5).replace('-','/')+'</text>';
        if(!valid(b)){
          svg+='<text class="kc-gap" x="'+x+'" y="'+((top+bottom)/2)+'" text-anchor="middle">缺</text>';
          return;
        }
        const rising=b.close>b.open,tone=color(b.close-b.open),h=Math.abs(y(b.close)-y(b.open));
        const v=(b.amount||0)/peak*(base-vol);
        svg+='<g class="kc-bar" stroke="'+tone+'" stroke-width="1.7">'+
          '<path d="M'+x+' '+y(b.high)+'V'+y(b.low)+'"/>'+
          (h<1?'<path d="M'+(x-w/2)+' '+y(b.close)+'h'+w+'"/>':
           '<rect x="'+(x-w/2)+'" y="'+Math.min(y(b.open),y(b.close))+'" width="'+w+'" height="'+h+'" fill="'+(rising?'#fff':tone)+'"/>')+
          '</g><rect x="'+(x-w/2)+'" y="'+(base-v)+'" width="'+w+'" height="'+v+'" fill="'+tone+'" opacity=".69"/>';
        if(trade&&(b.date===trade.entry||b.date===trade.exit)){
          const buy=b.date===trade.entry,m=buy?up:down,py=y(buy?trade.buy:trade.sell);
          const my=buy?y(b.low)+19:y(b.high)-19;
          svg+='<g class="kc-trade" fill="'+m+'"><path d="M'+x+' '+py+'V'+my+'" stroke="'+m+'" stroke-dasharray="3 2"/>'+
            '<circle cx="'+x+'" cy="'+py+'" r="4.2" stroke="white" stroke-width="1.5"/><circle cx="'+x+'" cy="'+my+'" r="10"/>'+
            '<text x="'+x+'" y="'+(my+4.5)+'" fill="white" font-weight="bold" text-anchor="middle">'+(buy?'B':'S')+'</text></g>';
        }
      });
      panel.innerHTML='<div class="kc-head"><b></b><span></span><strong></strong><small></small></div>'+
        '<div class="kc-ohl"></div><svg role="slider" aria-valuemin="1" aria-valuemax="'+count+'" tabindex="0" viewBox="0 0 '+width+' '+(base+26)+'">'+
        svg+'<path class="kc-guide" stroke="#819393" stroke-dasharray="3 3" opacity=".7" d="M0 2V'+base+'"/></svg>';
      panel.querySelector('b').textContent=name;
      const graph=panel.querySelector('svg');
      graph.setAttribute('aria-label',name+' 日K，左右键切换交易日');
      function point(e){
        const rect=graph.getBoundingClientRect();
        show(Math.floor(((e.clientX-rect.left)*width/rect.width-left)/step));
      }
      graph.onpointerdown=graph.onpointermove=point;
      graph.onkeydown=e=>{
        if(e.key==='ArrowLeft'||e.key==='ArrowRight'){
          e.preventDefault();
          show(index+(e.key==='ArrowLeft'?-1:1));
        }
      };
      return i=>{
        const b=bars[i],delta=panel.querySelector('strong');
        panel.querySelector('.kc-band').setAttribute('x',left+i*step);
        panel.querySelector('.kc-guide').setAttribute('transform','translate('+cx(i)+' 0)');
        panel.querySelector('span').textContent=b.date+(b.partial?' 快照':'');
        delta.textContent=Number.isFinite(b.pct)?(b.pct>0?'+':'')+price(b.pct)+'%':'';
        delta.style.color=color(b.pct);
        panel.querySelector('small').textContent='额 '+money(b.amount);
        const info=panel.querySelector('.kc-ohl');
        info.innerHTML=valid(b)?['开','高','低','收'].map((label,j)=>'<span>'+label+' <b>'+price([b.open,b.high,b.low,b.close][j])+'</b></span>').join(''):'该日数据不全，未绘制蜡烛';
        graph.setAttribute('aria-valuenow',i+1);
        graph.setAttribute('aria-valuetext',b.date+' '+info.textContent);
      };
    });
    let index=-1;
    function show(i){
      i=Math.max(0,Math.min(count-1,i));
      if(i===index)return;
      index=i;
      cards.forEach(f=>f?.(i));
    }
    const entry=trade?series[0].bars.findIndex(b=>b.date===trade.entry):-1;
    show(entry<0?count-1:entry);
  }
  return {mount,history,valid};
})();

// Only anonymized results from closed research accounts.
const trendPreEvidence=(()=>{
  const samples={"recent_5_3":{"signals":11,"closed":4,"hits":0,"hit_rate":0.0,"realized10":0,"win_rate":25.0,"payoff":0.3895005525318309,"avg":-2.069340569446446,"dd":0.2434491736102551,"nav_pct":-0.10267499999999898,"first":"2026-12-01","last":"2026-12-30"},"recent_5_5":{"signals":11,"closed":4,"hits":0,"hit_rate":0.0,"realized10":0,"win_rate":0.0,"payoff":null,"avg":-3.317117565860808,"dd":0.39557065032270744,"nav_pct":-0.2830293333333323,"first":"2026-12-01","last":"2026-12-30"},"recent_10_3":{"signals":5,"closed":0,"hits":0,"hit_rate":null,"realized10":0,"win_rate":null,"payoff":null,"avg":null,"dd":null,"nav_pct":0.0,"first":"2026-12-01","last":"2026-12-30"},"recent_10_5":{"signals":5,"closed":0,"hits":0,"hit_rate":null,"realized10":0,"win_rate":null,"payoff":null,"avg":null,"dd":null,"nav_pct":0.0,"first":"2026-12-01","last":"2026-12-30"},"all_5_3":{"signals":394,"closed":112,"hits":8,"hit_rate":7.142857142857143,"realized10":4,"win_rate":42.857142857142854,"payoff":1.3851075504321484,"avg":0.062342525098959295,"dd":1.2617877604873873,"nav_pct":0.15451100000003257,"first":"2025-01-02","last":"2026-12-30"},"all_5_5":{"signals":394,"closed":112,"hits":13,"hit_rate":11.607142857142858,"realized10":4,"win_rate":42.857142857142854,"payoff":0.993710439588146,"avg":-0.6196048691168373,"dd":3.1838901737948677,"nav_pct":-2.4685379999999704,"first":"2025-01-02","last":"2026-12-30"},"all_10_3":{"signals":135,"closed":35,"hits":1,"hit_rate":2.857142857142857,"realized10":1,"win_rate":25.714285714285715,"payoff":1.4399403173855465,"avg":-1.0934890294488144,"dd":1.3522788179702983,"nav_pct":-0.5614873333333223,"first":"2025-01-08","last":"2026-12-30"},"all_10_5":{"signals":135,"closed":34,"hits":3,"hit_rate":8.823529411764707,"realized10":2,"win_rate":41.1764705882353,"payoff":0.8892767938992023,"avg":-1.1678031970513163,"dd":1.6757632184700944,"nav_pct":-0.3829029999999866,"first":"2025-01-08","last":"2026-12-30"},"2025_5_3":{"signals":199,"closed":54,"hits":5,"hit_rate":9.25925925925926,"realized10":2,"win_rate":48.148148148148145,"payoff":1.3797032669782932,"avg":0.3988058630391991,"dd":0.8172726155699417,"nav_pct":0.6467310000000167,"first":"2025-01-02","last":"2025-12-31"},"2025_5_5":{"signals":199,"closed":54,"hits":6,"hit_rate":11.11111111111111,"realized10":2,"win_rate":48.148148148148145,"payoff":1.0155974679049424,"avg":-0.10461908375106105,"dd":1.4825076133818782,"nav_pct":-0.42169399999998497,"first":"2025-01-02","last":"2025-12-31"},"2025_10_3":{"signals":67,"closed":20,"hits":1,"hit_rate":5.0,"realized10":1,"win_rate":40.0,"payoff":1.4168214456391162,"avg":-0.09533309825221889,"dd":0.39473928714088835,"nav_pct":0.3943936666666732,"first":"2025-01-08","last":"2025-12-31"},"2025_10_5":{"signals":67,"closed":19,"hits":2,"hit_rate":10.526315789473685,"realized10":2,"win_rate":42.10526315789474,"payoff":1.026964558367369,"avg":-0.6766942486218195,"dd":0.6771052309781256,"nav_pct":0.340008666666673,"first":"2025-01-08","last":"2025-12-31"},"2026_5_3":{"signals":195,"closed":57,"hits":3,"hit_rate":5.2631578947368425,"realized10":2,"win_rate":36.8421052631579,"payoff":1.4688136270711898,"avg":-0.259299616223061,"dd":1.1417066231425244,"nav_pct":-0.5064943333333183,"first":"2026-01-05","last":"2026-12-30"},"2026_5_5":{"signals":195,"closed":57,"hits":7,"hit_rate":12.280701754385966,"realized10":2,"win_rate":36.8421052631579,"payoff":1.0643301121969166,"avg":-1.1522831101076314,"dd":2.824984143630882,"nav_pct":-2.1164179999999844,"first":"2026-01-05","last":"2026-12-30"},"2026_10_3":{"signals":68,"closed":15,"hits":0,"hit_rate":0.0,"realized10":0,"win_rate":6.666666666666667,"payoff":1.855776636340193,"avg":-2.4243636043776084,"dd":0.9849377608651899,"nav_pct":-0.9540136666666625,"first":"2026-01-05","last":"2026-12-30"},"2026_10_5":{"signals":68,"closed":15,"hits":1,"hit_rate":6.666666666666667,"realized10":0,"win_rate":40.0,"payoff":0.7594627361358338,"avg":-1.7898745317286788,"dd":1.0665787431727414,"nav_pct":-0.7229116666666596,"first":"2026-01-05","last":"2026-12-30"}};
  const value=(x,unit='',precision=2)=> x==null?'—':Number(x).toFixed(precision)+unit;
  let selected='2026';
  return function show(el,pre,n,custom){
    if(!el||!pre)return;
    const item=h=>samples[selected+'_'+n+'_'+h];
    const a=item(3),b=item(5);
    if(!a||!b){el.textContent='本窗口暂时没有已核验的回测。';return}
    const row=(k,fn)=>'<div><span>'+k+'</span><b>'+fn(a)+'</b><b>'+fn(b)+'</b></div>';
    const pct=v=>value(v,'%',1);
    el.innerHTML=`<section class="card tr-proof">
      <div class="tr-top"><h2>启动前 ${n} 日 · 历史模拟</h2><span>仅供观察</span></div>
      <p>自动参照第 1 名 × 相似股第 1 名 · ${custom?'不适用于手选、筛选或其他参照':'不递补'}</p>
      <div class="tr-tabs">${[['2025','2025'],['2026','2026'],['recent','近 22 日'],['all','全期']].map(
        ([key,title])=>`<button data-tr-span="${key}" aria-pressed="${selected===key}">${title}</button>`).join('')}</div>
      <p>${a.first} 至 ${a.last} · ${a.signals} 个匹配信号</p>
      <div class="tr-stats">
       <div><span>买入日算第 1 天</span><b>持有 3 天</b><b>持有 5 天</b></div>
       ${row('模拟平仓',s=>s.closed+' 笔')}
       ${row('盘中触及 +10%',s=>s.closed?pct(s.hit_rate)+' <small>'+s.hits+'/'+s.closed+'</small>':'—')}
       ${row('到期净赚 ≥10%',s=>s.closed?s.realized10+' 笔':'—')}
       ${row('费后胜率',s=>pct(s.win_rate))}
       ${row('平均盈亏比',s=>value(s.payoff))}
       ${row('单笔平均收益',s=>value(s.avg,'%'))}
       ${row('账户最大回撤',s=>value(s.dd,'%'))}
       ${row('账户净收益率',s=>s.closed?value(s.nav_pct,'%'):'—')}
      </div>
      <p class="tr-warn">2026 年检验未证明正期望。相似分只描述走势，不能当作上涨概率。</p>
      <p>次日 09:40 确认，下一根 5 分钟线穿过限价才计。自可卖日起统计触及，到期 14:50 后按首价减一分模拟退出，限于该段价格范围。每根参与量不超 1%，不足整单则顺延。单边费用 0.1%。</p>
      <p>沪深主板历史日线与 BaoStock 五分钟线。未还原逐笔排队、竞价或完整公告。未到期剔除。回撤按账户五分钟净值计算。无成交或缺少盈亏一侧时相应指标留空。</p>
    </section>`;
    el.querySelectorAll('[data-tr-span]').forEach(button=>button.onclick=()=>{
      selected=button.dataset.trSpan;show(el,pre,n,custom);
    });
  };
})();
// Reference and matches stay in this tab and never enter a trading plan.
const TrendPanel = (() => {
  let chartReadout, worker, job=0, timer, refTag='', currentFrame=null, previousRun='', result=null;
  let view='candle', candleDays=[];
  let mode='pre', period=5, manual='', anchor='', comparison='', directory=[], typed='', focusIndex=-1;
  const filters={sameBoard:false,sameIndustry:false};
  const normal=s=>String(s??'').normalize('NFKC').trim().replace(/\s/g,'').toUpperCase();
  const active=()=>route()==='trend' && !!$('#tr-results');
  const state=()=>[mode,period,manual,filters.sameBoard,filters.sameIndustry].join('/');
  const stamp=()=>at?'历史回放':!navigator.onLine?'离线快照':Z.date<officeClock().slice(0,10)?'历史快照':
    Z.closedVerified?'核验收盘':Z.phase==='closed'?'收盘待核':(ppError||studyIssue||Date.now()-Date.parse(Z.at)>180000)?'延迟快照':'盘中快照';
  function controls(){
    $('#tr-auto').setAttribute('aria-pressed',String(!manual));
    for(const el of main.querySelectorAll('[data-tr-mode]'))
      el.setAttribute('aria-pressed',String(mode===el.dataset.trMode));
    $('#tr-method').textContent=mode==='pre'
      ? '用强势股启动前的 '+period+' 个交易日，对照其他股票截至当前的近 '+period+' 日走势。'
      : '用同一批交易日，对照参照股与其他股票的近期走势。';
    $('#tr-pre-guide').hidden=mode!=='pre';
    $('#tr-backtest').hidden=mode!=='pre';
    $('#tr-same-guide').hidden=mode!=='same';
    for(const el of main.querySelectorAll('[data-tr-period]'))
      el.setAttribute('aria-pressed',String(period===+el.dataset.trPeriod));
    for(const el of main.querySelectorAll('[data-tr-filter]'))
      el.setAttribute('aria-pressed',String(filters[el.dataset.trFilter==='board'?'sameBoard':'sameIndustry']));
    $('#tr-asof').textContent=stamp()+' · '+Z.at.slice(0,19).replace('T',' ')+' 北京时间';
  }
  function setup(){
    main.innerHTML=`<section id="tr" class="tr">
      <div class="tr-heading"><div><h1>趋势选股</h1><small id="tr-asof"></small></div>
      <div class="tr-tools">
        <button id="tr-auto">自动跟踪强势股</button>
        <div class="tr-input">
          <input type="search" id="tr-search" placeholder="股票代码或简称" aria-label="自选参照股票代码或简称" autocomplete="off" enterkeyhint="search" aria-controls="tr-found" aria-expanded="false">
          <button id="tr-submit">找相似</button><div id="tr-found" hidden></div>
        </div>
      </div></div>
      <div id="tr-message" role="status" hidden></div>
      <div class="tr-options">
        <div class="tr-seg tr-modes" role="group" aria-label="对照方式">
          <button data-tr-mode="pre">启动前</button><button data-tr-mode="same">同期走势</button>
        </div>
        <div class="tr-seg" role="group" aria-label="对比周期">
        <button data-tr-period="5">近 5 日</button><button data-tr-period="10">近 10 日</button></div>
        <button data-tr-filter="board">同交易板</button><button data-tr-filter="industry">同行业</button>
        </div>
      <div class="tr-method"><span id="tr-method"></span><small id="tr-count"></small></div>
      <button id="tr-backtest" type="button">仅作形态观察 · 2026 年回测未验证正期望 <b>查看回测 ↓</b></button>
      <div id="tr-results"></div>
      <details class="tr-guide"><summary>如何匹配 · 仅供研究，相似度不代表胜率</summary>
       <div id="tr-pre-guide">
        <p>最近 5 个交易日内首次单日上涨至少 7% 即为启动日。自动参照股要求含启动日在内累计上涨至少 18%，当日上涨，按启动至今涨幅从高到低排列。自动仅比较主板股票。手动选择参照股可跨交易板，无需满足启动后累计涨幅和当日上涨条件。</p>
        <p>参照股取启动日前的连续交易日，排除启动日及之后的涨跌。候选股取截至本批报价的近 5 或 10 日。双方窗口内单日涨幅均须低于 7%，近 5 日累计涨跌幅在 ±8% 以内，10 日窗口另要求全期在 ±12% 以内。候选股窗口日均成交额至少 1 亿元，当日涨幅低于 5%。</p>
        <p>历史回测只看自动榜首参照股与其第一只匹配股。榜首无匹配时不顺延，手选和筛选不会改变历史记录。</p>
       </div>
       <p id="tr-same-guide">自动优先看本批情绪、空间和趋势核心，要求当日上涨且区间至少涨 5%。其余按区间涨幅选取当日涨幅不低于 3%、区间不低于 10%、成交额至少 1 亿元的强股，合计至多 4 只。手动输入可比较上涨、横盘或下跌走势。</p>
       <p>各区间按逐日涨跌幅复合计算。相似度由累计走势 50%、每日涨跌节奏 35%、相邻日成交额变化 15% 组成。形态和节奏各至少 60 分，总分至少 70 分，区间同向且幅度差不超过一倍，末日大幅背离剔除。按分数展示最多 10 只，成交额不等于资金净流入。</p>
       <p>同交易板分别比较主板、创业板、科创板、北交所。同行业按当前行情的行业分类。剔除自身、风险警示、停牌、异常报价和历史缺失。封板可作对照，不能据此判断能成交。未做公告终检，结果不会写入执行计划。</p>
      </details></section>`;
    $('#tr-search').value=typed;
    $('#tr-search').addEventListener('input',suggest);
    $('#tr-search').addEventListener('keydown',keys);
    $('#tr-search').addEventListener('focus',suggest);
    const link=$('nav a[href="#trend"]');
    if(link){
      const nav=link.parentElement;
      const delta=link.getBoundingClientRect().left-nav.getBoundingClientRect().left;
      if(delta<0 || delta+link.offsetWidth>nav.offsetWidth)nav.scrollLeft+=delta-32;
    }
  }
  function message(text=''){
    const el=$('#tr-message'); el.textContent=text;el.hidden=!text;
  }
  function closeList(){
    const list=$('#tr-found'); if(!list)return;
    list.hidden=true; list.innerHTML=''; focusIndex=-1;
    $('#tr-search').setAttribute('aria-expanded','false');
  }
  function choices(){
    const raw=normal(typed).replace(/^(SH|SZ|BJ)(?=\d{6}$)/,'').replace(/^(\d{6})\.(SH|SZ|BJ)$/,'$1');
    if(!raw)return [];
    const exact=[],hits=[];
    for(const row of directory){
      if(row.code===raw||row.norm===raw)exact.push(row);
      else if(hits.length<8&&(row.code.startsWith(raw)||row.norm.includes(raw)))hits.push(row);
    }
    return exact.length?exact:hits;
  }
  function suggest(){
    typed=$('#tr-search').value;closeList();message();
    const items=choices(),list=$('#tr-found');
    if(!items.length)return;
    list.innerHTML=items.map(d=>`<button data-tr-use="${d.code}"><b>${esc(d.name)}</b> ${d.code}<small>${esc(d.industry)}</small></button>`).join('');
    list.hidden=false;$('#tr-search').setAttribute('aria-expanded','true');
  }
  function keys(e){
    if(e.isComposing)return;
    const list=[...main.querySelectorAll('#tr-found button')];
    if(e.key==='Escape'){closeList();return}
    if(e.key==='Enter'){e.preventDefault();submit();return}
    if(!list.length||!['ArrowDown','ArrowUp'].includes(e.key))return;
    e.preventDefault();focusIndex=(focusIndex+(e.key==='ArrowUp'?list.length-1:1)+list.length)%list.length;
    list.forEach((v,i)=>v.classList.toggle('marked',i===focusIndex));
    list[focusIndex].scrollIntoView({block:'nearest'});
  }
  function submit(){
    typed=$('#tr-search').value;
    const all=choices();
    if(!all.length){closeList();message('未找到匹配股票，请输入六位代码或股票简称。');return}
    if(all.length>1 && focusIndex===-1){suggest();message('找到多个匹配，请选择一只作为参照。');return}
    use(all[focusIndex<0?0:focusIndex].code);
  }
  function use(code){
    manual=code;anchor=comparison='';typed=code;
    if(dialog.open)dialog.close();
    if(route()!=='trend'){location.hash='trend';return}
    $('#tr-search').value=typed;closeList();message();$('#tr-search').blur();open();
  }
  function reset(){
    clearTimeout(timer); worker?.terminate();worker=null;previousRun=refTag='';currentFrame=null;result=null;
  }
  function fail(reason){
    reset();
    if(active()){
      message(reason);
      $('#tr-results').innerHTML='<button class="control" id="tr-retry">重新计算</button>';
      $('#tr-count').textContent='';
    }
  }
  async function open(){
    if(!Z||route()!=='trend')return;
    if(!active())setup();
    controls();
    const frame=Z,tag=ppIndex?.ref,query=state();
    if(previousRun===query && refTag===tag && frame===currentFrame && result){draw();return}
    if(!directory.length||frame!==currentFrame){
      directory=Object.entries(frame.quotes).filter(([c,v])=>/^\d{6}$/.test(c)&&v?.name)
        .map(([code,q])=>({code,name:q.name,norm:normal(q.name),industry:q.industry||''}));
    }
    const id=++job;
    clearTimeout(timer);
    const pending=()=>id===job && active() && frame===Z && query===state();
    result=null;
    $('#tr-count').textContent='正在比对…';
    $('#tr-results').innerHTML='<div class="tr-wait">正在对齐交易日与量价数据…</div>';
    message();
    try{
      if(!tag)throw Error('行情目录尚未就绪');
      const payload={id,mode,period,code:manual,filters};
      if(!worker || tag!==refTag){
        const ref=await ppReference(tag);
        if(!pending())return;
        const {days,holidays,exchangeMonths,remoteYears}=ref;
        candleDays=days;
        payload.history={days:days.map(({date,at,ticks,market_closed})=>({date,at,ticks,market_closed})),
          holidays,exchangeMonths,remoteYears};
      }
      if(frame!==currentFrame || !worker){
        const {date,at,phase,previous,closedVerified,quotes,analysis,cloud}=frame;
        const {roles,details,cores,focus}=analysis;
        payload.frame={date,at,phase,previous,closedVerified,quotes,analysis:{roles,details,cores,focus},cloud:{days:cloud?.days}};
      }
      worker??=new Worker(new URL('static/live/trend.js?v=7f44d78773be',document.baseURI));
      worker.onmessage=({data})=>{
        if(data.id!==id||!pending())return;
        clearTimeout(timer);
        if(data.result.error){fail(data.result.error);return}
        result=data.result;previousRun=query;
        controls();draw();
      };
      worker.onerror=()=>{if(pending())fail('趋势模块加载失败，请重新计算。')};
      worker.postMessage(payload);
      currentFrame=frame;refTag=tag;
      timer=setTimeout(()=>{if(pending())fail('本轮计算超时，请重试。')},14000);
    }catch{if(pending())fail('连续历史行情暂不可用，请检查网络后重试。')}
  }
  const paint=['#12615c','#bc592c'];
  const shortDate=d=>esc(d.slice(5).replace('-','/'));
  function plot(a,b,mini=false){
    const stocks=b?[a,b]:[a], series=stocks.map(s=>[0,...s.series]);
    const min=Math.min(...series.flat()),max=Math.max(...series.flat());
    const unit=Math.max(.1,Math.ceil((max-min)*2.5)/10);
    const lo=Math.floor(min/unit)*unit,hi=Math.max(lo+unit,Math.ceil(max/unit)*unit);
    const dual=!mini && !!a.boot && !!b;
    const w=mini?110:550,h=mini?36:dual?271:246,left=mini?3:66,right=w-(mini?3:27),top=mini?3:17,bottom=mini?h-3:210;
    const x=i=>left+(right-left)*i/period,y=v=>bottom-(v-lo)*(bottom-top)/(hi-lo);
    let guides='',paths='';
    for(let i=0;i<=6;i++){
      const v=lo+i*unit;
      if(v>hi+.0001||(mini&&Math.abs(v)>.001))continue;
      guides+=`<path d="M${left} ${y(v)}H${right}" stroke="${Math.abs(v)<.001?'#92a5a1':'#eae6dc'}" stroke-dasharray="${Math.abs(v)<.001?'5 4':'2 3'}"/>`;
      if(!mini)guides+=`<text x="55" y="${y(v)+5}" text-anchor="end">${fmt(+v.toFixed(2),unit%1?1:0)}%</text>`;
    }
    if(!mini)(dual?[a.boot.dates,result.dates]:[a.boot?.dates||result.dates]).forEach((dates,k)=>{
      const y=241+k*25;
      if(a.boot)guides+=`<text x="66" y="${y}" fill="${paint[k]}" text-anchor="middle">${k?'候选':'参照'}</text>`;
      dates.forEach((d,i)=>{
        if(period===5||i%2===1)guides+=`<text x="${x(i+1)}" y="${y}" fill="${paint[k]}" text-anchor="middle">${shortDate(d)}</text>`;
      });
    });
    series.forEach((s,k)=>{
      const d=s.map((v,i)=>(i?'L':'M')+fmt(x(i))+' '+fmt(y(v))).join(' ');
      if(!mini&&!k)paths+=`<path fill="url(#tr-fill)" d="${d} L${right} ${bottom} H${left}Z"/>`;
      paths+=`<path d="${d}" fill="none" stroke="${paint[k]}" stroke-width="${mini?2:3.6}" stroke-linecap="round" stroke-linejoin="round"/>`;
      s.forEach((v,i)=>{
        if(!mini&&i || i===period)paths+=`<circle cx="${x(i)}" cy="${y(v)}" r="${mini?2.6:i===period?5:3.1}" fill="${paint[k]}" stroke="#fffdf9" stroke-width="${mini?0:1.2}"/>`;
      });
    });
    return `<svg viewBox="0 0 ${w} ${h}" class="${mini?'tr-mini':'tr-graph'}" ${mini?'aria-hidden="true"':'role="img" aria-label="累计涨跌幅走势对比"'}>${mini?'':'<defs><linearGradient id="tr-fill" x2="0" y2="1"><stop stop-color="#157469" stop-opacity=".14"/><stop offset="1" stop-color="#157469" stop-opacity=".01"/></linearGradient></defs>'}${guides+paths}${mini?'':'<path class="tr-marker" stroke="#a5957b" stroke-width="1.2" stroke-dasharray="3 5"/>'}</svg>`;
  }
  function card({stock:s,rows},i){
    const match=rows[0]?.stock;
    return `<button data-tr-anchor="${s.code}" aria-pressed="${s.code===anchor}">
      <small>${s.boot?`#${i+1} · ${shortDate(s.boot.date)} 启动 ${sign(s.boot.gain,pct(s.boot.gain,1))}`:esc(s.role)}</small>
      <div class="tr-pair"><b>${esc(s.name)}</b>${plot(s,null,true)}</div>
      <div class="tr-pair"><span>${s.boot?'前':'近'}${period} 日 ${sign(s.gain,pct(s.gain,1))}</span><small>${rows.length?rows.length+' 只相似':'暂无匹配'}</small></div>
      ${match?`<div class="tr-reco">最像 · ${esc(match.name)}　${fmt(rows[0].score,1)} 分</div>`:''}</button>`;
  }
  const lockNote=s=>s.blocked?'<em>封板或无卖盘</em>':'';
  function comparisonView(a,m){
    const b=m?.stock;
    const cards=[a,b].filter(Boolean).map((s,k)=>`
      <div ${k?'':'id="tr-reference"'} class="tr-stock">
        <div><i style="background:${paint[k]}"></i>${stock(s.code)} <small>${esc(s.code)}</small></div>
        <span>${k?'相似股':'参照股'} · ${esc(s.industry||s.board)} ${s.boot?'':lockNote(s)}</span>
        ${a.boot?`<div class="tr-dates" style="color:${paint[k]}">${k?'现期':'启动前'} · ${shortDate((s.boot?.dates||result.dates)[0])} – ${shortDate((s.boot?.dates||result.dates).at(-1))}</div>`:''}
        <div><strong>${fmt(s.price)}</strong> ${sign(s.pct)} <span>${period}日 ${sign(s.gain,pct(s.gain,1))}</span></div>
      </div>`).join('');
    let foot='';
    if(m){
      const same=a.returns.filter((r,i)=>Math.sign(r)===Math.sign(b.returns[i])).length;
      const gap=b.gain-a.gain;
      const delta=Math.abs(gap)<.05?'区间涨跌幅接近':esc(b.name)+'区间涨跌幅比参照股'+(gap>0?'高':'低')+fmt(Math.abs(gap),1)+' 个百分点';
      foot=`<div class="tr-scores">${[['累计走势',m.shape],['涨跌节奏',m.rhythm],['成交额变化',m.activity]].map(([k,v])=>`<div><span>${k}<b>${fmt(v,1)}</b></span><i style="width:${fmt(v)}%"></i></div>`).join('')}</div>
        <p class="tr-insight">${period} 天中有 ${same} 天涨跌方向一致，${delta}。${b.blocked?'快照未确认可用卖盘，仅供对照。':''}</p>
        ${a.boot?'':`<button class="tr-link" data-tr-use="${b.code}">改用${esc(b.name)}作参照 ↗</button>`}`;
    }
    chartReadout=idx=> {
      const date=result.dates[idx];
      const pair=[a,b].filter(Boolean).map((s,k)=>
        `<b style="color:${paint[k]}">${a.boot?shortDate(s.boot?.dates[idx]||date)+' ':''}${esc(s.name)} ${pct(s.series[idx],1)}</b>`).join('　');
      $('#tr-readout').innerHTML=a.boot?pair:shortDate(date)+'　'+pair;
      const guide=$('#tr-chart .tr-graph .tr-marker');
      const left=66+457*(idx+1)/period;
      guide.setAttribute('d','M'+left+' 14 V214');
    };
    return `<section class="tr-compare card"  id="tr-chart" data-match="${b?.code||''}">
      <div class="tr-top"><h2>走势对照</h2>${m?`<span class="tr-score">相似度 <b>${fmt(m.score,1)}</b> 分</span>`:'<small>仅显示参照股</small>'}</div>
      ${a.boot?`<div class="tr-start"><b>${esc(a.name)}</b> ${esc(a.boot.date)} 启动，至今 ${sign(a.boot.gain,pct(a.boot.gain,1))} · 现价 ${fmt(a.boot.todayPrice)}</div>`:''}
      <div class="tr-legends">${cards}</div>
      <div class="kc-tools"><div class="tr-seg" role="group" aria-label="图表类型">
        <button data-tr-view="candle" aria-pressed="${view==='candle'}">日K</button>
        <button data-tr-view="line" aria-pressed="${view==='line'}">涨跌幅折线</button>
      </div><small>${view==='candle'?'不复权 · 滑动查看':'累计涨跌幅对照'}</small></div>
      <div id="tr-candles" ${view==='line'?'hidden':''}></div>
      <div id="tr-line-view" ${view==='candle'?'hidden':''}>
      ${plot(a,b)}
      <div id="tr-readout" class="tr-caption"></div>
      <small class="tr-caption">以期初为 0% · ${result.closed?'完整收盘数据':'今日为快照，量能只比较此前完整交易日'}</small>
      </div>
      ${foot}</section>`;
  }
  function ranking(a,rows){
    return `<section class="tr-rank card"><div class="tr-top"><h2>相似走势 <small>${rows.length} 只</small></h2><small>点选股票切换对照</small></div>
      ${rows.length?`<div class="tr-list">
       <div class="tr-line tr-cols"><span>股票 / 行业</span><span>走势对照</span><span>当日</span><span>${period} 日</span><span>相似分</span></div>
       ${rows.map(({stock:s,score})=>`<button class="tr-line" data-tr-match="${s.code}" aria-pressed="${comparison===s.code}">
         <span><b>${esc(s.name)}</b><small>${s.code} · ${esc(s.industry||s.board)}</small>${lockNote(s)}</span>
         <span>${plot(a,s,true)}</span>${sign(s.pct)}${sign(s.gain,pct(s.gain,1))}<strong>${fmt(score,1)}</strong>
       </button>`).join('')}</div>`:`<div class="tr-empty"><b>暂无达标的相似股</b><p>${filters.sameIndustry||filters.sameBoard?'可取消筛选，查看其他行业或交易板。':'本期没有同时满足形态、节奏和综合分要求的股票。'}</p>
        ${filters.sameIndustry||filters.sameBoard?'<button class="control" id="tr-clear">取消筛选</button>':otherPeriod()}</div>`}
    </section>`;
  }
  function otherPeriod(){return `<button class="control" id="tr-other">改看近 ${period===5?10:5} 日</button>`}
  function evidence(){
    const other=!!manual||filters.sameBoard||filters.sameIndustry||
      (anchor && anchor!==result.groups?.[0]?.stock.code);
    trendPreEvidence(document.querySelector('#tr-validation'),mode==='pre',period,other);
  }
  function draw(){
    if(!active()||!result)return;
    const {manual:chosen,groups,unavailable,poolSize}=result;
    const target=$('#tr-results');
    const slot='<div id="tr-validation"></div>';
    const fallback=mode==='pre'?'<button class="control" id="tr-same">切换到同期走势</button>':otherPeriod();
    const empty=text=>{
      target.innerHTML='<div class="tr-empty">'+text+'<div>'+fallback+'</div></div>'+slot;
      evidence();
    };
    $('#tr-count').textContent=poolSize.toLocaleString('zh-CN')+' 只量价完整 · 70 分起展示';
    if(unavailable){
      message((Z.quotes[manual]?.name||'')+' '+manual+' · '+unavailable);
      return empty(mode==='pre'?'可切换到同期走势，继续比较这只股票。':'当前无法比较这只股票。');
    }
    const group=chosen||groups.find(g=>g.stock.code===anchor)||(mode==='same'&&groups.find(g=>g.rows.length))||groups[0];
    if(!group)return empty('当前没有符合强势条件的参照股，可以输入股票手动查找。');
    anchor=group.stock.code;
    const row=group.rows.find(m=>m.stock.code===comparison)||group.rows[0];
    comparison=row?.stock.code||'';
    const options=chosen?'':`<div class="tr-anchors">${groups.map(card).join('')}</div>`;
    target.innerHTML=options+`<div class="tr-grid">${comparisonView(group.stock,row)}${ranking(group.stock,group.rows)}</div>`+slot;
    if(view==='candle')KChart.mount($('#tr-candles'),[group.stock,row?.stock].filter(Boolean).map(s=>({
      name:s.name,bars:KChart.history(s.code,s.boot?.dates||result.dates,candleDays,Z)
    })));
    const strip=$('.tr-anchors'),picked=strip?.querySelector('[aria-pressed=true]');
    if(picked && strip.scrollWidth>strip.clientWidth){
      const offset=picked.getBoundingClientRect().left-strip.getBoundingClientRect().left;
      if(offset+picked.offsetWidth>strip.clientWidth)strip.scrollLeft=offset;
    }
    const plotEl=$('.tr-graph');
    let idx=period-1;
    chartReadout(idx);
    plotEl.setAttribute('tabindex','0');
    plotEl.setAttribute('aria-label','累计涨跌幅，对照日期可用左右键切换');
    const inspect=e=>{
      const bounds=plotEl.getBoundingClientRect();
      const x=((e.clientX-bounds.left)/bounds.width*550-66)/457;
      idx=Math.max(0,Math.min(period-1,Math.round(x*period)-1));
      chartReadout(idx);
    };
    plotEl.addEventListener('pointermove',inspect);
    plotEl.addEventListener('pointerdown',inspect);
    plotEl.addEventListener('keydown',e=>{
      if(!['ArrowLeft','ArrowRight'].includes(e.key))return;
      e.preventDefault();idx=Math.min(period-1,Math.max(0,idx+(e.key==='ArrowLeft'?-1:1)));chartReadout(idx);
    });
    evidence();
  }
  document.addEventListener('click',e=>{
    const el=e.target.closest('button');
    if(el?.dataset.trUse){use(el.dataset.trUse);return}
    if(!active())return;
    if(!e.target.closest('.tr-input'))closeList();
    if(!el)return;
    const d=el.dataset;
    if(d.trView){view=d.trView;draw();return}
    if(el.id==='tr-backtest'){
      $('#tr-validation')?.scrollIntoView({block:'start'});
      return;
    }
    if(el.id==='tr-submit')return submit();
    if(el.id==='tr-retry')return open();
    if(d.trMatch){
      comparison=d.trMatch;draw();
      if($('#tr-chart').getBoundingClientRect().top<0)$('#tr-chart').scrollIntoView({block:'start'});
      return;
    }
    if(d.trAnchor){anchor=d.trAnchor;comparison='';draw();return}
    if(el.id==='tr-auto'){
      manual=anchor=typed='';$('#tr-search').value='';message();
    }else if(d.trMode||el.id==='tr-same'){
      mode=d.trMode||'same';anchor='';
    }else if(d.trPeriod||el.id==='tr-other'){
      period=+d.trPeriod||(period===5?10:5);anchor='';
    }else if(d.trFilter){
      const k=d.trFilter==='board'?'sameBoard':'sameIndustry';filters[k]=!filters[k];
    }else if(el.id==='tr-clear'){filters.sameIndustry=filters.sameBoard=false}
    else return;
    comparison='';open();
  });
  window.addEventListener('hashchange',()=>{if(route()!=='trend'){job++;reset();directory=[]}});
  return {open};
})();

let ppCached=false;
async function ppBytes(name,tag){
 const uri=new URL('data/'+name,document.baseURI);
 const isIndex=name==='manifest.json';
 const store=await (async()=>{try{return await caches.open('ashare-public-packets-v1')}catch{return null}})();
 const key=uri.href+(isIndex?'':'?v='+tag);
 const cached=await store?.match(key).catch(()=>null);
 if(cached&&!isIndex)return cached.arrayBuffer();
 if(!navigator.onLine&&cached){ppCached=true;return cached.arrayBuffer()}
 uri.searchParams.set('v',tag);
 const ctl=new AbortController(),timer=setTimeout(()=>ctl.abort(),cached?3500:25000);
 try{
  const r=await fetch(uri,{cache:'no-cache',redirect:'error',credentials:'omit',signal:ctl.signal});
  if(!r.ok)throw Error('未取得公开快照');
  const body=await r.arrayBuffer();
  if(isIndex){
   const m=JSON.parse(new TextDecoder().decode(body));
   if(!m?.office||!m.ref||!m.latest||!m.synced_at)throw Error('快照正在更新');
   ppCached=false;
  }
  if(store){
   try{
    await store.put(key,new Response(body));
    if(!isIndex)for(const old of await store.keys()){
     if(old.url.startsWith(uri.origin+uri.pathname+'?v=')&&old.url!==key)await store.delete(old);
    }
   }catch{}
  }
  return body;
 }catch(err){
  if(!cached)throw err;
  ppCached=true;
  return cached.arrayBuffer();
 }finally{clearTimeout(timer)}
}
let ppWorker, ppCounter=0, ppJobs=new Map(), ppRef='', ppPrior='', ppSession=new Map();
let ppIndex, ppNext=0, ppFetching, ppPacket, ppSnapshot, ppFirst=true, ppLive, ppError='';
const ppAt=s=>s?.slice(0,19)?.replace('T',' ')||'—';
function ppBanner(msg){
 const el=$('#mobile-source');
 if(!el)return;
 if(msg)el.dataset.msg=msg;
 el.textContent=(navigator.onLine?(el.dataset.msg||'正在核对行情'):'离线 · 仅回看，非实时')+'　·　'+(ppIndex?(ppCached?'计划缓存 ':'计划同步 ')+ppAt(ppIndex.synced_at).slice(5):'等待计划同步');
}
window.addEventListener('offline',()=>{ppCached=true;ppNext=0;ppBanner('离线 · 仅回看已保存数据')});
window.addEventListener('online',()=>{ppNext=0;ppBanner('网络已恢复 · 正在重新核对')});
async function ppRead(name,tag){
 const bytes=new Uint8Array(await ppBytes(name,tag));
 if(bytes[0]===31&&bytes[1]===139){
  if(!globalThis.DecompressionStream)throw Error('浏览器暂不支持行情包解压，请升级浏览器');
  return new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))).json();
 }
 return JSON.parse(new TextDecoder().decode(bytes));
}
function ppManifest(){
 if(ppFetching)return ppFetching;
 if(ppIndex&&Date.now()<ppNext)return Promise.resolve(ppIndex);
 ppFetching=ppRead('manifest.json',Math.floor(Date.now()/60000)).then(m=>{
  if(!m?.office||!m.synced_at||!m.ref||!m.latest)throw Error('公开快照不完整');
  // A history-only backfill can publish new ranges at the same quote timestamp.
  if(!ppIndex||m.synced_at>ppIndex.synced_at||
     (m.synced_at===ppIndex.synced_at&&m.latest===ppIndex.latest&&m.ref!==ppIndex.ref))ppIndex=m;
  ppNext=Date.now()+90000;
  ppBanner();
  return ppIndex;
 }).catch(e=>{
  ppNext=Date.now()+15000;
  if(ppIndex){ppCached=true;ppBanner();return ppIndex;}
  throw e;
 }).finally(()=>{ppFetching=null});
 return ppFetching;
}
function ppRemember(z){
 ppSession.set(z.at,z);
 while(ppSession.size>4)ppSession.delete(ppSession.keys().next().value);
 return z;
}
function ppReset(){
 ppWorker?.terminate();ppWorker=null;ppRef='';ppPrior='';
 for(const pending of ppJobs.values())pending.reject(Error('选股计算已中断'));
 ppJobs.clear();
}
function ppRpc(kind,payload,timeout){
 if(!ppWorker){
  ppWorker=new Worker(new URL('static/live/market.js?v=6f9c1d7839a7',document.baseURI));
  ppWorker.onmessage=({data:{id,result,error}})=>{
   const p=ppJobs.get(id);if(!p)return;
   ppJobs.delete(id);
   error?p.reject(Error(error)):p.resolve(result);
  };
  ppWorker.onerror=ppReset;
 }
 return new Promise((resolve,reject)=>{
  const id=++ppCounter;
  const timer=setTimeout(()=>{
   ppJobs.delete(id);
   if(kind==='engine')ppReset();
   reject(Error('行情源响应慢'));
  },timeout);
  ppJobs.set(id,{resolve:x=>{clearTimeout(timer);resolve(x)},reject:e=>{clearTimeout(timer);reject(e)}});
  ppWorker.postMessage({id,kind,...payload});
 });
}
async function ppSaved(m){
 if(ppPacket?.synced_at===m.synced_at)return ppPacket;
 const packet=await ppRead('latest.json.gz',m.latest);
 if(packet.synced_at!==m.synced_at||!packet.frame?.review||packet.frame.at!==m.at||
    packet.frame.plan?.executable?.length)throw Error('快照正在切换，稍后刷新');
 ppPacket=packet;
 return packet;
}
// Reuse one verified reference per digest. postMessage gives the worker a clone.
let pendingReference;
function ppReference(tag){
 if(pendingReference?.tag===tag)return pendingReference.promise;
 const promise=ppRead('ref.json.gz',tag).catch(err=>{
  if(pendingReference?.promise===promise)pendingReference=null;
  throw err;
 });
 pendingReference={tag,promise};
 return promise;
}
async function ppCandles(code){
 const node=$('#stock-daily'),frame=Z,tag=ppIndex?.ref;
 if(!node||!tag)return;
 node.textContent='日K 加载中…';
 try{
  const {days}=await ppReference(tag);
  if(!node.isConnected||frame!==Z)return;
  const dates=days.filter(d=>d.market_closed&&d.date<frame.date).map(d=>d.date);
  dates.push(frame.date);
  const bars=KChart.history(code,dates.slice(-15),days,frame);
  node.innerHTML='<div class="kc-tools"><b>日K</b><small>不复权 · 滑动查看每日行情</small></div><div></div>';
  KChart.mount(node.lastElementChild,[{name:frame.quotes[code]?.name||code,bars}]);
 }catch{node.textContent='日K 暂不可用，仍可查看分时走势'}
}
function ppRun(m){
 if(!navigator.onLine)return Promise.reject(Error('离线，仅显示缓存'));
 if(ppLive)return ppLive;
 ppLive=(async()=>{
  const payload={};
  if(ppRef!==m.ref)payload.ref=await ppReference(m.ref);
  const today=officeClock().slice(0,10);
  if(ppPrior!==today+m.latest||payload.ref){
   payload.prior=[m.card,m.prior].find(d=>d?.entry_date===today&&d?.publication_status==='verified')||null;
  }
  const z=await ppRpc('engine',payload,27000);
  ppRef=m.ref;ppPrior=today+m.latest;
  return z;
 })().finally(()=>{ppLive=null});
 return ppLive;
}
function ppChoose(z){
 const saved=ppPacket?.frame;
 if(z&&z.date===saved?.date&&saved.closedVerified&&saved.review?.publication_status==='verified'&&z.phase==='closed'){
  ppBanner('行情已直连 · 选股沿用核验收盘版 '+tm(saved.at));
  return ppRemember(saved);
 }
 if(z&&(!saved||z.at>=saved.at)){
  ppBanner('直连选股 '+ppAt(z.at).slice(5)+' · 沪深 '+z.coverage.active+' 只');
  return ppRemember(z);
 }
 const last=[saved,Z].filter(Boolean).sort((a,b)=>b.at.localeCompare(a.at))[0];
 if(!last)throw Error(ppError||'暂无可核行情');
 ppBanner((ppError?'直连待核 · ':'')+(last.closedVerified?'收盘存档 ':'观察快照 ')+ppAt(last.at).slice(5));
 return ppRemember(last);
}
async function ppEngine(){
 const m=await ppManifest();
 // First paint does not wait for the full-market request. Subsequent renders stay atomic.
 if(ppFirst){
  ppFirst=false;
  const direct=ppRun(m).then(z=>({z}),error=>({error}));
  try{
   await ppSaved(m);
   direct.then(({z,error})=>{
    if(at||document.hidden||m!==ppIndex)return;
    ppSnapshot={z,error};
    load();
   });
   return ppChoose(null);
  }catch{
   const {z,error}=await direct;
   ppError=error?.message||'';
   return ppChoose(z);
  }
 }
 if(ppSnapshot){
  const {z,error}=ppSnapshot;ppSnapshot=null;ppError=error?.message||'';
  return ppChoose(z);
 }
 const [direct]=await Promise.allSettled([ppRun(m),ppSaved(m)]);
 ppError=direct.reason?.message||'';
 return ppChoose(direct.value);
}
async function request(path,data){
 if(data!==undefined)throw Error('独立版只读');
 const [kind,search]=path.split('?'),params=new URLSearchParams(search);
 if(kind==='engine')return ppEngine();
 if(kind==='quote')return ppRpc('quote',{code:params.get('code')},6000);
 if(kind==='operations'){
  const m=await ppManifest(),today=officeClock().slice(0,10);
  const op={...m.office,gate:null,historyGate:null};
  if(op.day<today&&op.evening&&op.entry_date===today&&op.verified){
   // Show the prior frozen list only. Never transcribe yesterday's disclosure check as today's.
   op.day=today;op.evening=false;op.observations=[];op.swing=null;
   op.candidates=op.candidates.map(c=>({...c,risk:null,checked:null,docs:null,auction:null,notice:'前一交易日已冻结，次晨公告仍待核'}));
  }
  return op;
 }
 if(kind==='timeline'){
  const times=[...ppSession.keys()].sort().reverse(),days=[...new Set(times.map(t=>t.slice(0,10)))];
  return {days,times:times.filter(t=>t.startsWith(params.get('day')||days[0])),imports:[]};
 }
 if(kind==='snapshot'&&ppSession.has(params.get('at')))return ppSession.get(params.get('at'));
 if(kind==='archive'){
  const m=await ppManifest(),d=[ppPacket?.prior,ppPacket?.frame?.review,m.card,m.prior].find(d=>d?.day===params.get('day'));
  if(d?.text)return d;
 }
 throw Error('本次访问尚未留存该记录');
}

function toast(msg){
 const t=$('#toast');clearTimeout(toastTimer);t.textContent=msg;t.hidden=false;toastTimer=setTimeout(()=>t.hidden=true,3200);
}
function conflict(c){return q(c).conflict||R.pool_conflicts?.includes(c)||R.height_conflicts?.includes(c)}
function role(c){
 const r=A.roles[c],h=detail(c).height||q(c).lbc;
 if(r)return esc(r.replace('情绪核心 · 空间核心','情绪 / 空间'));
 if(h>1)return h+' 板核心';
 if(q(c).pool==='zb')return '开板观察';
 const group=A.industries.find(s=>s.anchor===c||s.leader===c);
 return group?(group.anchor===c?'板块中军':'板块领涨'):(q(c).pool==='zt'?'首板观察':esc(q(c).industry||'盘中模型排序'));
}
function state(c){
 const x=q(c), d=detail(c), item=P.items.find(i=>i.code===c);
 if(conflict(c))return ['口径待核','amber'];
 if(item?.status==='cancelled')return ['计划取消','amber'];
 if(P.executable.includes(c))return ['条件达标','hot'];
 if(d.blocked||x.limit&&x.price===x.limit&&x.ask_size===0)return [Z.phase==='closed'?'收盘封板':'封死买不到','hot'];
 if(x.pool==='zb')return ['开板观察','amber'];
 if(valid(x.vwap)&&x.price<x.vwap)return ['低于均价','soft'];
 if(x.pool==='zt')return ['涨停观察','hot'];
 return ['仅观察','soft'];
}
function tag(c){let [t,k]=state(c);return `<span class="tag ${k}">${t}</span>`}
function spark(c,large=false){
 const bars=(Z.minutes[c]||[]).filter(p=>valid(p[1])&&p[1]>0);
 if(bars.length<2)return `<span class="small">${large?'此时点无可核分时':'待采集'}</span>`;
 const w=large?600:114,h=large?185:35;
 const all=bars.flatMap(p=>p.slice(1,3)).filter(x=>valid(x)&&x>0);
 const low=Math.min(...all),high=Math.max(...all),range=high-low||1;
 const X=i=>4+i*(w-8)/(bars.length-1),Y=v=>range&&high!==low?h-5-(v-low)/range*(h-10):h/2;
 const line=(col,stroke,width)=>`<polyline points="${bars.map((p,i)=>valid(p[col])&&p[col]>0?X(i).toFixed(1)+','+Y(p[col]).toFixed(1):'').join(' ')}" fill="none" stroke="${stroke}" stroke-width="${width}" stroke-linejoin="round"/>`;
 return `<svg viewBox="0 0 ${w} ${h}" preserveAspectRatio="${large?'xMidYMid':'none'}" role="img" aria-label="${n(c)} 分时和均价" class="spark ${large?'large':''}">${large?[.25,.5,.75].map(k=>`<path d="M0 ${h*k}H${w}" stroke="#ede8de" stroke-dasharray="4 4"/>`).join(''):''}${line(2,'#c58d42',large?1.9:1.2)}${line(1,'#173638',large?2.1:1.7)}<circle cx="${w-4}" cy="${Y(bars.at(-1)[1])}" r="${large?4:3}" fill="${bars.at(-1)[1]>=bars[0][1]?'#b73528':'#137767'}" stroke="#fffdf9"/></svg>`;
}
function lead(){
 if(typeof officePanel==='function')return '';
 const item=P.items.find(i=>i.role==='primary')||P.items[0], ready=P.executable.length;
 let title=item?`${P.signal_date===Z.date?'盘后':'原计划'}${roleName[item.role]||'观察'}${esc(item.name)}${esc(item.label)}${P.backup.length?'，备选独立核验':'，暂无备选'}`:esc(P.label);
 const x=item?q(item.code):{};
 let why=esc(P.reason);
 if(item&&item.status==='cancelled'&&x.open>item.open_range[1])why=`开盘 ${fmt(x.open)} 元超出上限 ${fmt(item.open_range[1])} 元。${item.reason.includes('均价')?'承接条件未满足。':''}${item.missing?.length?'09:40 证据不完整。':''}`;
 else if(why.length>65)why=why.slice(0,60)+'…';
 if(ready){const r=P.items.find(i=>i.execution_price);title=`${esc(r.name)} · 卖一 ${fmt(r.execution_price)} 元`;why='仅限人工核验，超过冻结上限或无卖盘即放弃。'}
 return `<section class="lead"><div><span>${past()?'历史计划':'研究计划'}</span><strong>${ready?'条件达标':'只读观察'}</strong></div><div><button ${act('plan')}><h1>${title}</h1></button><p>${why}</p></div><div><div><span>可执行标的</span><b>${ready} 只</b></div><div><span>新增仓位上限</span><b>${P.cap||0}%</b></div></div></section>`;
}
function stat(title,value,hint,action='mood',cl=''){
 return `<button class="card stat" ${act(action)}><small>${title}</small><strong class="${cl}">${value}</strong><small>${hint}</small></button>`;
}
function stats(){
 const r=A.tiers.filter(t=>t.height>2), total=r.reduce((s,x)=>s+(x.total||0),0),wins=r.reduce((s,x)=>s+x.promoted,0);
 const gap=R.turnover_change, prev=R.history.find(t=>t.date===Z.previous);
 return `<div class="stats">${stat('模型情绪',esc(R.stage),valid(R.up)?`${R.up} 涨 · ${R.down} 跌`:'仅有重点样本')}${stat('涨停 / 炸板',`${R.limit_up??'—'} / ${R.broken_seal??'—'}`,'封板率 '+pct(R.seal_rate,1,false),'tier')}${stat('昨连板晋级',total&&Z.health['market.zt']?.ok?`${wins} / ${total}`:'—',`主板 · ${r.some(x=>!x.complete)?'另有待核':'已核成员'}`,'tier','up')}${stat('跌停',valid(R.limit_down)?R.limit_down+' 家':'—',prev?'前日 '+(prev.limit_down??'—')+' 家':'前日缺证','mood','down')}${stat('沪深成交',money(Z.turnover?.today),valid(gap)?`较昨日同期${gap>=0?'放量':'缩量'} ${pct(Math.abs(gap),1,false)}`:'同刻额待核')}</div>`;
}
function hotTable(codes){
 return table(['股票 / 代码','角色','现价','涨幅','分时走势','成交额','当前判断'],codes.map(c=>{
  const x=q(c);return row([nameCell(c),role(c),fmt(x.price),sign(x.pct),spark(c),money(x.amount),tag(c)],act('stock',c));
 }));
}
function hot(){
 const priorities=Z.reconstructed?uniq([...(Z.research_order||[]).slice(0,3),...A.hot.filter(c=>Z.minutes[c]),...A.hot]):A.hot;
 return `<section class="card hotlist"><div class="top"><h2>热门股与交易资格</h2><div class="wrap">${legend}${btn('search','全部股票 ›','','small')}</div></div>${priorities.length?hotTable(priorities.slice(0,5)):empty('正在核实重点股和分时线')}</section>`;
}
function concentration(){
 const rows=Z.concentration.slice(0,4),lead=A.industries.find(s=>s.eligible_sample&&s.amount>0&&s.pct>0)||A.industries[0];
 const flows=A.industries.filter(s=>valid(s.flow)&&!s.sample).sort((a,b)=>b.flow-a.flow);
 const src=Z.health[Z.reconstructed?'market.sectors':'universe'];
 return panel('资金集中方向',`<div class="line small"><span>行业</span><span></span><span>累计成交</span><span>守均价 / 入围</span></div>${rows.map((s,i)=>`<button class="line ${i?'':'first'}" ${act('concentration',i)}><b>${esc(s.name)}</b><span class="track"><i style="width:${100*s.amount/rows[0].amount}%"></i></span><span>${money(s.amount)}</span><span>${s.valid?s.above:'—'} / ${s.count}</span></button>`).join('')||empty('成交前百待核')}<div class="divider">${flows[0]?`<h3 class="up">${esc(flows[0].name)}　大单净额 ${money(flows[0].flow)}</h3>`:lead?`<h3 class="up">${esc(lead.name)}　${lead.up??'—'} 涨 / ${lead.down??'—'} 跌</h3>`:''}${note((flows.length?'净额按行业独立排名，':'缺同步大单净额，')+'成交额仅反映活跃度。')}</div>`,btn('flow',`${hm(src?.at)} · 沪深成交前百 ›`,'','small'));
}
function tierMini(){
 const tiers=A.tiers.filter(t=>t.strength.length);
 return panel('连板梯队',tiers.map(t=>`<div class="level"><span class="tag ${t.height>=3?'hot':''}">${t.height} 板</span><div class="wrap">${t.strength.map(stock).join('')}</div></div>`).join('')||empty('暂无可核连板'),btn('tier',`主板 ${tiers.flatMap(x=>x.strength).length} 只　查看对照 ›`,'','small'));
}
function quality(){
 const bad=Object.values(Z.health).filter(s=>!s.ok),r=Z.health['market.quarantine'],c=R.pool_conflicts||[];
 const issue=c.length||bad.length;
 return panel(issue?'数据质量提醒':'采集与覆盖',r?`<p class="note">${hm(r.received)} 收到的指数行情仍停在 ${hm(r.at)}。</p>${note('该源已隔离，其他行情保留各自时间。')}`:c.length?`${note(chips(c)+' 涨停价收盘，专题列为炸板。')}${note('单列待核，暂不计入确认晋级。')}`:bad.length?note(bad.slice(0,2).map(x=>esc(x.note)).join(' · ')):note(`沪深 ${Z.coverage.active??'—'} 只有成交，北交 ${Z.coverage.beijing?.active??'—'} 只。<br>近 5 分钟重点行情延迟 P95 ${Z.lag5?.p95??'—'} 秒。`),btn('sources',r?'已隔离 ›':issue?'查看证据 ›':'来源详情 ›','','tag '+(issue?'amber':'')),issue?'alert':'');
}
function events(){
 const list=Z.changes.slice(0,6);
 return panel('状态变化',list.length?list.map(e=>`<div class="item"><div class="wrap"><small>${tm(e.at)}</small>${e.code?btn('stock',esc(e.title),e.code,'stock'):`<b>${esc(e.title)}</b>`}<span class="small">${esc(e.note)}</span></div></div>`).join(''):note('本时点未检测到已核变化。'),btn('timeline','回放其他时刻 ›','','small'));
}
function overview(){
 return `${lead()}${stats()}<div class="split">${hot()}${concentration()}</div><div class="split">${tierMini()}${quality()}</div><div class="split">${events()}${panel('盘中模型排序',cores(),btn('mood','五日情绪 ›','','small'))}</div>`;
}
function cores(){
 return [['情绪核心','emotion'],['空间核心','space'],['趋势核心','trend']].map(([k,v])=>`<div class="flex item"><small>${k}</small>${stock(A.cores[v])}${sign(q(A.cores[v]).pct)}</div>`).join('');
}


function flowTable(){
 const rows=A[opt.direction].map((s,i)=>({...s,i})).filter(s=>!opt.query||s.name.toLowerCase().includes(opt.query.toLowerCase()));
 if(opt.order==='low')rows.sort((a,b)=>Number(!!b.low_info?.[b.low[0]]?.verified)-Number(!!a.low_info?.[a.low[0]]?.verified)||b.low.length-a.low.length);
 else if(opt.order!=='default')rows.sort((a,b)=>(b[opt.order]??-Infinity)-(a[opt.order]??-Infinity));
 const page=Math.max(0,Math.min(opt.page,Math.ceil(rows.length/20)-1));
 return `<div class="top item"><b>${rows.length} 个${opt.direction==='industries'?'行业':'题材'}　<span class="small">点击行查看成分和证据</span></b><div class="wrap">${btn('page','上一页',Math.max(0,page-1),'small')}<span class="small">${page+1} / ${Math.ceil(rows.length/20)||1}</span>${btn('page','下一页',Math.min(page+1,Math.ceil(rows.length/20)-1),'small')}</div></div>`+
 (rows.length?table(['方向','涨跌幅','累计大单净额','5 分钟','15 分钟','30 分钟','成交占比','超额','守均价','涨 / 跌','龙头观察','中军观察','低位观察'],rows.slice(page*20,page*20+20).map(s=>row([
  `<button class="name" ${act('sector',s.i)}>${esc(s.name)}<small>${esc(s.stage)} · ${s.sample?'分钟样本 · ':''}${s.verified?'已匹配':'成分待核'}</small></button>`,sign(s.pct),...['flow','flow5','flow15','flow30'].map(k=>sign(s[k],money(s[k]))),pct(s.amount_share,2,false),sign(s.excess_pct),pct(s.above_vwap_pct,0,false),`${s.up??'—'} / ${s.down??'—'}`,stock(s.leader),stock(s.anchor),stock(s.low[0])
 ],act('sector',s.i)))):empty('当前批次没有对应板块数据'));
}
function flow(){
 const list=A[opt.direction],top=[...list].filter(x=>valid(x.flow)&&!x.sample).sort((a,b)=>b.flow-a.flow);
 const low=list.filter(x=>x.low?.length),rise=low.filter(x=>Object.values(x.low_info).some(v=>v.verified));
 return `${panel('资金方向与低位扩散',`<div class="metrics item">${[top[0],top.at(-1)].map((s,i)=>box(i?'样本榜净额最低':'样本榜净额最高',s?btn('sector',esc(s.name),list.indexOf(s),'stock'):'—',sign(s?.flow,money(s?.flow)))).join('')}${box('出现低位观察',low.length+' 组','近五日同组涨幅靠后')}${box('量增与回踩已验',rise.length+' 组','资料不足者不计通过')}</div>`+note('区间流入取同源累计大单净额的增量。缺起点或数据延迟时留空。多层行业和交叉题材存在重叠，禁止相加。'),tabs('direction',[['industries','行业'],['themes','跨行业题材']]))}
 ${panel(`<input id="filter" aria-label="搜索板块" type="search" placeholder="查行业或题材" value="${esc(opt.query)}">`,`<div id="sectors">${flowTable()}</div>`,tabs('order',[['default','综合'],['flow','大单净额'],['flow5','5 分钟'],['flow15','15 分钟'],['flow30','30 分钟'],['pct','涨幅'],['low','低位']]))}
 ${panel('重点股公告',news(),'目录仅作线索，须核正文')}`;
}
function news(code){
 const rows=(Z.news||[]).filter(x=>!code||x.code===code);
 return rows.slice(0,code?10:12).map(x=>`<div class="item"><small>${md(x.at)} ${hm(x.at)}</small>　${stock(x.code)}　${safeLink(x.link,x.title)}</div>`).join('')||note('当前快照没有匹配的公告目录，不能据此排除风险。');
}
function safeLink(link,title){
 return /^https:\/\/(data\.eastmoney\.com|static\.cninfo\.com\.cn|www\.cninfo\.com\.cn|www\.sse\.com\.cn)\//.test(link)?`<a href="${esc(link)}" class="link" target="_blank" rel="noopener noreferrer">${esc(title)} ↗</a>`:esc(title);
}
function sector(s){
 if(!s)return empty('板块已切换，请重新选择。');
 const codes=[...s.members].sort((a,b)=>(q(b).pct??-100)-(q(a).pct??-100));
 return `<div class="metrics">${box('涨跌幅',sign(s.pct),`${s.up??'—'} 涨 / ${s.down??'—'} 跌`)}${box('大单净额',sign(s.flow,money(s.flow)),tm(s.at))}${box('均价以上',pct(s.above_vwap_pct,1,false),'按有均价样本')}${box('20 日分位',pct(s.position20,1,false),'连续数据不足留空')}</div>
 ${note(`${esc(s.stage)} · ${esc(s.reason)}`)}${note('五日成交占比　'+(s.share5.length?s.share5.map(v=>pct(v,2,false)).join(' → '):'缺少连续记录'))}
 <div class="divider stack"><h3>龙头观察　${stock(s.leader)}　　 中军观察　${stock(s.anchor)}</h3>
 <p>最先走强　${chips(s.early)}</p><p>掉队观察　${chips(s.laggards)}</p><p>${esc(s.next_check)}</p></div>
 <div class="divider"><h3>低位观察</h3>${s.low.map(c=>{const i=s.low_info[c];return `<div class="item">${stock(c)}　前五日 ${sign(i.return5)}　站稳 ${esc(i.first||'—')}　回踩 ${esc(i.test||'—')}　同刻量比 ${valid(i.amount_ratio)?fmt(i.amount_ratio/100)+' 倍':'—'}${note(esc(i.note))}</div>`}).join('')||note('没有满足位置、相对强度和均价条件且有足够数据的样本。')}</div>
 <div class="divider"><h3>已匹配 ${codes.length} 只</h3>${note('点个股查看已核业务依据。板块归类本身不能证实主营业务。')}${codes.length?stockTable(codes):note('成分未核实，不指定龙头与中军。')}</div>`;
}
function stockTable(codes){
 return table(['股票','现价','涨幅','均价','成交额','状态'],codes.map(c=>row([nameCell(c),fmt(q(c).price),sign(q(c).pct),fmt(q(c).vwap),money(q(c).amount),tag(c)],act('stock',c))));
}
function tierTable(codes){
 return table(['股票','判断','首封','末封','开板','回封用时','封单','较上次','换手','开盘价','分时均价','卖一 / 股数'],codes.map(c=>{
  const d=detail(c),x=q(c),p=Z.zt.find(t=>t.code===c)||Z.zb.find(t=>t.code===c)||{};
  return row([nameCell(c),tag(c),seal(d.first_seal||p.first_seal),seal(d.last_seal||p.last_seal),d.open_count??p.zbc??'—',valid(d.relock_seconds)?(d.relock_lower_bound?'≥':'')+d.relock_seconds+' 秒':'—',money(d.fund??p.fund),sign(d.seal_delta,money(d.seal_delta)),pct(x.hs,2,false),fmt(x.open),fmt(x.vwap),fmt(x.ask)+' / '+(x.ask_size??'—')],act('stock',c));
 }));
}
function ladder(){
 const tiers=[...A.tiers,...A.other_tiers].filter(t=>t.board===opt.level);
 const rr=R.boards?.[opt.level];
 const pools=Z[opt.pool]||[];
 return panel('同身位对照',`<div class="top divider">${tabs('tier',[['strength','强度排序'],['support','换手承接']])}<small>${rr?`有报价 ${rr.quoted} 只　${rr.up} 涨 / ${rr.down} 跌`:'板块覆盖待核'}</small></div>`+note('晋级分母按前一交易日实际成员。龙头封死仍留在强度榜，换手榜单独考察分歧与可成交性。封单变动不等于撤单。')+((R.pool_conflicts||[]).length?note('价与涨停池冲突　'+chips(R.pool_conflicts)+'　单列待核。'):''),tabs('level',['主板','创业板','科创板','北交所'].map(v=>[v,v])))+
 (tiers.map(t=>panel(`${t.height-1} 进 ${t.height}　<span class="up">${t.promoted} / ${t.total??'—'}</span>`,(t[opt.tier].length?tierTable(t[opt.tier]):note(opt.tier==='support'?'未发现可核换手对象':'当前无已核晋级'))+(t.failed.length?note(`未晋级　${chips(t.failed)}`):'')+(t.missing.length?note('待核　'+chips(t.missing)):''),`<small>${!t.complete?'含待核样本':pct(t.rate,1,false)}　${esc(t.board)}</small>`)).join('')||panel('当前梯队',note('缺少连续涨停或上一日成员证据。')))+panel(`沪深盘口池 · ${pools.length} 只`,pools.length?tierTable(pools.map(x=>x.code)):note('当前无记录，详见数据质量。'),tabs('pool',[['zt','涨停'],['zb','炸板'],['dt','跌停']]));
}
function planPage(){return cloudPlanExtras()}
function audit(){return ''}
function mood(){
 const boards=R.boards||{};
 return `<h3>${esc(R.stage)} · ${esc(R.reason)}</h3>${note(esc(R.counterevidence))}<div class="divider">${table(['分组','上涨','下跌','涨停','跌停'],Object.entries(boards).map(([k,v])=>row([esc(k),v.up,v.down,v.limit_up,v.limit_down])))}</div>
 <div class="divider"><h3>近五个交易日</h3>${table(['日期','上涨','下跌','涨停','炸板','跌停','封板率','高度'],R.history.map(h=>row([md(h.date),h.up,h.down,h.limit_up,h.broken_seal,h.limit_down,pct(h.seal_rate,1,false),h.high])))}</div>
 <div class="divider"><h3>昨日梯队反馈</h3>${table(['分组','已核 / 成员','开盘均幅','当前均幅','红盘'],Object.entries(R.feedback||{}).map(([k,v])=>row([({first:'首板',relay:'连板',high:'高标',failed:'未晋级',broken:'炸板'})[k]||esc(k),v.quoted+' / '+v.count,sign(v.open_pct),sign(v.mean_pct),v.positive])))}</div>
 <div class="divider">${(Z.indexes||[]).map(i=>`<div class="item flex"><b>${esc(i.name)}</b>${fmt(i.price)} ${sign(i.pct)}<small>${tm(i.at)}</small></div>`).join('')}</div>`;
}
function sources(){
 const cv=Z.coverage,b=cv.beijing;
 const line=(k,x)=>`<div class="item"><b>${k}</b>${note(`实取 ${x.count??'—'} / 应取 ${x.total??'—'}　有成交 ${x.active??'—'}　无成交 ${x.inactive??'—'}　缺失 ${valid(x.total)?Math.max(0,x.total-x.count):'—'}`)}</div>`;
 return `${line('沪深',cv)}${b?line('北交所',b):''}${note(`无成交中可能含停牌和历史证券，停牌数量未独立核实。近五分钟重点报价延迟 P95 ${Z.lag5?.p95??'—'} 秒，${Z.lag5?.n??0} 条样本。`)}
 <div class="divider"><h3>独立时间戳 · 北京时间</h3>${Object.entries(Z.health).map(([k,v])=>`<div class="item"><div class="top"><b>${esc(k)}</b><span class="pill ${v.ok?'':'amber'}">${v.ok?'可用':'待核 / 隔离'}</span></div>${note(`源 ${tm(v.at)}　接收 ${tm(v.received)}　${v.count??'—'} 条<br>${esc(v.note)}`)}</div>`).join('')}</div>${note('重点盘口与分钟线来自腾讯，专题与板块以东方财富为主，实际源见各项记录。不同批次独立计时。')}`;
}
function stockDetail(c){
 const src=[...Z.zt,...Z.zb,...Z.dt].find(s=>s.code===c);
 const x=q(c),d={first_seal:src?.first_seal,last_seal:src?.last_seal,open_count:src?.zbc,...detail(c)},f=A.focus?.[c],b=A.business?.[c],bars=Z.minutes[c]||[],p=P.items.find(i=>i.code===c),peer=A.tiers.concat(A.other_tiers).find(t=>t.strength.includes(c));
 if(!x.name)return empty('本时点无该证券有效报价。');
 return `<button class="tr-from-stock" data-tr-use="${esc(c)}">以${n(c)}为参照找相似股 ↗</button><div class="top"><h1>${fmt(x.price)}　${sign(x.pct)}</h1>${tag(c)}${legend}</div>
 <div id="stock-daily"></div><div class="item">${spark(c,true)}${bars.length?`<div class="flex small"><span>${bars[0][0]}</span><span>分时高 ${fmt(x.high)} · 低 ${fmt(x.low)}</span><span>${bars.at(-1)[0]}</span></div>`:''}</div>
 <div class="metrics">${box('开盘 / 昨收',fmt(x.open)+' / '+fmt(x.preclose))}${box('分时均价',fmt(x.vwap))}${box('换手率',pct(x.hs,2,false))}${box('成交额',money(x.amount))}${box('买一',fmt(x.bid),`${x.bid_size??'—'} 股`)}${box('卖一',fmt(x.ask),`${x.ask_size??'—'} 股`)}${box('大单净额',sign(x.flow,money(x.flow)),tm(x.flow_at))}${box('涨停价',fmt(x.limit))}</div>
 ${Z.phase==='auction'?note(`试撮价 ${fmt(x.indicative)} · 匹配量 ${x.matched??'—'} · 未匹配 ${x.unmatched??'—'} ${esc(x.side)}。实际开盘价待撮合。`):''}
 <div class="divider"><h3>${role(c)}　${esc(f?.label)}</h3>
 ${conflict(c)?note('<b class="up">来源冲突，暂不确认晋级或执行。</b>'):''}
 ${note(esc(f?.reason||d.reason||'观察强度与均价承接。'))}
 ${x.pool==='zb'&&x.price&&x.price===x.limit&&x.ask_size>0?note('收在涨停价但卖一仍有 '+x.ask_size+' 股，按封板口径暂不确认。'):''}
 ${note(p?esc(p.reason):'正式计划见研究计划页。盘中强度不代表交易资格。')}
 ${x.pool?note(`专题 ${esc(({zt:'涨停',zb:'炸板',dt:'跌停'})[x.pool])}　首封 ${seal(d.first_seal)}　末封 ${seal(d.last_seal)}　开板 ${d.open_count??'—'} 次　封单 ${money(d.fund)}　变化 ${money(d.seal_delta)}`):''}
 ${peer?note('同身位　'+chips(peer.strength.filter(v=>v!==c))):''}
 ${note(`报价 ${esc(x.source||'来源待核')} · ${tm(x.at)}　${esc(x.industry||'行业待核')}`)}</div>
 <div class="divider"><h3>归属与公告</h3>${b?note(`${esc(b.date)} · ${esc(b.theme)}　${esc(b.note)}　${(b.refs||[]).map((r,i)=>safeLink(r,'原文 '+(i+1))).join('　')}`):note('暂无已核业务依据，行业标签只作观察。')}${news(c)}</div>`;
}


function past(){return !!at||Z?.mode!=='live'}
function searchRows(key){
 const all=key?Object.keys(Z.quotes).filter(c=>c.includes(key)||q(c).name?.toLowerCase().includes(key.toLowerCase())):uniq([...A.hot,...Object.keys(Z.quotes)]);
 return note(`共 ${all.length} 只，展示前 80 只`)+(all.length?stockTable(all.slice(0,80)):empty('未找到匹配的股票'));
}
function timeView(){
 if(!timeline)return empty('读取历史快照…');
 const days=timeline.days, ts=timeline.times,day=ts[0]?.slice(0,10);
 const subset=ts.filter((x,i)=>timeline.imports?.includes(x)||x.slice(0,16)!==ts[i-1]?.slice(0,16)||x.slice(11,16)==='09:40');
 return `<div class="top">${btn('now','返回最新盘面','','cta')}<select id="day" aria-label="回放日期">${days.map(t=>`<option ${day===t?'selected':''}>${t}</option>`).join('')}</select></div>`+
 note('仅保留本页最近四批快照。回放不生成执行信号。')+
 `<div class="divider wrap">${subset.map(t=>btn('play',`${tm(t)}${timeline.imports.includes(t)?' · 导入':''}`,t,t===at?'cta':'control')).join('')||empty('尚无当日留档')}</div>
 ${ts.length?`<div class="divider"><h3>精确时刻</h3><div class="wrap item"><select id="exact" aria-label="精确时刻">${ts.map(t=>`<option value="${esc(t)}" ${t===at?'selected':''}>${esc(t.slice(11,23).replace('+08:',''))}</option>`).join('')}</select>${btn('precise','查看原帧')}</div></div>`:''}`;
}
function popup(type,v='',update=false){
 if(!Z&&!['stock','timeline'].includes(type))return;
 modal=type;selected=v;let title,html;
 switch(type){
  case 'search':title='全市场股票';html=`<input type="search" aria-label="股票名称或代码" placeholder="输入股票名称或代码" id="search"><div id="found">${searchRows('')}</div>`;break;
  case 'stock':title=Z?n(v)+'　'+esc(v):esc(v);
   html=at?stockDetail(v):'<div id="quote-now">'+note('正在请求独立报价…')+'</div>'+
    (Z?'<div class="divider"><h3>模型计算 · '+viewTime(Z.at)+'</h3>'+note('下方分时、盘口与判断对应本批次的采样时间。')+researchDetail(v)+stockDetail(v)+'</div>':'');break;
  case 'sector':{const s=A[opt.direction].find(s=>s.name===v);title=esc(v);html=sector(s);break}
  case 'concentration':{const g=Z.concentration.find(s=>s.name===v);title=esc(v)+' · 成交前百';html=g?stockTable(g.codes):empty('已移出榜单');break}
  case 'mood':title='情绪与市场反馈';html=mood();break;
  case 'sources':title='采集与来源';html=sources();break;
  case 'timeline':title='按交易日回放';html=timeView();break;
  
  default:return;
 }
 const scroll=dialog.scrollTop;
 $('#title').innerHTML=title;body.innerHTML=html;
 if(!dialog.open)dialog.showModal();
 dialog.scrollTop=update?scroll:0;
 if(type==='stock')ppCandles(v);
 if(type==='search')$('#search').focus();if(type==='stock'&&!at)refreshQuote();
}
function render(){
 if(!Z)return;
 drawCloud();main.hidden=route()==='close';const page=route(), links=[...document.querySelectorAll('nav a')];
 links.forEach(l=>l.classList.toggle('active',l.hash==='#'+page));
 const saved=Array.from(main.querySelectorAll('.scroll')).map(e=>e.scrollLeft);
 const open=Array.from(main.querySelectorAll('details')).map(e=>e.open);
 const isFilter=document.activeElement?.id==='filter';
 const pos=isFilter?$('#filter').selectionStart:null;
 if(page==='trend'){TrendPanel.open()}else if(!(page==='audit'&&main.querySelector('#bench'))){
  main.innerHTML=({home:overview,tier:ladder,flow,plan:planPage,audit})[page]?.()||overview();
  main.querySelectorAll('.scroll').forEach((el,i)=>el.scrollLeft=saved[i]||0);
  main.querySelectorAll('details').forEach((el,i)=>el.open=!!open[i]);
  if(isFilter&&$('#filter')){$('#filter').focus({preventScroll:true});$('#filter').setSelectionRange(pos,pos)}
 }
 if(dialog.open&&['stock','sector','sources','concentration','mood'].includes(modal))popup(modal,selected,true);
 status();
}
function status(){
 if(!Z)return;
 const idle=Date.now()-Math.max(lastPing,lastSeen)>11500||(!ok&&Date.now()-lastSeen>5200);
 const age=Date.now()+serverOffset-Date.parse(Z.at);
 const execStale=uniq(P.items.filter(i=>P.executable.includes(i.code)).flatMap(i=>[i.code,...i.peers])).some(c=>!q(c).at||Date.now()+serverOffset-Date.parse(q(c).at)>10000);
 if(P.executable.length&&(execStale||age>10000||idle||past()||new Date(Date.now()+serverOffset+28800000).toISOString().slice(11,23)>'09:40:10.000')){
  P={...P,executable:[],cap:0,status:'expired',label:'已过核验时间',reason:'报价失效，停止执行',items:P.items.map(x=>x.execution_price?{...x,cap:0,execution_price:null,label:'已失效',reason:'报价失效，停止执行'}:x)};
  render();return;
 }
 cloudStatus();
}
async function load(){
 if(loading){pending=true;return}
 loading=true;
 const target=at;
 try{
  const data=await request(target?'snapshot?at='+encodeURIComponent(target):'engine');
  if(target!==at)return;
  if(!target){
   studyIssue=data.loading?data.warning||'暂无可核行情':'';
   if(data.cloud){lastGoodStudy=Date.now();cloudReceipt=data.review}
   if(data.loading){Z=null;drawCloud()}
  }
  if(data.loading){
   main.innerHTML=panel('正在读取当日行情',note(esc(data.warning||'请稍候，正在等待首个可核批次。')),btn('timeline','历史回放'));return;
  }
  Z=data;A=Z.analysis;R=A.regime;P=Z.plan;
  if(!target)version=data.at;
  lastSeen=Date.now();render();
 }catch(e){
  if(target){at='';pending=true}
  if(!target){ppBanner('更新失败 · 暂勿使用旧信号');studyIssue='更新失败，正在等下一轮行情计算';drawCloud()}if(!Z)main.innerHTML=panel('暂无策略快照，独立行情见上方',note(esc(e.message)),btn('refresh','重试'));
  else toast('更新失败 · '+e.message);
  if(e instanceof TypeError&&Z&&navigator.onLine)console.warn(e.message);
 }finally{loading=false;if(pending){pending=false;load()}}
}
const browserFeed=(()=>{// Both paths use identical source timestamps. A fetch time is never a quotation.
const cst=ms=>new Date(ms+28800000).toISOString().slice(0,19);
const isBrowser=typeof window!=='undefined';
const universeFilter='m:0+t:6,m:0+t:80,m:1+t:2,m:1+t:23';
const indexIds='1.000001,0.399001,0.399006,1.000688';
const dataKeys=['hot','sector','inflow','ladder','indexes'];
const observed=()=>Date.now()+(isBrowser?serverOffset:0);
let cache;
function phaseOf(iso){
 const hm=iso.slice(11,16);
 if(hm<'09:25')return '盘前';
 if(hm<'09:30')return '竞价结束';
 if(hm<'11:30')return '早盘';
 if(hm<'13:00')return '午休';
 if(hm<'14:57')return '午盘';
 return hm<'15:00'?'尾盘':'收盘';
}
function freshSource(time,now=observed()){
 const cur=cst(now),phase=phaseOf(cur);
 if(!time||cur.slice(0,10)!==time.slice(0,10)||phase==='盘前'||phaseOf(time)!==phase)return false;
 const age=now-Date.parse(time+'+08:00');
 return Number.isFinite(age)&&age>=-5000&&(['午休','收盘','竞价结束'].includes(phase)||age<=90000);
}
function reasonFor(e){
 if(e?.name==='AbortError')return '源超时';
 if(e?.name==='SyntaxError')return '格式异常';
 if(/^(行情源 HTTP \d{3}|源时间过期|涨停池待核|来源标记延时|无有效记录)$/.test(e?.message))return e.message;
 return '网络失败';
}
async function fetchData(url){
 const ctl=new AbortController(),timer=setTimeout(()=>ctl.abort(),3200);
 // Worker fetch only implements follow/manual. Never forward a visitor's headers.
 const opts=isBrowser?{credentials:'omit',referrerPolicy:'no-referrer',redirect:'error'}:{redirect:'manual'};
 try{
  const res=await fetch(url,{...opts,headers:{Accept:'application/json'},signal:ctl.signal});
  if(!res.ok){await res.body?.cancel();throw Error('行情源 HTTP '+res.status)}
  const j=await res.json();
  if(j.rc!==0||!j.data)throw Error('无有效记录');
  if(j.dlmkts?.length&&!['午休','收盘'].includes(phaseOf(cst(observed()))))throw Error('来源标记延时');
  return j.data;
 }finally{clearTimeout(timer)}
}
const num=n=>Number.isFinite(n)?n:null;
const fieldList='f12,f14,f2,f3,f5,f6,f8,f62,f100,f124,f104,f105,f106,f128,f140,f15,f16,f17,f18';
function emRow(r,source,now){
 const time=Number.isFinite(r.f124)&&r.f124<1e11&&r.f124>0?cst(r.f124*1000):null;
 if(!freshSource(time,now)||!r.f14||!Number.isFinite(r.f2)||r.f2<=0||!Number.isFinite(r.f3))return null;
 return {code:r.f12,name:r.f14,pct:r.f3,price:r.f2,amount:num(r.f6),hs:num(r.f8),flow:num(r.f62),
  industry:r.f100,up:num(r.f104),down:num(r.f105),flat:num(r.f106),head:r.f128,headCode:r.f140,
  high:num(r.f15),low:num(r.f16),open:num(r.f17),prev:num(r.f18),vwap:r.f5>0&&r.f6>0?r.f6/(r.f5*100):null,time,source};
}
async function moneyRows(kind,codes=[]){
 const group=kind==='sector',selected=kind==='quotes'||kind==='indexes';
 const ids=kind==='indexes'?indexIds:codes.map(c=>(c.startsWith('6')?'1.':'0.')+c).join(',');
 const params=new URLSearchParams({ut:'fa5fd1943c7b386f172d6893dbfba10b',fltt:2,invt:2,
  ...(selected?{secids:ids}:{pn:1,pz:100,po:1,np:1,fs:group?'m:90+t:2':universeFilter,fid:kind==='hot'?'f6':'f62'}),
  fields:fieldList,_:observed()});
 const hosts=['push2','80.push2'];
 if(['收盘','午休'].includes(phaseOf(cst(observed()))))hosts.push('push2delay2');
 let error;
 for(const h of hosts){
  try{
   const src=h+'.eastmoney.com';
   const d=await fetchData('https://'+src+'/api/qt/'+(selected?'ulist.np':'clist')+'/get?'+params);
   if(!Array.isArray(d.diff)||!d.diff.length)throw Error('无有效记录');
   const now=observed(),rows=d.diff.map(r=>emRow(r,src,now)).filter(r=>r&&(
    selected?ids.split(',').some(id=>id.slice(2)===r.code):
    (group?/^BK\d+$/:/^\d{6}$/).test(r.code)&&!(/ST|退/i.test(r.name))&&r.amount!==null&&(kind==='hot'||r.flow!==null)));
   if(!rows.length||kind==='indexes'&&new Set(rows.map(r=>r.code)).size!==4)throw Error('源时间过期');
   if(selected)return rows;
   return rows.sort((a,b)=>kind==='hot'?b.amount-a.amount:b.flow-a.flow).slice(0,group?50:25);
  }catch(e){error=e}
 }
 throw error;
}
// Validate the envelope before looking at individual records. The provider
// sometimes mixes Beijing listings into what appears to be an SH/SZ topic.
function partitionTopic(d,kind,date,now,compact=false){
 if(String(d?.qdate)!==date||!Array.isArray(d.pool)||d.tc!==d.pool.length||d.tc>1000)
  throw Error('专题日期或数量异常');
 const seal=n=>Number.isInteger(n)&&n>=92500&&n<=150000&&n<=now&&
  n%100<60&&Math.floor(n/100)%100<60&&(n<=113000||n>=130000);
 const codes=new Map(), rows=[], bj=[], issues=[];
 for(const x of d.pool)if(typeof x?.c==='string')codes.set(x.c,1+(codes.get(x.c)||0));
 for(const r of d.pool){
  const code=typeof r?.c==='string'&&/^\d{6}$/.test(r.c)?r.c:null;
  const isBj=code&&/^92/.test(code);
  let reason=null;
  if(!code||(!isBj&&!/^(?:00[0-3]|30[0-2]|60[0135]|68[89])\d{3}$/.test(code)))reason='代码异常';
  else if(codes.get(code)>1)reason='池内重码';
  else if(typeof r.n!=='string'||!r.n.trim()||r.n.trim()==='-')reason='名称缺失';
  else if((!compact||r.p!=null)&&!(Number.isFinite(r.p)&&r.p>0))reason='价格缺失';
  else if(r.amount===0&&r.fbt===0&&!r.lbt)reason='无成交且无封板时间';
  else if(kind==='zt'&&(!Number.isSafeInteger(r.lbc)||r.lbc<1))reason='身位异常';
  else if((kind==='zt'&&(!seal(r.lbt)||(!compact&&!seal(r.fbt))))||
    (r.fbt!=null&&r.fbt!==0&&!seal(r.fbt))||(r.lbt!=null&&r.lbt!==0&&!seal(r.lbt))||
    (r.fbt&&r.lbt&&r.fbt>r.lbt))reason='封板时刻异常';
  if(reason)issues.push({kind,code,reason,resolved:false,scope:isBj?'bj':'shsz'});
  else (isBj?bj:rows).push(r);
 }
 return {rows,bj,issues};
}
async function pool(day){
 const date=day.replaceAll('-',''),params=new URLSearchParams({ut:'7eea3edcaed734bea9cbfc24409ed989',dpt:'wz.ztzt',Pageindex:0,pagesize:1000,sort:'fbt:asc',date,_:observed()});
 const d=await fetchData('https://push2ex.eastmoney.com/getTopicZTPool?'+params);
 const poolTime=cst(observed()),now=Number(poolTime.slice(11,19).replaceAll(':',''));
 let parts;
 try{parts=partitionTopic(d,'zt',date,now,true)}catch{throw Error('涨停池待核')}
 const incomplete=parts.issues.some(i=>i.scope==='shsz');
 if(incomplete&&!parts.rows.length)throw Error('涨停池待核');
 return {poolTime,count:incomplete?null:parts.rows.length,issues:parts.issues.length,rows:parts.rows.filter(r=>r.lbc>=2).sort((a,b)=>b.lbc-a.lbc||a.lbt-b.lbt).map(r=>({
  code:r.c,name:r.n,boards:r.lbc,seal:r.lbt,opens:r.zbc,hs:r.hs,order:r.fund,industry:r.hybk,source:'push2ex.eastmoney.com'
 }))};
}
async function direct(){
 const day=cst(observed()).slice(0,10);
 const out={day,origin:isBrowser?'browser':'worker',quality:{}};
 const all=await Promise.allSettled(dataKeys.map(k=>k==='ladder'?pool(day):moneyRows(k)));
 dataKeys.forEach((k,i)=>{
  const r=all[i];
  if(r.status==='rejected'){out[k]=null;out.quality[k]=reasonFor(r.reason)}
  else if(k==='ladder'){out[k]=r.value.rows;out.limitCount=r.value.count;out.poolTime=r.value.poolTime;if(r.value.issues)out.quality.ladder='专题隔离 '+r.value.issues+' 条，已保留核验行'}
  else out[k]=r.value;
 });
 if(!isBrowser&&!out.indexes&&typeof tencentQuotes==='function'){
  const indexes=await tencentQuotes(['sh000001','sz399001','sz399006','sh000688']).catch(()=>[]);
  if(indexes.length===4&&indexes.every(x=>freshSource(x.time))){out.indexes=indexes;delete out.quality.indexes}
 }
 const now=observed();
 out.received=cst(now);
 out.phase=phaseOf(out.received);
 // Parallel requests can finish in another trading phase.
 for(const k of dataKeys){
  if(out[k]&&(day!==out.received.slice(0,10)||out.phase==='盘前'||(k==='ladder'?!freshSource(out.poolTime,now):out[k].some(x=>!freshSource(x.time,now))))){
   out[k]=null;out.quality[k]='源时间过期';
   if(k==='ladder')delete out.limitCount;
  }
 }
 const broad=out.indexes?.filter(r=>['000001','399001'].includes(r.code));
 if(broad?.length===2&&broad.every(x=>[x.up,x.down,x.flat,x.amount].every(Number.isFinite))){
  out.breadth=Object.fromEntries(['up','down','flat','amount'].map(k=>[k,broad[0][k]+broad[1][k]]));
 }
 return out;
}
async function pulse(force){
 const now=observed(),cur=cst(now);
 if(!force&&cache&&now>=cache.at&&now-cache.at<10000&&cache.out.day===cur.slice(0,10)&&cache.out.phase===phaseOf(cur)&&
    dataKeys.every(k=>cache.out[k]&&(k==='ladder'?freshSource(cache.out.poolTime,now):cache.out[k].every(x=>freshSource(x.time,now)))))return cache.out;
 const out=await direct();
 cache={at:observed(),out};
 return out;
}
return {pulse:()=>pulse(false),fresh:freshSource,quote:c=>moneyRows('quotes',[c])};})();
// Show cached market research separately and at its own time. Never mix providers in a row.
function hasSinaRanks(k) {
 if(!Z?.flow_alt||at||!['sector','inflow'].includes(k))return false;
 const data=Z.flow_alt;
 return data.source==='新浪财经'&&data.at?.slice(0,10)===Z.date&&
   !!data[k==='sector'?'sectors':'stocks']?.length;
}
function mirrorRows(k){
 if(!Z||at)return null;
 if(hasSinaRanks(k)){
  const s=Z.flow_alt;
  return (k==='sector'?s.sectors:s.stocks).map(x=>({
   ...(k==='inflow'?q(x.code):{}),...x,source:s.source,time:x.at.slice(0,19)
  }));
 }
 if(k==='ladder')return Z.zt.filter(r=>r.lbc>=2).sort((x,y)=>y.lbc-x.lbc||x.last_seal-y.last_seal).map(r=>({name:r.name,boards:r.lbc,seal:r.last_seal,opens:r.zbc,hs:r.hs,order:r.fund,industry:r.industry,time:r.received?.slice(0,19)}));
 if(k==='inflow'&&Z.flow_sample?.stocks?.length)return Z.flow_sample.stocks.map(x=>({...q(x.code),...x,time:x.at.slice(0,19)}));
 if(k==='sector'&&Z.flow_sample?.sectors?.length)return Z.flow_sample.sectors.map(x=>{
  const g=A.industries.find(y=>y.code===x.code);
  return {...g,...x,time:x.at.slice(0,19),head:q(g?.leader).name||'—',headCode:g?.leader};
 });
 if(k==='sector')return A.industries.filter(x=>valid(x.flow)&&x.at).sort((x,y)=>y.flow-x.flow).slice(0,8).map(x=>({...x,time:x.at.slice(0,19),head:x.leader_name||q(x.leader).name||'—'}));
 const key=k==='hot'?'amount':'flow';
 return Object.entries(Z.quotes).filter(([c,v])=>!/^(92|8|4)/.test(c)&&v.name&&!/ST|退/i.test(v.name)&&valid(v[key])&&v.price>0&&v.at).sort((a,b)=>b[1][key]-a[1][key]).slice(0,8).map(([code,x])=>({...x,code,time:x.at.slice(0,19),flowTime:x.flow_at?.slice(0,19)}));
}
function receiptPreview(){
 if(!cloudReceipt)return '';
 const d=cloudReceipt;
 const summary=esc(d.summary||d.text.split('\n')[3]||'');
 return '<a class="brief" href="#close"><small>收盘复核　'+esc(d.day)+'　·　查看五栏全文</small><strong>'+summary+'</strong></a>';
}
// The research packet is atomic. Never relabel it with the time from the faster ticker.
let archiveCard=null,studyIssue='',lastGoodStudy=0,studyClock='';
const studyTitles=['市场温度','连板梯队','当日主线','行业与支线','次日预期差'];
function studyLabel(z=Z){
 if(at)return '历史回放';
 if(!z?.cloud)return '等待计算';
 if(studyIssue||z.cloud.pending)return '更新待核';
 if(!browserFeed.fresh(z.at.slice(0,19)))return '历史快照';
 if(z.phase==='closed')return z.closedVerified?'收盘研究':'收盘待核';
 return z.phase==='lunch'?'午间研究':'盘中研究';
}
function studyPoolSummary(z){
 const lines=z.review?.pool_summary;
 if(!Array.isArray(lines)||!lines.length)return '';
 const audit=z.poolAudit||z.review.evidence?.pool_audit;
 const labels={zt:'涨停',zb:'炸板',dt:'跌停'};
 const details=(audit?.isolated||[]).slice(0,5).map(r=>
  [labels[r.kind]||'专题',r.code||'代码待核',r.reason,r.resolved?'已核对':'待核'].filter(Boolean).join(' · '));
 if(audit?.isolated?.length>5)details.push('其余记录见五栏复盘的证据文件。');
 return '<div class="study-meta">'+lines.map(s=>esc(s)).join('<br>')+
  (details.length?'<details id="study-pools"><summary>查看行情核对记录</summary>'+details.map(s=>esc(s)).join('<br>')+'</details>':'')+'</div>';
}
function studySummary(){
 if(at||!['home','plan','flow','tier'].includes(route()))return '';
 if(!Z?.cloud)return panel('实时选股',note(esc(studyIssue||'正在核验全市场报价、昨日梯队和同线承接…')),btn('refresh','重新核对'));
 const label=studyLabel(),r=A.research,blocked=['历史快照','更新待核','收盘待核'].includes(label);
 const time='<div class="study-meta">'+viewTime(Z.at)+' · 沪深 '+esc(Z.coverage.active)+' 只 · '+Z.cloud.days.length+' 日对照</div>';
 const action='<a class="study-link" href="#close">五栏复盘</a>';
 const intro='<div class="top"><h2>实时选股　'+esc(R.stage)+'</h2><span class="pill '+(blocked?'amber':'')+'">'+label+'</span></div>'+time;
 const gap=[['market.flows','个股'],['market.sectors','行业']].filter(([k])=>!Z.health[k]?.ok).map(([,label])=>label);
 const sample=Z.flow_sample;
 const netNote=Z.flow_alt?'<div class="study-meta">'+esc(Z.flow_alt.at.slice(11,19))+' · '+esc(Z.flow_alt.note)+'</div>':gap.length?'<div class="study-meta">'+gap.join('、')+'净额榜待核'+
   (sample?.stocks.length||sample?.sectors.length?' · 另有分钟样本':' · 未用成交额替代')+'</div>':'';
 const caution=blocked?note(esc(studyIssue||Z.cloud.pending||'此结果仅供历史复核。新一轮行情通过校验后自动更新。')):'';
 const body=[['情绪','emotion'],['空间','space'],['趋势','trend']].map(([name,k])=>{
  const c=A.cores[k],v=A.core_evidence[k];
  return '<div class="study-role"><small>'+name+'核心</small>'+(c?stock(c)+sign(q(c).pct):'<b>待核</b>')+
   '<div class="study-explain">'+esc(v?.reason||'暂无有效证据')+'</div></div>';
 }).join('');
 const watch=r.benchmark;
 const leader=watch?'换手对照　'+stock(watch)+' '+esc(detail(watch).height||'')+' 板'+(r.peers.length?'　同位 '+chips(r.peers.slice(0,3)):''):'换手对照暂无合适样本';
 const routes=[['主动连板','active'],['分歧修复','repair'],['首板扩散','expansion'],['趋势回流','trend']].map(([title,k])=>
  '<div class="study-row"><small>'+title+'</small><div>'+chips(r.paths[k].slice(0,3))+'</div></div>').join('');
 const full=route()==='home'||route()==='plan';
 const state=full&&watch&&detail(watch).blocked?'封死买不到。':'';
 const study=r.relay22, pick=study?.items?.[0];
 const observe=full&&!blocked&&study?.research_only===true&&study.day===Z.date?
  '<div id="relay-entry-study" class="study-compare"><strong>换手接力 · 单独跟踪</strong>'+
  '<div>换手最高 '+esc(study.turnover_height||'—')+' 板　'+(pick?stock(pick.code):'留空')+'</div>'+
  note(esc(study.reason))+(pick?note(esc(pick.counterevidence))+
  note('次日 09:40 核价。扣费后距涨停的空间须至少是回落到早盘低点风险的两倍。买价至多上浮一分，缺证不执行。'):'')+'</div>':'';
 const test=r.leader_review;
 const side=full&&!blocked&&test?.research_only===true?
  '<details class="study-compare" id="relay-compare"><summary>新版龙头与换手排序 · 仅研究</summary>'+
  '<div>情绪观察　'+(test.leader?stock(test.leader):'待核')+'</div>'+
  '<div>换手优先核查　'+(test.priority?stock(test.priority):'暂无')+'</div>'+
  note(esc(test.reason)+'。'+esc(test.counterevidence)+'。')+
  (test.relay_order?.length?'<div>同池对照　'+chips(test.relay_order.slice(0,3))+'</div>':'')+
  (test.repair?.length?'<div>修复观察　'+chips(test.repair.slice(0,3))+'</div>':'')+
  (test.expansion?.length?'<div>扩散观察　'+chips(test.expansion.slice(0,3))+'</div>':'')+
  note('同池对照在空缺日也保留排名。只核对排序，不改变正式计划和仓位。')+'</details>':'';
 return '<section class="card pad study">'+intro+caution+studyPoolSummary(Z)+netNote+(full?'<div class="study-roles">'+body+'</div><div class="study-compare">'+leader+'</div>':'')+
  observe+side+'<div class="study-foot"><span>'+state+'仅观察，未获执行资格</span>'+action+'</div>'+
  (full?'<details id="study-paths"><summary>四条研究路径与反证 · ' + r.ranking.length + ' 只</summary>'+routes+
  Object.entries(A.core_evidence).filter(([,v])=>v.code).map(([k,v])=>note(n(v.code)+'　'+esc(v.counterevidence)+'。失效条件为'+esc(v.invalidation)+'。')).join('')+
  note('行业归属按 '+esc(Z.cloud.listingDate)+' 核对。'+esc(Z.cloud.listingNote)+'。'+esc(r.note))+'</details>':'')+'</section>';
}
function currentReport(){return archiveCard||Z?.review||cloudReceipt}
function showStudyCard(){
 const d=currentReport()||ppIndex?.card;
 if(!d)return panel('五栏复盘',note(esc(studyIssue||'正在核对复盘…')));
 const headings=d.kind==='close'?'收盘复盘':d.kind==='intraday'?'盘中复盘':d.kind==='pending'?'研究待核':'历史复盘';
 const text=String(d.text||'').split(/\r?\n/);
 let idx=0;
 const lines=text.map(line=>{
  const t=line.trim();
  if(studyTitles.includes(t)){idx++;return '<h3>'+esc(t)+'</h3>'}
  if(!t)return '';
  return '<p class="'+(!idx||/重点观察|放弃条件|封死买不到|仅观察|待核，暂停/.test(t)?'keyline':'')+'">'+esc(line)+'</p>';
 }).join('');
 const last=Z?.previous;
 const toggle=archiveCard?btn('latestcard','回到最新','','small'):last?btn('previouscard','上一交易日',last,'small'):'';
 const controls='<div class="wrap report-controls">'+toggle+btn('savecard','保存长图','jpg')+btn('savecard','全文','txt')+btn('savecard','证据','json')+'</div>';
 return panel(esc(d.day)+'　'+headings,controls+'<article class="reading study-report">'+lines+'</article>',
   '<span class="tag">'+esc(archiveCard?'历史存档':studyLabel())+'</span>');
}
function saveStudyCard(format){
 const d=currentReport()||ppIndex?.card;
 if(!d?.text||at)return;
 const file='cloud_review_'+d.day+'_'+(d.kind||'archive');
 if(format!=='jpg'){download(file+'.'+format,format==='txt'?d.text:JSON.stringify(d,null,2));return}
 const canvas=document.createElement('canvas');canvas.width=900;
 const ctx=canvas.getContext('2d'),lines=[];
 let offset=64,titles=0;
 function add(text,size,color,weight=450){
  const font=weight+' '+size+'px "PingFang SC","Microsoft Yahei",sans-serif';
  ctx.font=font;let s='';
  const line=()=>{lines.push({text:s,offset,font,color});offset+=Math.ceil(size*1.46);s=''};
  for(const unit of text.match(/[A-Za-z0-9.+%:/-]+|./gu)||[]){
   if(s&&ctx.measureText(s+unit).width>804&&!/^[，。、）》】！？%]/.test(unit)){
    const hanging=/[（《【]$/.test(s)?s.slice(-1):'';
    if(hanging)s=s.slice(0,-1);
    if(s)line();
    s=hanging;
   }
   if(!s&&unit===' ')continue;
   s+=unit;
  }
  if(s)line();offset+=8;
 }
 add('短线决策台　'+d.day,38,'#153b3a',650);
 for(const text of d.text.split(/\r?\n/)){
  if(!text.trim())continue;
  if(studyTitles.includes(text.trim())){offset+=24;add('0'+(++titles)+'　'+text,32,'#865a35',650)}
  else add(text,25,!titles||/重点观察|放弃条件|封死买不到/.test(text)?'#9b3028':'#18343a');
 }
 // Keep each page within the mobile canvas surface limit, preserving the full text.
 for(let top=0,part=1;top<offset;top+=5700,part++){
  canvas.height=Math.min(5700,offset-top)+96;
  ctx.fillStyle='#f1e7d6';ctx.fillRect(0,0,900,canvas.height);
  ctx.fillStyle='#f8f1e5';ctx.fillRect(18,18,864,canvas.height-36);
  for(const row of lines)if(row.offset>=top&&row.offset<top+5700){
    ctx.fillStyle=row.color;ctx.font=row.font;ctx.fillText(row.text,44,row.offset-top+44,812);
  }
  const a=document.createElement('a');a.href=canvas.toDataURL('image/jpeg',.82);a.download=file+'_'+part+'.jpg';a.click();
 }
}
document.addEventListener('click',async e=>{
 const el=e.target.closest('[data-action]');
 if(!el)return;
 const a=el.dataset.action;
 if(a==='previouscard'){
  try{const old=await request('archive?day='+encodeURIComponent(el.dataset.value));if(route()==='close'){archiveCard=old;drawCloud()}}
  catch{toast('上一个交易日未留存完整收盘复盘')}
 }
 if(a==='latestcard'){archiveCard=null;drawCloud()}
 if(a==='savecard')saveStudyCard(el.dataset.value);
});
window.addEventListener('hashchange',()=>{archiveCard=null;drawCloud();if(!at&&!document.hidden&&Date.now()-lastGoodStudy>15000)connect()});
setInterval(()=>{
 if(document.hidden||at)return;
 const label=studyLabel();
 if(label!==studyClock){studyClock=label;drawCloud()}
},2000);

function researchDetail(c){
 const r=A?.research;
 const item=r?.ranking?.find(x=>x.code===c);
 if(!item)return '';
 const parts=item.parts||{};
 const vs=Object.entries(r.challengers?.[c]||{}).map(([code,why])=>
  '<div class="item">'+stock(code)+'　'+esc(why.join('、'))+'</div>').join('');
 const x=q(c);
 const flow=valid(x.flow)?note((x.flow_source==='新浪主力净额'?'新浪主力净额（批次）':x.flow_sample?'东财分钟净额样本':'东财主力净额')+'　'+tm(x.flow_at)+'　'+sign(x.flow,money(x.flow))):'';
 return '<div class="research-detail"><h3>'+esc(({active:'主动连板',repair:'分歧修复',expansion:'低位扩散',trend:'趋势回流'})[item.path])+' · 研究分 '+fmt(item.score,1)+'</h3>'+
  note('辨识度 '+fmt(parts.identity,1)+'　扩散 '+fmt(parts.industry,1)+'　修复 '+fmt(parts.reversal,1)+
   '　稳定性 '+fmt(parts.stability,1)+'　环境 '+fmt(parts.fit,1)+'　流动性 '+fmt(parts.liquidity,1))+
  note('开盘 '+sign(item.open_gap_pct)+'　低点修复 '+sign(item.rebound_pct)+'　分数用于筛查，不代表胜率。')+
  flow+(vs?'<h3>直接对照</h3>'+vs:'')+'</div>';
}
// Fixed archived study. It is not an order, a daily picker or a rolling promise.
function relay22Audit(){
 const data={"start":"2026-11-30","end":"2026-12-29","sessions":22,"mode":"research_only","arms":[{"picks":6,"empty":16,"price":{"n":0,"wins":0,"rate":null,"ratio":null,"net_pct":null,"max_drawdown_pct":null,"missing":0,"pending":1,"m5":null},"proxy":{"n":0,"wins":0,"rate":null,"ratio":null,"net_pct":null,"max_drawdown_pct":null,"missing":0,"pending":1},"strict":{"n":0,"wins":0,"rate":null,"ratio":null,"net_pct":null,"max_drawdown_pct":null,"missing":0,"pending":1}},{"picks":18,"empty":4,"price":{"n":2,"wins":2,"rate":100.0,"ratio":null,"net_pct":0.290345,"max_drawdown_pct":0.0,"missing":0,"pending":1,"m5":0.095315},"proxy":{"n":0,"wins":0,"rate":null,"ratio":null,"net_pct":null,"max_drawdown_pct":null,"missing":0,"pending":1},"strict":{"n":0,"wins":0,"rate":null,"ratio":null,"net_pct":null,"max_drawdown_pct":null,"missing":1,"pending":1}}],"trades":[["2026-12-01","北特科技","2026-12-02",56.08,200,56.7,0.903554,3.079315],["2026-12-09","电科网安","2026-12-10",23.01,600,24.34,5.568747,2.211211]],"days":[["2026-11-30","金 螳 螂","天圣制药","费用后空间风险比不足2","rejected"],["2026-12-01","—","北特科技","10点结束","missing"],["2026-12-02","证通电子","证通电子","开盘涨幅超出[-1.5%,5%]","rejected"],["2026-12-03","东华软件","—","当日无首选","empty"],["2026-12-04","—","华映科技","涨停开盘，超出买入窗口","rejected"],["2026-12-07","—","金徽酒","开盘涨幅超出[-1.5%,5%]","rejected"],["2026-12-08","电科网安","电科网安","09:40不可安全成交","rejected"],["2026-12-09","—","电科网安","高开减半、10点结束","rejected"],["2026-12-10","—","—","当日无首选","empty"],["2026-12-11","—","东信和平","开盘涨幅超出[-1.5%,5%]","rejected"],["2026-12-14","—","望变电气","开盘涨幅超出[-1.5%,5%]","rejected"],["2026-12-15","—","中旗新材","开盘涨幅超出[-1.5%,5%]","rejected"],["2026-12-16","—","铁流股份","开盘涨幅超出[-1.5%,5%]","rejected"],["2026-12-17","—","国光电器","涨停开盘，超出买入窗口","rejected"],["2026-12-18","—","太极股份","开盘涨幅超出[-1.5%,5%]","rejected"],["2026-12-21","—","海洋王","未站上均价或低于开盘价","rejected"],["2026-12-22","—","红太阳","未站上均价或低于开盘价","rejected"],["2026-12-23","—","—","当日无首选","empty"],["2026-12-24","—","—","当日无首选","empty"],["2026-12-25","—","爱丽家居","开盘涨幅超出[-1.5%,5%]","rejected"],["2026-12-28","安妮股份","安妮股份","开盘涨幅超出[-1.5%,5%]","rejected"],["2026-12-29","天融信","天融信","待D+1","pending"]],"breadth":[[44,25,56.82,0.6892,7],[28,18,64.29,1.42,3],[26,16,61.54,1.2817,1]]};
 if(at||data?.mode!=='research_only')return '';
 const [a,b]=data.arms;
 const val=(x,suffix='')=>x==null?'不可估':x.toFixed(2)+suffix;
 const pct=x=>val(x,'%');
 const line=(label,x,y)=>'<div><span>'+esc(String(label))+'</span><b>'+esc(String(x))+'</b><b>'+esc(String(y))+'</b></div>';
 const grid=(lines)=>'<div class="relay-grid">'+lines.join('')+'</div>';
 const head=line('同口径','原排序','新排序');
 const compare=(x,y)=>grid([head,line('模拟完成',x.n+' 笔',y.n+' 笔'),line('胜率',pct(x.rate),pct(y.rate)),line('盈亏比',val(x.ratio),val(y.ratio)),
  line('日末回撤',pct(x.max_drawdown_pct),pct(y.max_drawdown_pct)),line('五分钟回撤',pct(x.m5),pct(y.m5)),line('组合收益',pct(x.net_pct),pct(y.net_pct))]);
 const main=grid([head,line('优先核查',a.picks+' 天',b.picks+' 天'),line('仅价格模拟',a.price.n+' 笔',b.price.n+' 笔'),
  line('同行及风险核查',a.proxy.n+' 笔',b.proxy.n+' 笔'),line('通过正式核验',a.strict.n+' 笔',b.strict.n+' 笔')]);
 const summary='<div id="relay22"><small>'+esc(data.start)+' 至 '+esc(data.end)+' · '+data.sessions+' 个交易日</small>'+
  '<div class="relay-warning"><strong>两次价格机会，均不能确认成交</strong>'+
  '<p>正式口径下，两版都没有可计算胜率、盈亏比和回撤的样本。新排序单独跟踪，不更改正式计划。</p></div>'+main+
  note('原排序沿用上版龙头优先核查。每天最多一只，空缺不补。最后一天尚无次晨结果。')+
  '<details id="relay22-cases"><summary>北特科技和电科网安卡在哪里</summary>'+
  '<p><b>北特科技</b>　12 月 1 日三板，旧版按五板比较，忽略它已处于换手最高层。开板 52 次，尾盘才封稳。原卡未完成公告和同线核验。</p>'+
  '<p>次晨行业对照 002265 跌破均价。事后看五洲新春、双林股份均转强，但两者当时未锁定，不能换股回填。</p>'+
  '<p><b>电科网安</b>　12 月 9 日唯一五板。只回踩 0.42%，开板 5 次，旧版没有认定修复。购房事项涉及开发商破产，影响未定。行业对照中飞天诚信低于昨收。另核题材同线，神州信息、格尔软件次晨均下跌。</p>'+
  note('新规则分开比较市场高度与换手高度。放量回封、低点回升和同层表现可以确认修复，仍须通过公告、竞价、同线、高标和真实卖盘检查。')+'</details>'+
  '<details id="relay22-prices"><summary>仅看价格和量能会怎样</summary>'+compare(a.price,b.price)+
  data.trades.map(([day,name,entry,limit,qty,sell,net,rr])=>'<p><b>'+esc(name)+'　+'+pct(net)+'</b><br>'+
    esc(entry.slice(5))+' 按上限 '+val(limit)+' 元计 '+qty+' 股，扣滑点卖均 '+val(sell)+' 元。空间与风险之比 '+val(rr)+'。</p>').join('')+
  note('假设 30 万元，单股 5%，高开超 3% 减半。09:40 确认后加一分限价，后五分钟须穿价且下单量不超成交量的 1%。按限价计成本，次日分批卖出，每股扣一分滑点，买卖各计 0.10%。')+
  note('涨停前的空间须至少为回到早盘低点风险的两倍。T+1 无法保证在低点止损。两笔都是调规则前已知的样例，没有亏损样本，无法估计盈亏比。')+'</details>'+
  '<details id="relay22-control"><summary>全池检查与样本集中度</summary>'+
  grid([line('逐只测算','基础条件','加两倍空间'),...['价格样本','盈利次数','胜率','盈亏比','信号日'].map((label,k)=>{
   const f=x=>k===2?pct(x):k===3?val(x):x;
   return line(label,f(data.breadth[0][k]),f(data.breadth[1][k]));
  })])+note('149 条记录逐只计算，忽略组合占资、同线及公告。28 个样本有 26 个集中在 11 月 30 日，不能代表一个月的实际交易。7 天使用原始快照，其余为归档重建。')+'</details>'+
  '<details id="relay22-days"><summary>逐日核对研究首选</summary>'+grid([line('信号日','原排序','新排序'),...data.days.map(([d,x,y])=>line(d.slice(5),x,y))])+
  note('按当天行情独立重排。原始发布记录及正式备选在下方月度表单独验收。')+'</details></div>';
 return panel('龙头接力 · 买点复核',summary,'<small>研究版</small>');
}

// Fixed, public aggregate comes only into the presentation bundle. No model input.
function relayAudit(){
 if(at)return '';
 const v={"start":"2026-11-30","end":"2026-12-29","sessions":22,"mode":"research_only","old":{"d1":{"n":21,"wins":12,"rate":57.14,"ratio":1.2429,"max_drawdown_pct":null,"net_pct":null,"mean":1.151422},"sim":{"n":3,"wins":1,"rate":33.33,"ratio":0.8368,"max_drawdown_pct":0.714863,"net_pct":-0.398269,"mean":-2.643182}},"new":{"d1":{"n":21,"wins":13,"rate":61.9,"ratio":1.3656,"max_drawdown_pct":null,"net_pct":null,"mean":1.649797},"sim":{"n":2,"wins":2,"rate":100.0,"ratio":null,"max_drawdown_pct":0.0,"net_pct":0.333204,"mean":3.330675}},"strict":{"d1":{"n":5,"wins":3,"rate":60.0,"ratio":1.3646,"max_drawdown_pct":null,"net_pct":null,"mean":1.301195},"sim":{"n":0,"wins":0,"rate":null,"ratio":null,"max_drawdown_pct":null,"net_pct":null,"mean":null}},"core":[{"n":20,"wins":16,"rate":80.0,"ratio":1.5613,"max_drawdown_pct":null,"net_pct":null,"mean":5.115707},{"n":20,"wins":16,"rate":80.0,"ratio":1.5993,"max_drawdown_pct":null,"net_pct":null,"mean":5.263959}],"changed":[["11-30","天圣制药 -1.69%","金螳螂 2.08%"],["12-01","华懋科技 1.40%","北特科技 2.87%"],["12-03","红太阳 -8.07%","东华软件 -0.41%"],["12-22","红太阳 -2.81%","来伊份 -3.79%"],["12-28","华宏科技 2.08%","安妮股份 0.63%"]],"fills":[["11-30","old","天圣制药",-12.445223,9.78,8.58],["12-01","old","华懋科技",-1.18832,49.47,48.98],["12-01","new","北特科技",0.957355,56.06,56.71],["12-09","old","电科网安",5.703996,22.99,24.35],["12-09","new","电科网安",5.703996,22.99,24.35]]};
 if(v?.mode!=='research_only')return '';
 const a=v.old,b=v.new,s=v.strict;
 const num=x=>x==null?'不可估':x.toFixed(2);
 const per=x=>x==null?'不可估':num(x)+'%';
 const wins=x=>x.n?x.wins+'/'+x.n+' · '+per(x.rate):'无样本';
 const item=(k,x,y)=>'<div><span>'+esc(k)+'</span><b>'+esc(x)+'</b><b>'+esc(y)+'</b></div>';
 const compare=(x,y,trade=false)=>'<div class="relay-grid">'+
  item('对比项','原先封稳','新版排序')+item(trade?'模拟盈利':'次日收涨',wins(x),wins(y))+
  item('盈亏比',num(x.ratio),num(y.ratio))+
  (trade?item('日终最大回撤',per(x.max_drawdown_pct),per(y.max_drawdown_pct))+
    item('组合净收益',per(x.net_pct),per(y.net_pct)):item('次日均幅',per(x.mean),per(y.mean)))+'</div>';
 const lines=v.changed.map(([day,old,next])=>item(day,old,next)).join('');
 const desc='<div id="relay-result"><small>'+esc(v.start)+' 至 '+esc(v.end)+' · 固定复测窗口</small>'+
   '<div class="relay-warning"><strong>新版仅作对照，正式计划沿用原规则</strong>'+
   '<p>严格优先核查有 '+s.d1.n+' 次已到次日，'+s.d1.wins+' 次收涨。通过价格模拟 '+s.sim.n+
   ' 笔，无法估算交易胜率、盈亏比和回撤。</p></div>'+
   '<h3>每天比较同一批连板股</h3>'+compare(a.d1,b.d1)+
   note('只比较每天的研究榜首。用收盘到次日收盘衡量方向，含次日无法买入的股票。')+
   '<details><summary>'+v.changed.length+' 天榜首发生变化</summary><div class="relay-grid relay-days">'+lines+'</div>'+
   note('独立比较情绪龙头，两版分别有 '+wins(v.core[0])+' 和 '+wins(v.core[1])+' 次日收涨。')+'</details>'+
   '<details id="relay-paper"><summary>强制取榜首的价格模拟</summary>'+
   '<p>即使策略放弃也测试榜首。新版两笔盈利都出现在放弃日，不能计为可执行收益。</p>'+compare(a.sim,b.sim,true)+
   '<div class="relay-grid">'+v.fills.map(([d,k,n,r])=>item(d,k==='old'?'原 · '+n:'新 · '+n,per(r))).join('')+'</div>'+
   note('09:40 检查后按下一根五分钟线开盘取价。次日分批模拟退出，10:00 清余仓。仓位 2.5% 或 5%，买卖各扣 0.10%。未模拟盘口、公告和同线核验。均盈除以平均亏幅，无亏损时不估算。')+'</details>'+
   note('旧版为最高可换手板先封稳基准。新版区分龙头、同层承接和低位扩散。7 天原始快照，其余用归档重建。规则在本月内调整，尚无独立样本验证。')+'</div>';
 return relay22Audit()+panel('上版龙头排序复测',desc,'<small>仅研究</small>');
}

function studyAudit(){
 if(!Z?.cloud||at)return '';
 const current={day:Z.date,rows:Z.review.prior_acceptance};
 const daily=[...(Z.cloud.acceptance||[]),current].reverse().filter(x=>x.rows?.length);
 const lines=daily.map(x=>'<details class="item" '+(x===current?'open':'')+'><summary>'+esc(x.day)+' · '+x.rows.length+
   ' 只'+(x===current&&!Z.closedVerified?'　盘中观察':'　收盘记录')+'</summary>'+
   table(['股票','原角色','开盘窗口','涨幅','晋级'],x.rows.map(v=>row([
    x===current?stock(v.code):esc(v.name||v.code),esc(roleName[v.role]||'观察'),
    v.open_in_window==null?'待核':v.open_in_window?'符合':'越限',sign(v.change_pct),
    v.promoted==null?'—':v.promoted?'是':x===current&&!Z.closedVerified?'暂未':'否'])))+'</details>').join('');
 return panel('观察验收',note('按上个交易日原名单逐只核对。涨跌幅与升板记录不计作交易收益。')+
    (lines||note('暂无连续两个交易日的原始观察记录。')), '<small>'+tm(Z.at)+'</small>');
}

// Keep both research time horizons distinct from the original morning plan.
function swingPanel(backup,clock){
 if(at||route()!=='plan')return '';
 const day=clock.slice(0,10),time=clock.slice(11,19);
 const data=[Z?.swing,backup].filter(v=>v?.scope==='research_only'&&v.day===day&&v.at?.slice(0,10)===day&&
    Number.isFinite(Date.parse(v.at))).sort((a,b)=>Date.parse(b.at)-Date.parse(a.at))[0];
 const title='3–5 个交易日 · 波段研究',badge='<span class="pill">只读观察</span>';
 if(!data)return panel(title,note('暂无当日可核量价样本。尾盘观察时段为 14:35 至 14:50。'),badge,'office-card');
 const cov=data.coverage||{},tail=data.tail||{};
 const fresh=t=>typeof t==='string'&&t.slice(0,10)===day&&browserFeed.fresh(t.slice(0,19));
 const current=fresh(data.at)&&!document.hidden&&navigator.onLine;
 const active=time>='14:35:00'&&time<'14:50:00';
 const liveTail=active&&current&&tail.status==='watch'&&tail.at?.slice(11,19)>='14:35:00'&&
   tail.at.slice(11,19)<'14:50:00'&&fresh(tail.at);
 const archive=time>='14:50:00'?(tail.history||tail):null;
 const rows=(items,showBand)=>items.filter(i=>i.scope==='watch').map(i=>{
  const stockName=btn('stock',esc(i.name||i.code),i.code,'stock');
  const band=showBand?'<div class="swing-bands"><div>观察区 <b>'+fmt(i.trigger)+'–'+fmt(i.upper)+'</b></div>'+
    '<div>失效参考 <b>'+fmt(i.invalid)+'</b></div><div>情景价 <b>'+fmt(i.target_min)+'–'+fmt(i.target_max)+'</b></div></div>':'';
  return '<div class="item swing-item"><div class="swing-name"><strong>'+esc(i.rank)+'</strong>'+stockName+
    '<small>'+esc(i.code)+' · '+esc(i.industry)+'</small></div>'+band+note(esc(i.reason))+
    (showBand?note(esc(i.condition))+note(esc(i.risk)):'')+
    (i.missing?.length?note('待核 · '+esc(i.missing.join('、'))):'')+'</div>';
 }).join('');
 const history=archive?.items?.length&&archive.at?.slice(0,10)===day&&archive.at.slice(11,19)>='14:35:00'&&
    archive.at.slice(11,19)<'14:50:00'?'<details data-key="tail-history"><summary>回看 '+tm(archive.at)+' 的尾盘观察</summary>'+
     note('以下为当时的研究记录，不追单。')+rows(archive.items,false)+'</details>':'';
 const tailNote=time<'14:35:00'?'14:35 开始独立观察。':time>='14:50:00'?'14:50 已结束，不追认尾盘价格。':
   !current||!fresh(tail.at)||tail.status==='before'?'等待窗口内的新样本。':tail.reason;
 const tailBody=note(esc(tailNote))+(liveTail?rows(tail.items||[],true):history);
 const description='沪深扫描 '+(cov.scanned??'—')+' 只 · 符合 '+(cov.eligible??'—')+' 只 · 近五日资料缺失 '+(cov.missing_history??'—')+' 只 · 净额待核 '+(cov.missing_flow??'—')+' 只';
 const swing=panel(title,note(esc(description))+note(esc(data.reason))+
   (!current?note('样本时效待核，暂时隐藏价格区间。'):'')+rows(data.items||[],current)+
   note('未核执行资格。情景价随观察区间变动，实际波动可能超出参考范围。'),
   '<span class="pill">仅研究 · '+tm(data.at)+'</span>','office-card');
 const late=panel('尾盘观察 · 14:35–14:50',tailBody,badge,'office-card');
 return active?late+swing:swing+late;
}
// The operations endpoint is the only authority for a live plan. Research
// snapshots, simulation signals and historical approvals cannot grant entry.
let dailyOffice=null,officeBusy=false,officeUpdated=0,officeToken=0,officeExpiry,officeLastHTML;
function officeClock(){return new Date(Date.now()+serverOffset+28800000).toISOString()}
function officeReady(){return []}
function officeHistory(){return ''}
function officePanel(){
 const plan=route()==='plan';
 if(at||!['home','plan','close'].includes(route()))return '';
 const d=dailyOffice,clock=officeClock(),day=clock.slice(0,10),time=clock.slice(11,19);
 const data=d?.day===day?d:null;
 const research=plan&&typeof swingPanel==='function'?swingPanel(data?.swing,clock):'';
 if(!data)return panel('交易计划',note(d?'今日计划尚未同步，实时选股见下方。':'正在加载只读计划，不显示执行价。'),
   '<span class="pill amber">待核</span>','office-card')+research;
 const next=d.evening,ended=!next&&time>='09:40:10',g=next?null:d.gate;
 const confirmed=d.verified&&!d.publication_status?.startsWith('research');
 const frozen=d.candidates||[],ready=officeReady(d,clock);
 const observations=(Z?.date===day&&Z.cloud?.source==='browser'?undefined:d.observations)??(Z?.date===day?Z.review?.observation_codes?.map(code=>({code,name:Z.quotes?.[code]?.name})):null);
 const researchOnly=d.publication_status?.startsWith('research');
 const headline=ready.length?'参考计划':researchOnly?'仅发布研究观察':!confirmed?'正式计划待核':
   !frozen.length?'已核空仓':next?'等待次晨核验':ended?'今日核验窗口已过':time<'09:40:00'?'等待 09:40 核验':
   !g||g.status==='ready'?'核验待更新':'本次未通过';
 const description=ready.length?'仅在 09:40:10 前有效。另核余额及组合上限，不自动下单。':
   researchOnly?'研究名单未获执行资格，不能递补。':!confirmed?'尚未取得经核验的原计划及回执，不能据此判断市场没有机会。':
   !frozen.length?d.empty_reason||'原名单为空，不从盘中热榜递补。':
   next?'次晨按原名单核公告、竞价、同线与卖盘。备选须独立通过。':
   ended?g?'原时结果仅供复核，不再显示执行价。':'未取得当时核验记录，不能补签。':
   '仅在 09:40:00 至 09:40:10 核对原名单，缺证、封死或超价即放弃。';
 const receipt='只读存档 · 不签发买入信号';
 const meta=['信号 '+(d.signal_date||'待定'),'核验 '+(d.entry_date||'待定'),receipt].filter(Boolean).join(' · ');
 const badge=next?'下一交易日':'今日计划';
 const stats=[['研究观察',observations?observations.length+' 只':'待核'],['正式候选',confirmed?frozen.length+' 只':researchOnly?'未发布':'待核'],
  ['核验状态',ready.length?ready.length+' 只':!confirmed?'未开放':!frozen.length?'0 只':next?'待次晨':ended?'已结束':
    time<'09:40:00'||!g||g.status==='ready'?'待核':'0 只']];
 const metrics='<div class="office-metrics">'+stats.map(([k,v])=>'<div><small>'+k+'</small><b>'+v+'</b></div>').join('')+'</div>';
 const details=frozen.map(c=>{
  const i=g?.items?.find(x=>x.code===c.code),live=ready.find(x=>x.code===c.code);
  const title=(c.role==='primary'?'首选':'备选')+' · '+(c.name||c.code);
  const flag=live?'核验通过':!confirmed?'计划待核':next?'次晨待核':i?.status==='ready'?(ended?'当时通过，已失效':'时效待核'):
   i?.label||(ended?'缺原时记录':'待核');
  const announcement=c.risk===true?'公告有实质风险':c.risk===false?'正文终检完成':'公告待核';
  const info=[announcement+(c.checked?' '+c.checked.slice(11,19):''),c.docs?c.docs+' 份正文':'',c.auction?'竞价低点 '+c.auction:''].filter(Boolean).join(' · ');
  const reason=live?'卖一 '+live.execution_price+' 元，单股上限 '+live.cap+'%，09:40:10 失效。':
   i?.status==='ready'?'':i?.reason||'';
  const limit=c.window;
  return '<div class="item"><b>'+esc(title)+'</b>　'+esc(c.code)+'　'+esc(flag)+
   (reason?'<div>'+esc(reason)+'</div>':'')+note(esc(info))+
   '<details data-key="plan-'+esc(c.code)+'"><summary>核验依据与放弃条件</summary>'+
   note(esc([c.source,c.notice].filter(Boolean).join(' · ')))+
   (limit?note('冻结参考 · 开盘 '+esc(limit.open_min)+'–'+esc(limit.open_max)+' 元，09:40 '+(limit.at_0940_min?esc(limit.at_0940_min)+'–':'上限 ')+esc(limit.at_0940_max)+' 元。'):'')+
   (c.conditions||[]).map(x=>note(esc(x))).join('')+(i?.missing?.length?note(esc('待核 '+i.missing.join('、'))):'')+'</details></div>';
 }).join('');
 const watch=plan&&observations?.length?'<details class="item" data-key="observations"><summary>研究观察 · '+observations.length+' 只，查看原因</summary>'+
   observations.map(o=>'<div class="item">'+btn('stock',esc(o.name||o.code),o.code,'stock')+'　'+esc(o.code)+'　'+esc(o.status||'观察')+
    (o.reason?note(esc(o.reason)):'')+'</div>').join('')+'</details>':'';
 const prior='';
 return panel(headline,metrics+note(esc(meta))+note(esc(description))+details+watch+prior,
   '<span class="pill">'+badge+'</span>','office-card')+research;
}
function cloudPlanExtras(){
 const sig=(A?.signals||[]).map(s=>'<div class="item">'+stock(s.code)+'　'+esc(s.scope)+' · '+tm(s.at)+note(esc(s.reason))+'</div>').join('');
 return (at?panel('历史研究回放',note('仅显示该批研究结果，不展示实时委托或可执行数量。')):'')+
   '<div class="grid">'+panel('盘中研究 · 仅模拟',sig||note('本批未记录盘中模拟信号。'))+
   panel('退出纪律',note('次晨计划按原策略次交易日兑现。模拟按可见买盘和数量退出，封死无买盘时顺延。研究信号不进入正式名单。'),
    btn('download','导出五模块摘要'))+'</div>'+panel('重点公告与证据',news());
}
async function refreshOffice(){
 if(officeBusy||at||document.hidden||(!navigator.onLine&&dailyOffice))return;
 officeBusy=true;
 const seq=++officeToken;
 try{
  const result=await request('operations');
  if(seq!==officeToken||at)return;
  const changed=!dailyOffice||result.receipt!==dailyOffice.receipt||result.revision!==dailyOffice.revision;
  dailyOffice=result;officeUpdated=Date.now();drawCloud();if(route()==='audit')monthLoad();
  if(changed&&result.receipt&&Z?.date===result.day)connect();
 }catch{dailyOffice=null;drawCloud()}finally{officeBusy=false}
}
function paintOffice(){
 const el=document.querySelector('#office');
 if(!el)return;
 clearTimeout(officeExpiry);
 const opened=new Set([...el.querySelectorAll('details[open]')].map(x=>x.dataset.key));
 const html=officePanel();
 if(officeLastHTML!==html){
  el.innerHTML=html;officeLastHTML=html;
  for(const e of el.querySelectorAll('details'))if(e.dataset.key&&opened.has(e.dataset.key))e.open=true;
 }
 if(dailyOffice&&officeReady(dailyOffice,officeClock()).length){
  const end=Date.parse(dailyOffice.day+'T09:40:10+08:00');
  const deadline=Math.min(end,Date.parse(dailyOffice.gate.valid_until),officeUpdated+serverOffset+3800);
  officeExpiry=setTimeout(paintOffice,Math.max(1,deadline-Date.now()-serverOffset));
 }
}
setInterval(()=>{
 if(at||document.hidden)return;
 const clock=officeClock().slice(11,19);
 const live=clock>='09:39:56'&&clock<='09:40:12';
 if(live||clock==='14:50:00'||clock==='00:00:00')paintOffice();
 if(live||Date.now()-officeUpdated>=(clock>='09:00'&&clock<='09:40'||clock>='15:00'&&clock<='16:00'?18000:120000))refreshOffice();
},1000);
function invalidateOffice(){officeToken++;officeUpdated=0;paintOffice()}
window.addEventListener('offline',invalidateOffice);
window.addEventListener('online',refreshOffice);
document.addEventListener('visibilitychange',()=>{invalidateOffice();if(!document.hidden)refreshOffice()});
window.addEventListener('hashchange',()=>{paintOffice();if(route()==='plan')refreshOffice()});
// Read-only rolling cohort. A return from D close is a selection metric, never an execution.
let monthData, monthLoading=false, monthHash='', monthRole='primary', monthFailed=false;
const monthRoles={primary:'正式首选',backup:'正式备选',core:'情绪核心',watch:'研究观察',early:'先封稳',repair:'分歧修复'};
const monthVersions={'emotion-flow-2026-11-26':'情绪资金版','relay-peers-2026-12-10':'同身位版','peer-decision-2026-12-15':'独立对照版'};
const monthVeto={open:'开盘越界',price:'09:40 未达标',peers:'同线走弱',next:'下一笔越界',missing:'证据不全'};
async function monthLoad(){
 if(monthLoading||at||route()!=='audit')return;
 monthLoading=true;
 try{
  const manifest=await ppManifest();
  if(!manifest.month)throw Error();
  if(monthData&&monthHash===manifest.month)return;
  const data=await ppRead('month.json',manifest.month);
  if(!data.days?.length||!data.totals?.primary||data.days.at(-1).day!==data.end)throw Error();
  monthData=data;monthHash=manifest.month;monthFailed=false;
 }catch{monthFailed=true}
 finally{monthLoading=false}
 if(route()==='audit')drawCloud();
}
function monthAudit(){
 if(at)return note('退出回放后再查看月度统计。');
 if(!monthData){
  if(!monthFailed)monthLoad();
  return panel('近一个月 · 短线回测',monthFailed?note('月度数据未取得，请稍后再试。')+btn('monthretry','重试'):note('正在核对原始计划与历史价格…'));
 }
 const d=monthData,all=d.days,tot=d.totals,p=tot.primary,group=tot[monthRole];
 const official=all.filter(v=>v.kind==='official'),emptyDays=official.filter(v=>v.empty);
 const seq=key=>all.flatMap(v=>v.items.filter(x=>x.role===key).map(x=>({...x,day:v.day})));
 const picks=seq('primary').concat(seq('backup')),veto=k=>picks.filter(x=>(x.veto||x.filter)===k).length;
 const pairs=all.map(r=>['primary','core'].map(key=>r.items.find(x=>x.role===key))).filter(pair=>pair.every(x=>valid(x?.d1)));
 const avg=i=>pairs.reduce((n,a)=>n+a[i].d1,0)/pairs.length;
 const w=s=>s.n?s.wins+' / '+s.n:'待验';
 const date=esc(d.start)+' 至 '+esc(d.end);
 const stage=esc(all.length)+' 个交易日 · 正式发布 '+official.length+' 天，空池 '+emptyDays.length+' 天';
 const delayed=monthFailed||Z?.closedVerified&&Z.date>d.end;
 const header='<div class="mt-dates">'+date+'<br>'+stage+'</div>'+
   '<div class="mt-results">'+box('首选次日收涨',w(p.d1),pct(p.d1.rate,1,false))+
   box('平均涨跌',sign(p.d1.mean),'信号日收盘起算')+box('最差一只',sign(p.d1.worst),'次日收盘')+'</div>'+
   note('按当日原版合并看选股方向。未接入私人交割单，不计算实盘胜率。')+
   (delayed?note('最新回测尚待同步，以表内截止日为准。'):'')+
   '<div class="mt-pairs">'+(pairs.length?'同日对照 · '+pairs.length+' 天<br>首选 '+sign(avg(0))+'　情绪核心 '+sign(avg(1))+
     note('同日均有记录才配对，含同一只股票和封死买不到的高标。'):'未形成同日对照。')+'</div>'+
   '<details class="mt-details"><summary>分版本及资料覆盖</summary>'+
   table(['原策略','次日收涨','均幅','待验'],Object.entries(d.versions).map(([k,t])=>row([
    esc(monthVersions[k]||k),w(t.d1),sign(t.d1.mean),t.total-t.d1.n])))+
    note('仅研究 '+all.filter(x=>x.kind==='research').length+' 天。'+all.filter(x=>['missing','late'].includes(x.kind)).map(x=>md(x.day)+(x.kind==='late'?' 事后补采':' 缺原单')).join('，')+'。缺档不算空仓。')+'</details>';
 const tabs=Object.entries(monthRoles).map(([k,t])=>btn('monthrole',t,k,monthRole===k?'on':'')).join('');
 const items=seq(monthRole);
 const chart=items.filter(i=>valid(i.d1)).map(i=>'<div class="mt-line"><span>'+md(i.day)+'</span><b>'+esc(i.name)+'</b><div class="mt-scale"><i class="'+
   (i.d1<0?'loss':'gain')+'" style="width:'+Math.min(Math.abs(i.d1)*4.6,50)+'%"></i></div>'+sign(i.d1)+'</div>').join('');
 const rows=items.slice().reverse().map(i=>{
  const label=!i.entry?(i.day===d.end?'次日待验':'缺行情'):i.veto?monthVeto[i.veto]:['core','watch'].includes(i.role)?'仅观察':i.filter==='pass'?'仅过价格':monthVeto[i.filter]||'未核';
  const ref=valid(i.check_price)?' · 原档 09:40 '+fmt(i.check_price):'';
  const phase=valid(i.p940)?'五分钟线 09:40 收 '+fmt(i.p940)+' · 均价 '+fmt(i.vwap,3):'';
  const detail=valid(i.net)?'假设买入 '+fmt(i.buy)+' 元，'+md(i.exit_day)+' 卖出均价 '+fmt(i.sell,3)+' 元，净收益 '+sign(i.net):i.buy?'退出待核':'';
  return '<details class="mt-item"><summary>'+md(i.day)+'　'+esc(i.name)+'　'+sign(i.d1)+'　'+esc(label)+'</summary>'+
   note(esc(i.code)+' · 收盘 '+fmt(i.close)+(i.entry?' → '+md(i.entry)+' 开 '+fmt(i.opening)+' / 收 '+fmt(i.d1close):''))+
   (['primary','backup'].includes(i.role)?note('原定开盘 '+fmt(i.window.open_min)+'–'+fmt(i.window.open_max)+ref):'')+
   (phase?note(phase):'')+(i.peers?.length?note(esc(i.peers.join('，'))):'')+(detail?note(detail):'')+'</details>';
 }).join('');
 const desc={primary:'按原计划首选，保留次晨被否决的股票。',backup:'独立观察备选，首选取消不自动递补。',watch:'只统计云端及明确归档的观察名单，多股按股次等权。含风险警示股，不做交易模拟。',core:'原卡记录的情绪核心，含一字板，仅比较方向。',early:'主板严格连板中，选最高可换手身位末封最早者。',repair:'在同一最高可换手身位，找开盘后下探至少 2% 再收回、低点至收盘反弹最强者。'};
 const sim=['watch','core'].includes(monthRole)?'': '<div class="mt-pairs"><b>只按价格条件模拟</b>'+
    note('触发 '+group.triggered+' 笔 · 盈利 '+w(group.sim)+' · 平均净收益 '+sign(group.sim.mean))+
    note('只测价格，未验证公告、同线、竞价和排队。'+(monthRole==='primary'?'本组有 '+items.filter(x=>x.buy&&x.veto==='peers').length+' 笔因同线走弱被原计划排除。':''))+'</div>';
 const ledger='<div class="tabs item mt-tabs">'+tabs+'</div>'+note(desc[monthRole])+
   '<div class="mt-results">'+box('次日收涨',w(group.d1))+box('收盘到收盘',sign(group.d1.mean))+box('次日开到收',sign(group.intraday.mean))+'</div>'+
   (chart?'<div class="mt-chart">'+chart+'</div>':'')+sim+
   '<h3 class="item">逐笔查看</h3>'+(rows||note('没有该类记录。'));
 const memo=note('已到次日的首选与备选合计 '+(p.d1.n+tot.backup.d1.n)+' 个股次。按第一项不合格原因计数，事后核对不证明当时成交。')+
   '<div class="mt-results">'+box('开盘越界',veto('open'))+box('09:40 价格',veto('price'))+box('同线走弱',veto('peers'))+'</div>'+
   note('入窗后仍缺证的记录不判通过。首选、备选、情绪核心与独立基准可能重叠，不相加。')+
   '<details class="mt-details"><summary>样本、费用与退出规则</summary>'+
   note('按信号日取最近一个自然月，排除未到期结果。涨跌取不复权收盘价，次日开到收剔除隔夜跳空。原始复盘、东财涨停池、腾讯与新浪历史行情。')+
   note('次日开幅 −1.5% 至 +5%，价格不得低于开盘，须高于均价、涨幅不超 7%、距涨停至少 2%，另遵守原价格窗。用 09:40 已结束的五分钟线检验，下一根开盘价模拟买入。')+
   note('再下一交易日，高开 3% 减半，破均价或回撤 3% 退出。低开 2% 且五分钟未收复开盘则退出。其他情况盈利达 3% 减半、5% 清仓，模拟统一在 10:00 退出剩余仓位，原策略另看均价。买卖各扣 0.10%，不计资金规模和整手限制。只算单笔，不代表账户收益。')+'</details>';
 return '<div id="month-review">'+relayAudit()+panel('短线回测',header,'<small>近一个月</small>')+panel('选股表现',ledger,btn('monthcsv','导出明细','','small'))+panel('次晨条件核对',memo)+'</div>';
}
document.addEventListener('click',e=>{
 const el=e.target.closest('[data-action]');if(!el)return;
 const a=el.dataset.action;
 if(a==='monthrole'&&Object.hasOwn(monthRoles,el.dataset.value)){monthRole=el.dataset.value;drawCloud()}
 if(a==='monthretry')monthLoad();
 if(a==='monthcsv'&&monthData){
  const cells=[['信号日','分类','名称','代码','收盘','次日开盘','次日收盘','次日涨跌%','原条件排除','价格模拟买入','价格模拟卖出','价格模拟净收益%']];
  for(const d of monthData.days)for(const x of d.items)cells.push([d.day,monthRoles[x.role],x.name,x.code,x.close,x.opening,x.d1close,x.d1,monthVeto[x.veto],x.buy,x.sell,x.net]);
  download('短线回测_'+monthData.end+'.csv','\ufeff'+cells.map(r=>r.map(x=>'"'+String(x??'').replaceAll('"','""').replace(/^[=+@]/,"'$&")+'"').join(',')).join('\r\n'));
 }
});
window.addEventListener('hashchange',monthLoad);

let cloudTab='sector',cloudData=null,liveBusy=false,cloudReceipt=null,quoteSeq=0;
let expanded=false,lastStamp='',lastPulseAt=0,feedFailed=false;
const boardNames={sector:'行业资金',inflow:'个股流入',hot:'成交热榜',ladder:'连板'};
const livePage=()=>!at&&['home','flow','tier','plan'].includes(route());
const stockLink=r=>/^\d{6}$/.test(r.code)?btn('stock',esc(r.name),r.code,'name'):esc(r.name);
const viewTime=t=>esc(t?.slice(0,19).replace('T',' ')||'待核');
const channel=(d,k)=>d.channels?.[k]==='browser'||d.origin==='browser'?'手机或浏览器直连':'公开行情';
function currentGroup(d,k){
 if(!Array.isArray(d?.[k]))return false;
 if(k==='ladder')return browserFeed.fresh(d.poolTime||d.received);
 return d[k].length>0&&d[k].every(x=>browserFeed.fresh(x.time));
}
function cloudState(){
 const d=cloudData;
 if(!d)return '核对中';
 const active=Object.keys(boardNames).filter(k=>currentGroup(d,k));
 if(feedFailed||!active.length)return '行情待核';
 if(currentGroup(d,'indexes')&&Object.keys(boardNames).every(k=>active.includes(k)||hasSinaRanks(k))&&active.length<4)return '资金有延迟';
 if(active.length<4||!currentGroup(d,'indexes'))return '部分待核';
 return ['收盘','午休','竞价结束'].includes(d.phase)?d.phase:'盘中行情';
}
function cloudStatus(){
 const label=at?'历史回放':livePage()?cloudState():route()==='close'?studyLabel():route()==='trend'?'趋势选股':'短线回测';
 $('#time').textContent=at?viewTime(Z?.at):livePage()?tm(cloudData?.received):Z?.date||'';
 $('#state').textContent=label;
 $('#state').className=/待核|延迟/.test(label)?'amber':'';
 $('#status').textContent='模型来源 · '+tm(Z?.at);
 const w=$('#warning');
 const problem=livePage()&&cloudData&&(feedFailed||label==='行情待核');
 w.hidden=!at&&!problem;
 if(at)w.innerHTML=viewTime(Z?.at)+' · 历史回放，行情刷新暂停。 '+btn('now','返回最新盘面','','link');
 else if(problem)w.textContent='最新行情未能核实。请核对各栏时间，历史快照仅供复盘。';
}
function marketSummary(d){
 if(!currentGroup(d,'indexes'))return '';
 const idx=d.indexes, times=idx.map(x=>x.time).sort(), b=d.breadth;
 const summary=idx.map(x=>'<div><small>'+esc(x.name)+'</small><b>'+fmt(x.price)+'</b> '+sign(x.pct)+'</div>').join('');
 const sample=d.sample?.breadth&&browserFeed.fresh(d.sample.time);
 const hint=sample?'腾讯沪深样本 '+esc(d.sample.count)+' / '+esc(d.sample.total)+' · 代码表 '+esc(d.sample.date):'东财沪深口径';
 const counts=b&&(!d.sample?.breadth||sample)?'<div class="breadth"><span class="up">'+esc(b.up)+' 涨</span><span class="down">'+esc(b.down)+' 跌</span><span>'+esc(b.flat)+' 平</span><b>'+money(b.amount)+'</b></div>'+hint+' · ':'';
 return '<div class="index-grid">'+summary+'</div><div class="small">'+counts+channel(d,'indexes')+' · 指数源 '+esc(idx[0].source==='qt.gtimg.cn'?'腾讯':'东财')+' '+tm(times[0])+' 至 '+tm(times.at(-1))+'</div>';
}
function boardView(d,k){
 const ladder=k==='ladder',group=k==='sector',direct=currentGroup(d,k);
 const rows=direct?d[k]:mirrorRows(k);
 if(!direct&&hasSinaRanks(k)){
  const sample=Z.flow_alt, lines=rows.slice(0,expanded?rows.length:8);
  const stale=['更新待核','历史快照','收盘待核'].includes(studyLabel());
  const label=(stale?'旧快照 · ':'公开行情 · ')+'新浪财经 · 批次更新 '+viewTime(sample.at)+
   '<br>'+(group?'新浪行业 '+esc(sample.sectorCount)+' 个，净额含各档订单':
   '沪深非 ST 样本 '+esc(sample.eligibleCount)+' 只，报价批次 '+tm(Z.at))+'。资金数据可能延迟 5–10 分钟。';
  const body=group?table(['行业','均幅','全单净流入','领涨股'],lines.map(r=>row([
   esc(r.name),sign(r.pct),sign(r.flow,money(r.flow)),stockLink({name:r.head,code:r.headCode})]))):
   table(['股票','涨幅','主力净额','现价','成交额','行业'],lines.map(r=>row([
   stockLink(r),sign(r.pct),sign(r.flow,money(r.flow)),fmt(r.price),money(r.amount),esc(r.industry||'—')])));
  return '<div class="small item">'+label+'</div>'+body+(rows.length>8?btn('moreboard',expanded?'收起':'展开 '+rows.length+' 条','','small'):'')+
   note(group?'按新浪行业独立排序，勿与东财行业或个股主力净额相加。':'按新浪主力净额排序，按实际匹配样本展示前 25 只，仅供观察。');
 }
 const dates=rows?.map(x=>x.time).filter(Boolean).sort()||[];
 const name=rows?.[0]?.source==='qt.gtimg.cn'?'腾讯':'东财';
 const sampled=d.sample?.hot&&k==='hot';
 let label=direct?channel(d,k)+' · '+name+' · ':'行情待核 · 以下为模型计算 · ';
 if(ladder)label+=direct?'沪深涨停 '+d.limitCount+' 家 · 连板 '+rows.length+' 家<br>交易日 '+esc(d.day)+' · 抓取 '+tm(d.poolTime||d.received)+'，源未提供快照秒数':viewTime(Z?.at);
 else label+='源时间 '+viewTime(dates[0])+(dates.length>1&&dates.at(-1)!==dates[0]?' 至 '+tm(dates.at(-1)):'');
 if(direct&&sampled)label+='<br>沪深样本 '+esc(d.sample.count)+' / '+esc(d.sample.total)+' · 代码表 '+esc(d.sample.date);
 if(!direct && ['sector','inflow'].includes(k)){
  const sample=Z?.flow_sample?.[group?'sectors':'stocks'];
  if(sample?.length)label='东财已完成分钟净额样本 · '+sample.length+' 项，非全市场排行 · '+viewTime(sample[0].at);
 }
 if(!direct&&d.quality?.[k])label+='<br>'+esc(d.quality[k]);
 const header='<div class="small item">'+label+'</div>';
 if(!rows?.length&&group&&Z?.cloud&&Z.concentration?.length&&['盘中研究','午间研究','收盘研究'].includes(studyLabel())){
  const m=Z.concentration.slice(0,6);
  return note('行业主力净额暂缺。下表只看沪深成交前百的行业分布，无法判断净流入方向。')+
   '<div class="small">市场研究 · '+viewTime(Z.at)+'</div>'+
   table(['行业','累计成交','守均价 / 入围','成交居首'],m.map(x=>row([esc(x.name),money(x.amount),esc(x.above)+' / '+esc(x.count),stock(x.codes[0])])));
 }
 if(!rows?.length)return header+note(direct&&ladder?'暂无严格连板。':'没有可核记录。');
 if(ladder)return header+table(['股票','高度','末封','开板','换手','封单金额','行业'],rows.map(r=>row([stockLink(r),esc(r.boards)+' 板',esc(seal(r.seal)),esc(r.opens),pct(r.hs,2,false),money(r.order),esc(r.industry)])))+note('末封时间来自涨停池，封单金额不代表能成交。');
 const lines=rows.slice(0,expanded?rows.length:8);
 const data=table(group?['行业','涨幅','主力净额','涨 / 跌','领涨股']:['股票','涨幅','现价','主力净额','成交额','换手','行业'],lines.map(r=>row([group?esc(r.name):stockLink(r),sign(r.pct),
  ...(group?[sign(r.flow,money(r.flow)),esc(r.up??'—')+' / '+esc(r.down??'—'),stockLink({name:r.head,code:r.headCode})]:
   [fmt(r.price),sign(r.flow,money(r.flow)),money(r.amount),pct(r.hs,2,false),esc(r.industry||'—')])])));
 const sourceNote=lines.some(x=>x.flow_source==='新浪主力净额')?'主力净额来自新浪，批次更新 '+tm(Z.flow_alt?.at)+'，可能延迟 5–10 分钟。':'主力净额为东财估算，缺失项显示为横线。';
 return header+data+(rows.length>8?btn('moreboard',expanded?'收起':'展开 '+rows.length+' 条','','small'):'')+note(sourceNote);
}
function drawCloud(){
 paintOffice();
 const root=$('#pulse'),d=cloudData;if(root&&route()!=='audit')root._audit=null;
 if(!root)return;
 cloudStatus();
 root.hidden=!livePage()&&!['close','audit'].includes(route());
 if(route()==='audit'){const expanded=[...root.querySelectorAll('details')].map(el=>el.open);
  const next=monthAudit()+studyAudit();
  if(root._audit!==next){root._audit=next;root.innerHTML=next;
    root.querySelectorAll('details').forEach((el,i)=>{if(expanded[i]!==undefined)el.open=expanded[i]})}
  return}
 if(root.hidden)return;
 if(route()==='close'){
  if(at){root.innerHTML=panel('收盘复盘',note('回放期间隐藏当时尚未发布的内容。')+btn('now','返回最新盘面','','cta'));return}
  root.innerHTML=showStudyCard();
  return;
 }
 const nav=Object.entries(boardNames).map(([k,v])=>btn('cloud',v,k,cloudTab===k?'on':'')).join('');
 const bar=d?'<div class="small">北京时间 '+viewTime(d.received)+' 核对 · '+esc(cloudState())+'</div>':'';
 const content=d?boardView(d,cloudTab):note('正在直连公开行情…');
 const wrap=panel('行情速览',bar+(d&&route()==='home'?marketSummary(d):'')+'<div class="tabs item">'+nav+'</div>'+content,btn('cloudrefresh','刷新'));
 const scroll=root.querySelector('.scroll')?.scrollLeft||0;
 const opened=['#study-paths','#study-pools'].filter(id=>$(id)?.open);
 root.innerHTML=studySummary()+wrap+(Z?.cloud?'<div class="cloud-label"><b>模型明细</b><span>'+viewTime(Z.at)+' · '+esc(studyLabel())+'</span></div>':'');
 for(const id of opened)if($(id))$(id).open=true;
 if(root.querySelector('.scroll'))root.querySelector('.scroll').scrollLeft=scroll;
}
function fixChannels(d,b){
 for(const k of [...Object.keys(boardNames),'indexes']){
  if(!currentGroup(d,k)&&currentGroup(b,k)){
   d[k]=b[k];d.channels[k]='browser';delete d.quality[k];
   if(d.sample&&k==='hot')d.sample.hot=false;
   if(d.sample&&k==='indexes')d.sample.breadth=false;
   if(k==='ladder'){d.limitCount=b.limitCount;d.poolTime=b.poolTime||b.received}
   if(k==='indexes')d.breadth=b.breadth;
  }
 }
 return d;
}
async function getPulse(){
 if(liveBusy||at||document.hidden||!livePage())return;
 liveBusy=true;
 try{

  const d=await browserFeed.pulse();
  if(!at){cloudData=d;feedFailed=false}
 
 }catch{feedFailed=true}
 finally{lastPulseAt=Date.now();liveBusy=false;drawCloud()}
}
function quoteHTML(x,where){
 return '<div class="small">'+where+' · '+(x.source==='qt.gtimg.cn'?'腾讯':'东财')+' · '+viewTime(x.time)+'</div>'+
  '<div class="top"><h1>'+esc(x.name)+'　'+fmt(x.price)+'　'+sign(x.pct)+'</h1></div>'+
  '<div class="metrics item">'+box('开盘 / 昨收',fmt(x.open)+' / '+fmt(x.prev))+box('最高 / 最低',fmt(x.high)+' / '+fmt(x.low))+
  box('成交额',money(x.amount))+box('换手率',pct(x.hs,2,false))+box('买一',fmt(x.bid),esc(x.bidSize??'—')+' 股')+
  box('卖一',fmt(x.ask),esc(x.askSize??'—')+' 股')+box('均价',fmt(x.vwap))+box('涨停价',fmt(x.limit))+'</div>';
}
async function refreshQuote(){
 const code=selected;
 if(!dialog.open||modal!=='stock'||at||!/^\d{6}$/.test(code)||document.hidden)return;
 const seq=++quoteSeq;
 const result=await request('quote?code='+code).catch(()=>null);
 let x=result?.quote,where='浏览器直连';
 if(!x||!browserFeed.fresh(x.time)){
  x=(await browserFeed.quote(code).catch(()=>[]))[0];where='浏览器直连';
 }
 const root=$('#quote-now');
 if(!root||at||modal!=='stock'||selected!==code||seq!==quoteSeq)return;
 const good=x&&x.code===code&&browserFeed.fresh(x.time);
 root.dataset.sourceTime=good?x.time:'';
 const f=result?.flowMinute;
 const minute=f?.source==='腾讯财经'&&f.code===code&&Number.isFinite(f.flow)&&f.at?.slice(0,10)===x?.time?.slice(0,10)
   &&x===result.quote ? note('腾讯主力净额　'+sign(f.flow,money(f.flow))+'　来源分钟 '+esc(f.at.slice(11,16))+'，仅作同源观察。'):'';
 root.innerHTML=good?quoteHTML(x,where)+minute:note('未获得当前时段有效报价，下方为历史快照。');
}
function getCard(){if(Z?.review&&!at)cloudReceipt=Z.review;drawCloud()}
let checking=false;
async function connect(){
 if(checking||document.hidden||at||(!navigator.onLine&&Z))return;
 checking=true;
 try{
  await load();
  ok=!!Z&&!studyIssue;lastPing=Date.now();

 }finally{checking=false;status()}
}
function defaultTab(){
 cloudTab=({tier:'ladder',flow:'sector',plan:'hot'})[route()]||'sector';expanded=false;
}
function resumeFeed(){
 if(!document.hidden&&!at){getPulse();refreshQuote()}
}
window.addEventListener('hashchange',()=>{defaultTab();drawCloud();if(Date.now()-lastPulseAt>10000)getPulse();if(route()==='close')getCard()});
window.addEventListener('online',resumeFeed);
document.addEventListener('visibilitychange',()=>{if(!document.hidden){connect();resumeFeed()}});
document.addEventListener('click',e=>{
 const t=e.target.closest('[data-action]');if(!t)return;
 const a=t.dataset.action;
 if(a==='cloud'){cloudTab=t.dataset.value;expanded=false;drawCloud()}
 if(a==='moreboard'){expanded=!expanded;drawCloud()}
 if(a==='cloudrefresh'){getPulse();toast('正在复核源时间')}
});
setInterval(()=>{
 const hm=new Date(Date.now()+serverOffset+8*36e5).toISOString().slice(11,16);
 if((hm>='09:25'&&hm<'11:32')||(hm>='12:59'&&hm<'15:05')||Date.now()-lastPing>160000)connect();
},20000);
setInterval(()=>{
 if(document.hidden||at)return;
 const t=new Date(Date.now()+serverOffset+8*36e5),hm=t.toISOString().slice(11,16);
 const active=t.getUTCDay()>=1&&t.getUTCDay()<=5&&((hm>='09:25'&&hm<='11:32')||(hm>='12:59'&&hm<='15:03'));
 if(active||Date.now()-lastPulseAt>=280000)resumeFeed();
},20000);
setInterval(()=>{
 if(document.hidden||at)return;
 const t=[cloudState(),...[...Object.keys(boardNames),'indexes'].map(k=>currentGroup(cloudData,k)),browserFeed.fresh(cloudData?.sample?.time)].join('|');
 if(t!==lastStamp){lastStamp=t;drawCloud()}
 const el=$('#quote-now');
 if(el?.dataset.sourceTime&&!browserFeed.fresh(el.dataset.sourceTime)){
  el.dataset.sourceTime='';el.innerHTML=note('上一笔报价已过期，等待本时段报价。');
 }
},2000);

defaultTab();drawCloud();getPulse();getCard();refreshOffice();
async function assess(){drawCloud()}
function download(filename,text){
 const a=document.createElement('a');
 a.href=URL.createObjectURL(new Blob([text],{type:'text/plain;charset=utf-8'}));a.download=filename;a.click();setTimeout(()=>URL.revokeObjectURL(a.href),3000);
}
function report(){
 const names=l=>l.filter(Boolean).map(c=>q(c).name||c).join('、')||'待核';
 const line=s=>`${s.name}　${pct(s.pct)}　龙头 ${names([s.leader])||'待核'}　中军 ${names([s.anchor])||'待核'}　低位 ${names(s.low)}。${s.next_check}`;
 const txt=[Z.date+' '+tm(Z.at)+'  盘面观察摘要 · '+(past()?'历史回放':'个人研究'),P.label+'　'+P.reason,...P.items.map(i=>`${i.name} ${i.label}　${i.reason}。${i.conditions.join(' ')}`),
 '市场温度',R.stage+'　'+R.reason,R.counterevidence,'连板梯队',...A.tiers.concat(A.other_tiers).map(t=>`${t.board} ${t.height} 板 ${t.promoted}/${t.total}　强度 ${names(t.strength)}　承接 ${names(t.support)}　待核 ${names(t.missing)}`),
 '当日主线',...A.industries.slice(0,4).map(line),'行业与支线',...A.themes.slice(0,6).map(line),'次日预期差',...A.industries.filter(x=>x.low?.length).slice(0,4).map(line),'正式执行仍须独立核对次日计划。此文件仅为观察快照。','数据来源',...Object.values(Z.health).map(s=>`${s.note}　${tm(s.at)}`)];
 download(`盘面摘要_${Z.date}_${tm(Z.at).replaceAll(':','')}.txt`,txt.join('\n'));
}
document.addEventListener('click',async e=>{
 const button=e.target.closest('[data-action]');if(!button)return;
 const a=button.dataset.action,v=button.dataset.value||'';
 try{
  if(a==='close'){dialog.close();return}
  if(a==='refresh'){
   if(!at){resumeFeed();getCard();ppNext=0;refreshOffice();toast('正在核对最新行情')} await load();return;
  }
  if(a==='timeline'){
   timeline=null;popup(a);
   timeline=await request('timeline'+(at?'?day='+at.slice(0,10):''));if(dialog.open&&modal===a)popup(a);return;
  }
  if(['play','precise','now'].includes(a)){
   at=a==='now'?'':a==='precise'?$('#exact').value:v;
   dialog.close();location.hash='home';version=-1;drawCloud();if(!at)getPulse();opt.page=0;
   if(at&&P?.executable?.length)status();
   await load();window.scrollTo(0,0);return;
  }
  if(!Z&&a!=='stock'){if(a==='search')toast('暂无代码表，请从榜单点选个股');return}
  if(a==='stock'){
   popup(a,v);return;
  }
  if(a==='sector'){popup(a,A[opt.direction][+v].name);return}
  if(a==='concentration'){popup(a,Z.concentration[+v].name);return}
  if(a==='tab'){
   const [key,value]=v.split('/');opt[key]=value;opt.page=0;
   if(key==='direction')opt.query='';
   if(key==='acct')main.innerHTML='';
   render();return;
  }
  if(a==='page'){opt.page=Math.max(0,+v);$('#sectors').innerHTML=flowTable();return}
  if(['flow','plan','tier'].includes(a)){location.hash=a;return}
  if(a==='download'){report();return}
  
if(a==='reaudit'){await assess();return}
  popup(a,v);
 }catch(err){toast(err.message)}
});
document.addEventListener('change',async e=>{
 try{
  if(e.target.id==='day'){timeline=await request('timeline?day='+e.target.value);popup('timeline')}
  }catch(err){toast(err.message)}
});
document.addEventListener('input',e=>{
 if(e.target.id==='filter'){opt.page=0;opt.query=e.target.value.trim();$('#sectors').innerHTML=flowTable()}
 if(e.target.id==='search')$('#found').innerHTML=searchRows(e.target.value.trim());
});

dialog.addEventListener('click',e=>{if(e.target===dialog&&e.target.getBoundingClientRect().top>e.clientY)dialog.close()});
dialog.addEventListener('close',()=>{modal='';selected=''});
window.addEventListener('hashchange',()=>{if(dialog.open)dialog.close();window.scrollTo(0,0);main.innerHTML='';if(Z)render();if(route()==='audit')assess()});
window.addEventListener('online',()=>{connect()});
window.addEventListener('offline',()=>{ok=false;lastPing=0;lastSeen=0;status()});
document.addEventListener('visibilitychange',()=>{if(!document.hidden)status()});
setInterval(status,500);
connect();if(route()==='audit')assess();


