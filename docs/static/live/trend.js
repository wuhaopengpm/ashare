function deskCalendarKnown(ref,day){
 return !!day&&!!ref.holidays[day.slice(0,4)]&&(!ref.remoteYears?.includes(day.slice(0,4))||ref.exchangeMonths[day.slice(0,7)]?.verified);
}

const calendarShift=(day,delta)=>new Date(Date.parse(day+'T00:00:00Z')+delta*86400000).toISOString().slice(0,10);
function marketDay(day,ref){
 if(typeof deskCalendarKnown==='function'&&!deskCalendarKnown(ref,day))return false;
 const w=new Date(day+'T00:00:00Z').getUTCDay();
 return w!==6&&w!==0&&!ref.holidays?.[day.slice(0,4)]?.includes(day.slice(5));
}
function sessionShift(day,delta,ref){
 for(let i=1;i<26;i++){
  const d=calendarShift(day,i*delta);
  if(typeof deskCalendarKnown==='function'&&!deskCalendarKnown(ref,d))return null;
  if(marketDay(d,ref))return d;
 }
 return null;
}

// The caller supplies a contiguous calendar ending immediately before the snapshot.
const TrendModel = (() => {
  const boards = [['主板', /^(00[0-3]|60[0135])\d{3}$/, 10], ['创业板', /^30[0-2]\d{3}$/, 20],
    ['科创板', /^68[89]\d{3}$/, 20], ['北交所', /^92\d{4}$/, 30]];
  const positive = n => Number.isFinite(n) && n > 0;
  const valid = (p, r, a, cap) => positive(p) && positive(a) && Number.isFinite(r) &&
    Math.abs(r) <= cap + 0.01 + Math.min(1, 0.56 / p); // tick rounding
  function clock(at, date) {
    if (typeof at !== 'string' || !at.startsWith(date + 'T')) return NaN;
    return Date.parse(at.slice(0, 19) + '+08:00') / 1000;
  }
  function inFrame(q, frame) {
    const age = clock(frame.at, frame.date) - clock(q.at, frame.date);
    if (!(age >= -5)) return false;
    const phase = at => ['09:25','09:30','11:30','13:00','14:57','15:00']
      .filter(t => at.slice(11,16) >= t).length;
    const session = phase(frame.at);
    return session > 0 && phase(q.at) === session && ([1,3,6].includes(session) || age <= 90);
  }
  function build(frame, days, period) {
    const byCode = new Map(), excluded = new Map(), anchors = [];
    const closed = frame.closedVerified === true && frame.phase === 'closed';
    const index = {byCode, excluded, anchors, closed, dates: [], poolSize: 0};
    if (![5,10].includes(period) || days.length < period - 1) return index;
    const past = days.slice(1 - period), dates = [...past.map(d => d.date), frame.date];
    const known = frame.cloud?.days?.slice(1 - period);
    if (past.some((d,i) => !d.market_closed || !d.ticks || !(d.date < dates[i+1]) ||
        (d.at && !(clock(d.at,d.date) && d.at.slice(11,16) >= '15:00')) ||
        (known?.length && d.date !== known[i])) ||
        (frame.previous && frame.previous !== past.at(-1).date)) return index;
    index.dates = dates;
    const analysis = frame.analysis || {};
    for (const [code,q] of Object.entries(frame.quotes)) {
      const board = boards.find(b => b[1].test(code));
      if (!board || !q?.name || /^(?:S?\*?ST|退市)|退$/i.test(q.name.trim())) {
        excluded.set(code,'非普通交易样本'); continue;
      }
      if (!inFrame(q,frame)) { excluded.set(code,'报价时间与快照不符'); continue; }
      const {name,price,pct,amount} = q;
      if (q.conflict || q.suspended || q.volume === 0 || !valid(price,pct,amount,board[2]) ||
          (q.preclose != null && (!positive(q.preclose) || Math.abs((price/q.preclose-1)*100-pct) > .03))) {
        excluded.set(code,'停牌、报价冲突或量价异常'); continue;
      }
      const ticks = past.map(d => d.ticks[code]);
      if (ticks.some(t => !Array.isArray(t) || !valid(t[0],t[1],t[2],board[2]))) {
        excluded.set(code,'历史量价缺失或异常'); continue;
      }
      const returns = [...ticks.map(t => t[1]), pct], amounts = [...ticks.map(t => t[2]), amount];
      let value = 1;
      const series = returns.map(r => ((value *= 1+r/100)-1)*100);
      const gain = series.at(-1);
      const sealed = q.pool === 'zt' || (positive(q.limit) && price >= q.limit);
      const blocked = !!analysis.details?.[code]?.blocked || (sealed && !(q.ask_size > 0)) ||
        (frame.phase !== 'closed' && q.ask_size === 0);
      const core = ['emotion','space','trend'].map((key,i) =>
        analysis.cores?.[key] === code ? ['情绪核心','空间核心','趋势核心'][i] : '').filter(Boolean).join(' · ');
      const role = analysis.roles?.[code] || core || (sealed ? (q.lbc > 1 ? q.lbc+'连板' : '涨停') :
        analysis.focus?.[code]?.label || (gain >= 10 ? period+'日强势' : '自选对照'));
      byCode.set(code,{code,name,industry:q.industry || '',role,board:board[0],price,pct,gain,amount,
        series,amounts,returns,blocked});
    }
    index.poolSize = byCode.size;
    function add(stock) {
      if (stock && stock.gain >= 5 && stock.pct > 0 && !anchors.includes(stock)) anchors.push(stock);
    }
    for (const key of ['emotion','space','trend']) add(byCode.get(analysis.cores?.[key]));
    const strong = [...byCode.values()].filter(s => s.gain >= 10 && s.pct >= 3 && s.amount >= 1e8)
      .sort((a,b) => b.gain-a.gain || b.amount-a.amount);
    for (const s of strong) {
      if (anchors.length >= 4) break;
      add(s);
    }
    return index;
  }

  // Absolute path errors retain both direction and amplitude, unlike correlation.
  function similarity(a,b) {
    let diff = 0, sizeA = 0, sizeB = 0;
    for (let i=0;i<a.length;i++) {
      diff += Math.abs(a[i]-b[i]);
      sizeA += Math.abs(a[i]);
      sizeB += Math.abs(b[i]);
    }
    return 100 * Math.max(0,1-diff/Math.max(sizeA+sizeB,1));
  }
  function match(index,code,opts={}) {
    const a = opts.template || index.byCode.get(code), rows = [];
    if (!a) return rows;
    for (const b of index.byCode.values()) {
      if (a.code === b.code || (opts.early && (!quiet(b) || b.pct >= 5 ||
          b.amounts.reduce((x,y)=>x+y,0) < b.returns.length*1e8 || b.blocked)) ||
          (opts.sameBoard && a.board !== b.board) ||
          (opts.sameIndustry && (!a.industry || a.industry !== b.industry))) continue;
      if (a.gain*b.gain < 0 || Math.min(Math.abs(a.gain),Math.abs(b.gain)) <
          .5*Math.max(Math.abs(a.gain),Math.abs(b.gain)) || (a.pct*b.pct < 0 && Math.abs(a.pct-b.pct) >= 4)) continue;
      const shape = similarity(a.series,b.series), rhythm = similarity(a.returns,b.returns);
      if (shape < 60 || rhythm < 60) continue;
      // A twofold mismatch in adjacent turnover ratios costs that day's activity credit.
      let activity = 0;
      const n = a.amounts.length - (index.closed ? 1 : 2);
      for (let i=1;i<=n;i++) {
        const ratio = (a.amounts[i]/a.amounts[i-1]) / (b.amounts[i]/b.amounts[i-1]);
        activity += Math.max(0,1-Math.abs(Math.log2(ratio)));
      }
      activity = 100 * activity/n;
      const score = shape*.50 + rhythm*.35 + activity*.15;
      if (score >= 70) rows.push({stock:b,score,shape,rhythm,activity});
    }
    return rows.sort((x,y) => y.score-x.score || y.stock.amount-x.stock.amount || x.stock.code.localeCompare(y.stock.code))
      .slice(0,Math.max(0,opts.limit ?? 20));
  }
  const compound = rs => 100*(rs.reduce((x,y)=>x*(1+y/100),1)-1);
  const quiet = s => s.returns.every(r=>r<7) && Math.abs(s.gain)<=(s.returns.length===5?8:12)+1e-8
    && Math.abs(compound(s.returns.slice(-5)))<=8+1e-8;
  function before(index, days, code, filters={}, limit=10) {
    const n=index.dates.length;
    if (![5,10].includes(n) || days.length<n+4) return {error:'启动前连续历史不足'};
    const prior=days.slice(-n-4);
    if (prior.some((d,i)=>!d.market_closed || !d.ticks ||
        !(d.date < (prior[i+1]?.date||index.dates.at(-1))) ||
        (d.at && (!Number.isFinite(clock(d.at,d.date)) || d.at.slice(11,16)<'15:00')) ||
        (i>=5 && d.date!==index.dates[i-5]))) return {error:'启动前历史与行情未对齐'};
    const leaders=[];
    let unavailable=index.excluded.get(code)||'当前参照缺少有效报价。';
    for (const s of (code ? [index.byCode.get(code)].filter(Boolean) : index.byCode.values())) {
      if (!code && (s.board!=='主板'||s.pct<=0)) continue;
      const r=s.returns.slice(-5), pos=r.findIndex(x=>x>=7);
      if (pos<0) {unavailable='最近 5 日没有单日上涨至少 7% 的启动点。';continue}
      const gain=compound(r.slice(pos));
      if (!code && gain<18) continue;
      // No price, amount, or return on/after the breakout is part of the template.
      const sample=prior.slice(pos,pos+n), ticks=sample.map(d=>d.ticks[s.code]);
      const cap=boards.find(b=>b[0]===s.board)[2];
      if (ticks.some(t=>!t||!valid(t[0],t[1],t[2],cap))) {
        unavailable='启动前缺少完整连续的量价记录。';continue;
      }
      const returns=ticks.map(t=>t[1]), amounts=ticks.map(t=>t[2]);
      const template={...s,price:ticks.at(-1)[0],pct:returns.at(-1),amount:amounts.at(-1),
        blocked:false,returns,amounts,series:returns.map((_,i)=>compound(returns.slice(0,i+1))),
        gain:compound(returns),role:code?'自选参照':'涨幅领涨',
        boot:{date:index.dates.at(pos-5),gain,dates:sample.map(d=>d.date),todayPrice:s.price}};
      if (!quiet(template)) {unavailable='启动前已有明显波动，不符合蓄势范围。';continue}
      leaders.push(template);
    }
    leaders.sort((a,b)=>b.boot.gain-a.boot.gain ||
      index.byCode.get(b.code).amount-index.byCode.get(a.code).amount || a.code.localeCompare(b.code));
    const groups=leaders.slice(0,4).map(stock=>({stock,rows:match(index,stock.code,{
      ...filters,limit,template:stock,early:true,sameBoard:!code||filters.sameBoard})}));
    return {groups:code?[]:groups,manual:code?groups[0]||null:null,unavailable:code&&!groups.length?unavailable:''};
  }
  return {build,match,before};
})();

// Dedicated, offline comparison worker. Never changes the view's quote or decision objects.
let historyRef, snapshot, index, lengthKey, historyWindow;
function trendRun({history, frame, period, code, filters, mode='same'}) {
  if (history) historyRef = history;
  if (frame) snapshot = frame;
  const z = snapshot;
  if (!z?.quotes || !historyRef?.days || ![5,10].includes(period)) throw Error('快照不完整');
  const key=mode+'-'+period, pre=mode==='pre';
  if (frame || history || key !== lengthKey || !index) {
    index = null;
    const records = new Map(historyRef.days.filter(d=>d.market_closed && d.ticks && d.date < z.date)
      .map(d=>[d.date,d]));
    let cursor = z.date;
    const days = [];
    for (let i=1; i<period+(pre?5:0); i++) {
      cursor = sessionShift(cursor,-1,historyRef);
      if (!cursor || !records.has(cursor)) return {error:'缺少相邻交易日的收盘数据，未跨日拼接。'};
      days.unshift(records.get(cursor));
    }
    index = TrendModel.build(z,days,period);
    historyWindow=days;
    lengthKey = key;
  }
  const {anchors,dates,poolSize,closed} = index;
  if (!poolSize) return {error:'本批报价与连续历史未能对齐，暂不展示匹配。'};
  if (pre) {
    const data=TrendModel.before(index,historyWindow,code,filters);
    const count=[...index.byCode.values()].filter(s=>code||s.board==='主板').length;
    return {dates,poolSize:count,closed,stamp:z.at,...data};
  }
  const query = c=>TrendModel.match(index,c,{...filters,limit:10});
  const groups = anchors.map(stock=>({stock,rows:query(stock.code)}));
  const manual = code && index.byCode.get(code);
  return {
    dates,poolSize,closed,groups, stamp:z.at,
    manual:manual?{stock:manual,rows:query(code)}:null,
    unavailable:code && !manual ? index.excluded.get(code)||'本批没有有效报价' : ''
  };
}
self.onmessage = ({data})=>{
  try { self.postMessage({id:data.id,result:trendRun(data)}); }
  catch { self.postMessage({id:data.id,result:{error:'本批行情暂时无法计算，请刷新后重试。'}}); }
};
