"""Rolling one-calendar-month, signal-date cohorts. Public records only. No order path."""
from calendar import monthrange
from datetime import date, timedelta
from statistics import mean
from pathlib import Path
import gzip
import json
import math
import re

MAIN=('000','001','002','003','600','601','603','605')
GROUPS=('primary','backup','watch','core','early','repair')
FEE=.001


def start_day(day):
    d=date.fromisoformat(day)
    last=d.replace(day=1)-timedelta(days=1)
    return (last.replace(day=min(d.day,monthrange(last.year,last.month)[1]))+timedelta(days=1)).isoformat()


def valid(v):
    return type(v) in (int,float) and math.isfinite(v) and v>0


def pct(x,y):
    return round((x/y-1)*100,6)


def band(price):
    n=round(price*100)
    return dict(open_min=(985*n+999)//1000/100,open_max=n*105//100/100,at_0940_max=n*107//100/100)


def point(code,name,role,close,window=None):
    if not re.fullmatch('[0-9]{6}',code) or role not in GROUPS or not valid(close):
        raise ValueError('Bad signal')
    if role in ('watch','core') and not window:return dict(code=code,name=name,role=role,close=close,window={})
    w={k:float(window[k]) for k in ['open_min','open_max','at_0940_min','at_0940_max']
       if window and window.get(k) is not None}
    if role in ('primary','backup') and not all(valid(w.get(k)) for k in ['open_min','open_max','at_0940_max']):
        raise ValueError('No frozen window')
    return dict(code=code,name=name,role=role,close=close,window=w or band(close))


def benchmarks(zt,quotes):
    # Same two D-only baselines as live_benchmark._freeze. Never use D+1 to replace a stock.
    eligible=[]
    seen=set()
    for s in zt:
        code=s['code']
        if not code.startswith(MAIN) or s['lbc']<2:
            continue
        if code in seen or s.get('conflict'):
            raise ValueError('Ambiguous ladder')
        seen.add(code)
        q=quotes.get(code) or {}
        r={**s,**{k:q[k] for k in ['open','high','low','preclose'] if valid(q.get(k))}}
        r['close']=s.get('close') or s.get('price')
        if not all(valid(r.get(k)) for k in ['open','high','low','close','preclose','last_seal']):
            raise ValueError('Missing ladder data '+code)
        if abs((q.get('price') or r['close'])-r['close'])>.001:
            raise ValueError('Reference mismatch')
        if r.get('hs') and r['hs']>0 and r.get('amount',0)>0 and r['high']>r['low'] and round(r['open']/r['preclose'],8)<1.05:
            eligible.append(r)
    if not eligible:
        return []
    top=max(t['lbc'] for t in eligible)
    group=[t for t in eligible if t['lbc']==top]
    p=min(group,key=lambda t:(t['last_seal'],t['code']))
    rows=[point(p['code'],p['name'],'early',p['close'])]
    tests=[t for t in group if round(t['low']/t['open'],8)<=.98 and t['close']>t['open']]
    if tests:
        p=min(tests,key=lambda t:(-t['close']/t['low'],-t['amount'],t['code']))
        rows.append(point(p['code'],p['name'],'repair',p['close']))
    return rows


def average(bars):
    v=sum(x['volume'] for x in bars)
    if not v:return None
    if all(valid(x.get('amount')) or x['volume']==0 for x in bars):
        px=sum(x.get('amount') or 0 for x in bars)/v
        if min(x['low'] for x in bars)-.01<=px<=max(x['high'] for x in bars)+.01:
            return px
    return None


def morning(rows,day,opening,n):
    if not rows or len(rows)<n:return []
    for i,b in enumerate(rows[:n]):
        t=(575 if i<24 else 785)+5*(i%24)
        if i>=48 or b['day'][:16]!=f'{day} {t//60:02d}:{t%60:02d}' or not all(valid(b[k]) for k in ('open','close','high','low')):
            return []
        if b['volume']>0 and not valid(b.get('amount')):return []
        if not 0<b['low']<=min(b['open'],b['close'])<=max(b['open'],b['close'])<=b['high'] or b['volume']<0:
            return []
    return rows if abs(rows[0]['open']-opening)<.001 else []


def entry(x,q,day,bars):
    if not q or not all(valid(q.get(k)) for k in ['open','close','prev','volume']):
        return
    prev=x['close']
    if abs(q['prev']-prev)>.001 or q.get('corporate_action'):
        x['issue']='除权或昨收不一致'
        return
    op=q['open']
    gap=pct(op,prev)
    w=x['window']
    ok=(-1.5<=gap<=5 and w['open_min']<=op<=w['open_max']) if 'open_min' in w and 'open_max' in w else None
    x.update(entry=day,d1=pct(q['close'],prev),gap=gap,opening=op,in_window=ok,
             d1close=q['close'],open_to_close=pct(q['close'],op))
    if x['role'] in ('watch','core'):return
    if not ok:
        x['filter']='open'
        return
    if not x['code'].startswith(MAIN):return
    b=morning(bars,day,op,3)
    if not b or not all(valid(r['volume']) for r in b[:3]):return
    vw=average(b[:2])
    price=b[1]['close']
    if not vw:return
    x.update(p940=price,vwap=round(vw,4),estimated=not all(valid(r.get('amount')) for r in b[:2]))
    ceiling=q.get('limit_up') or (round(prev*100)*110+50)//100/100
    def allowed(p):
        return (p>=op and p>vw and p>=w.get('at_0940_min',0) and p<=w['at_0940_max']
                and pct(p,prev)<=7 and (ceiling-p)/prev>=.02-1e-9)
    if (ceiling-op)/prev<.01-1e-9 or not allowed(price):
        x['filter']='price'
        return
    buy=b[2]['open']
    if not allowed(buy) or buy>=ceiling:
        x['filter']='next'
        return
    x.update(filter='pass',buy=buy,weight=.025 if gap>3 else .05)


def exit_orders(bars,prev,buy):
    # A bar must close before its signal can be filled at the next bar's opening price.
    op=bars[0]['open']
    gap=pct(op,prev)
    parts=[]
    left=1
    if gap>=3:
        parts.append((1,.5,'高开减半'))
        left=.5
    for i in range(1,7):
        last=bars[i-1]['close']
        if gap>=3:
            if last<(average(bars[:i]) or 0) or pct(last,max(r['high'] for r in bars[:i]))<=-3:
                return parts+[(i,left,'破均价或回落')]
        elif gap<=-2 and i==1 and last<=op:
            return [(i,1,'低开未收复')]
        elif pct(last,buy)>=5:
            return parts+[(i,left,'盈利达到5%')]
        elif pct(last,buy)>=3 and left==1:
            parts.append((i,.5,'盈利达到3%'))
            left=.5
    return parts+[(6,left,'10点结束')]


def exit_sim(x,q,day,bars):
    if not x.get('entry') or not q or not all(valid(q.get(k)) for k in ['open','prev','volume']):return
    if abs(q['prev']-x['d1close'])>.001 or q.get('corporate_action'):return
    x.update(exit_day=day,d2_gap=pct(q['open'],q['prev']))
    if not x.get('buy'):return
    b=morning(bars,day,q['open'],7)
    if not b or any(average(b[:i]) is None for i in range(1,7)):return
    floor=q.get('limit_down') or (round(q['prev']*100)*90+50)//100/100
    sells=[]
    for i,weight,reason in exit_orders(b,q['prev'],x['buy']):
        while i<len(b):
            if not morning(b,day,q['open'],i+1):return
            if b[i]['open']>floor and b[i]['volume']>0:break
            i+=1
        if i==len(b):return
        sells.append(dict(time='13:00' if i==24 else b[i-1]['day'][11:16],price=b[i]['open'],weight=weight,reason=reason))
    price=sum(r['price']*r['weight'] for r in sells)
    x.update(sales=sells,sell=round(price,5),net=pct(price*(1-FEE),x['buy']*(1+FEE)))


def stats(rows):
    def summary(field):
        a=[x[field] for x in rows if x.get(field) is not None]
        wins=[v for v in a if v>0]; losses=[v for v in a if v<0]
        return dict(n=len(a),wins=len(wins),mean=round(mean(a),4) if a else None,
                    rate=round(100*len(wins)/len(a),2) if a else None,worst=min(a,default=None),
                    ratio=round(mean(wins)/-mean(losses),3) if wins and losses else None)
    return dict(total=len(rows),d1=summary('d1'),intraday=summary('open_to_close'),d2=summary('d2_gap'),
                inside=sum(x.get('in_window') is True for x in rows),
                triggered=sum(bool(x.get('buy')) for x in rows),sim=summary('net'))


def report(days):
    end=days[-1]['day']
    days=[d for d in days if d['day']>=start_day(end)]
    if len({d['day'] for d in days})!=len(days) or sorted(days,key=lambda d:d['day'])!=days:raise ValueError('Date order')
    rows=[x for d in days for x in d['items']]
    versions={}
    for d in days:
        if d['kind']!='official':continue
        v=versions.setdefault(d['version'],[])
        v.extend(x for x in d['items'] if x['role']=='primary')
    return dict(start=days[0]['day'],end=end,days=days,
                totals={r:stats([x for x in rows if x['role']==r]) for r in GROUPS},
                versions={v:stats(items) for v,items in versions.items()})


def five_minutes(code,day):
    from urllib.parse import urlencode
    import urllib.request
    if not re.fullmatch(r'\d{6}',code) or not code.startswith(MAIN):return []
    sym=('sh' if code.startswith('6') else 'sz')+code
    url='https://quotes.sina.cn/cn/api/json_v2.php/CN_MarketDataService.getKLineData?'
    try:
        with urllib.request.urlopen(url+urlencode(dict(symbol=sym,scale=5,ma='no',datalen=150)),timeout=8) as r:
            raw=json.loads(r.read(250000))
        bars=[dict(day=b['day'],**{k:float(b[k]) for k in ('low','open','high','close','volume','amount')})
              for b in raw if b['day'][:10]==day]
        if not bars or any(b['volume'] and not b['low']-.01<=b['amount']/b['volume']<=b['high']+.01 for b in bars):
            return []
        return bars
    except (KeyError,TypeError,OSError,ValueError):
        return []


def daily_signals(frame):
    r,day=frame['review'],frame['date']
    official=r.get('publication_status')=='verified' and r.get('research_only') is False
    if r['day']!=day or not r.get('closedVerified') or (r.get('pool_codes') and not official):
        raise ValueError('Invalid close')
    for key in ('pool_codes','observation_codes'):
        codes=r.get(key) or []
        if len(codes)!=len(set(codes)):raise ValueError('Duplicate signal')
    quotes=frame['quotes']
    items=[]
    try:
        items.extend(benchmarks(frame['zt'],quotes))
    except (KeyError,TypeError,ValueError):
        pass
    for c in r.get('pool_codes',[]):
        role='primary' if c==r.get('primary_code') else 'backup' if c in r.get('backup_codes',[]) else None
        q=quotes[c]
        items.append(point(c,q['name'],role,q['price'],r['entry_windows'][c]))
    for c in r.get('observation_codes',[]):
        if c in quotes and c not in r.get('pool_codes',[]) and valid(quotes[c].get('price')):
            items.append(point(c,quotes[c]['name'],'watch',quotes[c]['price'],r.get('watch_windows',{}).get(c)))
    core=r.get('leadership_review',{}).get('roles',{}).get('emotion_core',{}).get('code')
    if core in quotes and valid(quotes[core].get('price')):
        items.append(point(core,quotes[core]['name'],'core',quotes[core]['price']))
    return dict(day=day,kind='official' if official else 'research',version=r.get('decision_revision') or r.get('selection_policy'),
                items=items,empty=not r['pool_codes'] if official else None)


def advance(old,frame,ref,fetch=five_minutes):
    from concurrent.futures import ThreadPoolExecutor
    day=frame['date']
    if frame.get('phase')!='closed' or not frame.get('closedVerified') or day<old['end']:return old
    if old['end']==day and old['days'][-1]['kind']=='official':
        return old
    dates=[d['date'] for d in ref['days'] if d.get('market_closed') and d['date']<=day]
    if len(dates)<3 or dates[-2:]!=[frame['previous'],day]:raise ValueError('Missing history')
    before=[x for x in old['days'] if x['day']<day]
    new=daily_signals(frame)
    if not before or before[-1]['day'] not in dates:raise ValueError('No overlap with previous month')
    before.extend(dict(day=d,kind='missing',version=None,items=[],empty=None) for d in dates if before[-1]['day']<d<day)
    if [b['day'] for b in before[-2:]]!=dates[-3:-1]:raise ValueError('Day mismatch')
    work=[(i,x) for i in [1,2] for x in before[-i]['items']]
    symbols={x['code'] for i,x in work if (i==1 and x['role'] not in ('watch','core') or i==2 and x.get('buy'))}
    with ThreadPoolExecutor(3) as pool:
        series=dict(zip(sorted(symbols),pool.map(lambda c:fetch(c,day),sorted(symbols))))
    for i,x in work:
        c=x['code']
        q=frame['quotes'].get(c)
        if not q or q.get('conflict') or q.get('stale') or not (q.get('at') or '').startswith(day):continue
        tick=dict(prev=q['preclose'],open=q['open'],close=q['price'],volume=q['volume'],limit_up=q.get('limit'),limit_down=q.get('lower'))
        bars=series.get(c,[])
        if bars and (bars[-1]['day'][11:16]!='15:00' or bars[-1]['close']!=q['price']):bars=[]
        if i==1 and 'filter' not in x:entry(x,tick,day,bars)
        if i==2 and 'net' not in x:exit_sim(x,tick,day,bars)
    return report(before+[new])


if __name__=='__main__':
    data=Path('docs/data')
    path=data/'month.json'
    cur=json.loads(path.read_text())
    current=json.loads(gzip.decompress((data/'latest.json.gz').read_bytes()))
    ref=json.loads(gzip.decompress((data/'ref.json.gz').read_bytes()))
    result=advance(cur,current['frame'],ref)
    blob=json.dumps(result,ensure_ascii=False,allow_nan=False,separators=(',',':'))
    temp=path.with_suffix('.new')
    temp.write_text(blob)
    temp.replace(path)
    print('Month through',result['end'],'sessions',len(result['days']))
