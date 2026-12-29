// Bundled as plain JS in the Worker. Values use yuan, shares and percentage points.
// Source timestamps are Beijing local time. Compare the date / freshness before use.
function parseTencentQuote(symbol, raw, now) {
  const f = raw.split('~');
  if (f.length < 39 || f[2] !== symbol.slice(2) || !f[1].trim() || f[1].includes('\uFFFD')) return null;
  if (!/^\d{14}$/.test(f[30])) return null;
  const s = f[30];
  const time = s.slice(0,4)+'-'+s.slice(4,6)+'-'+s.slice(6,8)+'T'+s.slice(8,10)+':'+s.slice(10,12)+':'+s.slice(12);
  const stamp = Date.parse(time+'+08:00');
  // Never substitute request time, or present pre-match auction fields as trades.
  if (!Number.isFinite(stamp) || stamp > now + 15000 || s.slice(8,12) < '0925' ||
      new Date(stamp + 28800000).toISOString().slice(0,19) !== time) return null;

  const numeric = value => value && /^[+-]?\d+(?:\.\d+)?$/.test(value) && Number.isFinite(+value) ? +value : null;
  const unsigned = value => {
    const n = numeric(value);
    return n !== null && n >= 0 ? n : null;
  };
  const positive = i => unsigned(f[i]) || null;
  const price = positive(3), prev = positive(4), pct = numeric(f[32]);
  if (!price || !prev || pct === null || Math.abs((price / prev - 1) * 100 - pct) > 0.02) return null;
  const detail = f[35].split('/');
  let amount = detail.length === 3 ? unsigned(detail[2]) : null;
  if (amount === null) {
    const wan = unsigned(f[57]) ?? unsigned(f[37]);
    if (wan !== null) amount = Math.round(wan * 10000);
  }
  const index = f[61] === 'ZS' || /^(sh000|sz399)/.test(symbol);
  const shares = (i, scale = 100) => {
    const count = unsigned(f[i]);
    return count !== null && count < 1e13 ? Math.round(count * scale) : null;
  };
  // STAR cumulative volume is in shares. Level-one sizes are lots on all boards.
  const volume = shares(6, symbol.startsWith('sh68') ? 1 : 100);
  return {
    symbol, code: f[2], name: f[1].trim(), price, prev, open: positive(5),
    high: positive(33), low: positive(34), amount, pct, hs: unsigned(f[38]),
    ask: index ? null : unsigned(f[19]), askSize: index ? null : shares(20),
    bid: index ? null : unsigned(f[9]), bidSize: index ? null : shares(10),
    limit: positive(47), lower: positive(48), volume,
    vwap: !index && amount && volume ? Math.round(amount / volume * 10000) / 10000 : null,
    time, source: 'qt.gtimg.cn',
  };
}

async function tencentQuotes(symbols) {
  const keys = [...new Set(symbols)];
  if (keys.length > 7200 || keys.some(k => typeof k !== 'string' || !/^(sh|sz|bj)\d{6}$/.test(k))) {
    throw new RangeError('腾讯行情代码或数量不符合要求');
  }
  if (!keys.length) return [];
  const rows = new Map(), deadline = Date.now() + 9000;
  let offset = 0;
  async function run() {
    while (offset < keys.length && Date.now() < deadline) {
      const batch = new Set(keys.slice(offset, offset + 300));
      offset += 300;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), Math.min(4000, deadline - Date.now()));
      try {
        const res = await fetch('https://qt.gtimg.cn/q=' + [...batch].join(','), {
          redirect: 'manual',
          signal: controller.signal,
        });
        if (!res.ok) {
          await res.body?.cancel();
          continue;
        }
        const text = new TextDecoder('gbk').decode(await res.arrayBuffer());
        const now = Date.now();
        for (const [, symbol, raw] of text.matchAll(/v_((?:sh|sz|bj)\d{6})="([^"\r\n]*)"/g)) {
          if (!batch.has(symbol)) continue;
          const row = parseTencentQuote(symbol, raw, now);
          if (row && (!rows.has(symbol) || rows.get(symbol).time < row.time)) rows.set(symbol, row);
        }
      } catch {
        // A failed batch remains absent. The caller compares coverage against its own universe.
      } finally {
        clearTimeout(timer);
      }
    }
  }
  await Promise.all(Array.from({length: Math.min(4, Math.ceil(keys.length / 300))}, run));
  if (!rows.size) throw new Error('腾讯行情无有效报价');
  return keys.map(key => rows.get(key)).filter(Boolean);
}

// Both paths use identical source timestamps. A fetch time is never a quotation.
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

// Sina publishes one update clock for its MoneyFlow tables. It is not a trade
// time. Stock r0_net is a main-order metric. Industry netamount is an all-order
// metric from a DIFFERENT classification; never join it into Eastmoney sectors.
const flowStamp = ms => new Date(ms + 28800000).toISOString().slice(0,19) + '+08:00';
const flowValue = v => (typeof v==='number'||typeof v==='string') &&
  /^[-+]?\d+(?:\.\d+)?$/.test(v) && Number.isFinite(+v) ? +v : null;
const flowSymbol = code => (/^6/.test(code) ? 'sh' : /^92/.test(code) ? 'bj' : 'sz') + code;
function checkedNet(net, buy, sell) {
  const [f,b,s] = [net,buy,sell].map(flowValue);
  return f !== null && b !== null && s !== null && b >= 0 && s >= 0 && Math.abs(b-s-f) <= 1 ? f : null;
}
async function publicFlowJson(url, timeout) {
  const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), timeout);
  try {
    const r = await fetch(url, {redirect:'manual',headers:{Accept:'application/json'},signal:ctl.signal});
    if (!r.ok) { await r.body?.cancel(); throw Error('HTTP '+r.status); }
    return await r.json();
  } catch(e) {
    if (ctl.signal.aborted) throw Error('源超时');
    throw e;
  } finally { clearTimeout(timer); }
}
function flowError(e) {
  return /^(?:HTTP \d{3}|源超时|代码不符|时间异常|时段过期|净额不符)$/.test(e?.message) ? e.message :
    e?.name==='SyntaxError'?'非 JSON':'网络失败';
}
function validSinaBatch(t, clock) {
  if (!Number.isFinite(clock) || !Number.isFinite(t) || t > clock) return false;
  const cur = flowStamp(clock), stamp = flowStamp(t);
  if (cur.slice(0,10) !== stamp.slice(0,10)) return false;
  const h = cur.slice(11,16), x = stamp.slice(11,16);
  if (h >= '15:00') return x >= '15:00';
  if (h >= '11:30' && h < '13:00') return x >= '11:30';
  return x >= (h >= '13:00' ? '13:00' : '09:30') && clock-t <= 600000;
}
async function sinaFlowRanks(z, cap, stocks, sectors) {
  // A small top-inflow page and the broader book are independent, parallel
  // requests. Never require a multi-MB response for the phone leaderboard.
  const cutoff = Date.parse(z.at);
  const base = 'https://money.finance.sina.com.cn/quotes_service/api/json_v2.php/MoneyFlow.';
  let spent=0;
  const diag={};
  const read = async (name, path, timeout=3400) => {
    if (spent >= cap) { diag[name]='预算不足'; return null; }
    spent++;
    try {
      const body=await publicFlowJson(base+path+'&_='+Date.now(),timeout);
      if (name==='批次') diag[name]=/^\d{10}$/.test(String(body))?flowStamp(Number(body)*1000).slice(0,19):'无效';
      else diag[name]=Array.isArray(body)?body.length:'格式异常';
      return body;
    } catch(e) { diag[name]=flowError(e); return null; }
  };
  const page = n => 'ssl_bkzj_ssggzj?page=1&sort=r0_net&asc=0&num='+n;
  const [stamp,small,groups,full] = await Promise.all([
    read('批次','ssi_get_extend?id=2'), stocks && read('个股小页',page(80)),
    sectors && read('行业','ssl_bkzj_bk?fenlei=0&sort=netamount&asc=0&num=100&page=1'),
    stocks && read('个股大页',page(7000),4200)
  ]);
  const batch = /^\d{10}$/.test(String(stamp)) ? Number(stamp)*1000 : NaN;
  const status=(ok,count,at,note)=>{
    const detail=Object.entries(diag).map(([k,v])=>k+' '+v).join('，');
    (z.health??={})['market.flow_alt']={ok,at,note:note+'。'+detail,count,received:flowStamp(Date.now())};
  };
  if (!validSinaBatch(batch,cutoff) || !validSinaBatch(batch,Date.now())) {
    status(false,0,null,'新浪资金批次时间缺失、跨时段或超时，未采用');
    return spent;
  }
  // Only use one response to avoid mixing vendor batches or double-counting.
  const rows=Array.isArray(full)&&full.length ? full : Array.isArray(small)?small:[];
  if(stocks)diag['个股原始条数']=rows.length;
  const at = flowStamp(batch), stockList=[], sectorList=[];
  const nameKey = n => typeof n==='string'?n.normalize('NFKC').replace(/\s+/g,''):'';
  const seen = new Set(), duplicates = new Set();
  let rejected=0;
  for (const r of rows) {
    if (typeof r?.symbol!=='string' || !/^(?:sh6|sz[03]|bj9)\d{5}$/.test(r.symbol)) continue;
    const c=r.symbol.slice(2), q=z.quotes[c];
    if (flowSymbol(c)!==r.symbol || !q || q.conflict || !q.name || nameKey(q.name)!==nameKey(r.name) ||
        !(q.amount>0) || Number.isFinite(q.flow) || q.at?.slice(0,10)!==z.date ||
        !Number.isFinite(Date.parse(q.at)) || Date.parse(q.at)>cutoff+5000) continue;
    if (seen.has(c)) { duplicates.add(c); continue; }
    seen.add(c);
    const amount=flowValue(r.amount), flow=checkedNet(r.r0_net,r.r0_in,r.r0_out);
    // Reject stale/wrong securities and observations beyond our quote cutoff.
    // The two vendors can differ by rounding of one yuan.
    if (flow===null || !(amount>0) || amount>q.amount+1 || Math.abs(flow)>amount+1 ||
        !(flowValue(r.trade)>0)) { rejected++; continue; }
    stockList.push({code:c,name:q.name,flow,at});
  }
  const matched=stockList.filter(x=>!duplicates.has(x.code)).sort((a,b)=>b.flow-a.flow);
  if(stocks){diag['证券匹配']=seen.size;diag['量价或净额异常']=rejected;diag['重复']=duplicates.size;}
  const ids=new Set();
  for (const r of Array.isArray(groups)?groups:[]) {
    if (r?.cate_type!=='0' || typeof r.category!=='string' || !/^new_[a-z0-9_]+$/.test(r.category) || !nameKey(r.name) ||
        r.name.length>28 || ids.has(r.category)) continue;
    const flow=checkedNet(r.netamount,r.inamount,r.outamount), move=flowValue(r.avg_changeratio);
    if (flow===null || move===null || Math.abs(move)>1) continue;
    ids.add(r.category);
    const code=typeof r.ts_symbol==='string' && /^(sh|sz|bj)\d{6}$/.test(r.ts_symbol)?r.ts_symbol.slice(2):'';
    const head=code && flowSymbol(code)===r.ts_symbol && nameKey(z.quotes[code]?.name)===nameKey(r.ts_name) && r.ts_name;
    sectorList.push({code:r.category,name:r.name,pct:move*100,flow,at,head:head||'—',headCode:head?code:''});
  }
  sectorList.sort((a,b)=>b.flow-a.flow);
  for (const x of matched) Object.assign(z.quotes[x.code],{flow:x.flow,flow_source:'新浪主力净额',flow_at:at});
  const eligible=matched.filter(r=>!/^92/.test(r.code) && !/ST|退/i.test(r.name));
  const note='新浪批次更新，'+[stocks?(matched.length?'个股主力净额 '+matched.length+' 只':'个股净额待核'):'',
    sectors?(sectorList.length?'行业全单净流入 '+sectorList.length+' 个':'行业净额待核'):''].filter(Boolean).join('，')+'。可能延迟 5–10 分钟，仅供观察';
  if (matched.length||sectorList.length) {
    z.flow_alt={source:'新浪财经',scope:'reference',unit:'元',at,received:flowStamp(Date.now()),note,
      stocks:eligible.slice(0,25),stockCount:matched.length,eligibleCount:eligible.length,
      sectors:sectorList,sectorCount:sectorList.length};
  }
  status(!!((!stocks||matched.length)&&(!sectors||sectorList.length)),matched.length+sectorList.length,at,note);
  return spent;
}

// Tencent timestamps each cumulative minute. Show the actual source minute,
// including 11:29 / 14:59 buckets, never round forward to lunch or the close.
async function tencentFlowMinute(code, quote, now=Date.now(), diagnostics={}) {
  if (!/^(?:00[0-3]|30[0-2]|60[0135]|68[89])\d{3}$/.test(code) || quote?.code!==code ||
      !(quote.amount>0) || !quote.time || !Number.isFinite(now)) { diagnostics.status='无可比报价'; return null; }
  const symbol=flowSymbol(code);
  const path='/cgi/cgi-bin/fundflow/hsfundtab?code='+symbol+'&type=todayFundTrend,todayFundFlow';
  const hosts=['https://proxy.finance.qq.com','https://gu.qq.com/proxy'];
  const read=async base=>{
    const j=await publicFlowJson(base+path,2300);
    return checkedTencentMinute(j,code,symbol,quote,now);
  };
  try {
    const result=await Promise.any(hosts.map(read));
    diagnostics.status='已核 '+result.at.slice(11,16);
    return result;
  } catch(e) {
    diagnostics.status=e.errors?.map(flowError).join(' / ')||'请求失败';
    return null;
  }
}
function checkedTencentMinute(j,code,symbol,quote,now) {
  const series=j?.data?.todayFundTrend, totals=j?.data?.todayFundFlow;
  if (j?.code!==0 || series?.stockCode!==symbol || totals?.stockCode!==symbol || !Array.isArray(series.minList)) throw Error('代码不符');
  const bar=series.minList.at(-1), label=bar?.time;
  if (typeof label!=='string' || !/^\d{12}$/.test(label)) throw Error('时间异常');
  const minute=label.slice(8);
  if (!((minute>='0930' && minute<='1130') || (minute>='1300' && minute<='1500'))) throw Error('时间异常');
  const at=label.slice(0,4)+'-'+label.slice(4,6)+'-'+label.slice(6,8)+'T'+label.slice(8,10)+':'+label.slice(10)+':00+08:00';
  const t=Date.parse(at), cutoff=Date.parse(quote.time+'+08:00');
  const usable = ms => {
    if (!Number.isFinite(ms) || !Number.isFinite(t) || t>ms || flowStamp(ms).slice(0,10)!==at.slice(0,10)) return false;
    const h=flowStamp(ms).slice(11,16);
    if (h>='15:00') return minute>='1459';
    if (h>='11:30' && h<'13:00') return minute>='1129';
    return (h<'13:00'||minute>='1300') && ms-t<=120000;
  };
  if (!usable(cutoff)||!usable(now)||!usable(Date.now())) throw Error('时段过期');
  const flow=checkedNet(bar.MainNetInflow,bar.MainInflow,bar.MainOutflow);
  const extra=flowValue(bar.SuperNetInflow), large=flowValue(bar.BigNetInflow);
  if (flow===null||extra===null||large===null||Math.abs(flow-extra-large)>1||Math.abs(flow)>quote.amount+1) throw Error('净额不符');
  return {source:'腾讯财经',at,flow,code,unit:'元',scope:'reference'};
}

// Supplement missing streams only. Individual minute samples never certify
// either Eastmoney's full ranking or a market-wide count of fund flows.
async function fillCloudFlows(z, meta, limit = 4) {
  let cap = Number.isInteger(limit) ? Math.max(0, Math.min(4, limit)) : 0;
  const source = 'push2.eastmoney.com/fflow/kline';
  const normalize = s => typeof s==='string' ? s.normalize('NFKC').replace(/\s+/g,'') : '';
  const now = Date.now(), cutoff = Date.parse(z?.at);
  const iso = ms => new Date(ms+28800000).toISOString().slice(0,19)+'+08:00';
  const fresh = (time, clock, snapshot=false) => {
    if (!time || !Number.isFinite(clock))return false;
    const t=Date.parse(time), current=iso(clock);
    if (!Number.isFinite(t)||t>clock||current.slice(0,10)!==z.date||iso(t).slice(0,10)!==z.date)return false;
    const hm=current.slice(11,16), sourceTime=iso(t).slice(11,16);
    if(hm>='15:00')return sourceTime>='15:00';
    if(hm>='11:30' && hm<'13:00')return snapshot ? sourceTime>='11:30' : sourceTime==='11:30';
    const floor=hm>='14:57'?'14:57':hm>='13:00'?'13:00':'09:30';
    return sourceTime>=floor && clock-t<=90000;
  };
  if(!cap||!z?.quotes||!fresh(z.at,now,true)||!Number.isFinite(cutoff))return z;
  const all=Object.entries(z.quotes);
  const sectors=Array.isArray(z.sectors)?z.sectors:[];
  let haveStock=all.some(([,q])=>Number.isFinite(q?.flow));
  let haveSector=sectors.some(s=>Number.isFinite(s?.flow));
  if(haveStock&&haveSector)return z;
  if(cap>=2 && typeof sinaFlowRanks==='function'){
    cap-=await sinaFlowRanks(z,cap,!haveStock,!haveSector);
    haveStock ||= z.flow_alt?.stockCount>0;
    haveSector ||= z.flow_alt?.sectorCount>0;
    if(!cap||(haveStock&&haveSector))return z;
  }
  const usable=all.filter(([c,q])=>/^(?:00[0-3]|30[0-2]|60[0135]|68[89])\d{3}$/.test(c) &&
    q?.amount>0 && !q.conflict && normalize(q.name) && !/ST|退/i.test(q.name) && fresh(q.at,cutoff));
  // Start with the uncontested highest board and a liquid, positive mover.
  const strong=new Set(usable.map(([c])=>c));
  const top=(z.health?.['market.zt']?.ok ? z.zt||[] : []).filter(r=>strong.has(r.code)&&!r.conflict&&r.lbc>=2)
    .sort((a,b)=>b.lbc-a.lbc || a.last_seal-b.last_seal || z.quotes[b.code].amount-z.quotes[a.code].amount);
  const ranked=usable.sort((a,b)=>Number(b[1].pct>0)-Number(a[1].pct>0) || b[1].amount-a[1].amount);
  const ordered=[...new Set([top[0]?.code,...ranked.map(([c])=>c)].filter(Boolean))];
  const stocks=[], boards=[], directory=new Map(), named=new Map();
  for(const row of meta?.sectors||[]){
    if(!/^BK\d{3,6}$/.test(row?.code)||!normalize(row.name))continue;
    const key=normalize(row.name);
    directory.set(row.code,row);
    named.set(key,named.has(key)?null:row.code);
  }
  const used=new Set(sectors.flatMap(s=>[s.code,normalize(s.name)]));
  for(const code of ordered){
    const q=z.quotes[code];
    if(!haveStock && stocks.length<2)stocks.push({code,name:q.name,kind:'stocks',market:code[0]==='6'?1:0});
    if(!haveSector && boards.length<2){
      const ids=Array.isArray(q.board_codes)?q.board_codes.filter(id=>directory.has(id)):[];
      const exact=named.get(normalize(q.industry));
      const id=exact ? (!ids.length||ids.includes(exact)?exact:null) : ids[0];
      const entry=directory.get(id);
      if(entry && !used.has(id) && !used.has(normalize(entry.name))){
        boards.push({code:id,name:entry.name,kind:'sectors',market:90});
        used.add(id);
        used.add(normalize(entry.name));
      }
    }
    if((haveStock||stocks.length===2)&&(haveSector||boards.length===2))break;
  }
  const targets=[boards[0],stocks[0],boards[1],stocks[1]].filter(Boolean).slice(0,cap);
  if(!targets.length)return z;
  const one = async t => {
    const ctl=new AbortController(), timer=setTimeout(()=>ctl.abort(),2500);
    try{
      const p=new URLSearchParams({lmt:0,klt:1,secid:t.market+'.'+t.code,ut:'b2884a393a59ad64002292a3e90d46a5',
        fields1:'f1,f2,f3,f7',fields2:'f51,f52,f53,f54,f55,f56',_:now});
      const res=await fetch('https://push2.eastmoney.com/api/qt/stock/fflow/kline/get?'+p,
        {headers:{Accept:'application/json'},redirect:'manual',signal:ctl.signal});
      if(!res.ok){await res.body?.cancel();return null}
      const json=await res.json(), d=json?.data;
      if(json?.rc!==0||json.dlmkts?.length||d?.code!==t.code||d.market!==t.market||
          normalize(d.name)!==normalize(t.name)||!Array.isArray(d.klines))return null;
      // This endpoint labels an unfinished bar with the next minute.
      const end=t.kind==='stocks'?Math.min(Date.parse(z.quotes[t.code].at),cutoff):cutoff;
      let best=null;
      for(const line of d.klines){
        if(typeof line!=='string')continue;
        const [label,...cells]=line.split(',');
        if(!/^\d{4}-\d\d-\d\d \d\d:[0-5]\d$/.test(label)||label.slice(0,10)!==z.date)continue;
        const hhmm=label.slice(11), at=label.replace(' ','T')+':00+08:00';
        if(!(hhmm>='09:31'&&hhmm<='11:30'||hhmm>='13:01'&&hhmm<='15:00'))continue;
        if(!fresh(at,cutoff)||Date.parse(at)>end)continue;
        if(best && best.at===at)return null;
        if(!best||at>best.at)best={at,cells};
      }
      if(!best||!fresh(best.at,Date.now())||best.cells.length!==5||
          best.cells.some(c=>!/^[-+]?\d+(?:\.\d+)?$/.test(c)||!Number.isFinite(+c)))return null;
      // f52 is cumulative main net flow in yuan, f55 + f56 are its two
      // large-order components. Never add the cumulative minute observations.
      const [flow,,,large,extra]=best.cells.map(Number);
      if(Math.abs(flow-large-extra)>1)return null;
      if(t.kind==='stocks' && Math.abs(flow)>z.quotes[t.code].amount+1)return null;
      return {code:t.code,name:t.name,flow,at:best.at,source,sample:true};
    }finally{clearTimeout(timer)}
  };
  const results=await Promise.allSettled(targets.map(one));
  const received=Date.now(),sample={source,scope:'sample',unit:'元',received:iso(received),stocks:[],sectors:[]};
  for(const [i,result] of results.entries()){
    const r=result.status==='fulfilled'&&result.value;
    if(!r||!fresh(r.at,received)||!fresh(z.at,received,true))continue;
    const t=targets[i];
    if(t.kind==='stocks'){
      const q=z.quotes[r.code];
      if(Number.isFinite(q.flow))continue;
      q.flow=r.flow;q.flow_at=r.at;q.flow_source=r.source;q.flow_sample=true;
    }else{
      if(sectors.some(s=>s.code===r.code||normalize(s.name)===normalize(r.name)))continue;
      (z.sectors??=[]).push(r);
    }
    sample[t.kind].push(r);
  }
  const rows=sample.stocks.concat(sample.sectors);
  z.flow_sample=sample;
  (z.health??={})['market.flow_sample']={ok:rows.length===targets.length,
    count:rows.length,total:targets.length,received:sample.received,
    at:rows.map(r=>r.at).sort()[0]||null,
    note:'东财已完成分钟净额样本，个股 '+sample.stocks.length+' 只、行业 '+sample.sectors.length+' 个，仅限局部观察'};
  return z;
}

// Independent THS limit pools, verified against this same collection's Tencent
// quotes. The collector owns the network deadline, call budget and final merge.
async function backupPoolRows({kind,day,nowMs,quotes,query,remaining,previous}) {
  const source='data.10jqka.com.cn';
  const api={zt:'limit_up_pool',zb:'open_limit_pool',dt:'lower_limit_pool'}[kind];
  if(!['zt','zb','dt'].includes(kind)||!Number.isSafeInteger(remaining)||remaining<1||
      !Number.isFinite(nowMs)||cst(nowMs).slice(0,10)!==day||!quotes)return null;
  const unavailable=note=>({source,rows:[],verified:false,note:'同花顺'+note});
  const closing=phaseOf(cst(nowMs))==='收盘',down=kind==='dt';
  const date=day.replaceAll('-','');
  const limit=200, data=[];
  let total=null, received=null;
  for(let page=1;page<=Math.min(remaining,2);page++){
    const params=new URLSearchParams({
      page,limit,field:'high_days,first_limit_up_time,last_limit_up_time,latest,turnover,turnover_rate,change_rate,order_amount,open_num,first_limit_down_time,last_limit_down_time',
      filter:'HS,GEM2STAR',order_field:'330324',order_type:'0',date
    });
    let r;
    try{r=await query('https://'+source+'/dataapi/limit_up/'+api+'?'+params)}
    catch(e){
      const reason=e?.message==='备用请求受限'?'采集预算不足':reasonFor(e);
      return unavailable('专题请求失败（'+reason+'）');
    }
    const d=r?.data,p=d?.page;
    received=cst(observed())+'+08:00';
    if(r?.status_code!==0||!d)return unavailable('专题返回异常');
    if(received.slice(0,10)!==day||phaseOf(received)!==phaseOf(cst(nowMs))||
        String(d.date)!==date||
        closing&&!['after_hours_auction','closed'].includes(d?.trade_status?.id))
      return unavailable('日期、状态或采集时段不符');
    if(!p || !Number.isSafeInteger(p.total)||p.total<0||p.page!==page||p.limit!==limit||
        (total!==null && p.total!==total)||!Array.isArray(d.info)||
        d.info.length!==Math.min(limit,p.total-data.length))return unavailable('分页不完整');
    total=p.total;
    const expected=down?d.limit_down_count?.today?.num:
        kind==='zt'?d.limit_up_count?.today?.num:d.limit_up_count?.today?.open_num;
    if(expected!==total)return unavailable('专题汇总与明细数量不一致');
    data.push(...d.info);
    if(data.length===total)break;
  }
  if(total===null||data.length!==total)return unavailable('分页超过本轮采集预算');
  // THS "5天3板" is not a consecutive streak. Only a verified immediately
  // preceding session (selected by sessionShift upstream) resolves that label.
  let prior=null;
  if(kind==='zt'&&previous?.verified===true&&previous.date<day&&Array.isArray(previous.zt)){
    prior=new Map();
    for(const v of previous.zt){
      if(!v?.code||prior.has(v.code)||!Number.isSafeInteger(v.lbc)||v.lbc<1){
        prior=null;break;
      }
      prior.set(v.code,v.lbc);
    }
  }
  function streak(x) {
    const label=x.high_days, m=/^(\d+)天(\d+)板$/.exec(label);
    const explicit=label==='首板'?1:m && m[1]===m[2]?+m[2]:null;
    const count=prior?(prior.get(x.code)||0)+1:explicit;
    if(!count || (explicit!==null&&explicit!==count) || (m&&count>+m[2]))return null;
    return count;
  }
  function hhmmss(value) {
    if(!/^\d{10}$/.test(String(value)))return null;
    const ms=Number(value)*1000, t=cst(ms);
    if(t.slice(0,10)!==day||ms>nowMs)return null;
    const h=Number(t.slice(11,19).replaceAll(':',''));
    return (h>=92500&&h<=113000)||(h>=130000&&h<=150000)?h:null;
  }
  const seen=new Set(),rows=[];
  for(const x of data){
    const code=x?.code;
    if(typeof code!=='string'||!/^(?:00[0-3]|30[0-2]|60[0135]|68[89])\d{3}$/.test(code)||seen.has(code)||
        !['HS','GEM','STAR'].includes(x.market_type)||!x.name?.trim?.()||x.name==='-'||
        !Number.isFinite(x.latest)||x.latest<=0||!Number.isFinite(x.turnover)||x.turnover<=0||
        !Number.isFinite(x.change_rate)||!Number.isFinite(x.turnover_rate)||x.turnover_rate<0)
      return unavailable('成分或量价异常');
    seen.add(code);
    const q=quotes[code];
    if(q?.source!=='qt.gtimg.cn'||!q.at?.endsWith?.('+08:00')||
       !freshSource(q.at.slice(0,19),nowMs)||q.price!==x.latest||!(q.amount>0&&q.volume>0)||
       !Number.isFinite(q.pct)||Math.abs(q.pct-x.change_rate)>.02)
      return unavailable('与当批腾讯报价不符或缺报 '+code);
    const first=hhmmss(down?x.first_limit_down_time:x.first_limit_up_time);
    const last=hhmmss(down?x.last_limit_down_time:x.last_limit_up_time);
    if(!first||!last||first>last)return unavailable('触板时间异常 '+code);
    const lbc=kind==='zt'?streak(x):null;
    const zbc=down?null:x.open_num==null&&x.change_tag==='FIRST_LIMIT'?0:x.open_num;
    if(!down&&(!Number.isSafeInteger(zbc)||zbc<0))return unavailable('开板次数待核 '+code);
    // At the limit price a residual sell queue may still mean an unsealed close.
    // The caller must additionally have the same Eastmoney broken-pool record.
    const unsealed=kind==='zb'&&closing&&q.price===q.limit&&q.ask===q.limit&&q.ask_size>0&&
      Number.isFinite(q.bid)&&q.bid>=0&&q.bid<q.limit;
    if(kind==='zt'&&(!lbc||q.price!==q.limit||q.high!==q.limit||
       !['FIRST_LIMIT','LIMIT_BACK'].includes(x.change_tag)||q.ask===q.limit&&q.ask_size>0)||
       kind==='zb'&&(x.change_tag!=='LIMIT_FAILED'||!zbc||q.high!==q.limit||
          !(q.price<q.limit||unsealed))||
       down&&(x.change_tag!=='LIMIT_DOWN'||q.price!==q.lower||q.low!==q.lower))
      return unavailable('身位、涨跌停价或封板状态待核 '+code);
    rows.push({code,name:q.name||x.name,industry:q.industry||null,source,at:null,received,
      price:x.latest,pct:x.change_rate,amount:x.turnover,hs:x.turnover_rate,
      first_seal:first,last_seal:last,lbc,zbc,limit:down?null:q.limit,
      fund:kind==='zt'&&Number.isFinite(x.order_amount)&&x.order_amount>=0?x.order_amount:null,
      ...(unsealed?{unsealed_at_limit:true}:{})});
  }
  return {source,received,rows,verified:true,note:'同花顺沪深专题与腾讯逐股核对，时分秒为抓取时刻'};
}

// A closing order book can confirm an outstanding queue, never an earlier
// seal, a streak, or the completeness of a market-wide leaderboard.
function closingQueue(q,day,nowMs) {
  if(q.source!=='qt.gtimg.cn'||!q.at?.startsWith(day+'T15:')||!q.at.endsWith('+08:00')||
     !freshSource(q.at.slice(0,19),nowMs)||Date.parse(q.at)>nowMs||
     /^(?:XD|XR|DR)?(?:S?\*?ST|[NC]|退)|退$/i.test(q.name)||
     !(q.volume>0&&q.amount>0&&q.limit>q.preclose&&q.preclose>q.lower&&q.lower>0&&
       q.low>=q.lower&&q.low<=q.open&&q.open<=q.high&&q.high<=q.limit))return null;
  if(q.high===q.limit&&q.price===q.limit&&q.bid===q.limit&&q.bid_size>0&&
     q.ask===0&&q.ask_size===0)return 'zt';
  if(q.low===q.lower&&q.price===q.lower&&q.ask===q.lower&&q.ask_size>0&&
     q.bid===0&&q.bid_size===0)return 'dt';
  return null;
}

function researchQueueRow(code,q,f,day,received) {
  // Tencent rounds book sizes to lots. Cross-check queue direction and price,
  // not exact shares. Missing levels cannot be interpreted as an empty book.
  if(!f||![1,2,3,4,5,8,9,10,11,20,21].every(i=>/^\d+(?:\.\d+)?$/.test(f[i]))||
     +f[1]!==q.open||+f[2]!==q.preclose||+f[3]!==q.price||+f[4]!==q.high||
     +f[5]!==q.low||+f[8]<=0||+f[9]<=0||+f[11]!==q.bid||+f[21]!==q.ask||
     (+f[10]>0)!==(q.bid_size>0)||(+f[20]>0)!==(q.ask_size>0))return null;
  return {code,name:q.name,industry:q.industry,source:'qt.gtimg.cn + hq.sinajs.cn',
    at:q.at,sina_at:day+'T'+f[31]+'+08:00',received,price:q.price,pct:q.pct,
    amount:q.amount,hs:q.hs,first_seal:null,last_seal:null,lbc:null,zbc:null,
    fund:null,limit:q.limit,research_only:true};
}

// A Beijing stock may occur in the provider's SH/SZ list. Count the independent
// quote universe once, never add an Eastmoney row to an already counted quote.
function beijingSessionStats(quotes,topics,phase){
  const codes={zt:[],zb:[],dt:[]};
  const b={active:0,up:0,down:0,flat:0,source:'腾讯逐股样本',codes,quoted_limits:0};
  for(const [code,q] of Object.entries(quotes)){
    if(!/^92\d{4}$/.test(code))continue;
    b.active++;b[q.pct>0?'up':q.pct<0?'down':'flat']++;
    if(!(q.limit>q.lower&&q.lower>0&&q.high>=q.price&&q.high<=q.limit&&q.price>=q.lower))continue;
    b.quoted_limits++;
    if(q.price===q.lower)codes.dt.push(code);
    if(q.price===q.limit&&!(phase==='closed'&&sellAtLimit(q)))codes.zt.push(code);
    else if(q.high===q.limit)codes.zb.push(code);
  }
  b.topic_codes={};
  for(const k of Object.keys(codes)){
    b[k]=b.quoted_limits?codes[k].length:null;
    b.topic_codes[k]=(topics[k]?.bj||[]).map(r=>r.c);
  }
  return b;
}
function sellAtLimit(q){
  return !!q&&q.price>0&&q.price===q.limit&&q.high===q.limit&&q.ask===q.limit&&
    q.ask_size>0&&Number.isFinite(q.bid)&&q.bid>=0&&q.bid<q.limit;
}
// One batch for the disputed unsealed closes first, then research samples.
async function sinaCloseBooks(codes,day,spend,deadline){
  const matched=new Map();
  if(!codes.length||!spend())return matched;
  const symbols=new Set(codes.slice(0,160).map(c=>(c[0]==='6'?'sh':'sz')+c));
  const ctl=new AbortController(),timer=setTimeout(()=>ctl.abort(),Math.min(2300,deadline-observed()));
  try{
    const res=await fetch('https://hq.sinajs.cn/list='+[...symbols].join(','),{redirect:'manual',
      signal:ctl.signal,headers:{Referer:'https://finance.sina.com.cn/'}});
    if(!res.ok){await res.body?.cancel();return matched}
    const body=new TextDecoder('gbk').decode(await res.arrayBuffer());
    for(const [,symbol,values] of body.matchAll(/var hq_str_((?:sh|sz)\d{6})="([^"\r\n]+)"/g)){
      const f=values.split(','),code=symbol.slice(2);
      if(symbols.has(symbol)&&f[30]===day&&/^15:[0-5]\d:[0-5]\d$/.test(f[31])&&
         f[31]<=cst(observed()).slice(11,19))matched.set(code,matched.has(code)?null:f);
    }
  }catch{}finally{clearTimeout(timer)}
  return matched;
}
// Only corroborate an existing topic row. Neither the high nor the order
// book by itself proves a previous seal.
function sinaUnsealed(f,price){
  return !!f&&price>0&&+f[3]===price&&+f[4]===price&&+f[21]===price&&
    +f[20]>0&&f[11]!==''&&+f[11]>=0&&+f[11]<price;
}

// Worker-only input for the research model. Never reuse an archived quote or a
// browser result. The static reference table supplies listing IDs / affiliations.
async function collectCloudInputs(universe, day, nowMs = observed(), meta = {}, previous = null) {
  const phase = {'竞价结束':'wait', '早盘':'am', '午休':'lunch', '午盘':'pm', '尾盘':'closing', '收盘':'closed'};
  const started = observed(), startPhase = phase[phaseOf(cst(started))];
  if (!Number.isFinite(nowMs) || day !== cst(nowMs).slice(0,10) || day !== cst(started).slice(0,10) ||
      !startPhase || startPhase !== phase[phaseOf(cst(nowMs))]) throw Error('行情日期或采集阶段不符');
  const shsz = /^(?:00[0-3]|30[0-2]|60[0135]|68[89])\d{3}$/;
  const bse = /^92\d{4}$/;
  const codes = Object.keys(universe).filter(c => shsz.test(c) || bse.test(c)).sort();
  const indices = ['sh000001','sz399001','sz399006','sh000688'];
  const symbol = c => (bse.test(c) ? 'bj' : c[0] === '6' ? 'sh' : 'sz') + c;
  const symbols = [...indices, ...codes.map(symbol)];
  if (!codes.length || symbols.length > 7200) throw Error('可用股票清单缺失或超限');
  const stamp = ms => cst(ms) + '+08:00';
  const safeText = t => typeof t === 'string' && t !== '-' && t.trim() ? t.trim() : null;
  const integer = n => Number.isSafeInteger(n) && n >= 0 ? n : null;
  const pools = ['zt','zb','dt'];
  const date = day.replaceAll('-','');
  // Tencent uses 300 codes / call and 4 connections. Leave 2 connections
  // available for the pool / money-flow queue, and room for durable storage.
  let remaining = 31 - Math.ceil(symbols.length / 300);
  const query = url => {
    if (remaining <= 0 || observed() - started >= 9500) throw Error('采集预算不足');
    remaining--;
    return fetchData(url);
  };
  // Reserve up to four calls for a separately labelled, completed-minute fallback.
  const reserve=typeof fillCloudFlows==='function'?4:0;
  const result = {}, errors = {};
  const poolRows = async kind => {
    const params = new URLSearchParams({ut:'7eea3edcaed734bea9cbfc24409ed989',dpt:'wz.ztzt',
      Pageindex:0, pagesize:1000, sort:kind === 'dt' ? 'fund:asc' : 'fbt:asc',date,_:observed()});
    const source='push2ex.eastmoney.com';
    const d=await query('https://'+source+'/getTopic'+kind.toUpperCase()+'Pool?'+params);
    const at = observed(), received = stamp(at);
    const cutoff=+received.slice(11,19).replaceAll(':','');
    const {rows:accepted,bj,issues}=partitionTopic(d,kind,date,cutoff);
    const rows=accepted.map(r=>{
      return {code:r.c, name:r.n, industry:safeText(r.hybk), source, at:null, received,
        price:r.p/1000, pct:num(r.zdp), amount:num(r.amount), hs:num(r.hs),
        first_seal:r.fbt || null, last_seal:r.lbt || null, lbc:integer(r.lbc),
        zbc:integer(r.zbc ?? r.oc), fund:num(r.fund), limit:num(r.ztp)>0 ? r.ztp/1000 : null};
    });
    return {rows,received,bj,issues,total:d.tc};
  };
  // Ranking endpoints have a hard page cap. These are samples, never a
  // synthetic sum of flows for stocks that were not included in the response.
  const moneySample = async (kind,attempt) => {
    const board = kind !== 'flows';
    const fs = board ? 'm:90+t:'+(kind === 'sectors'?'2':'3') : universeFilter;
    const useDelayed = attempt>0 && ['closed','lunch'].includes(startPhase);
    const host = useDelayed ? 'push2delay2' : attempt===1 ? '80.push2' : 'push2';
    const ids = board ? (meta?.[kind] || []).map(r=>r?.code).filter(c=>/^BK\d{3,6}$/.test(c)).map(c=>'90.'+c) :
      pools.flatMap(k=>(result[k]?.rows || []).map(r=>(r.code[0]==='6'?'1.':'0.')+r.code));
    const targeted = attempt===2 && ids.length>0;
    const params = new URLSearchParams({ut:'fa5fd1943c7b386f172d6893dbfba10b',fltt:2,invt:2,
      ...(targeted?{secids:[...new Set(ids)].slice(0,100).join(',')}:{pn:1,pz:100,np:1,po:1,fs,fid:'f62'}),
      fields:fieldList,_:observed()});
    const source = host+'.eastmoney.com';
    const data = await query('https://'+source+'/api/qt/'+(targeted?'ulist.np':'clist')+'/get?'+params);
    if (!Array.isArray(data.diff)) throw Error('无有效记录');
    const now=observed(), seen=new Set(), rows=[];
    for (const v of data.diff) {
      if (typeof v?.f12 !== 'string' || !(board?/^BK\d{3,6}$/:shsz).test(v.f12) || seen.has(v.f12)) continue;
      const r=emRow(v,source,now);
      if (!r || !safeText(r.name) || (!board && r.flow===null)) continue;
      seen.add(r.code);
      rows.push({...r, at:r.time+'+08:00', leader:safeText(r.head), leader_code:safeText(r.headCode)});
    }
    if (!rows.length) throw Error('源时间过期');
    return {rows,received:stamp(now)};
  };
  const queue=[...pools,'sectors','flows','concepts'];
  async function worker(){
    while(queue.length){
      const kind=queue.shift(), isPool=pools.includes(kind);
      for(let attempt=0; attempt<(isPool?2:3); attempt++){
        const keep=typeof backupPoolRows==='function'?Math.max(startPhase==='closed'?4:3,reserve):reserve;
        if(!isPool && (remaining<=keep || (attempt>0&&remaining<=keep+queue.length)))break;
        try{
          result[kind]=isPool ? await poolRows(kind) : await moneySample(kind,attempt);
          break;
        }catch(e){
          errors[kind]=e.message==='专题日期或数量异常'?e.message:reasonFor(e);
          if(!remaining || observed()-started>=9500)break;
        }
      }
    }
  }
  const [raw] = await Promise.all([tencentQuotes(symbols).catch(()=>[]),worker(),worker()]);
  const now=observed(), at=stamp(now);
  if(day!==at.slice(0,10) || phase[phaseOf(at)]!==startPhase)throw Error('采集跨交易时段，请重取');
  const health={};
  const status=(ok,count,total,note,sourceAt=null,received=at)=>({ok,count,total,note,at:sourceAt,received});
  const firstTime=rows=>rows.reduce((m,r)=>r.at && (!m || r.at<m) ? r.at : m,null);
  const snap={date:day,at,phase:startPhase,quotes:{},indexes:[],coverage:{},turnover:{today:null},health,
    up:null,down:null,flat:null,minutes:{},zt:[],zb:[],dt:[],sectors:[],concepts:[]};
  const flows = new Map();
  for(const kind of ['sectors','concepts','flows']){
    const rows=(result[kind]?.rows || []).filter(x=>freshSource(x.time,now));
    if(kind==='flows')for(const r of rows)flows.set(r.code,r);
    else snap[kind]=rows;
    const key=kind==='flows'?'个股净额':kind==='sectors'?'行业':'题材';
    health['market.'+kind]=status(!!rows.length,rows.length,null,
      '东财'+key+(rows.length?'样本 '+rows.length+' 项':'待核，'+(errors[kind]||'报价过期')),firstTime(rows),result[kind]?.received);
  }
  const indexMap=new Map(), inactive={main:0,bj:0}, all=new Set(symbols);
  for(const r of raw){
    if(!all.has(r.symbol) || r.symbol.slice(2)!==r.code || !freshSource(r.time,now) ||
        !(num(r.price)>0) || num(r.pct)===null || !safeText(r.name))continue;
    all.delete(r.symbol);
    const sourceAt=r.time+'+08:00';
    if(indices.includes(r.symbol)){
      indexMap.set(r.symbol,{code:r.code,name:r.name,price:r.price,pct:r.pct,amount:r.amount,
        source:r.source,at:sourceAt,open:r.open,preclose:r.prev,high:r.high,low:r.low});
      continue;
    }
    if(r.volume===0 && r.amount===0){inactive[bse.test(r.code)?'bj':'main']++;continue}
    if(!(r.volume>0 && r.amount>0))continue;
    const ref=universe[r.code], flow=flows.get(r.code);
    const industry=safeText(ref?.industry) || safeText(flow?.industry) || null;
    const q={name:r.name,price:r.price,preclose:r.prev,open:r.open,high:r.high,low:r.low,amount:r.amount,hs:r.hs,
      pct:r.pct,industry,vwap:r.vwap,ask:r.ask,ask_size:r.askSize,bid:r.bid,bid_size:r.bidSize,
      limit:r.limit,lower:r.lower,flow:flow?.flow??null,at:sourceAt,volume:r.volume,source:r.source};
    if(flow){q.flow_at=flow.at;q.flow_source=flow.source}
    if(Array.isArray(ref?.board_codes))q.board_codes=ref.board_codes.filter(k=>/^BK\d{3,6}$/.test(k));
    snap.quotes[r.code]=q;
  }
  snap.indexes=indices.map(k=>indexMap.get(k)).filter(Boolean);
  const mainIndexes=indices.slice(0,2).map(k=>indexMap.get(k));
  if(mainIndexes.every(i=>i?.amount>0)){
    snap.turnover.today=mainIndexes[0].amount+mainIndexes[1].amount;
    snap.turnover.at=firstTime(mainIndexes);
  }
  health['market.indexes']=status(snap.indexes.length===4,snap.indexes.length,4,'腾讯指数 · 沪深交易额单独汇总',firstTime(snap.indexes));
  const entries=Object.entries(snap.quotes);
  function coverage(isBj){
    const total=codes.filter(c=>bse.test(c)===isBj).length, idle=inactive[isBj?'bj':'main'];
    const list=entries.filter(([c])=>bse.test(c)===isBj).map(([,q])=>q);
    const active=list.length,count=active+idle,complete=active>0&&count===total;
    if(!isBj&&active){
      snap.up=list.filter(x=>x.pct>0).length;
      snap.down=list.filter(x=>x.pct<0).length;
      snap.flat=active-snap.up-snap.down;
    }
    const note='腾讯'+(isBj?'北交':'沪深')+'代码表，有成交 '+active+' / '+total+'，缺失或过期 '+(total-count)+'，未计为停牌';
    health[isBj?'universe.beijing':'universe']=status(complete,count,total,note,firstTime(list));
    return {active,count,total,inactive:idle,complete,ratio:total?active/total:0};
  }
  snap.coverage=coverage(false);
  snap.coverage.beijing=coverage(true);
  const audit=snap.poolAudit={beijing:beijingSessionStats(snap.quotes,result,startPhase),
    isolated:[],sources:{},repaired:0,notes:[],raw_counts:{},fallback:{}};
  const quotes=snap.quotes,primary={};
  const issue=(kind,code,reason)=>audit.isolated.push({kind,code,reason,resolved:false,scope:'shsz'});
  for(const kind of pools){
    const r=result[kind];
    audit.raw_counts[kind]=r?.total??null;
    if(r)audit.isolated.push(...r.issues);
    audit.sources[kind]=r?'东方财富':'待核';
    primary[kind]=new Map((r?.rows||[]).map(item=>[item.code,item]));
  }
  // A cross-list conflict is local to that security; keep all uncontested rows.
  for(const c of new Set(pools.flatMap(k=>[...primary[k].keys()]))){
    const memberships=pools.filter(k=>primary[k].has(c));
    if(memberships.length>1){
      for(const k of memberships){primary[k].delete(c);issue(k,c,'跨池重复')}
    }
  }
  const atLimit=[];
  if(startPhase==='closed'){
    for(const k of pools)for(const [code,row] of primary[k]){
      const q=quotes[code];
      if(k==='zb'&&sellAtLimit(q)&&row.price===q.limit&&row.limit===q.limit){atLimit.push(code);continue}
      if(!q||row.price!==q.price||(k==='zt'&&(q.limit!==q.price||sellAtLimit(q)))||
         (k==='zb'&&(!(q.limit>0)||q.price===q.limit||q.high!==q.limit))||
         (k==='dt'&&q.lower!==q.price)){
        primary[k].delete(code);issue(k,code,q?'收盘报价冲突':'缺收盘报价');
      }
    }
  }
  const spend=()=>{if(remaining<=0||observed()-started>=9500)return false;remaining--;return true};
  async function backupQuery(url){
    if(!/^https:\/\/data\.10jqka\.com\.cn\/dataapi\/limit_up\//.test(url))throw Error('备用请求受限');
    for(let attempt=0;attempt<2;attempt++){
      if(!spend())throw Error('备用请求受限');
      const ctl=new AbortController(),ms=Math.min(attempt?1300:2400,started+9500-observed());
      const timer=setTimeout(()=>ctl.abort(),ms);
      try{
        const response=await fetch(url,{redirect:'manual',signal:ctl.signal,headers:{Accept:'application/json',
          Referer:'https://data.10jqka.com.cn/limit_up/','User-Agent':'Mozilla/5.0'}});
        if(!response.ok){await response.body?.cancel();throw Error('行情源 HTTP '+response.status)}
        return await response.json();
      }catch(e){
        // Never repeat a rejection or consume the last call needed by Sina.
        const transient=/^(?:源超时|网络失败|行情源 HTTP 5\d\d)$/.test(reasonFor(e));
        if(attempt||!transient||startPhase!=='closed'||remaining<=1||observed()-started>=7300)throw e;
      }finally{clearTimeout(timer)}
    }
  }
  const unresolved=kind=>audit.isolated.filter(i=>i.kind===kind&&i.scope==='shsz'&&!i.resolved);
  const needed=pools.filter(k=>!result[k]||unresolved(k).length||(k==='zb'&&atLimit.length));
  const alternatives={};
  if(typeof backupPoolRows==='function')await Promise.all(needed.map(async kind=>{
    try{
      const b=await backupPoolRows({kind,day,nowMs:observed(),quotes,previous,query:backupQuery,remaining:Math.min(remaining,2)});
      if(b?.rows&&Array.isArray(b.rows))alternatives[kind]=b;
      audit.fallback[kind]={source:b?.source||'同花顺',note:b?.note||'待核',verified:b?.verified===true};
    }catch{audit.fallback[kind]={source:'同花顺',note:'请求失败或数据不完整',verified:false}}
  }));
  const thsConfirmed=new Set((alternatives.zb?.verified?alternatives.zb.rows:[]).filter(x=>x.unsealed_at_limit===true&&
    x.price===quotes[x.code]?.limit).map(x=>x.code));
  const independent=[...thsConfirmed].filter(c=>!atLimit.includes(c));
  const samples={};
  if(startPhase==='closed'&&typeof closingQueue==='function'){
    for(const kind of needed)if(kind!=='zb'&&!alternatives[kind]?.verified)samples[kind]=[];
    if(Object.keys(samples).length){
      const unavailable=new Set(pools.flatMap(k=>[...primary[k].keys(),
        ...(alternatives[k]?.rows||[]).map(r=>r.code)]));
      const cutoff=observed();
      for(const [code,q] of entries){
        if(!shsz.test(code)||unavailable.has(code))continue;
        const k=closingQueue(q,day,cutoff);
        if(samples[k])samples[k].push(code);
      }
    }
  }
  const book=await sinaCloseBooks([...atLimit.filter(c=>!thsConfirmed.has(c)),...independent,
    ...Object.values(samples).flat()],day,spend,started+9500);
  for(const row of alternatives.zb?.rows||[]){
    if(independent.includes(row.code)&&sinaUnsealed(book.get(row.code),row.price)&&sellAtLimit(quotes[row.code]))
      row.confirmed_by='新浪';
  }
  for(const c of atLimit){
    const row=primary.zb.get(c),q=quotes[c];
    const src=thsConfirmed.has(c)?'同花顺':sinaUnsealed(book.get(c),q.price)?'新浪':null;
    if(!src){primary.zb.delete(c);issue('zb',c,'涨停价有卖盘，缺独立复核');continue}
    row.unsealed_at_limit=true;
    row.confirmed_by=src;
    audit.notes.push(q.name+'（'+c+'）收于涨停价 '+q.price.toFixed(2)+' 元，卖一仍有挂单。东财、腾讯与'+src+'复核后计入炸板。');
  }
  for(const kind of pools){
    const b=alternatives[kind],pending=unresolved(kind);
    let complete=!!result[kind]&&!pending.length;
    if(!complete&&b?.verified===true){
      const alt=new Map(b.rows.map(x=>[x.code,x]));
      const same=[...primary[kind]].every(([c,x])=>alt.has(c)&&
        (kind!=='zt'||alt.get(c).lbc===x.lbc));
      const usable=alt.size===b.rows.length&&b.rows.every(r=>shsz.test(r.code)&&
        !pools.some(k=>k!==kind&&primary[k].has(r.code))&&
        (!r.unsealed_at_limit||primary[kind].get(r.code)?.unsealed_at_limit||r.confirmed_by==='新浪'));
      if(usable&&same){
        for(const [code,row] of alt)if(!primary[kind].has(code))primary[kind].set(code,row);
        for(const i of pending){
          if(!i.code||!alt.has(i.code)&&!(i.reason==='无成交且无封板时间'&&!quotes[i.code]))continue;
          i.resolved=true;i.confirmed_by=b.source;audit.repaired++;
        }
        complete=!unresolved(kind).length;
        audit.sources[kind]=(result[kind]?'东方财富 + ':'')+b.source;
      }
    }
    const received=stamp(observed());
    if(!complete&&samples[kind]?.length){
      // Never resolve an isolated issue or mark a pool complete using a
      // quote-derived sample. The archive and release gates require ok=true.
      let count=0;
      for(const code of samples[kind]){
        const row=researchQueueRow(code,quotes[code],book.get(code),day,received);
        if(row){primary[kind].set(code,row);count++}
      }
      const label=kind==='zt'?'涨停':'跌停';
      const note=label+'双源样本 '+count+'/'+samples[kind].length+' 只，腾讯与新浪核对收盘盘口。全池、封板时间及身位待核，仅供观察。';
      if(count)audit.sources[kind]=(result[kind]?'东方财富 + ':'')+'腾讯与新浪样本';
      audit.notes.push(note);
      errors[kind]=note;
    }
    snap[kind]=[...primary[kind].values()];
    const note=complete?audit.sources[kind]+'，时间为实际采集时间':errors[kind]||'部分明细隔离，待独立行情复核';
    health['market.'+kind]=status(complete,snap[kind].length,complete?snap[kind].length:null,note,null,received);
    for(const row of snap[kind]){
      const q=quotes[row.code];
      if(!q)continue;
      q.industry=q.industry||row.industry||null;
      q.pool=kind;q.lbc=row.lbc;
      row.conflict=q.conflict=!!((kind==='zt'&&((q.limit>0&&q.price!==q.limit)||q.price!==row.price))||
        (kind==='zb'&&q.price===(q.limit||row.limit)&&!row.unsealed_at_limit)||
        (kind==='dt'&&q.lower>0&&q.price!==q.lower));
    }
  }
  snap.at=stamp(observed());
  if(day!==snap.at.slice(0,10)||phaseOf(snap.at)!==phaseOf(at))throw Error('备用采集跨交易时段');
  const numberOfPools=pools.filter(k=>health['market.'+k].ok).length;
  health.market=status(numberOfPools===3,numberOfPools,3,'沪深涨停、炸板、跌停专题');
  if(!entries.length)throw Error('无本交易时段的有效个股报价');
  if(reserve && remaining>0 && observed()-started<9400){
    await fillCloudFlows(snap,meta,Math.min(remaining,reserve)).catch(()=>{});
  }
  return snap;
}

// Pure point-in-time port of live_analytics, relay_focus and decision_review.
// All research is separate from execution. Historical arrays are chronological.
function analyzeCloud(raw, days = [], trail = []) {
  const num = Number.isFinite;
  const n = (x, fallback = 0) => num(x) ? x : fallback;
  const round = (x, digits = 3) => num(x) ? Number(x.toFixed(digits)) : null;
  const pct = (x, y) => num(x) && num(y) && y > 0 ? round(100 * x / y) : null;
  const change = (p, base) => p > 0 && base > 0 ? pct(p - base, base) : null;
  const sum = xs => xs.reduce((s, x) => s + n(x), 0);
  const avg = xs => { const a = xs.filter(num); return a.length ? round(sum(a) / a.length) : null; };
  const fmt = x => num(x) ? (x > 0 ? '+' : '') + x.toFixed(2) + '%' : '待核';
  const array = xs => Array.isArray(xs) ? xs : [];
  const unique = xs => [...new Set(xs.filter(Boolean))];
  const by = key => (a, b) => {
    const x = key(a), y = key(b);
    for (let i = 0; i < x.length; i++) {
      if (x[i] < y[i]) return -1;
      if (x[i] > y[i]) return 1;
    }
    return 0;
  };
  const boards = ['主板','创业板','科创板','北交所'];
  function board(c) {
    if (typeof c !== 'string' || !/^\d{6}$/.test(c)) return null;
    if (/^(00[0-3]|60[0135])/.test(c)) return boards[0];
    if (/^30[0-2]/.test(c)) return boards[1];
    if (/^68[89]/.test(c)) return boards[2];
    return /^(4|8|92)/.test(c) ? boards[3] : null;
  }
  const main = c => board(c) === boards[0];
  // A frame usually contains thousands of quotes sharing just a few source seconds.
  const stamps = new Map(), localTimes = new Map();
  const stamp = x => {
    if (typeof x !== 'string') return NaN;
    if (!stamps.has(x)) stamps.set(x,/(?:[+-]\d\d:\d\d|Z)$/.test(x) ? Date.parse(x) : NaN);
    return stamps.get(x);
  };
  const local = ms => {
    if (!num(ms)) return '';
    if (!localTimes.has(ms)) localTimes.set(ms,new Date(ms+28800000).toISOString().slice(0,19));
    return localTimes.get(ms);
  };
  const clock = ms => Number(local(ms).slice(11).replaceAll(':',''));
  function seconds(t) {
    if (!Number.isInteger(t) || t < 91500 || t > 150059 || (t > 113000 && t < 130000) ||
        t % 100 >= 60 || Math.floor(t / 100) % 100 >= 60) return null;
    return Math.floor(t / 10000) * 3600 + Math.floor(t / 100) % 100 * 60 + t % 100 - (t >= 130000 ? 5400 : 0);
  }
  const now = stamp(raw?.at), day = raw?.date, hhmmss = clock(now);
  const dateOf = ms => local(ms).slice(0,10);
  function fresh(x, age, ref = now) {
    const t = stamp(x);
    if (!num(t) || !num(ref) || t > ref || dateOf(t) !== day) return false;
    const h = clock(ref);
    if (h >= 150000) return clock(t) >= 150000;
    if (h >= 113000 && h < 130000) return clock(t) >= 113000;
    if (h >= 130000 && clock(t) < 130000) return false;
    return ref - t <= age * 1000;
  }
  const blank = {
    regime:{stage:'待核',reason:'快照日期或时区缺失',counterevidence:'等待有效报价',up:null,down:null,
      seal_rate:null,high:null,history:[],boards:{},feedback:{},pool_conflicts:[],height_conflicts:[]},
    cores:{emotion:null,space:null,trend:null}, core_evidence:{},hot:[],roles:{},details:{},tiers:[],other_tiers:[],
    industries:[],themes:[],events:[],signals:[],focus:{},business:{},
    research:{benchmark:null,paths:{active:[],repair:[],expansion:[],trend:[]},peers:[],ranking:[],research_only:true}
  };
  if (!num(now) || dateOf(now) !== day || (raw.phase === 'closed' && hhmmss < 150000)) return blank;
  const closed = raw.phase === 'closed';
  const healthy = (s, key) => s.health?.[key]?.ok !== false;
  const index = rows => Object.fromEntries(array(rows).filter(x => board(x?.code)).map(x => [x.code,x]));
  const exists = (s, key) => Array.isArray(s?.[key]) && s[key].every(x => board(x?.code)) &&
    new Set(s[key].map(x => x.code)).size === s[key].length;
  const levelOK = s => exists(s,'zt') && s.zt.every(r => Number.isInteger(r.lbc) && r.lbc > 0);
  const levelsOf = s => Object.fromEntries(s.zt.map(r => [r.code,r.lbc]));
  // Never substitute an earlier archive for the immediately preceding session.
  const archives = new Map();
  const repeats = new Set();
  for (const d of array(days)) {
    if (!d || !/^\d{4}-\d{2}-\d{2}$/.test(d.date) || d.date >= day) continue;
    if (archives.has(d.date)) repeats.add(d.date);
    archives.set(d.date,d);
  }
  const holidays = new Set('01-01 01-02 02-16 02-17 02-18 02-19 02-20 02-23 04-06 05-01 05-04 05-05 06-19 09-25 10-01 10-02 10-05 10-06 10-07'.split(' '));
  function priorDay(d) {
    const t = new Date(d + 'T00:00:00Z');
    do t.setUTCDate(t.getUTCDate() - 1);
    while ([0,6].includes(t.getUTCDay()) || (t.getUTCFullYear() === 2026 && holidays.has(t.toISOString().slice(5,10))));
    return t.toISOString().slice(0,10);
  }
  const prior = [];
  for (let i = 0, cursor = day; i < 20; i++) {
    const expected = priorDay(cursor);
    if (!i && raw.previous && (raw.previous >= day || (day.startsWith('2026-') && raw.previous !== expected))) break;
    const d = archives.get(!i && raw.previous || expected);
    if (!d || repeats.has(d.date) || d.market_closed === false || d.pool_conflict ||
        !levelOK(d) || !healthy(d,'market.zt') || d.zt.some(r => array(d.zb).some(x => x?.code === r.code) ||
          array(d.dt).some(x => x?.code === r.code))) break;
    prior.push({...d,levels:levelsOf(d)});
    cursor = d.date;
  }
  const prev = prior[0]?.levels;
  const history = array(trail).filter(r => dateOf(stamp(r?.at)) === day && stamp(r.at) < now)
    .sort((a,b) => stamp(b.at) - stamp(a.at)).map(s => ({...s,ztMap:index(s.zt),zbMap:index(s.zb)}));
  const valid = {}, pools = {};
  for (const k of ['zt','zb','dt']) {
    const h = raw.health?.['market.'+k];
    valid[k] = exists(raw,k) && healthy(raw,'market.'+k) &&
      (h?.count == null || h.count === raw[k].length) && (!h?.received || fresh(h.received,90)) &&
      raw[k].every(x => !(x.received || x.at) || fresh(x.received || x.at,90));
    pools[k] = valid[k] ? index(raw[k]) : {};
  }
  const {zt,zb,dt} = pools;
  const overlaps = Object.keys(zt).filter(c => zb[c] || dt[c]);
  if (overlaps.length) valid.zt = valid.zb = false;
  if (!levelOK(raw) || Object.values(zt).some(r => [r.first_seal,r.last_seal].some(t =>
      t != null && (!seconds(t) || t > hhmmss)) || r.first_seal > r.last_seal)) valid.zt = false;
  const quotes = {};
  for (const [c,x] of Object.entries(raw.quotes || {})) {
    if (board(c) && x && !x.stale && num(x.pct) && num(x.price) && x.price > 0 && fresh(x.at,90)) quotes[c] = x;
  }
  const Q = c => quotes[c] || {};
  const all = Object.keys(quotes), universe = all.filter(c => board(c) !== '北交所');
  const levels = valid.zt ? levelsOf(raw) : {};
  const mismatch = Object.keys(levels).filter(c => prev && levels[c] !== (prev[c] || 0) + 1);
  const conflicts = new Set(overlaps);
  for (const c of Object.keys(zb)) {
    const q=Q(c),r=zb[c];
    if (!(q.limit>0 && q.limit===q.price)) continue;
    const confirmed=raw.phase==='closed' && r.unsealed_at_limit===true &&
      ((['同花顺','新浪'].includes(r.confirmed_by) && r.source==='push2ex.eastmoney.com') ||
       (r.confirmed_by==='新浪' && r.source==='data.10jqka.com.cn')) &&
      r.price===q.price && r.limit===q.limit && q.ask===q.limit && q.ask_size>0 &&
      num(q.bid) && q.bid>=0 && q.bid<q.limit && q.high===q.limit;
    if(!confirmed) conflicts.add(c);
  }
  for (const c of Object.keys(levels)) {
    const q = Q(c);
    if (q.conflict || zt[c].conflict || (q.limit > 0 && q.price !== q.limit) ||
        (zt[c].price > 0 && q.price > 0 && zt[c].price !== q.price)) conflicts.add(c);
  }
  for (const c of [...mismatch,...conflicts]) delete levels[c];
  const conflicted = c => conflicts.has(c) || mismatch.includes(c) || Q(c).conflict;
  const above = q => num(q.vwap) && q.vwap > 0 && q.price >= q.vwap;
  const firm = q => above(q) && q.pct > 0 && num(q.open) && q.open > 0 && q.price >= q.open;
  const count = (k,s = raw) => s === raw ? (valid[k] ? s[k].length : null) : exists(s,k) ? s[k].length : null;
  const highOf = levels => Math.max(0,...Object.keys(levels).filter(main).map(c => levels[c]));
  const breadth = codes => {
    const up = codes.filter(c => Q(c).pct > 0).length, down = codes.filter(c => Q(c).pct < 0).length;
    return {up:codes.length ? up : null,down:codes.length ? down : null,flat:codes.length ? codes.length - up - down : null};
  };
  const cov = raw.coverage || {};
  const complete = !!(universe.length && cov.complete === true && healthy(raw,'universe') &&
    (cov.active == null || cov.active === universe.length) && (cov.count == null || cov.count === universe.length+n(cov.inactive)) &&
    (cov.total == null || cov.total === universe.length + n(cov.inactive)));
  const sampleRatio = cov.total > 0 ? universe.length/cov.total : 0;
  const adequate = complete || (sampleRatio >= .9 && sampleRatio <= 1 && universe.length >= 4000);
  const {up,down,flat} = breadth(universe);
  const on = count('zt'), off = count('zb'), fell = count('dt');
  const seal = num(on) && num(off) ? pct(on,on + off) : null;
  const high = valid.zt ? highOf(levels) : null;
  const feedback = {};
  if (prev) {
    const priorCodes = Object.keys(prev).filter(main), h = highOf(prev);
    const groups = {
      first:priorCodes.filter(c => prev[c] === 1),relay:priorCodes.filter(c => prev[c] >= 2),
      high:priorCodes.filter(c => h >= 2 && prev[c] === h)
    };
    if (exists(prior[0],'zb')) groups.failed = Object.keys(index(prior[0].zb)).filter(main);
    if (prior[1]) groups.broken = Object.keys(prior[1].levels).filter(c => main(c) && prior[1].levels[c] > 1 && !prev[c]);
    for (const [key,codes] of Object.entries(groups)) {
      const rows = codes.filter(c => quotes[c]).map(Q);
      feedback[key] = {codes:codes.sort(),count:codes.length,quoted:rows.length,unquoted:codes.filter(c => !quotes[c]),
        mean_pct:avg(rows.map(q => q.pct)),
        open_pct:avg(rows.map(q => change(q.open,q.preclose))),positive:rows.filter(q => q.pct > 0).length,
        limit_up_count:valid.zt ? codes.filter(c => levels[c]).length : null};
    }
  }
  function promotions(earlier,current) {
    const out = {};
    if (!earlier || !current) return out;
    for (const [c,h] of Object.entries(earlier)) if (main(c)) {
      const tier = out[h] ||= {total:0,promoted:0};
      tier.total++;
      if (current[c] === h + 1) tier.promoted++;
      tier.rate = pct(tier.promoted,tier.total);
    }
    return out;
  }
  const daily = prior.slice(0,4).map((d,i) => {
    const counts = d.breadth || d;
    const u = count('zt',d),b = count('zb',d);
    let rising = null;
    if ([counts.up,counts.down,counts.flat].every(num)) rising = pct(counts.up,counts.up + counts.down + counts.flat);
    return {date:d.date,up:counts.up??null,down:counts.down??null,limit_up:u,limit_down:count('dt',d),
      broken_seal:b,seal_rate:num(b) ? pct(u,u+b) : null,high:highOf(d.levels),rising_pct:rising,
      amount:d.turnover?.today??null,promotion:promotions(prior[i+1]?.levels,d.levels),intraday:false};
  }).reverse();
  const rising = adequate ? pct(up,universe.length) : null;
  const amount = raw.turnover?.today;
  const changePct = raw.turnover?.minute ? change(amount,raw.turnover.yesterday) :
    closed ? change(amount,prior[0]?.turnover?.today) : null;
  daily.push({date:day,up,down,limit_up:on,broken_seal:off,limit_down:fell,high,seal_rate:seal,
    amount:amount??null,promotion:promotions(prev,valid.zt ? levels : null),intraday:!closed,rising_pct:rising});
  const promoted5 = {};
  const linked5 = valid.zt && prior.length >= 5 && !mismatch.length && !conflicts.size &&
    prior.slice(0,4).every((s,i) => s.zt.every(r => r.lbc === (prior[i+1].levels[r.code] || 0) + 1));
  if (linked5) {
    for (const d of daily) for (const [h,v] of Object.entries(d.promotion)) {
      const base = promoted5[h] ||= {total:0,promoted:0};
      base.total += v.total;
      base.promoted += v.promoted;
      base.rate = pct(base.promoted,base.total);
    }
  }
  const relay = feedback.relay, returns = [feedback.first?.mean_pct,relay?.mean_pct].filter(num);
  let stage = '待核';
  const indicators = [];
  if (num(rising) && num(seal) && num(fell) && num(relay?.mean_pct) && relay.quoted >= .8 * relay.count) {
    if (rising < 40 && relay.mean_pct < 0 && (fell >= on || seal < 55)) stage = '退潮';
    else if (rising >= 60 && relay.mean_pct > 0 && seal >= 60) stage = '普涨';
    else if (rising < 50 && relay.mean_pct > 0 && seal >= 60) stage = '局部进攻';
    else stage = '分歧';
  }
  // The closing five-day comparison is not applied to intraday partial turnover.
  let phase = '待核';
  if (closed && complete && linked5 &&
      returns.length && Object.values(feedback).every(g => g.count === g.quoted) &&
      daily.every(d => d.amount > 0 && [d.limit_up,d.limit_down,d.seal_rate,d.rising_pct].every(num))) {
    const past = daily.slice(0,-1), y = past.at(-1);
    const rates = past.map(d => d.seal_rate).sort((a,b) => a-b);
    const stronger = seal >= (rates[1] + rates[2]) / 2, low = Math.min(...returns);
    if (rising < 50 && fell >= on && low < 0) phase = '冰点';
    else if (rising < 50 && low < 0 && (!stronger || fell > y.limit_down || high < y.high)) phase = '退潮';
    else if (rising > 50 && low > 0 && stronger && past.every(d => on > d.limit_up && rising >= d.rising_pct)) phase = '高潮';
    else if (rising > 50 && y.rising_pct <= 50 && low > 0 && fell < y.limit_down) phase = '修复';
    else if (rising > 50 && y.rising_pct > 50 && low > 0 && num(relay?.mean_pct) && stronger && on >= y.limit_up && high >= y.high) phase = '主升';
    else phase = '分歧';
    stage = phase;
    indicators.push('五日对照，前四日封板率中位数 ' + ((rates[1]+rates[2])/2).toFixed(1) + '%');
  }
  if (num(up)) indicators.push((complete ? '沪深' : '已取样本') + '上涨 ' + up + ' 家、下跌 ' + down + ' 家');
  if (num(seal)) indicators.push('封板率 ' + seal.toFixed(1) + '%');
  if (num(changePct)) indicators.push((closed ? '两市成交环比 ' : '同刻成交额 ') + fmt(changePct));
  if (!complete) indicators.push('覆盖待核');
  if (!prev) indicators.push('昨日完整梯队缺档');
  if (!Object.values(valid).every(Boolean)) indicators.push('涨跌停池或炸板池待核');
  if (mismatch.length || conflicts.size) indicators.push('身位或报价冲突单列');
  const labels = {first:'首板',relay:'连板',failed:'炸板',broken:'断板',high:'高标'};
  const contrasts = Object.entries(feedback).filter(([,g]) => num(g.mean_pct)).sort((a,b) => a[1].mean_pct - b[1].mean_pct);
  const counter = ['退潮','冰点'].includes(stage) ? contrasts.at(-1) : contrasts[0];
  const regime = {stage,phase,reason:indicators.join('，'),up,down,flat,seal_rate:seal,high,limit_up:on,limit_down:fell,
    broken_seal:off,history:daily,feedback,boards:{},complete,sampled:!complete,previous:prior[0]?.date??null,turnover_change:changePct,
    counterevidence:counter ? '昨' + labels[counter[0]] + '今日均幅 ' + fmt(counter[1].mean_pct) + '（' + counter[1].quoted + '/' + counter[1].count + ' 只）' : '昨日梯队反馈待核',
    height_conflicts:mismatch.sort(),pool_conflicts:[...conflicts].sort(),promotion_5d:promoted5};
  for (const b of boards) {
    const same = c => board(c) === b;
    const codes = all.filter(same);
    const countPool = k => b==='北交所' ? raw.poolAudit?.beijing?.[k]??null :
      valid[k]?Object.keys(pools[k]).filter(same).length:null;
    regime.boards[b] = {...breadth(codes),quoted:codes.length,limit_up:countPool('zt'),limit_down:countPool('dt'),broken_seal:countPool('zb')};
  }
  const historical = {}, ceiling = {'主板':11,'创业板':21,'科创板':21,'北交所':31};
  for (const d of prior.slice(0,10)) for (const [c,h] of Object.entries(d.levels)) {
    const r = historical[c] ||= {count:0,height:0};
    r.count++; r.height = Math.max(h,r.height);
  }
  function opened(s,c) {
    const r = s.zbMap[c];
    if (!r || s.ztMap[c] || r.conflict || !healthy(s,'market.zb') || !healthy(s,'market')) return null;
    const seen = s.health?.['market.zb']?.received || r.received || r.at;
    if (!fresh(seen,75,stamp(s.at)) || (r.limit > 0 && r.price >= r.limit)) return null;
    const q = s.quotes?.[c];
    if (q && (!q.at || fresh(q.at,10,stamp(seen))) && (q.conflict || (q.limit > 0 && q.price >= q.limit))) return null;
    return seen;
  }
  const details = {},tiers = [],other_tiers = [];
  const strengthKey = c => [seconds(zt[c]?.first_seal) || 99999,n(zt[c]?.zbc,999),
    seconds(zt[c]?.last_seal) || 99999,-n(zt[c]?.fund),c];
  const supportKey = c => [+!details[c].turnover_visible,+(details[c].pattern !== '分歧收回'),
    -n(details[c].rebound_pct),-n(Q(c).amount),...strengthKey(c)];
  const byIndustry = new Map(),failedByIndustry = new Map();
  const industry = c => zt[c]?.industry || zb[c]?.industry || Q(c).industry;
  for (const c of Object.keys(levels)) {
    const tag = industry(c);
    if (tag) {
      if (!byIndustry.has(tag)) byIndustry.set(tag,[]);
      byIndustry.get(tag).push(c);
    }
  }
  if (valid.zb) for (const c of Object.keys(zb)) {
    const tag = industry(c);
    if (tag) failedByIndustry.set(tag,1 + (failedByIndustry.get(tag) || 0));
  }
  for (const [c,height] of Object.entries(levels)) {
    const q = Q(c), r = zt[c], p = q.price, o = q.open, l = q.low;
    const measured = l > 0 && l <= Math.min(p,o) && Math.max(p,o) <= q.high;
    const fixed = measured && p === o && o === l && l === q.high;
    const gap = change(o,q.preclose), pull = measured ? pct(o-l,o) : null;
    const pattern = !measured ? '量价待核' : fixed ? '一字' : pull >= 2 && p > o ? '分歧收回' : p > o ? '主动走强' : '高位换手';
    const blocked = (q.ask === 0 || (q.ask > 0 && q.ask_size === 0)) && q.bid_size > 0 && q.bid === p && p === q.limit;
    const turn = measured && !fixed && n(q.hs,r.hs) > 0 && !conflicted(c) && q.high > l;
    let old, lastOpen = null;
    for (const s of history) {
      if (s.ztMap[c]) {
        if (!lastOpen && healthy(s,'market.zt')) old = s.ztMap[c];
        break;
      }
      const seen = opened(s,c);
      if (!seen || !seconds(r.last_seal) || clock(stamp(seen)) > r.last_seal) break;
      lastOpen = seconds(clock(stamp(seen)));
    }
    const sealSeconds = seconds(r.last_seal), endTime = r.received || r.at;
    const relock = lastOpen && sealSeconds >= lastOpen ? sealSeconds - lastOpen : null;
    const delta = old && r.source && r.source === old.source && num(r.fund) && num(old.fund) &&
      (endTime ? endTime !== (old.received || old.at) : r.fund !== old.fund) ? round(r.fund - old.fund,2) : null;
    const notes = [pattern];
    if (gap >= 5) notes.push('高开至少5%');
    if (blocked) notes.push('封死无卖盘，当前买不到');
    else if (!(q.ask > 0 && q.ask_size > 0)) notes.push('卖盘待核');
    const peerCount = Math.max(0,(byIndustry.get(industry(c))?.length || 0) - 1);
    const risk = r.zbc >= 2 ? '反复开板 ' + r.zbc + ' 次' : r.last_seal >= 143000 ? '尾盘才封稳，隔夜承接待核' :
      !turn ? '换手承接未验证' : !peerCount ? '行业内尚无其他确认涨停' : '同业涨停尚不能验证同一题材';
    const lastAmount = closed ? prior[0]?.quotes?.[c]?.amount : q.yesterday_amount_same_time;
    const rebound = measured ? change(p,l) : null;
    details[c] = {
      height,first_seal:r.first_seal??null,last_seal:r.last_seal??null,open_count:r.zbc??null,pattern,
      rebound_pct:rebound,low_to_close_pct:rebound,pullback_pct:pull,fund:r.fund??null,seal_delta:delta,
      relock_seconds:relock,relock_lower_bound:relock !== null,blocked,turnover_visible:turn,open_pct:gap,
      open_to_close_pct:change(p,o),amount_ratio:lastAmount > 0 && q.amount > 0 ? round(q.amount/lastAmount) : null,
      appearances:historical[c]?.count || 0,reason:notes.join('，'),counterevidence:risk,
      invalidation:'回封失败或板块中军失守均价，取消观察',leading_metrics:[],review:false
    };
  }
  for (const b of boards) {
    const yesterday = Object.keys(prev || {}).filter(c => board(c) === b);
    const current = Object.keys(levels).filter(c => board(c) === b && levels[c] >= 2);
    const heights = unique([...yesterday.map(c => prev[c]+1),...current.map(c => levels[c])]).sort((a,b) => b-a);
    for (const height of heights) {
      const targets = yesterday.filter(c => prev[c] === height-1).sort();
      const members = current.filter(c => levels[c] === height);
      const promoted_codes = targets.filter(c => levels[c] === height);
      const missing = [], failed = [];
      for (const c of targets) if (!promoted_codes.includes(c)) {
        const q = Q(c);
        const unknown = !valid.zt || zt[c] || !num(q.pct) || conflicted(c) || (q.limit > 0 && q.price === q.limit);
        (unknown ? missing : failed).push(c);
      }
      const promoted = valid.zt && prev ? promoted_codes.length : null, total = prev ? targets.length : null;
      const strength = [...members].sort(by(strengthKey)), support = [...members].sort(by(supportKey));
      for (const metric of ['open_to_close_pct','low_to_close_pct','amount_ratio']) {
        if (members.length < 2 || members.some(c => !num(details[c][metric]))) continue;
        const best = Math.max(...members.map(c => details[c][metric]));
        for (const c of members) if (details[c][metric] === best) details[c].leading_metrics.push(metric);
      }
      for (const c of members) {
        const d = details[c];
        d.strength_rank = strength.indexOf(c)+1;
        d.support_rank = support.indexOf(c)+1;
        d.industry_peers = (byIndustry.get(industry(c)) || []).filter(x => x !== c).sort();
        d.review = d.leading_metrics.includes('amount_ratio') && d.leading_metrics.length >= 2 &&
          d.open_to_close_pct > 0 && d.rebound_pct > 0 && d.turnover_visible;
      }
      (b === boards[0] ? tiers : other_tiers).push({board:b,height,promoted,total,promoted_codes,
        rate:pct(promoted,total),strength,support,missing,failed,complete:!missing.length && promoted !== null});
    }
  }
  // Trend and low-position evidence require five full preceding trading days, with no forward fill.
  const five = prior.slice(0,5);
  const totals = five.map(s => sum(Object.values(s.quotes || {}).map(q => q?.amount)));
  const curve = {}, liquidDays = {}, shapes = {};
  if (five.length === 5) for (const c of universe) {
    let growth = 1, passes = 0;
    for (let i = 0; i < five.length; i++) {
      const q = five[i].quotes?.[c];
      if (!num(q?.pct) || Math.abs(q.pct) > ceiling[board(c)] || !(q.amount > 0)) { growth = null; break; }
      growth *= 1 + q.pct / 100;
      if (totals[i] > 0 && q.amount > totals[i] * .0003) passes++;
    }
    if (growth !== null) { curve[c] = round((growth - 1) * 100); liquidDays[c] = passes; }
  }
  function minuteShape(points) {
    let first = null, touch = null, rise = null, last;
    for (const item of array(points)) {
      if (!Array.isArray(item)) continue;
      const [minute,price,vwap] = item;
      const m = String(minute).replace(':','').padStart(4,'0');
      if (!/^\d{4}$/.test(m) || !seconds(+m*100) || +m < 930 || +m*100 > hhmmss || !(price > 0 && vwap > 0)) continue;
      if (last && m <= last.m) return [];
      if (!first && price > vwap && (!last || last.p <= last.vwap)) first = m;
      if (first && last) {
        if (touch === null && last.p > last.vwap*1.003 && price <= vwap*1.003) touch = price >= vwap ? m : false;
        else if (touch && price < vwap) touch = false;
        else if (touch && !rise && price > last.p && price > vwap) rise = m;
      }
      last = {m,p:price,vwap};
    }
    return [first,touch || null,touch ? rise : null];
  }
  for (const [c,pts] of Object.entries(raw.minutes || {})) if (quotes[c]) shapes[c] = minuteShape(pts);
  function lowObservations(members,move) {
    const sorted = members.filter(c => num(curve[c])).sort(by(c => [curve[c],c]));
    if (!num(move) || sorted.length < Math.max(3,.8*members.length)) return [[],{}];
    const info = {}, times = members.map(c => shapes[c]?.[0]).filter(Boolean);
    for (const c of sorted.slice(0,Math.floor(sorted.length/3))) {
      const q = Q(c);
      if (!firm(q) || q.pct <= move || conflicted(c)) continue;
      const [first=null,test=null,rise=null] = shapes[c] || [];
      const earlier = !!first && times.filter(t => t > first).length > (members.length-1)/2;
      const amount_ratio = closed ? pct(q.amount,prior[0]?.quotes?.[c]?.amount) :
        pct(q.today_amount_same_time,q.yesterday_amount_same_time);
      const verified = !!(earlier && rise && amount_ratio > 100);
      info[c] = {return5:curve[c],first,test,rise,earlier,amount_ratio,verified,
        note:verified ? '同刻量增、领先且回踩守住' : '观察，待验同刻量增、领先与首次回踩承接'};
    }
    const picks = Object.keys(info).sort(by(c => [+!info[c].verified,info[c].first || '9999',-Q(c).pct,c])).slice(0,3);
    return [picks,Object.fromEntries(picks.map(c => [c,info[c]]))];
  }
  function flowDelta(r,before,minutes) {
    if (!r.source || !num(r.flow) || !fresh(r.at,100)) return null;
    const t = stamp(r.at);
    let best = 46000, delta = null;
    for (const old of before) {
      const a = stamp(old.at);
      if (!(a < t) || dateOf(a) !== day || old.source !== r.source || old.name !== r.name ||
          !num(old.flow) || (clock(a) < 120000 && clock(t) >= 120000)) continue;
      const gap = Math.abs(t-a-minutes*60000);
      if (gap < best) { best = gap; delta = round(r.flow-old.flow,2); }
    }
    return delta;
  }
  function lineState(reliable,move,breadth,above,r,f5,f15,position,rising) {
    if (!reliable || ![move,breadth,above].every(num)) return ['观察','补齐成分、分时均价与涨跌分布'];
    if (move < 0 && breadth < 35 && above < 40) return ['退潮','能否收回均价且上涨面回到一半'];
    if (move <= 0 || breadth < 55 || above < 50) return ['分歧','龙头守均价且中军同步转强才看修复'];
    if (f5 < 0 && f15 < 0) return ['分歧','近 5、15 分钟净流出，观察中军承接'];
    if (num(position) && position < 35 && rising && f15 > 0) return ['低位扩散','近 15 分钟净额转负或上涨面不足一半则证伪'];
    if (f5 > 0 && f15 > 0 && r.flow < 0) return ['资金回流','累计仍为净流出，观察中军能否保持在均价上方'];
    return ['局部走强','龙头开板失守、中军跌破均价则放弃扩散假设'];
  }
  const marketAmount = complete ? sum(universe.map(c => Q(c).amount)) : null;
  const marketPct = adequate ? avg(universe.map(c => Q(c).pct)) : null;
  const leaderKey = c => [-n(levels[c]),seconds(zt[c]?.first_seal) || 99999,-n(Q(c).pct),-n(Q(c).amount),c];
  function linesFor(kind) {
    const concept = kind === 'concepts', labels = new Map(), source = new Map(), names = new Map(),before = new Map();
    for (const row of array(raw[kind])) {
      if (!row?.name || (row.at && !fresh(row.at,120))) continue;
      source.set(row.name,row);
      if (row.code) names.set(row.code,row.name);
    }
    const attach = (name,c) => {
      if (typeof name !== 'string' || !name.trim() || ['-','未知','待核','其他'].includes(name) || name.startsWith('BK')) return;
      if (!labels.has(name)) labels.set(name,new Set());
      labels.get(name).add(c);
    };
    for (const c of universe) {
      const q = Q(c);
      for (const k of array(q.board_codes)) if (names.has(k)) attach(names.get(k),c);
      if (concept) for (const tag of array(q.concepts)) attach(names.get(tag) || tag,c);
      // The limit pool truncates many labels at four characters. Group all
      // stocks with the same directory taxonomy, retaining pool tags for scoring.
      else attach(q.industry || industry(c),c);
    }
    for (const [name,s] of source) for (const c of array(s.members)) if (quotes[c] && board(c) !== '北交所') attach(name,c);
    for (const name of labels.keys()) if (!source.has(name)) source.set(name,{name});
    for (const s of history) for (const row of array(s[kind])) {
      if (!row?.code || !(stamp(row.at) <= stamp(s.at))) continue;
      if (!before.has(row.code)) before.set(row.code,[]);
      before.get(row.code).push(row);
    }
    const positions = new Map();
    if (prior.length === 20) for (const d of [...prior].reverse()) {
      const market = array(d.indexes).find(x => x.name === '上证指数')?.pct;
      if (!num(market) || market <= -100) break;
      for (const row of array(d[kind])) {
        if (!num(row?.pct) || row.pct <= -100 || names.get(row.code) !== row.name) continue;
        if (!positions.has(row.code)) positions.set(row.code,[]);
        const values = positions.get(row.code);
        values.push((values.at(-1) || 1) * (100+row.pct)/(100+market));
      }
    }
    const out = [];
    for (const [name,r] of source) {
      const members = [...(labels.get(name)||[])].sort(), size = members.length;
      const expected = r.up >= 0 && r.down >= 0 && num(r.up) && num(r.down) ? r.up + r.down + n(r.flat) : null;
      const reliable = adequate && size >= 3 && (!expected || (size / expected >= .9 && size / expected <= 1.1));
      const move = num(r.pct) ? r.pct : avg(members.map(c => Q(c).pct));
      const counts = expected == null ? breadth(members) : r;
      const rising = pct(counts.up,expected || size);
      const supported = members.filter(c => firm(Q(c)) && !conflicted(c));
      const leader = unique([...supported,...members.filter(c => levels[c] && !conflicted(c))]).sort(by(leaderKey))[0] || null;
      const anchor = supported.filter(c => c !== leader && Q(c).amount > 0).sort((a,b) => Q(b).amount-Q(a).amount)[0] || null;
      const weak = members.filter(c => Q(c).pct < 0 && !above(Q(c))).sort((a,b) => Q(a).pct-Q(b).pct).slice(0,3);
      const early = supported.filter(c => shapes[c]?.[0]).sort(by(c => [shapes[c][0],...leaderKey(c)])).slice(0,3);
      const [low,low_info] = reliable ? lowObservations(members,move) : [[],{}];
      const covered = members.filter(c => Q(c).vwap > 0), held = pct(covered.filter(c => above(Q(c))).length,covered.length);
      const amount = num(r.amount) ? r.amount : (reliable && sum(members.map(c => Q(c).amount))) || null;
      const flow = num(r.flow) && r.source && fresh(r.at,120) ? r.flow : null;
      const [flow5,flow15,flow30] = [5,15,30].map(m => flowDelta(r,before.get(r.code) || [],m));
      const share5 = [];
      if (reliable && five.length === 5) for (let i=4;i>=0;i--) {
        const values = members.map(c => five[i].quotes?.[c]?.amount).filter(x => x > 0);
        if (values.length < .9*size || !totals[i]) { share5.length = 0; break; }
        share5.push(pct(sum(values),totals[i]));
      }
      const share_rising = share5.length ? share5[4] > share5[0] && share5[4] > avg(share5.slice(0,4)) : null;
      const curve20 = positions.get(r.code);
      const position20 = curve20?.length === 20 ? pct(sum(curve20.slice(0,-1).map(x => x < curve20[19] ? 1 : x === curve20[19] ? .5 : 0)),19) : null;
      const [stage,next_check] = lineState(reliable && covered.length >= size*.8,move,rising,held,r,flow5,flow15,position20,share_rising);
      const verified = complete && reliable && size === expected;
      const strength = size && valid.zt ? members.filter(c => levels[c]).length : null;
      const reason = ['沪深样本 ' + size + ' 只',verified ? '与板块总数一致' : '成分待核',
        concept ? '标签不代表业务已核验' : '', num(strength) ? '样本涨停 ' + strength + ' 只' : '',
        !num(flow) ? '净额待核' : r.sample ? '东财已完成分钟净额样本' : '', share_rising ? '近五日成交占比抬升' : ''].filter(Boolean).join('，');
      out.push({name,code:r.code??null,source:r.source??null,sample:r.sample===true,at:r.at??null,pct:move,up:counts.up,down:counts.down,breadth:rising,
        amount,flow,flow5,flow15,flow30,amount_share:pct(amount,marketAmount),
        excess_pct:num(move) && num(marketPct) ? round(move-marketPct) : null,above_vwap_pct:held,position20,share5,share_rising,
        leader,anchor,leader_name:r.leader || r.head || null,early,low,low_info,laggards:weak,members,stage,next_check,reason,
        verified,eligible_sample:reliable,business_verified:false,limit_up:strength});
    }
    out.sort(by(r => [-n(r.pct,-100),-n(r.flow),r.name]));
    const seen = new Map();
    if (!concept) for (const s of out) if (s.members.length) {
      const key = [s.members.join(','),s.pct,s.amount,s.flow].join('|');
      if (seen.has(key)) s.same_as = seen.get(key);
      else seen.set(key,s.code || s.name);
    }
    return out.sort((a,b) => Number(!!a.same_as) - Number(!!b.same_as));
  }
  const industries = linesFor('sectors'), themes = linesFor('concepts');
  // Identity is decided before any gap, fixed-limit or liquidity filter.
  const lines = industries.filter(s => s.leader && s.pct > 0 && !s.same_as);
  const backed = new Set(lines.filter(s => s.anchor && s.above_vwap_pct >= 50).map(s => s.leader));
  const appearances = c => historical[c]?.count || 0;
  const active = universe.filter(c => main(c) && !conflicted(c) && Q(c).pct > 0 &&
    (levels[c] >= 2 || (appearances(c) >= 2 && firm(Q(c))))).sort(by(c => [
      -(Math.min(5,appearances(c))+Math.min(n(levels[c]),4)),+(details[c]?.pattern !== '分歧收回'),
      +!backed.has(c),-n(Q(c).amount),c]));
  const liquid = universe.filter(c => curve[c] > 0 && firm(Q(c)) && Q(c).amount > 0 &&
    !conflicted(c) && liquidDays[c] >= 3).sort(by(c => [-Q(c).amount,c])).slice(0,20);
  const cores = {
    emotion:active[0] || null, space:tiers.find(t => t.strength.length)?.strength[0] || null,
    trend:[...liquid].sort(by(c => [-curve[c],-Q(c).amount,c]))[0] || null
  };
  const roles = {}, core_evidence = {};
  for (const [key,label] of Object.entries({emotion:'情绪核心',space:'空间核心',trend:'趋势观察'})) {
    const c = cores[key], q = Q(c), d = details[c];
    if (c) roles[c] = [roles[c],label].filter(Boolean).join(' · ');
    const gaps = {emotion:'缺少连板或近期多次涨停且守住开盘价和均价的样本',
      space:'主板严格连板待核',trend:'需连续五日量价、至少三日成交占比达标且当日守住开盘价和均价'};
    const reasons = {
      emotion:'前 ' + Math.min(10,prior.length) + ' 日涨停 ' + appearances(c) + ' 次，' +
        (d ? '当前 ' + d.height + ' 板，' + d.pattern : '今日守住开盘价与均价') + (backed.has(c) ? '，有同行中军呼应' : ''),
      space:'主板最高 ' + d?.height + ' 板，同身位按首封、开板次数及末封排序',
      trend:'前五日复合涨幅 ' + fmt(curve[c]) + '，其中 ' + liquidDays[c] + ' 日成交占比超 0.03%，今日守开盘价与均价'
    };
    const counterevidence = !c ? '证据不足，保留观察' :
      key === 'trend' ? '成交活跃与前五日涨幅不能证实行业超额，须核同线反馈' :
        [d?.counterevidence || '尚未回封',d?.blocked ? '封死买不到' : '',!prev ? '昨日身位待核' : ''].filter(Boolean).join('，');
    core_evidence[key] = {code:c,reason:c ? reasons[key] : gaps[key],counterevidence,
      invalidation:key === 'space' ? '开板后未能回封，或身位核验冲突' : '失守开盘价与均价且同行中军转弱',
      evidence_refs:c ? unique([q.at,zt[c]?.received,...prior.slice(0,key === 'trend' ? 5 : 10)
        .filter(s => key === 'trend' || s.levels[c]).map(s => s.date)]) : []};
  }
  const hot = unique([...Object.values(cores),...active.slice(0,8),...liquid.slice(0,4),
    ...lines.slice(0,10).flatMap(s => [s.leader,s.anchor,s.early[0],s.low[0]]),...tiers.flatMap(t => t.strength),
    ...Object.keys(levels).filter(main)]);

  // decision_review._signals: a discovery score, never a probability or entry approval.
  const routes = {active:'strong_leader',repair:'leader_repair',expansion:'early_expansion',trend:'trend_capacity'};
  const fit = {主升:[10,7,8,7],修复:[7,10,6,7],分歧:[6,9,3,7],高潮:[5,6,3,6],退潮:[2,4,1,4],冰点:[2,4,2,4]};
  const known = c => appearances(c) >= 2 || historical[c]?.height >= 2;
  const strong = universe.filter(c => {
    const q = Q(c);
    return q.pct >= 5 && q.amount >= 3e8 && q.high > 0 && q.price >= q.high*.98 && firm(q);
  });
  const coverage = unique([...Object.keys(zt),...Object.keys(historical).filter(known),...strong]).sort();
  const ranking = [], unpriced = [];
  for (const c of coverage) {
    const q = Q(c), r = zt[c], height = levels[c] || 0;
    const {price:p,open:o,high:h,low:l,preclose:base,amount} = q;
    if (conflicted(c) || (r && !height) || ![p,o,h,l,base,amount].every(x => num(x) && x > 0) ||
        Math.max(p,o) > h || Math.min(p,o) < l) { unpriced.push(c); continue; }
    const one_word = o === h && l === h, open_gap_pct = round((o/base-1)*100,8);
    const drawdown_pct = round((l/o-1)*100,6), rebound_pct = round((p/l-1)*100,6);
    const tested = drawdown_pct <= -2 && p > o;
    const path = !height ? 'trend' : height >= 2 ? tested ? 'repair' : 'active' : known(c) ? 'repair' : 'expansion';
    // Score diffusion only from the day's pool. Directory tags remain useful
    // for browsing, but cannot award theme points to an unsealed trend name.
    const tag = r?.industry, others = (byIndustry.get(tag) || []).filter(x => x !== c);
    const later = others.filter(x => r?.first_seal && r.first_seal < zt[x]?.first_seal).sort();
    const basic_window = main(c) && !one_word && open_gap_pct < 5 && (height ? n(q.hs,r.hs) > 0 : firm(q));
    const parts = {
      identity:Math.min(25,6*Math.min(height,3) + Math.min(10,3*appearances(c)) + 3*(known(c) ? 1 : 0)),
      industry:Math.max(0,Math.min(12,4*others.length)+Math.min(8,4*later.length)-Math.min(6,2*n(failedByIndustry.get(tag)))),
      reversal:round(Math.max(0,Math.min(20,(tested ? rebound_pct : (p/o-1)*100)*1.5))),
      stability:round(height ? Math.max(0,10-2*n(r.zbc))+(r.last_seal > 0 && r.last_seal <= 113000 ? 5 : 0) :
        firm(q) ? Math.max(0,15-300*(1-p/h)) : 0),
      fit:fit[phase]?.[Object.keys(routes).indexOf(path)] || 0,
      liquidity:basic_window ? round(Math.min(10,amount/1e8)) : 0
    };
    ranking.push({code:c,name:q.name,height,route:routes[path],path,parts,score:round(sum(Object.values(parts))),
      amount,main:main(c),basic_window,one_word,open_gap_pct,drawdown_pct,rebound_pct,tested,
      later_industry_codes:later,last_seal:r?.last_seal??null,appearances:appearances(c),research_only:true});
  }
  ranking.sort(by(x => [-x.score,-x.height,-x.amount,x.code]));
  const windowRows = ranking.filter(x => x.basic_window);
  const paths = Object.fromEntries(Object.keys(routes).map(path => [path,windowRows.filter(r => r.path === path).map(r => r.code)]));
  const relays = windowRows.filter(r => r.height >= 2);
  const baseline = [...relays].sort(by(r => [-r.height,r.last_seal || 150001,r.code]))[0];
  const peers = relays.filter(r => r.height === baseline?.height && r !== baseline)
    .sort(by(r => [+!r.tested,-r.rebound_pct,-r.amount,r.code])).map(r => r.code);
  // Parallel research, not a trading role. Never use an auction result, a
  // filing status or the survivors of the execution gate to infer leadership.
  function compareLeaders() {
    const rows = new Map(ranking.map(x => [x.code,x]));
    const context = {revision:'relay-review-v21',research_only:true,leader:null,priority:null,
      order:[],strength:[],reason:'昨日梯队或今日封板证据不全，暂不排序',counterevidence:'补齐同线及公告后再复核'};
    if (!prev || !valid.zt || !valid.zb) return context;
    const facts = new Map();
    const describe = c => {
      if (facts.has(c)) return facts.get(c);
      const d = details[c], x = rows.get(c), q = Q(c), h = levels[c] || 0;
      const group = byIndustry.get(industry(c)) || [];
      const others = group.filter(k => k !== c && main(k) && !conflicted(k) && Q(k).price > 0);
      const followers = others.filter(k => d?.first_seal && zt[k].first_seal > d.first_seal);
      // Do not count the current streak twice. Look for a *separate*
      // appearance in the last ten sessions, outside yesterday's streak.
      const earlier = prior.slice(Math.max(0,h-1),10);
      const extra = earlier.filter(s => s.levels[c] >= 2).length;
      const established = extra > 0;
      const stable = !!(d && seconds(d.last_seal) && d.last_seal < 143000 &&
        Number.isInteger(d.open_count) && d.open_count >= 0 && d.open_count <= 1);
      const recovered = !!(x?.tested && d?.turnover_visible && d.amount_ratio >= 1 &&
        d.open_to_close_pct > 0);
      const repaired = recovered && stable;
      const breadth = others.length > n(failedByIndustry.get(industry(c)));
      const leads = !others.some(k => levels[k] > h);
      const extension = leads && breadth && followers.length >= 2;
      const oldCore = established && (h>0 || (firm(q) && q.pct >= 5 && q.price >= q.high*.98));
      const f = {h,extra,stable,recovered,repaired,breadth,leads,extension,oldCore,followers};
      facts.set(c,f); return f;
    };
    const identity = active.filter(c => levels[c] >= 2 || describe(c).oldCore).sort(by(c => {
      const f=describe(c);
      // An isolated late close may cede one level, not the entire ladder.
      return [-(f.h - Number(!f.stable && !f.breadth)),+!f.repaired,+!f.extension,
        +!f.stable,+!f.breadth,-Math.min(2,f.extra),...strengthKey(c)];
    }));
    const leader = identity[0] || null;
    context.leader = leader;
    context.strength = identity.slice(0,5);
    const highest = Math.max(0,...identity.map(c => describe(c).h));
    const candidates = [], expansion = [], repairs = [];
    for (const x of windowRows) {
      const c=x.code,d=details[c],q=Q(c),f=describe(c);
      if (!d?.turnover_visible || !x.main || !q.name || /ST|退/i.test(q.name) ||
          !seconds(d.last_seal) || !Number.isInteger(d.open_count) || d.open_count<0 ||
          !(q.hs>0) || q.price!==q.high || (q.limit>0 && q.price!==q.limit)) continue;
      // Keep expansion and prior-cycle repairs discoverable, but neither can
      // fill a vacant relay slot by default. A repeat close is not a streak.
      if (f.extension && f.stable) expansion.push(c);
      if (f.oldCore && f.recovered) repairs.push(c);
      const risk = !f.stable;
      // A contested high board can remain the first comparison, provided it
      // reclaimed its open and VWAP on real turnover. Never infer a fill.
      const supported = firm(q) && (f.recovered || f.breadth || d.review);
      if (risk && !supported) continue;
      // An industry tag is only a lead. Real peer affiliations, disclosures
      // and next-session executable quotes are still independently required.
      const same = leader && c!==leader && industry(c) && industry(c)===industry(leader);
      const isLeader = leader===c && f.h>=2;
      const peer = same && f.h>=2 && supported && (f.repaired || f.followers.length>0);
      const contender = f.h>=2 && f.leads && (f.repaired || f.breadth) &&
        (f.h===highest || (f.h===highest-1 && (f.extension || f.oldCore)));
      if (!(isLeader || peer || contender)) continue;
      const route = isLeader?'情绪领涨':peer?'同业换手':'高位竞争';
      const key = [isLeader?0:peer?1:2,+risk,+!f.repaired,+!f.extension,
        -f.h,+!f.breadth,d.open_count,d.last_seal,-Math.min(f.extra,2),c];
      candidates.push({code:c,route,key});
    }
    candidates.sort(by(x=>x.key));
    context.expansion=expansion;
    context.repair=repairs;
    context.order=candidates.map(x=>x.code);
    // Apples-to-apples diagnostic. Order *all* V20 relay names, even on
    // abstention days. Never treat first-in-this-list as an available pick.
    const priorityIndex=new Map(context.order.map((c,i)=>[c,i]));
    context.relay_order=[...relays].sort(by(x=>{
      const f=describe(x.code), d=details[x.code];
      return [priorityIndex.get(x.code)??Infinity,+(x.code!==leader),
        -f.h,+!f.repaired,+!f.extension,+!f.stable,+!f.breadth,
        d.open_count??999,d.last_seal||150001,x.code];
    })).map(x=>x.code);
    const best=candidates[0];
    if (!best) {
      context.reason='前排换手或承接不足，接力留空。首板扩散和反包另看';
      return context;
    }
    const c=best.code,d=details[c],f=describe(c);
    context.priority=c;
    context.reason=best.route+'，'+d.height+' 板，开板 '+d.open_count+' 次，'+
      (f.recovered?'分歧收回且成交额不低于昨日':'末封 '+String(d.last_seal).padStart(6,'0').slice(0,4).replace(/^(..)/,'$1:'))+
      '，同行后封 '+f.followers.length+' 只';
    context.counterevidence=(d.blocked?'当前封死买不到。':'')+(!f.stable?'开板反复或尾封，须复核抛压。':'')+
      '须核实真实同线和公告，次晨同线不跟或价格越界即放弃，不递补';
    return context;
  }
  const leader_review=compareLeaders();
  // Keep the independent comparisons required by the decision review. The
  // first eligible row and the earliest firm close need not be the same stock.
  const challengers = {};
  for (const r of windowRows) {
    const required = challengers[r.code] = {};
    const add = (code,label) => {
      if (code && code !== r.code) (required[code] ||= []).push(label);
    };
    add(paths[r.path][0],'同路径领先');
    add(relays[0]?.code,'可换手连板对照');
    add(baseline?.code,'最高可换手板先封稳基准');
    if (r.height < 2) continue;
    const same = relays.filter(x => x.height === r.height);
    add(same[0]?.code,'同身位领先');
    if (same.length <= 3) for (const x of same) add(x.code,'同层小样本逐只比较');
    add([...same].sort(by(x => [x.last_seal || 150001,x.code]))[0]?.code,'同层先封稳');
    add(same.filter(x => x.tested).sort(by(x => [-x.rebound_pct,-x.amount]))[0]?.code,'同层分歧收回');
  }
  const research = {benchmark:baseline?.code || null,leader_review,paths,peers,challengers,ranking,unpriced,covered_codes:coverage,
    active,liquid,history_days:Math.min(10,prior.length),research_only:true,
    note:'研究分仅用于查漏。窗口只核当日高开、一字与换手等基础条件，未完成公告终检、同题材和次晨验证，不是执行名单。'};

  const focus = {}, events = [], previous = history[0];
  const keyed = new Map(industries.map(s => [s.name,s]));
  if (previous && valid.zt && valid.zb && healthy(previous,'market.zt') && healthy(previous,'market.zb') &&
      now-stamp(previous.at) <= 90000 && ['am','pm','closing'].includes(raw.phase)) {
    const changed = unique([...Object.keys(zt),...Object.keys(zb)]);
    for (const c of changed) {
      const was = previous.ztMap[c], open = previous.zbMap[c];
      const then = was || open, current = zt[c] || zb[c], q = Q(c);
      if (!then || (was && open) || !current?.source || then.source !== current.source ||
          !(q.limit > 0) || conflicted(c) || then.conflict) continue;
      const priorTime = then.received || then.at, at = current.received || current.at;
      if (!fresh(priorTime,90,stamp(previous.at)) || !fresh(at,90) || stamp(priorTime) >= stamp(at)) continue;
      const relocked = open && levels[c] && q.price === q.limit && opened(previous,c) &&
        clock(stamp(priorTime)) <= current.last_seal && current.last_seal <= clock(stamp(at));
      const broken = was && zb[c] && q.price < q.limit;
      if (!relocked && !broken) continue;
      const status = relocked ? '回封' : '开板';
      events.push({key:'pool-'+c+'-'+status,code:c,title:(q.name || c)+' '+status,at,
        note:relocked ? details[c].reason : '从涨停池转入炸板池，当前距涨停 '+fmt(change(q.price,q.limit))});
    }
  }
  const attention = unique([...hot,...coverage,...conflicts,...Object.keys(raw.fast || {}),
    ...[...universe].sort((a,b) => n(Q(b).amount)-n(Q(a).amount)).slice(0,100)]);
  for (const c of attention) {
    if (!quotes[c]) continue;
    const q = Q(c), s = keyed.get(q.industry || industry(c)), above_vwap = n(q.vwap) > 0 ? above(q) : null;
    const excess_pct = num(s?.pct) ? round(q.pct - s.pct,2) : null;
    let label = '观察', reason = '站上均价，等待行业相对强度确认';
    if (conflicted(c)) { label = '口径待核'; reason = '身位、涨停池或报价不符，暂停判断'; }
    else if (above_vwap === false) { label = '跌破均价'; reason = '现价 ' + q.price.toFixed(2) + '，低于均价 ' + q.vwap.toFixed(2); }
    else if (above_vwap === null) { label = '承接待核'; reason = '缺分时均价或有效现价'; }
    else if (firm(q) && excess_pct > 0) {
      label = s.anchor === c ? '中军走强' : '强于行业';
      reason = '跑赢行业 ' + excess_pct.toFixed(2) + ' 个百分点，守住开盘价和分时均价';
    }
    focus[c] = {label,reason,above_vwap,from_high_pct:q.price <= q.high ? change(q.price,q.high) : null,excess_pct};
    const old = previous?.quotes?.[c], t = stamp(q.at);
    if (q.source && q.source === old?.source && old.price > 0 && old.vwap > 0 && above_vwap !== null &&
        fresh(old.at,90,t) && stamp(old.at) < t && above(old) !== above_vwap) {
      const status = above_vwap ? '收回均价' : '跌破均价';
      events.push({key:'vwap-'+c+'-'+status,code:c,title:(q.name || c)+' '+status,at:q.at,
        note:local(t).slice(11)+' 现价 '+q.price.toFixed(2)+'，均价 '+q.vwap.toFixed(2)});
    }
  }
  for (const s of lines.slice(0,15)) if (s.flow5 > 0 && s.flow15 < 0) {
    events.push({key:'flow-'+s.code,title:s.name+' 净额回升',at:s.at,note:'近 5 分钟转正，15 分钟仍净流出，观察能否延续'});
  }
  // Record at most one point-in-time research trigger per sample, even if sealed and unbuyable.
  const signals = [];
  if (['am','pm'].includes(raw.phase) && !raw.reconstructed && previous && now-stamp(previous.at) <= 75000 &&
      complete && Object.values(valid).every(Boolean) && healthy(raw,'market.sectors') && healthy(raw,'fast') &&
      ((hhmmss >= 93000 && hhmmss <= 113000) || (hhmmss >= 130000 && hhmmss < 145000))) {
    const style = hhmmss < 143500 ? 'repair' : 'pullback';
    const timely = c => Q(c).source && !conflicted(c) && firm(Q(c)) && fresh(Q(c).at,10);
    for (const s of lines) {
      if (!s.eligible_sample || s.breadth < 50 || s.above_vwap_pct < 50 || !fresh(s.at,60)) continue;
      const c = style === 'repair' ? s.leader : s.anchor, q = Q(c);
      if (!main(c) || !timely(c) || !timely(s.leader)) continue;
      const peers = s.members.filter(k => k !== c && timely(k));
      if (peers.length < 2) continue;
      let trigger = {}, reason;
      if (style === 'repair') {
        const r = zt[c], seen = opened(previous,c), received = raw.health?.['market.zt']?.received || r?.received || r?.at;
        if (!r || !seconds(r.first_seal) || !seconds(r.last_seal) || r.last_seal <= r.first_seal ||
            !fresh(seen,75) || !fresh(received,75) || stamp(received) <= stamp(seen) ||
            !(r.first_seal <= clock(stamp(seen)) && clock(stamp(seen)) <= r.last_seal && r.last_seal <= clock(stamp(received))) ||
            clock(stamp(q.at)) < r.last_seal || !(levels[c] >= 2) || r.zbc !== 1 || q.price !== q.limit) continue;
        trigger = {open_observed_at:seen,last_seal:r.last_seal,seal_received_at:received};
        reason = '行业连板前排首次开板后回封，至少两只同行红盘守均价';
      } else {
        const [,touch,bounce] = shapes[c] || [], t = seconds(+bounce*100);
        if (!touch || !t || touch < '1435' || seconds(hhmmss)-t > 90 || !(s.flow5 > 0 && s.flow15 > 0) ||
            !healthy(raw,'minutes.quotes') || q.price <= q.vwap) continue;
        reason = '行业近 5、15 分钟净流入，容量股尾盘首次回踩均价后回升';
      }
      signals.push({code:c,style,at:raw.at,reason,peers,...trigger,source:q.source,quote_at:q.at,ask:q.ask,ask_size:q.ask_size,
        scope:s.name+' · 主板研究',research_only:true,invalid_price:q.vwap,
        exit_rule:'仅作研究。无可见卖盘不推定买入，次交易日按可见买盘模拟退出，无可见买盘则顺延'});
      break;
    }
  }
  return {regime,cores,core_evidence,hot,roles,tiers,other_tiers,details,industries,themes,events,signals,focus,business:{},
    research,note:research.note};
}

function relayRelated22(z,c,board) {
 const a=z.analysis,d=a.details[c],b=board.get(c);
 return (d.industry_peers||[]).filter(k=>k!==c&&board.has(k)&&a.details[k]&&
  b.industry&&board.get(k).industry===b.industry&&!/ST|退/i.test(z.quotes[k]?.name||'')&&
  z.quotes[k]?.price>0&&!z.quotes[k].conflict&&!z.quotes[k].stale)
  .sort((k,j)=>board.get(j).lbc-board.get(k).lbc||board.get(k).first_seal-board.get(j).first_seal||k.localeCompare(j));
}
// D only. A leader can be visible and untradeable. Keep this independent of
// official nominations, the disclosure queue, D+1 returns and the frozen plan.
function relayStudy22(z) {
 const a=z.analysis, r=a?.research, v=r?.leader_review;
 const study={revision:'relay-entry-v22',day:z.date,research_only:true,leader:v?.leader||null,
  turnover_height:null,items:[],reason:'收盘、前日梯队或涨停池待核'};
 if(z.phase!=='closed'||z.closedVerified===false||!v?.research_only||!Array.isArray(v.relay_order))return study;
 const pool=new Set(v.relay_order), board=new Map(z.zt.map(x=>[x.code,x]));
 const rows=r.ranking.filter(x=>pool.has(x.code)&&x.main&&x.basic_window&&!x.one_word&&x.height>=2&&
   x.open_gap_pct!=null&&x.open_gap_pct<5&&!/ST|退/i.test(x.name));
 // Do not let attrition due to unsatisfactory support/filings promote a lower name.
 const top=study.turnover_height=Math.max(0,...rows.map(x=>x.height));
 const compare=(x,y)=>{for(let i=0;i<x.key.length;i++){
  if(x.key[i]!==y.key[i])return x.key[i]<y.key[i]?-1:1;
 }return 0};
 const options=[];
 for(const x of rows) {
  const c=x.code,d=a.details[c],q=z.quotes[c],b=board.get(c);
  if(!b||!q||!d?.turnover_visible||q.stale||q.conflict||b.conflict||b.lbc!==x.height||
   ![q.price,q.preclose,q.open,q.low,q.vwap,q.amount,b.hs??q.hs,d.first_seal,d.last_seal].every(n=>Number.isFinite(n)&&n>0)||
   q.price!==q.high||q.price<q.vwap||q.price<=q.open||q.low>q.open||q.open*100>=q.preclose*105-1e-7||
   (q.limit>0&&q.price!==q.limit)||!Number.isInteger(d.open_count)||d.open_count<0)continue;
  // The universe for following a rotation includes other boards, unlike the
  // universe for placing an order. Industry is a proxy, never proof of theme.
  const related=relayRelated22(z,c,board);
  const leads=related.every(k=>board.get(k).lbc<=x.height);
  const followers=related.filter(k=>board.get(k).first_seal>d.first_seal).length;
  const core=c===v.leader, atTop=x.height===top;
  const stable=d.last_seal<143000&&d.open_count<=1;
  const recovered=d.amount_ratio>=1&&d.low_to_close_pct>=2&&(x.tested||d.open_count>=1);
  const feedback=followers>0||d.review===true||d.leading_metrics?.length>=2;
  // Isolated or repeatedly opened highs must show real turnover recovery.
  // Within a tie, relative evidence and subsequent participation outrank speed.
  if(!core&&(!atTop||!leads||!feedback))continue;
  if(!stable&&!recovered)continue;
  if(!core&&!recovered&&!followers&&!d.review)continue;
  const route=core?'情绪龙头':recovered?'高位换手修复':'换手领涨';
  const reason=route+'，'+x.height+' 板，开板 '+d.open_count+' 次，'+
   (recovered?'低点回升 '+d.low_to_close_pct+'%，成交为前日 '+d.amount_ratio+' 倍':'收盘守住开盘与均价')+
   '，同行后封 '+followers+' 只。';
  options.push({item:{code:c,name:q.name,close:q.price,peers:related.slice(0,2),height:x.height,route,reason,
    counterevidence:(!stable?'反复开板或尾盘回封，次日抛压待验。':'')+
      (d.blocked?'当前封死买不到。':'')+'行业对照不能代替真实同线。公告、竞价或卖盘缺证均不执行。'},
    key:[+!core,-x.height,+!d.review,-Math.min(2,followers),+!recovered,+!stable,
      d.support_rank||999,d.open_count,d.first_seal,c]});
 }
 const first=options.sort(compare)[0]?.item;
 if(first)study.items.push(first);
 study.reason=first?.reason||'最高换手层没有同时通过地位和承接核查的股票，不向下递补。';
 return study;
}

// Indicative upside to today's limit relative to the first ten minutes' low.
// This is a geometry check, not an exit or a promise of a realized 2:1 ratio.
function relayPrice22({close,open,price,limit,low,vwap}) {
 const fail=reason=>({ok:false,reason,cap:null,rr:null});
 if(![close,open,price,limit,low].every(n=>Number.isFinite(n)&&n>0&&Math.abs(n*100-Math.round(n*100))<1e-7)||
    !(Number.isFinite(vwap)&&vwap>0)||low>Math.min(open,price,vwap))return fail('价格待核');
 const [p,o,x,u,l]=[close,open,price,limit,low].map(n=>Math.round(100*n));
 if(u!==Math.floor((p*110+50)/100))return fail('涨停基准待核');
 if(o<Math.ceil(p*985/1000)||o>Math.floor(p*105/100)||u-o<Math.ceil(p/100))return fail('开盘越界');
 const hi=Math.min(Math.floor(p*107/100),u-Math.ceil(p*2/100));
 if(x<o||price<=vwap||x>hi)return fail('09:40 未守开盘、均价或上限');
 const b=Math.min(x+1,hi),reward=(u-1)*999-b*1001,risk=b*1001-(l-1)*999;
 if(reward<2*risk)return fail('扣费后上行空间不足参考风险的两倍');
 return {ok:true,reason:'仅满足价位测算，另核公告、竞价、同线与卖一',cap:b/100,rr:Math.round(reward/risk*1000)/1000};
}

// Plain Worker script. A research observation never becomes an order or a confirmed fill.
function reviewWindow(close) {
  const cents = Math.round(close * 100);
  if (!(Number.isFinite(close) && cents > 0 && Math.abs(cents - close * 100) < 1e-6)) return null;
  return {close,reference_limit:Math.floor((110*cents+50)/100)/100,
    open_min:Math.ceil(985*cents/1000)/100,open_max:Math.floor(105*cents/100)/100,
    at_0940_max:Math.floor(107*cents/100)/100};
}
function reviewClock(at,day) {
  if (typeof at !== 'string' || !/(?:Z|[+-]\d\d:\d\d)$/.test(at) || !Number.isFinite(Date.parse(at))) return '';
  const bj = new Date(Date.parse(at)+28800000).toISOString();
  return bj.startsWith(day+'T') ? bj.slice(11,19) : '';
}
function cloudPlan(z,priorCard) {
  const today=z.date, clock=reviewClock(z.at,today);
  const out={signal_date:z.previous || null,entry_date:today,exit_date:null,primary:null,backup:[],
    executable:[],cap:0,codes:[],items:[],mode:z.mode || 'live',max_portfolio_pct:15,
    status:'missing',label:'原计划待核',reason:'未取得相邻交易日的已核冻结原件。盘中观察不能递补。',watch_codes:[]};
  const card=priorCard, good=c=>typeof c==='string' && /^\d{6}$/.test(c);
  const list=x=>Array.isArray(x)?x:[];
  if (!clock || !card || !z.previous || card.day!==z.previous || card.day>=today || card.entry_date!==today) return out;
  if (card.research_only===true) {
    if (card.kind==='close' && card.closedVerified===true) {
      out.watch_codes=list(card.observation_codes).filter(good);
      out.reason='上日仅有研究观察，未核验正式冻结池。新观察不自动转为交易计划。';
    }
    return out;
  }
  const pool=card.pool_codes;
  if (card.frozen_verified!==true || !Array.isArray(pool) || !pool.every(good) || new Set(pool).size!==pool.length) return out;
  if (!pool.length) return {...out,status:'empty',label:'暂无正式候选',reason:'上日冻结池为空，盘中不扩池。'};
  const primary=card.primary_code, backup=list(card.backup_codes);
  if ((primary && !pool.includes(primary)) || backup.includes(primary) ||
      backup.some(c=>!pool.includes(c)) || pool.some(c=>c!==primary && !backup.includes(c))) return out;
  const items=[];
  for (const code of pool) {
    const rows=list(card.candidates).filter(c=>c.code===code);
    const c=rows[0], w=card.entry_windows?.[code], original=reviewWindow(w?.close);
    const positive=n=>Number.isFinite(n) && n>0;
    const role=code===primary?'primary':'backup';
    if (rows.length!==1 || !original || (c.selection_role && c.selection_role!==role) ||
        ![w.open_min,w.open_max,w.at_0940_max].every(positive) || w.open_min<original.open_min ||
        w.open_max>original.open_max || w.open_max<w.open_min || w.at_0940_max>original.at_0940_max ||
        w.at_0940_max<w.open_min || (w.at_0940_min!=null && (!positive(w.at_0940_min) || w.at_0940_min>w.at_0940_max)) ||
        (w.reference_limit!=null && w.reference_limit!==original.reference_limit)) return out;
    const q=z.quotes?.[code] || {}, qt=reviewClock(q.at,today);
    const quoteOK=qt && qt>='09:25:00' && Date.parse(q.at)<=Date.parse(z.at) && !q.conflict && !q.stale;
    const peers=[...new Set(list(c.peer_codes).filter(v=>good(v)&&v!==code))];
    const invalid=[],missing=[];
    if (!quoteOK || !positive(q.open)) missing.push('有效开盘报价');
    else if (w.close!==q.preclose) missing.push('昨收与冻结参考价不同，先核除权或基准变动');
    else {
      if (q.open<w.open_min || q.open>w.open_max) invalid.push('开盘超出冻结区间');
      if (!positive(q.limit)) missing.push('实际涨停价');
      else if (q.limit-q.open<w.close*.01-1e-8) invalid.push('开盘距涨停不足 1%');
    }
    if (peers.length<2) missing.push('至少两只已核同线股');
    missing.push('公告正文终检','完整竞价低点','同线反馈及附加条件');
    if (clock>='09:40:00') missing.push('09:40 原时采样与接收记录');
    const locked=quoteOK && q.limit>0 && q.price===q.limit && q.ask_size===0 && q.bid_size>0;
    const status=invalid.length?'cancelled':clock>'09:40:10'?'expired':locked?'locked':clock<'09:40:00'?'pending':'missing';
    const label={cancelled:'已取消',expired:'核验窗已过',locked:'当前买不到',pending:'等待核验',missing:'缺证'}[status];
    const reason=invalid.join('、') || (status==='expired'?'缺原时验证，不能用事后行情追认交易':
      status==='locked'?'涨停且无可见卖盘，买不到':missing.join('、')+'待核');
    items.push({code,name:c.name||q.name||code,role,theme:c.theme||q.industry||'待核',peers,
      conditions:Object.values(c.required_entry_checks || {}).filter(x=>typeof x==='string'),
      basis:c.selection_basis?.reason || '',invalidation:c.selection_basis?.invalidation || '',
      open_range:[w.open_min,w.open_max],price_range:[w.at_0940_min??null,w.at_0940_max],
      status,label,missing,reason,cap:0,execution_price:null,ask_size:null});
  }
  const leader=items.find(i=>i.role==='primary');
  return {...out,items,codes:[...new Set(items.flatMap(i=>[i.code,...i.peers]))],revision:card.decision_revision,
    exit_date:card.exit_date||null,primary:primary||null,backup,status:leader?.status || 'watch',
    reason:leader?.reason || '暂无原首选，备选独立复核，不自动递补。',label:leader?.label || '仅核对备选'};
}

// The UI, exported card and plain-text delivery share these exact lines.
function reviewPoolSummary(z) {
  const audit=z.poolAudit;
  if (!audit) return [];
  const labels={zt:'涨停',zb:'炸板',dt:'跌停'};
  const count=n=>Number.isSafeInteger(n)&&n>=0?n:'待核';
  const bj=audit.beijing, rows=[];
  if (Number.isSafeInteger(bj?.active)&&bj.active>0) {
    const limits=Object.keys(labels).map(k=>{
      const codes=bj.codes?.[k];
      const stock=bj[k]===1 && Array.isArray(codes) && codes.length===1 && /^92\d{4}$/.test(codes[0])
        ? z.quotes?.[codes[0]]?.name||codes[0] : '';
      return labels[k]+' '+count(bj[k])+(stock?'（'+stock+'）':'');
    });
    rows.push('北交所单列｜'+(bj.source||'来源待核')+' '+bj.active+' 只，'+count(bj.up)+' 涨、'+count(bj.down)+' 跌、'+
      count(bj.flat)+' 平。'+limits.join('、')+'。仅限样本，不计入沪深。');
  } else rows.push('北交所单列｜本批缺少有效报价，涨跌停及炸板待核。');
  const sources=Object.keys(labels).map(k=>{
    const source=audit.sources?.[k]||'待核';
    return z.health?.['market.'+k]?.ok===false&&source!=='待核'?'待核（'+source+'）':source;
  });
  const source=new Set(sources).size===1?sources[0]:Object.values(labels).map((name,i)=>name+' '+sources[i]).join('、');
  const isolated=Array.isArray(audit.isolated)?audit.isolated:[];
  const pending=isolated.filter(r=>!r?.resolved).length;
  rows.push('沪深三池｜'+source+'。异常隔离 '+isolated.length+' 条'+(audit.repaired>0?'，已补证 '+count(audit.repaired)+' 条':'')+
    (pending?'，'+pending+' 条待核':'')+'。');
  const notes=Array.isArray(audit.notes)?audit.notes:[];
  for(const note of new Set(notes)){
    if(typeof note==='string'&&note.trim())rows.push('口径说明｜'+note.trim().replace(/\s+/g,' '));
  }
  return rows;
}

function cloudReview(z,days=[],priorCard=null) {
  const list=v=>Array.isArray(v)?v:[], num=Number.isFinite;
  const unique=xs=>[...new Set(xs.filter(x=>typeof x==='string'&&/^\d{6}$/.test(x)))];
  const day=z.date,clock=reviewClock(z.at,day), A=z.analysis||{}, R=A.regime||{}, Q=z.quotes||{};
  const research=A.research||{}, cores=A.cores||{}, D=A.details||{}, F=A.focus||{};
  const close=!!clock && clock>='15:00:00' && z.phase==='closed' && z.closedVerified===true &&
    ['zt','zb','dt'].every(k=>Array.isArray(z[k]) && z.health?.['market.'+k]?.ok!==false);
  const kind=close?'close':(!clock||clock>='15:00:00'||z.phase==='closed')?'pending':'intraday';
  const plan=cloudPlan(z,priorCard);
  const fmt=(x,n=2)=>num(x)?x.toFixed(n):'待核';
  const pct=x=>num(x)?(x>0?'+':'')+fmt(x)+'%':'待核';
  const rate=x=>num(x)?fmt(x)+'%':'待核';
  const money=x=>num(x)?fmt(x/1e8,Math.abs(x)>=1e11?0:2)+' 亿':'待核';
  const change=(p,base)=>p>0&&base>0?(p/base-1)*100:null;
  const count=n=>num(n)?String(n):'待核';
  const hm=v=>Number.isInteger(v)&&v>=92500&&v<=150000?('0'+v).slice(-6,-4)+':'+('0'+v).slice(-4,-2):'待核';
  const snapshots=new Map(list(z.zt).map(r=>[r.code,r]));
  const name=c=>c?(Q[c]?.name||snapshots.get(c)?.name||c):'待核';
  const full=c=>c?name(c)+'（'+c+'）':'待核';
  const names=cs=>cs.length?cs.map(name).join('、'):'待核';
  const codes=Array.isArray(days)?days.filter(x=>x.date===z.previous):[];
  const previous=codes.length===1?new Map(list(codes[0].zt).map(x=>[x.code,x.lbc])):null;
  const tiers=[...list(A.tiers),...list(A.other_tiers)];
  const conflicts=unique([...list(R.pool_conflicts),...list(R.height_conflicts)]);
  const stage=R.stage||'待核',benchmark=research.benchmark;
  const roleNames={emotion:'情绪核心',space:'连板空间',trend:'趋势核心'};
  const paths={active:'主动连板',repair:'分歧修复',expansion:'首板扩散',trend:'未封趋势'};
  const pathLeads=Object.fromEntries(Object.keys(paths).map(k=>[k,list(research.paths?.[k])[0]||null]));
  const quoteAt=c=>reviewClock(Q[c]?.at,day);
  const available=c=>quoteAt(c)&&Date.parse(Q[c].at)<=Date.parse(z.at)&&!Q[c].stale&&!Q[c].conflict&&!conflicts.includes(c);
  const sealed=c=>!!D[c]?.blocked || (Q[c]?.price>0 && Q[c].price===Q[c].limit &&
    Q[c].bid_size>0 && Q[c].ask_size===0);
  const rank=new Map(list(research.ranking).map(row=>[row.code,row]));
  const noteFor=c=>{
    const a=rank.get(c),d=D[c]||{};
    if (!available(c)) return '报价或身位待核';
    if (d.pattern==='一字'||a?.one_word) return sealed(c)?'一字封死，买不到':'一字，缺换手';
    const gap=a?.open_gap_pct??d.open_pct;
    const reason=gap>=5?'当日高开至少 5%，越限':d.pattern || F[c]?.label;
    return [reason,sealed(c)?'封死买不到':''].filter(Boolean).join('，')||'仅观察';
  };
  const lines=list(A.industries).filter(s=>s.leader&&s.pct>0&&!s.same_as);
  const byBreadth=(a,b)=>(b.limit_up||0)-(a.limit_up||0) || (b.breadth||0)-(a.breadth||0) || b.pct-a.pct;
  const ranked=lines.filter(s=>s.eligible_sample).sort(byBreadth);
  const main=ranked.find(s=>s.limit_up>=2&&s.anchor&&s.breadth>=50);
  const side=ranked.filter(s=>s!==main).slice(0,3);
  const theme=list(A.themes).find(s=>s.eligible_sample&&s.pct>0&&s.leader&&!s.same_as);
  const next=typeof z.nextDay==='string'&&z.nextDay>day?z.nextDay:null;
  const headings=['市场温度','连板梯队','当日主线','行业与支线','次日预期差'];
  const sections=headings.map(title=>({title,lines:[]}));
  const [temp,ladder,lead,branch,expect]=sections.map(s=>s.lines);
  const summary=stage+' · '+(benchmark?'换手观察基准 '+full(benchmark)+'，'+noteFor(benchmark):'可换手基准待核')+
    '。'+(cores.space?'高标看 '+name(cores.space)+'。':'')+'暂无可接首选或备选，未通过核验就空仓。';
  const leadership={};
  for (const [key,label] of Object.entries(roleNames)) {
    const c=cores[key], e=A.core_evidence?.[key]||{};
    leadership[key+'_core']={...e,code:c||null};
    temp.push(label+'｜'+full(c)+' · '+(e.reason||'证据待核')+'。反证看'+(e.counterevidence||'同线反馈')+
      '。'+(c?'失效条件为'+(e.invalidation||'跌破开盘价且失守均价')+'。':''));
  }
  temp.push('市场｜'+(R.reason||'成交与广度待核')+'。'+(R.counterevidence||'昨日反馈待核')+'。',
    '沪深成交 '+money(z.turnover?.today)+'。涨停 '+count(R.limit_up)+' 家，炸板 '+count(R.broken_seal)+' 家，跌停 '+count(R.limit_down)+' 家。');
  const pool_summary=reviewPoolSummary(z);
  temp.push(...pool_summary);
  if (z.cloud?.restored?.length)temp.push('历史补核｜'+z.cloud.restored.map(d=>d.slice(5)).join('、')+
    ' 收盘数据已补齐，十日对照已重算。历史委托与成交不补记。');
  const history=list(R.history).slice(-5);
  if (history.length) temp.push('近 '+history.length+' 个交易日（含本次）｜涨停 '+history.map(r=>count(r.limit_up)).join(' → ')+
    '，封板率 '+history.map(r=>num(r.seal_rate)?fmt(r.seal_rate,0)+'%':'待核').join(' → ')+
    '，主板最高 '+history.map(r=>count(r.high)).join(' → ')+' 板。');
  const first=R.feedback?.first, relay=R.feedback?.relay;
  if (num(first?.mean_pct)&&num(relay?.mean_pct)) temp.push('昨日主板首板今均幅 '+pct(first.mean_pct)+'，连板 '+pct(relay.mean_pct)+
    '。'+(first.mean_pct>relay.mean_pct?'首板反馈较强。':first.mean_pct<relay.mean_pct?'连板反馈较强。':'两层反馈相当。'));
  const midday=z.midday;
  const midTime=reviewClock(midday?.at,day);
  const midOK=midTime>='09:30:00' && midTime<='12:59:59' && midTime<clock;
  if (clock>='13:00:00') temp.push(midOK&&num(midday.up)&&num(midday.down)?
    '上午 '+midTime+' 上涨 '+midday.up+' 家，下跌 '+midday.down+' 家。':'缺上午同口径快照，不作早晚对比。');
  const checked=plan.items.length?plan.items.map(i=>i.code):plan.watch_codes;
  const acceptance=[];
  if (!checked.length) temp.push('上日验收｜'+plan.reason);
  for (const c of checked) {
    const q=Q[c]||{}, item=plan.items.find(i=>i.code===c);
    const win=item?priorCard.entry_windows[c]:priorCard?.watch_windows?.[c];
    const aligned=!!win&&available(c)&&q.preclose===win.close&&q.open>0;
    const opened=aligned?q.open>=win.open_min&&q.open<=win.open_max:null;
    const promoted=previous?.get(c)>0&&num(R.limit_up)&&!conflicts.includes(c)?D[c]?.height===previous.get(c)+1:null;
    const audit=z.gateAudit?.find(x=>x.code===c);
    const row={code:c,name:name(c),role:item?.role||'watch',source_at:q.at||null,promoted,
      open_in_window:opened,change_pct:available(c)?q.pct:null,entry_status:audit?.status||item?.status||'research_only',actual_fill:null};
    acceptance.push(row);
    temp.push('上日'+({primary:'首选',backup:'备选',watch:'观察'}[row.role])+'｜'+name(c)+
      (available(c)?' 开 '+fmt(q.open)+' 元，'+(close?'收':'现')+' '+pct(q.pct):' 报价待核')+
      (opened===null?'':opened?'，开盘入窗':'，开盘越限')+(promoted===null?'':promoted?'，晋级':close?'，未晋级':'，暂未晋级')+
      (audit?'。原时核验｜'+audit.label+'，'+audit.reason+'。':item?'。'+item.reason+'。':'，仅验观察。'));
  }
  if (checked.length) temp.push(z.gateAudit?.length?'仅回看原时门控，无成交回报，不计交易收益。':'缺成交回报，以上均为行情反馈。未取得 09:40 原时证据，不补签交易。');

  const rankedCodes=unique(tiers.flatMap(t=>list(t.strength)));
  ladder.push('情绪 '+name(cores.emotion)+' · 主板空间 '+name(cores.space)+' · 趋势 '+name(cores.trend)+
    '。'+(num(R.limit_up)?'严格连板 '+rankedCodes.length+' 只。':'涨停池待核。')+'强度与换手承接分开排，均只作观察。');
  for (const t of tiers) {
    if (!list(t.strength).length) continue;
    ladder.push(t.board+' '+t.height+' 板｜强度 '+names(t.strength)+'\n承接 '+list(t.support).map(c=>name(c)+'（'+noteFor(c)+'）').join('、'));
  }
  for (const board of [...new Set(tiers.map(t=>t.board))]) {
    const rows=tiers.filter(t=>t.board===board&&t.total>0).sort((a,b)=>a.height-b.height);
    if (rows.length) ladder.push(board+'晋级｜'+rows.map(t=>(t.height-1)+' 进 '+t.height+' '+count(t.promoted)+'/'+t.total+
      (t.complete?'':'（含待核）')).join('，')+'。');
  }
  if (!previous || !tiers.some(t=>t.total>0)) ladder.push('昨日梯队分母未核，不估晋级率。');
  if (conflicts.length) ladder.push('冲突单列｜'+names(conflicts)+' 的身位或封板口径待核。');
  const compare=unique([benchmark,...list(research.peers).slice(0,2)]);
  for (const c of compare) {
    const d=D[c]||{},q=Q[c]||{};
    ladder.push((c===benchmark?'换手基准':'同层对照')+'｜'+name(c)+' 首封 '+hm(d.first_seal)+'，末封 '+hm(d.last_seal)+
      '，开板 '+count(d.open_count)+' 次，换手 '+rate(q.hs)+'，成交 '+money(q.amount)+'，低点修复 '+rate(d.rebound_pct)+'。'+
      (d.counterevidence||'同线承接待核')+'。');
  }
  ladder.push('路径观察｜'+Object.keys(paths).map(k=>paths[k]+' '+name(pathLeads[k])).join('，')+'。任何一只封死无卖盘均买不到，不追后排。');
  function lineInfo(s) {
    const flow=num(s.flow)?(s.source?.includes('fflow/')?'分钟样本净额 ':'主力净额 ')+money(s.flow):'主力净额待核';
    const label=c=>c?name(c)+' '+pct(Q[c]?.pct):'待核';
    return s.name+' '+(s.at&&!s.sample?'':'样本均幅 ')+pct(s.pct)+'（'+list(s.members).length+' 只，'+(s.stage||'阶段待核')+'）｜领涨 '+label(s.leader)+'，中军 '+label(s.anchor)+
      '。'+flow+'，样本涨停 '+count(s.limit_up)+' 家，守均价 '+rate(s.above_vwap_pct)+'。'+
      (list(s.laggards).length?'掉队 '+names(s.laggards.slice(0,2))+'。':'');
  }
  if (main) {
    lead.push('行业扩散观察｜'+lineInfo(main));
    const order=list(main.members).filter(c=>D[c]?.first_seal>0).sort((a,b)=>D[a].first_seal-D[b].first_seal);
    if (order.length) lead.push('首封顺序｜'+order.slice(0,5).map(c=>hm(D[c].first_seal)+' '+name(c)).join(' → ')+'。');
    lead.push('低位观察｜'+(list(main.low).length?main.low.slice(0,3).map(c=>name(c)+
      (main.low_info?.[c]?.verified?'（量价已验）':'（回踩待核）')).join('、'):'暂无可靠样本')+'。'+
      (main.next_check||'若领涨股开板且中军跌破均价，扩散存疑。'));
  } else lead.push('暂无同时满足多股涨停、中军响应和多数成员上涨的行业，单股强度单独跟踪。');
  if (theme) lead.push('跨行业题材观察｜'+lineInfo(theme)+'标签有重叠，真实业务关联待核。');
  if (side.length) for (const s of side) branch.push(lineInfo(s));
  else branch.push('没有足够的独立行业样本，支线轮动待核。');
  const alt=z.flow_alt;
  if(alt){
    branch.push(alt.at.slice(11,19)+' '+alt.note+'。');
    const top=(label,rows)=>{const names=rows.filter(x=>x.flow>0).slice(0,3).map(x=>x.name+' '+money(x.flow));if(names.length)branch.push(label+names.join('，')+'。')};
    top('新浪个股主力净流入｜',alt.stocks);top('新浪行业全单净流入｜',alt.sectors);
  }
  const sample=z.flow_sample;
  const netSample=[...list(sample?.sectors),...list(sample?.stocks)];
  if(netSample.length)branch.push('东财已完成分钟净额样本｜'+netSample.map(x=>x.name+' '+x.at.slice(11,16)+' '+money(x.flow)).join('，')+'。仅限所列对象。');
  if (midOK) for (const c of unique(list(midday.observation_codes))) {
    const then=midday.quotes?.[c]?.price, q=Q[c];
    branch.push(midTime+' 观察 '+name(c)+'｜'+(then>0&&available(c)?fmt(then)+' → '+fmt(q.price)+' 元，变化 '+pct(change(q.price,then)):'原时报价待核')+'。');
  }
  const checkMain=s=>s?.leader&&s.anchor&&list(s.members).length>=3;
  const peers=checkMain(main)?unique([main.anchor,...list(main.members).filter(c=>c!==main.leader&&c!==main.anchor&&available(c)&&
    Q[c].pct>0&&Q[c].price>=Q[c].open&&Q[c].vwap>0&&Q[c].price>=Q[c].vwap)
    .sort((a,b)=>(Q[b].amount||0)-(Q[a].amount||0))]).slice(0,2):[];
  const hypothesis=peers.length===2&&available(main.leader)&&available(main.anchor)&&main.anchor!==main.leader;
  if (hypothesis) {
    expect.push('研究假设｜'+main.name+' 已有 '+main.limit_up+' 家涨停，次日看分歧后能否继续扩散。消息催化与实际同线关系尚未终检。');
    expect.push('验证｜'+full(main.leader)+' 先守住开盘和均价。09:40 看 '+peers.map(full).join('、')+
      ' 能否同时红盘且不低于开盘和均价。任一失败，行业扩散假设落空。');
  } else expect.push('暂无明确预期差。缺少领涨与两只可交叉验证的跟随股，不将板块涨幅当成持续性。');
  const observation_codes=unique([benchmark,...Object.values(cores),...Object.values(pathLeads),hypothesis?main.leader:null]);
  const watch_windows={};
  const candidates=unique([...observation_codes,...rankedCodes,...compare]).map(code=>{
    const q=Q[code]||{}, d=D[code]||{}, r=rank.get(code), e=Object.values(leadership).find(s=>s.code===code);
    if (close && next && observation_codes.includes(code) && available(code) && r?.basic_window===true &&
        /^(?:00[0-3]|60[0135])\d{3}$/.test(code) && !/ST|退/i.test(q.name||'') && reviewWindow(q.price))
      watch_windows[code]=reviewWindow(q.price);
    const reference=unique([code]).flatMap(c=>[Q[c]?.at,snapshots.get(c)?.received]).filter(Boolean);
    const invalidation=d.invalidation||e?.invalidation||'跌破均价且同业转弱，停止观察';
    const counterevidence=d.counterevidence||e?.counterevidence||'同线证据和公告依据待核';
    const reason=d.reason||e?.reason||F[code]?.reason||noteFor(code);
    return {code,name:name(code),selection_role:'watch',height:d.height??null,path:r?.path||null,
      theme:q.industry||null,watch_window:watch_windows[code]||null,quote_at:q.at||null,
      peer_codes:hypothesis&&code===main.leader?peers:[],selection_basis:{reason,counterevidence,invalidation,evidence_refs:reference},
      announcement_review:{material_risk:null,checked_at:null,note:'待核公告正文、交易限制与未结事项',evidence_refs:[]},
      required_entry_checks:{},execution_qualified:false};
  });
  if (close) {
    expect.push('次晨｜'+(next||'次交易日待核')+' 09:21 只观察，09:25 核最终开盘，09:40 核承接。');
    for (const [c,w] of Object.entries(watch_windows)) expect.push(name(c)+' 研究区间｜开盘 '+fmt(w.open_min)+'–'+fmt(w.open_max)+
      ' 元，09:40 上限 '+fmt(w.at_0940_max)+' 元。');
    if (!Object.keys(watch_windows).length) expect.push('缺少合格的主板观察窗口，不报价格。');
  } else expect.push(kind==='pending'?'收盘核验未完成，价格窗口未冻结。':'盘中观察不扩原池。等收盘核定基准价，再计算次日价格窗口。');
  expect.push('放弃｜09:25 开幅须在 −1.5% 至 +5% 且距涨停至少 1%。09:40 须高于均价、不低于开盘、未破竞价低点，涨幅不超 7% 且距涨停至少 2%。封死买不到，缺证或实质风险未排除时空仓。');
  const metadata=kind==='close'?'收盘复盘':kind==='pending'?'收盘待核':'盘中复盘';
  const header=[day+'  A股'+metadata+' · 研究观察','北京时间 '+(clock||'待核')+' 核对。公告正文未终检。',summary];
  const footer=['来源｜腾讯行情、东财专题与板块样本。个股有效报价 '+Object.keys(Q).length+' 只。池内时间为抓取或封板时点。','研究观察未通过正式发布及次晨门控，未确认交易。'];
  const text=[header.join('\n'),...sections.map(s=>[s.title,...s.lines].join('\n')),footer.join('\n')].join('\n\n');
  return {day,signal_date:day,entry_date:next,generated_at:z.at,kind,closedVerified:close,market_closed:close,summary,text,sections,
    header,footer,pool_summary,research_only:true,publication_status:'research_only_pending',selection_policy:'emotion-flow-2026-11-26',
    execution_revision:'short-execution-2026-11-03',decision_revision:'peer-decision-2026-12-15',
    primary_code:null,backup_codes:[],pool_codes:[],entry_windows:{},observation_codes,watch_windows,candidates,
    prior_acceptance:acceptance,leadership_review:{signal_date:day,roles:leadership,reviewed_codes:research.covered_codes||[]},
    relay_review:{tiers,benchmark:benchmark||null,comparisons:compare,
      ...(research.relay22?.research_only===true?{relay22:research.relay22}:{}),
      ...(research.leader_review?{leader_review:research.leader_review}:{})},research_paths:pathLeads,
    expectation_review:hypothesis?{code:main.leader,industry:main.name,peer_codes:peers,peer_rule:'red_open_vwap',
      topic_verified:false,thesis:expect[0],invalidation:expect[1]}:null,
    evidence:{quote_cutoff:z.at,restored_sessions:z.cloud?.restored||[],pool_audit:z.poolAudit||null,alternate_flows:z.flow_alt||null,minute_flows:z.flow_sample||null,announcement_cutoff:null,announcement_index:z.news||[],coverage:z.coverage||null,health:z.health||{},regime:R,
      conflicts,history_days:research.history_days??null,missing:['公告正文终检','真实同线归属','盘后正式门控','次晨原时核验']}};
}

// Research only. Input history comes from selectHistory (consecutive exchange sessions).
// A scenario is neither a forecast nor a gate. Never write into the frozen plan.
function cloudSwing(z,days){
 const day=z?.date||'',at=z?.at||'',clock=at.slice(11,19),now=Date.parse(at);
 const history=(days||[]).filter(d=>d?.date<day).slice(-5);
 const coverage={scanned:0,eligible:0,missing_history:0,missing_flow:0,blocked:0};
 const before=clock<'14:35:00',after=clock>='14:50:00';
 const tail={at,scope:'research_only',status:before?'before':after?'expired':'insufficient',items:[],
  reason:before?'14:35 开始独立观察。':after?'14:50 已结束，不追认尾盘价格。':'缺少连续分时或有效盘口。'};
 const result={day,at,scope:'research_only',history_days:history.length,coverage,status:'insufficient',
  reason:'行情时点、覆盖率或收盘状态待核。',items:[],tail};
 const closed=z?.phase==='closed',lunch=z?.phase==='lunch',off=closed||lunch;
 const inTail=!before&&!after&&z?.phase==='pm';
 const finite=Number.isFinite,positive=x=>finite(x)&&x>0;
 if(!finite(now)||!day||at.slice(0,10)!==day||z.reconstructed||z.mode!=='live'||
    !['am','pm','lunch','closing','closed'].includes(z.phase)||closed&&(!z.closedVerified||clock<'15:00:00')||
    !z.quotes||!(z.coverage?.ratio>=.80&&z.coverage?.active>=3000)){
  if(!before&&!after)tail.reason=result.reason;
  return result;
 }
 const priorOK=history.length===5&&history.at(-1).date===z.previous&&
  history.every((d,i)=>d.market_closed===true&&d.quotes&&(!i||d.date>history[i-1].date));
 const fresh=t=>typeof t==='string'&&t.slice(0,10)===day&&finite(Date.parse(t))&&Date.parse(t)<=now+5000&&
  (off?t.slice(11,16)>=(closed?'15:00':'11:30'):now-Date.parse(t)<=90000);
 const conflicts=new Set([...(z.analysis?.regime?.pool_conflicts||[]),...(z.analysis?.regime?.height_conflicts||[])]);
 const sectors=new Map(),quotes=[];
 for(const [code,x] of Object.entries(z.quotes)){
  if(!/^(?:00[0-3]|30[01]|60[0135]|68[89])\d{3}$/.test(code)||!x?.name||/ST|退/i.test(x.name))continue;
  coverage.scanned++;
  if(!x.industry||x.stale||x.conflict||conflicts.has(code)||!x.source||!fresh(x.at)||
     ![x.price,x.vwap,x.open,x.amount,x.preclose,x.high,x.low,x.limit].every(positive)||
     !finite(x.pct)||Math.abs(x.pct-(x.price/x.preclose-1)*100)>.08||
     x.high<x.price||x.low>x.price||x.limit<x.price){coverage.blocked++;continue}
  if(!sectors.has(x.industry))sectors.set(x.industry,{count:0,strong:0,sum:0});
  const s=sectors.get(x.industry);
  s.count++;s.sum+=x.pct;
  if(x.pct>0&&x.price>=x.vwap)s.strong++;
  quotes.push([code,x,s]);
 }
 const cents=x=>Math.round(100*x)/100,up=x=>Math.ceil(100*x-1e-7)/100;
 // Both price bands are hypotheses. Use the worst edge of the band for downside.
 function scenario(code,x,s,flow,edge,reference,isTail,reason){
  const trigger=up(edge),upper=Math.min(cents(x.limit-.01),cents(trigger*(isTail?1.003:1.01)));
  const invalid=cents(reference*.996),loss=(1-invalid/upper)*100;
  if(!(trigger>invalid&&upper>=trigger&&invalid>0&&loss<=(isTail?2:4)))return null;
  const missing=flow===null?['个股净额缺失或延时']:[];
  const flowText=flow===null?'净额待核':(x.flow_source||'主力净额')+' '+x.flow_at.slice(11,16)+' 净流入 '+(flow/1e4).toFixed(0)+' 万';
  return {code,name:x.name,industry:x.industry,price:x.price,scope:'watch',trigger,upper,invalid,
   target_min:up(trigger*(isTail?1.02:1.10)),target_max:up(upper*(isTail?1.02:1.10)),
   reason:reason+'，同业 '+s.strong+'/'+s.count+' 红盘守均价。'+flowText+'。',
   condition:(isTail?'14:50 前回升仍守均价':'回踩后重返观察区')+'，至少两只同行同步走强，卖盘和公告另核。',
   risk:'从区间上沿到失效参考约 '+loss.toFixed(1)+'%，跌破、封死或同业转弱即放弃。实际亏损可更大。',
   missing};
 }
 const swings=[],pullbacks=[];
 let usable=0,timed=0;
 const mins=t=>Number(t.slice(0,2))*60+Number(t.slice(3,5));
 for(const [code,x,s] of quotes){
  const flow=finite(x.flow)&&fresh(x.flow_at)?x.flow:null;
  if(flow===null)coverage.missing_flow++;
  const bars=priorOK?history.map(d=>d.quotes[code]):[];
  const hasBase=priorOK&&bars.every(b=>positive(b?.price)&&positive(b?.amount))&&
    Math.abs(bars.at(-1).price-x.preclose)<.011;
  if(!hasBase)coverage.missing_history++;
  else usable++;
  if(x.price>=x.limit||x.pool==='zt'||(!off&&!(positive(x.ask)&&x.ask<x.limit&&x.ask_size>=(code.startsWith('68')?200:100)&&
    x.ask>=x.price*.995&&x.ask<=x.price*1.005))){coverage.blocked++;continue}
  const relative=x.pct-s.sum/s.count;
  if(s.strong<3||x.price<=x.vwap||x.price<x.open||x.amount<2e8||relative<=0||x.pct<=0||
    x.pct>8||x.high/x.price>1.035||flow!==null&&flow<=0)continue;
  const edge=off?x.price:Math.max(x.price,x.ask);
  // Tail research has its own universe, time gate and evidence, independent of swing history/rank.
  if(inTail&&x.at.slice(11,19)>='14:35:00'&&now-Date.parse(x.at)<=30000){
   const points=(z.minutes?.[code]||[]).filter(p=>p?.[0]>='14:35'&&p[0]<=clock.slice(0,5)&&positive(p[1])&&positive(p[2])).slice(-3);
   if(points.length===3&&points.at(-1)[0]===x.at.slice(11,16)&&points.at(-1)[1]===x.price&&
      points.every((p,i)=>!i||[1,2].includes(mins(p[0])-mins(points[i-1][0])))){
    timed++;
    const [[,first],[,dip,avg],[,last]]=points;
    if(first>dip&&last>dip&&dip>=avg*.997&&dip<=avg*1.003&&last>x.vwap&&x.amount>=5e8&&flow>0){
     const item=scenario(code,x,s,flow,edge,Math.min(dip,x.vwap),true,'分时回踩均价后回升');
     if(item)pullbacks.push({item,score:relative+Math.min(flow/x.amount*100,5)});
    }
   }
  }
  if(!hasBase)continue;
  const amounts=bars.reduce((a,b)=>a+b.amount,0)/5,base=bars.map(b=>b.price);
  const high=Math.max(...base),low=Math.min(...base),ratio=x.amount/amounts;
  const trend=base[4]/base[0]-1;
  // Compare cumulative turnover with full prior sessions, without extrapolating partial volume.
  if(trend<-.04||trend>.18||high/low>1.22||x.price<high*.99||x.price>high*1.055||ratio<.9||ratio>3.5)continue;
  const item=scenario(code,x,s,flow,Math.max(edge,high),Math.min(x.vwap,high),false,
   '前五日最高收盘 '+high.toFixed(2)+'，累计成交额为前五日均额 '+ratio.toFixed(2)+' 倍');
  if(!item)continue;
  const score=relative+Math.min(ratio,2)*2+s.strong/s.count*2+(flow===null?-2:Math.min(3,flow/x.amount*100));
  swings.push({item,score});
 }
 const take=(rows,n)=>rows.sort((a,b)=>b.score-a.score||a.item.code.localeCompare(b.item.code))
  .slice(0,n).map(({item},i)=>({...item,rank:i+1}));
 coverage.eligible=swings.length;result.items=take(swings,3);
 result.status=!usable?'insufficient':swings.length?'watch':'empty';
 result.reason=!usable?'缺连续五个已核交易日的收盘价、成交额或昨收衔接。':
  swings.length?'按同业强度、量价与净额排序。+10% 仅为 3–5 个交易日的情景测算，不代表胜率。':
  '未同时满足量价、同业承接和风险条件，观察名单留空。';
 if(inTail){
  tail.items=take(pullbacks,2);
  tail.status=pullbacks.length?'watch':!timed||coverage.missing_flow===quotes.length?'insufficient':'empty';
  tail.reason=pullbacks.length?'仅观察回踩后回升，+2% 为次日情景测算，14:50 截止。':
   tail.status==='insufficient'?'缺少连续分时、有效卖盘或及时净流入证据。':'未见均价回踩回升、同业承接和净流入同时成立。';
 }
 return result;
}

// Fill future calendar months directly from the exchange. The packaged
// calendar is authoritative for its own years. Missing days are never weekdays
// by default, including D+1/D+2 across December or a long holiday.
function parseExchangeMonth(month,data){
 const [year,m]=month.split('-').map(Number);
 const days=new Date(Date.UTC(year,m,0)).getUTCDate();
 if(!/^20\d\d-(0[1-9]|1[012])$/.test(month)||!Array.isArray(data)||data.length!==days)return null;
 const closed=[];
 for(let i=0;i<days;i++){
  const date=month+'-'+String(i+1).padStart(2,'0'),r=data[i];
  const weekday=new Date(date+'T00:00:00Z').getUTCDay();
  if(r?.jyrq!==date||!['0','1'].includes(r.jybz)||r.zrxh!==weekday+1||
     ([0,6].includes(weekday)&&r.jybz!=='0'))return null;
  if(r.jybz==='0')closed.push(date.slice(5));
 }
 return days-closed.length>=9?closed:null;
}
function deskCalendarKnown(ref,day){
 return !!day&&!!ref.holidays[day.slice(0,4)]&&(!ref.remoteYears?.includes(day.slice(0,4))||ref.exchangeMonths[day.slice(0,7)]?.verified);
}
async function ensureCalendar(ref){
 const day=isoCst().slice(0,10);
 ref.exchangeMonths??={};ref.remoteYears??=[];
 const months=[...new Set([-24,0,8].map(n=>calendarShift(day,n).slice(0,7)))];
 await Promise.all(months.map(async month=>{
  const y=month.slice(0,4);
  if(ref.holidays[y]&&!ref.remoteYears.includes(y))return;
  const last=ref.exchangeMonths[month];
  if(last&&Date.now()-last.at<(last.verified?6*3600000:300000))return;
  const stop=new AbortController(),timer=setTimeout(()=>stop.abort(),3000);
  try{
   const r=await fetch('https://www.szse.cn/api/report/exchange/onepersistenthour/monthList?month='+month,{redirect:'manual',signal:stop.signal});
   const v=r.ok?await r.json():null;
   const dates=parseExchangeMonth(month,v?.data);
   if(!dates)throw Error('unpublished calendar');
   if(!ref.remoteYears.includes(y))ref.remoteYears.push(y);
   ref.holidays[y]=[...(ref.holidays[y]||[]).filter(x=>!x.startsWith(month.slice(5)+'-')),...dates];
   ref.exchangeMonths[month]={at:Date.now(),verified:true};
  }catch{if(!last?.verified)ref.exchangeMonths[month]={at:Date.now(),verified:false}}
  finally{clearTimeout(timer)}
 }));
 return ref;
}

function expandDaily(d){
 if(d.ticks){
  d.quotes={};
  for(const [code,[price,pct,amount]] of Object.entries(d.ticks))d.quotes[code]={price,pct,amount};
  delete d.ticks;
 }
 return d;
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
const isoCst=()=>cst(observed())+'+08:00';

function dayRecord(z){
 const ticks={};
 for(const [c,x] of Object.entries(z.quotes))ticks[c]=[x.price,x.pct,x.amount];
 return {date:z.date,at:z.at,market_closed:true,acceptance:z.review.prior_acceptance,zt:z.zt,zb:z.zb,dt:z.dt,
  indexes:z.indexes,sectors:z.sectors,concepts:z.concepts,turnover:z.turnover,up:z.up,down:z.down,flat:z.flat,ticks};
}
function selectHistory(ref,saved,day){
 const all=new Map(ref.days.filter(v=>v.date<day).map(v=>[v.date,v]));
 for(const d of saved?.days||[])if(d.date<day)all.set(d.date,expandDaily(d));
 const days=[];
 let previous=sessionShift(day,-1,ref);
 while(days.length<20&&all.has(previous)){
  days.unshift(all.get(previous));previous=sessionShift(previous,-1,ref);
 }
 return days;
}
function observation(z){
 const codes=new Set([...z.zt,...z.zb,...z.dt].map(r=>r.code));
 const pick=r=>({code:r.code,name:r.name,flow:r.flow,source:r.source,at:r.at});
 const quotes={};
 for(const c of codes){
  const x=z.quotes[c];if(!x)continue;
  quotes[c]={at:x.at,source:x.source,price:x.price,amount:x.amount,vwap:x.vwap,pct:x.pct,limit:x.limit,conflict:x.conflict};
 }
 return {at:z.at,zt:z.zt,zb:z.zb,dt:z.dt,health:z.health,quotes,
  sectors:z.sectors.map(pick),concepts:z.concepts.map(pick)};
}
function addPoints(z,series){
 const minute=z.at.slice(11,16);
 if(minute<'09:30'||minute>'15:00'||(minute>'11:30'&&minute<'13:00'))return;
 const values={};
 for(const [c,q] of Object.entries(z.quotes)){
  if(!q.at||q.at.slice(0,16)!==z.at.slice(0,16)||!(q.price>0&&q.vwap>0))continue;
  values[c]=[q.price,+q.vwap.toFixed(3)];
 }
 if(!Object.keys(values).length)return;
 const point={minute,values};
 if(series.at(-1)?.minute===minute)series.pop();
 series.push(point);
 // Only real observed points; never interpolate gaps while the phone was away.
 if(series.length>15)series.splice(1,series.length-15);
}
function sectorConcentration(z){
 const top=Object.entries(z.quotes).filter(([c])=>!c.startsWith('92')).sort((a,b)=>b[1].amount-a[1].amount).slice(0,100);
 const acc=new Map();
 for(const [c,q] of top){
  const name=q.industry||'行业待核';
  if(!acc.has(name))acc.set(name,{name,codes:[],amount:0,valid:0,above:0,count:0});
  const s=acc.get(name);s.amount+=q.amount;s.codes.push(c);s.count++;
  if(q.vwap>0){s.valid++;if(q.price>=q.vwap)s.above++}
 }
 return [...acc.values()].sort((a,b)=>b.amount-a.amount);
}

function archiveOK(z){
 return z.phase==='closed'&&z.at.slice(11,16)>='15:00'&&z.coverage?.ratio>=.90&&
  ['zt','zb','dt','indexes'].every(k=>z.health['market.'+k]?.ok)&&z.turnover?.today>0&&
  z.zt.every(x=>z.quotes[x.code]&&!x.conflict)&&
  !(z.poolAudit?.isolated||[]).some(x=>x.scope!=='bj'&&!x.resolved)&&
  !(z.zb||[]).some(x=>x.conflict)&&!(z.dt||[]).some(x=>x.conflict)&&
  !z.analysis?.regime?.height_conflicts?.length&&!z.analysis?.regime?.pool_conflicts?.length;
}
function compactAnalysis(z){
 const a=z.analysis;
 // Keep the search table for all covered stocks, but send rich details only for
 // groups, active stocks, pools and comparisons. Never expose reference internals.
 for(const q of Object.values(z.quotes)){delete q.board_codes;delete q.concepts}
 const kept=new Set([...(z.swing?.items||[]).map(i=>i.code),...(z.swing?.tail?.items||[]).map(i=>i.code),...a.hot,...Object.values(a.cores),...z.zt.concat(z.zb,z.dt).map(r=>r.code),
  ...a.industries.concat(a.themes).flatMap(s=>[s.leader,s.anchor,...s.low])]);
 for(const k of ['details','focus'])for(const code of Object.keys(a[k]||{}))if(!kept.has(code))delete a[k][code];
 for(const code of Object.keys(z.minutes))if(!kept.has(code))delete z.minutes[code];
}

// Dedicated, anonymous, read-only market worker. Nothing outlives this tab.
const pagesRequest = self.fetch.bind(self);
self.fetch = (url, {signal, headers} = {}) => pagesRequest(url, {
  method: 'GET', mode: 'cors', credentials: 'omit', referrerPolicy: 'no-referrer',
  redirect: 'error', cache: 'no-store', signal,
  headers: headers?.Accept ? {Accept: headers.Accept} : {}
});

let pagesRef, pagesPrior, pagesTrail, pagesPending;
class MarketUnavailable extends Error {}
function pagesRequire(ok, message) {
  if (!ok) throw new MarketUnavailable(message);
}

async function pagesSession() {
  pagesRequire(pagesRef, '尚未取得证券清单和交易日历');
  const ref = await ensureCalendar(pagesRef);
  const now = isoCst(), day = now.slice(0,10);
  pagesRequire(deskCalendarKnown(ref, day), '交易日历待核，暂停实时研究');
  pagesRequire(marketDay(day, ref), '今日休市，请查看最近交易日复盘');
  pagesRequire(phaseOf(now) !== '盘前', '开盘竞价尚未结束，09:25 后再核对');
  return {ref, day};
}

async function pagesQuote(code) {
  pagesRequire(typeof code === 'string' && /^(?:00[0-3]|30[0-2]|60[0135]|68[89]|92\d)\d{3}$/.test(code), '股票代码无效');
  const {day} = await pagesSession();
  const symbol = (code.startsWith('92') ? 'bj' : code[0] === '6' ? 'sh' : 'sz') + code;
  const rows = await tencentQuotes([symbol]).catch(() => []);
  let quote = rows.find(r => r.symbol === symbol && freshSource(r.time));
  if (!quote && !symbol.startsWith('bj')) {
    const backup = await moneyRows('quotes', [code]).catch(() => []);
    quote = backup.find(r => r.code === code && freshSource(r.time));
  }
  pagesRequire(quote?.time?.startsWith(day) && freshSource(quote.time), '缺少当前交易时段有效报价');
  return {quote, origin: 'browser', received: cst(observed())};
}

async function pagesEngine() {
  const {ref, day} = await pagesSession();
  const days = selectHistory(ref, null, day);
  const last = days.at(-1);
  const previous = last ? {date: last.date, zt: last.zt, verified: true} : null;
  const z = await collectCloudInputs(ref.universe, day, observed(), ref.meta, previous)
    .catch(() => {throw new MarketUnavailable('未取得当前时段行情，请检查网络或稍后刷新')});
  pagesRequire(z.date === day && z.at?.startsWith(day) && z.coverage?.active >= 3000 &&
    z.coverage.ratio >= .80, '沪深有效报价覆盖不足，暂停选股');
  z.previous = sessionShift(day, -1, ref);
  z.nextDay = sessionShift(day, 1, ref);
  z.mode = 'live';
  z.version = z.at;
  z.reconstructed = false;
  const prior = pagesPrior?.day === z.previous && pagesPrior?.entry_date === day ? pagesPrior : null;
  const seen = pagesTrail?.date === day ? {...pagesTrail, series: pagesTrail.series.slice()} :
    {date: day, series: [], samples: []};
  for (const [code, q] of Object.entries(z.quotes)) {
    q.concepts = ref.universe[code]?.concepts || [];
    q.board_codes ??= ref.universe[code]?.board_codes || [];
  }
  addPoints(z, seen.series);
  for (const {minute, values} of seen.series) {
    for (const [code, v] of Object.entries(values)) {
      if (z.quotes[code]) (z.minutes[code] ??= []).push([minute, ...v]);
    }
  }
  const samples = seen.samples.filter(s => s.at.slice(0,16) < z.at.slice(0,16)).slice(-31);
  z.analysis = analyzeCloud(z, days, samples);
  z.closedVerified = archiveOK(z);
  if (z.closedVerified && typeof relayStudy22 === 'function') z.analysis.research.relay22 = relayStudy22(z);
  z.swing = cloudSwing(z, days);
  if (z.swing.tail.status === 'expired' && seen.tail) z.swing.tail.history = seen.tail;
  if (z.phase === 'pm' && z.at.slice(11,16) >= '14:35' && z.at.slice(11,16) < '14:50' &&
      (!seen.tail || z.swing.tail.status !== 'insufficient')) seen.tail = z.swing.tail;
  z.news = [];
  z.health.news = {ok: false, count: 0, note: '公告正文未终检，仅供观察'};
  z.concentration = sectorConcentration(z);
  z.changes = z.analysis.events || [];
  z.cloud = {revision: 'pages-1', source: 'browser', days: days.map(d => d.date),
    sampleCount: samples.length + 1, listingDate: ref.asof, listingNote: '公开证券清单',
    completed: isoCst(), previous: z.previous, scope: 'research_only',
    acceptance: days.filter(d => d.acceptance?.length).slice(-10).map(d => ({day:d.date, rows:d.acceptance}))};
  if (seen.midday) z.midday = seen.midday;
  z.plan = cloudPlan(z, prior);
  z.review = cloudReview(z, days, prior);
  pagesRequire(z.plan.cap === 0 && z.plan.executable.length === 0 &&
    z.plan.items.every(i => !i.cap && i.execution_price == null) && z.review.research_only === true &&
    !z.review.primary_code && !z.review.pool_codes.length && z.review.candidates.every(x => !x.execution_qualified) &&
    z.swing.scope === 'research_only' && z.swing.tail.scope === 'research_only', '研究权限校验失败');
  pagesRequire(z.review.day === day && ['市场温度','连板梯队','当日主线','行业与支线','次日预期差']
    .every(name => z.review.text.split('\n').includes(name)), '复盘完整性校验失败');
  const now = observed();
  pagesRequire(freshSource(z.at.slice(0,19), now) && freshSource(z.health.universe?.at?.slice(0,19), now),
    '行情已过期或跨交易时段，请刷新');
  if (z.phase === 'lunch') seen.midday = {at:z.at, up:z.up, down:z.down,
    observation_codes:z.review.observation_codes, quotes:Object.fromEntries(z.review.observation_codes
      .map(c => [c, {price:z.quotes[c]?.price}]))};
  seen.samples = samples.concat(observation(z));
  pagesTrail = seen;
  if (z.closedVerified) {
    ref.days = ref.days.filter(d => d.date < day).slice(-19).concat(expandDaily(dayRecord(z)));
  }
  compactAnalysis(z);
  return z;
}

self.onmessage = async ({data}) => {
  const {id, kind, code, ref, prior} = data || {};
  try {
    let result;
    if (kind === 'quote') result = await pagesQuote(code);
    else {
      pagesRequire(kind === 'engine', '不支持此操作');
      if (ref || prior !== undefined) {
        if (pagesPending) await pagesPending.catch(() => {});
        if (ref) {
          pagesRequire(ref.universe && ref.holidays && Array.isArray(ref.days), '证券清单或日历不完整');
          ref.days = ref.days.filter(d => d.market_closed === true && Array.isArray(d.zt)).map(expandDaily);
          pagesRef = ref;
          pagesPrior = null;
        }
        if (prior !== undefined) pagesPrior = prior;
      }
      pagesPending ??= pagesEngine().finally(() => {pagesPending = null});
      result = await pagesPending;
    }
    self.postMessage({id, result});
  } catch (e) {
    self.postMessage({id, error: e instanceof MarketUnavailable ? e.message : '行情或研究数据核验失败，请稍后重试'});
  }
};
