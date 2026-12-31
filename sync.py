"""Build the read-only public market cache from the desk's guest endpoints.

No account, secret, owner's RPC, order, private database or local report is needed.
The seed is a public market reference. Only market fields are copied from it.
"""
import argparse
import calendar
import concurrent.futures
from datetime import date, datetime, timedelta, timezone
import gzip
import json
import math
import os
from pathlib import Path
import re
import tempfile
from urllib.parse import urlencode, urlsplit
import urllib.request

ORIGIN = 'https://ashare-desk-hp-1215.whp1069321584.chatgpt.site/api/live/'
CST = timezone(timedelta(hours=8))
MAX_BYTES = 24 * 1024 * 1024
FRAME = """date at phase mode quotes indexes coverage turnover health up down flat minutes
zt zb dt sectors concepts poolAudit flow_alt flow_sample previous nextDay version reconstructed
analysis closedVerified news concentration changes cloud midday plan review swing warning lag5"""
CARD = """day signal_date entry_date exit_date generated_at kind closedVerified market_closed
summary text sections header footer pool_summary research_only publication_status selection_policy
execution_revision decision_revision primary_code backup_codes pool_codes entry_windows observation_codes
watch_windows candidates prior_acceptance leadership_review relay_review research_paths expectation_review
evidence decision_review release_revision observations swing close_quality"""
OFFICE = """day now signal_date entry_date revision publication_status observations swing evening
verified candidates report_day report_quality empty_reason"""
# Only recognized output keys and market identifier keys survive at any depth.
SAFE = set((FRAME + ' ' + CARD + ' ' + OFFICE + ' ' + """
above above_vwap above_vwap_pct acceptance active alternate_flows amount amount_ratio amount_share
anchor announcement_checked announcement_cutoff announcement_index announcement_review appearances
ask ask_size at_0940_max at_0940_min auction backup basic_window beijing benchmark bid bid_size blocked
board boards breadth broken broken_seal business business_verified challengers change_pct check_key checked
checked_at close code codes comparisons complete completed condition conditions conflict conflicts
core_evidence cores count counterevidence covered_codes d_open_gap_pct days details disclosures docs
drawdown_pct earlier early eastmoney eligible eligibleCount eligible_sample emotion emotion_core
entry_rules entry_status entry_window events evidence_refs excess_pct expansion failed fallback
feedback final_limit_up first first_seal fit flow flow15 flow30 flow5 flow_at flow_source focus
from_high_pct fund head headCode height height_conflicts high history history_days hot hs identity
identity_verified inactive industries industry industry_peers intraday invalid invalidation isolated
items label laggards last_seal later_industry_codes lbc leader leader_closes leader_codes leader_evidence
leader_name leader_rule leaders leading_metrics limit limit_down limit_up limit_up_count lines link liquid
liquidity listingDate listingNote low low_info low_to_close_pct lower main market market.concepts market.dt
market.flow_alt market.flows market.indexes market.sectors market.zb market.zt material_risk mean_pct
members minute_flows missing missing_flow missing_history name next_check note notes notice ok one_word
open open_count open_gap_pct open_in_window open_max open_min open_pct open_to_close_pct ordinary_abnormal
other_code other_tiers own_price path paths pattern pct peer_closes peer_codes peer_review peer_rule
peer_support peers pending phase_qualified plan pool pool_audit pool_conflicts position20 positive preclose
preferred_code previous_volume_verified price primary promoted promoted_codes promotion promotion_5d pullback_pct
quote quote_at quote_cutoff quoted quoted_limits rank ranking rate ratio raw_counts reason rebound_pct
received reference_limit regime relative relative_strength_verified relay relock_lower_bound relock_seconds
repair repaired required_entry_checks research restored_sessions return5 reversal rise rising_pct risk
role roles route rows sample sampleCount sampled scanned scope score seal_delta seal_rate sectorCount
selection_basis selection_role setup_type share5 share_rising signals sina source source_at sources
space space_core stability stage stale status stockCount stocks strength strength_rank style support
support_rank support_verified tail target_max target_min test tested theme theme_negative theme_verified
themes thesis tiers title today topic_codes total track trend trend_core trigger turnover_change
turnover_visible unit universe universe.beijing unpriced unquoted up upper valid volume vwap watch_codes
watch_window window zbc 主板 创业板 北交所 科创板 minute values ticks quotes market_closed
board_codes basis open_range price_range locked spread day_high day_low
leader_review relay_order priority order relay22 turnover_height
""").split())
CODE = re.compile(r'[0-9]{6}')
KEY = re.compile(r'(?:[0-9]{1,6}|BK[0-9]{3,6}|leader_support_[0-9]{6})')
UNSAFE = re.compile(r'(?i)(?:bearer\s+|access[_-]?token|password\s*[:=]|secret\s*[:=]|api[_-]?key\s*[:=]|webhook|/Users/|/private/|/home/|\.dingtalk\.com|chatgpt\.site|/mcp\b|/relay/|[\w.+-]+@[\w.-]+\.[a-z]{2,}|(?<!\d)1[3-9]\d{9}(?!\d)|-----BEGIN .*KEY)')
PUBLIC_LINKS = {'static.cninfo.com.cn', 'disc.static.szse.cn', 'www.szse.cn', 'www.sse.com.cn',
                'vip.stock.finance.sina.com.cn', 'pdf.dfcfw.com', 'data.eastmoney.com'}


def pick(obj, fields):
    return {k: obj[k] for k in fields.split() if k in obj}


def public(value):
    if isinstance(value, dict):
        out = {k: public(v) for k, v in value.items() if k in SAFE or KEY.fullmatch(k)}
        # Scoring components are public. Never relay the identically named
        # delivery/receipt count in operations.
        if isinstance(value.get('parts'), dict) and 'score' in value:
            out['parts'] = public(pick(value['parts'], 'identity industry reversal stability fit liquidity'))
        return out
    if isinstance(value, list):
        return [public(v) for v in value]
    if isinstance(value, str):
        if UNSAFE.search(value):
            raise ValueError('Private field in market data')
        if '://' in value:
            url = urlsplit(value)
            if (url.scheme not in ('http', 'https') or url.netloc not in PUBLIC_LINKS
                    or re.search(r'(?i)(token|key|auth|session|secret|cookie|sig)=', url.query)):
                return ''
    return value


def stamp(raw, day):
    if not re.fullmatch(r'\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,6})?\+08:00', raw or ''):
        raise ValueError('Timestamp missing')
    t = datetime.fromisoformat(raw)
    if t.date().isoformat() != day or t > datetime.now(CST) + timedelta(seconds=90):
        raise ValueError('Unexpected market date')
    return t


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


def read(endpoint, **params):
    if endpoint not in ('engine', 'timeline', 'snapshot', 'archive', 'operations'):
        raise ValueError('Unsupported data channel')
    url = ORIGIN + endpoint + ('?' + urlencode(params) if params else '')
    req = urllib.request.Request(url, headers={'Accept': 'application/json', 'Cache-Control': 'no-cache'})
    with urllib.request.build_opener(NoRedirect()).open(req, timeout=32) as res:
        if res.status != 200 or res.headers.get_content_type() != 'application/json':
            raise ValueError('No JSON response')
        raw = res.read(MAX_BYTES + 1)
        if len(raw) > MAX_BYTES:
            raise ValueError('Public response too large')
        return json.loads(raw)


def card(obj, day):
    if obj.get('day') != day or obj.get('signal_date') != day:
        raise ValueError('Report day mismatch')
    stamp(obj['generated_at'], day)
    out = public(pick(obj, CARD))
    if out.get('publication_status') == 'verified':
        if not out.get('closedVerified') or out.get('research_only') is not False:
            raise ValueError('Inconsistent publication status')
    return out


def frame(z):
    day = z['date']
    ts = stamp(z['at'], day)
    if z.get('mode') != 'live' or z.get('reconstructed') or not z.get('analysis') or len(z['quotes']) < 3000:
        raise ValueError('Incomplete live frame')
    if z.get('closedVerified') and (z['phase'] != 'closed' or ts.hour < 15):
        raise ValueError('Unexpected close')
    if z.get('swing') and (z['swing']['day'] != day or z['swing']['at'] != z['at']):
        raise ValueError('Different swing batch')
    row = public(pick(z, FRAME))
    row['review'] = card(z['review'], day)
    if row['review']['generated_at'] != z['at']:
        raise ValueError('Different analysis batch')
    # Never relay trade actions, even when captured during the original ten-second window.
    row['plan'] = {'mode': 'watch', 'status': 'watch', 'label': '只读研究', 'reason': '仅展示观察条件，不确认委托。',
                   'signal_date': z.get('previous'), 'entry_date': day, 'items': [], 'codes': [],
                   'primary': None, 'backup': [], 'watch_codes': row['review'].get('observation_codes', []),
                   'cap': 0, 'executable': []}
    return row


def office_state(raw):
    day = raw['day']
    stamp(raw['now'], day)
    obj = public(pick(raw, OFFICE))
    if obj.get('verified'):
        if obj.get('publication_status') != 'verified' or not obj.get('signal_date') or not obj.get('entry_date'):
            raise ValueError('No confirmed plan')
        if day != obj['signal_date' if obj.get('evening') else 'entry_date'] or obj['signal_date'] >= obj['entry_date']:
            raise ValueError('Plan date mismatch')
    if obj.get('swing') and obj['swing']['day'] != day:
        raise ValueError('Wrong swing day')
    obj.update(gate=None, historyGate=None)
    return obj


def candle(values, close):
    """Only explicit OHLC. An unchanged valid one-price day is legitimate."""
    if not isinstance(values, list) or len(values) != 3:
        return False
    if not all(type(v) in (int, float) and math.isfinite(v) and v > 0 for v in [*values, close]):
        return False
    op, hi, lo = values
    return lo <= min(op, close) <= max(op, close) <= hi


def daily(d):
    fields = 'date at up down flat turnover zt zb dt indexes acceptance'
    result = public(pick(d, fields))
    if d.get('at') and stamp(d['at'], d['date']).hour < 15:
        raise ValueError('Not a closing record')
    if d.get('review', {}).get('prior_acceptance'):
        result['acceptance'] = public(d['review']['prior_acceptance'])
    if not all(isinstance(result.get(k), list) for k in ('zt', 'zb', 'dt')):
        raise ValueError('Incomplete pools')
    ticks = d.get('ticks')
    if ticks is None:
        ticks = {c: [q.get(k) for k in ('price', 'pct', 'amount')] for c, q in d['quotes'].items()
                 if not q.get('conflict') and not q.get('stale')}
    result['ticks'] = {c: q for c, q in ticks.items() if CODE.fullmatch(c) and isinstance(q, list)
                       and len(q) == 3 and all(isinstance(x, (int, float)) and math.isfinite(x) for x in q)
                       and q[0] > 0 and q[2] >= 0}
    if len(result['ticks']) < 3000:
        raise ValueError('Insufficient daily volume coverage')
    # Keep the stable three-field ticks contract for the research workers.
    ranges = d.get('ohl') or {}
    if d.get('quotes'):
        ranges = quote_ranges(d, result['ticks'])
    result['ohl'] = {c: ranges[c] for c, tick in result['ticks'].items()
                     if tick[2] > 0 and candle(ranges.get(c), tick[0])}
    result['market_closed'] = True
    return result


def quote_ranges(d, ticks):
    ranges = {}
    for c, q in d['quotes'].items():
        if (c not in ticks or ticks[c][0] != q.get('price') or ticks[c][2] <= 0
                or any(q.get(k) for k in ('conflict', 'stale', 'suspended'))
                or q.get('volume') == 0 or (q.get('at') or '')[:10] != d['date']):
            continue
        values = [q.get(k) for k in ('open', 'high', 'low')]
        if candle(values, ticks[c][0]):
            ranges[c] = values
    return ranges


def historical(day):
    candidates = [t for t in read('timeline', day=day)['times'] if t.startswith(day+'T') and t[11:16] >= '15:00']
    for t in sorted(candidates, reverse=True)[:3]:
        stamp(t, day)
        d = read('snapshot', at=t)
        if d['at'] == t and d['date'] == day and d.get('closedVerified') and d['phase'] == 'closed':
            return daily(d)
    raise ValueError('Missing historical close '+day)


def backfill_ohl(out, seed=None):
    """Migrate legacy closes once. Do not change daily ticks, ranking or snapshot dates."""
    path = Path(out)/'data/ref.json.gz'
    ref = unpack(path)
    pending = [r for r in ref['days'] if not r.get('ohl') and r.get('market_closed')]
    if not pending:
        return
    known = {r['date']: r for r in (seed or {}).get('days', []) if r.get('market_closed')}
    for row in pending:
        src = known.get(row['date'], {})
        row['ohl'] = {c: v for c, v in src.get('ohl', {}).items() if c in row['ticks']
                      and row['ticks'][c][0] == src['ticks'][c][0] and row['ticks'][c][2] > 0
                      and candle(v, row['ticks'][c][0])}
    pending = [r for r in pending if not r['ohl']]
    with concurrent.futures.ThreadPoolExecutor(3) as pool:
        jobs = {pool.submit(historical, r['date']): r for r in pending}
        for job in concurrent.futures.as_completed(jobs):
            row = jobs[job]
            try:
                source = job.result()
                if source['date'] != row['date']:
                    continue
                row['ohl'] = {c: v for c, v in source['ohl'].items() if c in row['ticks']
                              and row['ticks'][c][0] == source['ticks'][c][0] and row['ticks'][c][2] > 0}
                print('OHLC', row['date'], len(row['ohl']))
            except (OSError, ValueError, KeyError, TypeError):
                print('OHLC incomplete', row['date'])
    persist(path, encode(ref))


def exchange_month(month):
    # Same strict contract as web/live_cloud/calendar.js. Never infer that a
    # missing or partially published month represents a weekday-only calendar.
    year, num = map(int, month.split('-'))
    count = calendar.monthrange(year, num)[1]
    url = 'https://www.szse.cn/api/report/exchange/onepersistenthour/monthList?month=' + month
    with urllib.request.build_opener(NoRedirect()).open(url, timeout=9) as res:
        data = json.loads(res.read(65536))['data']
    if not isinstance(data, list) or len(data) != count:
        raise ValueError('Partial exchange calendar')
    closed = []
    for i, row in enumerate(data, 1):
        dt = date(year, num, i)
        if (row['jyrq'] != dt.isoformat() or row['jybz'] not in ('0','1')
                or row['zrxh'] != dt.isoweekday() % 7 + 1
                or dt.weekday() >= 5 and row['jybz'] != '0'):
            raise ValueError('Unverified exchange calendar')
        if row['jybz'] == '0':
            closed.append(dt.strftime('%m-%d'))
    if count - len(closed) < 9:
        raise ValueError('Unpublished exchange calendar')
    return closed


def update_calendar(src, holidays, day):
    remote = {v for v in src.get('remoteYears', []) if v in holidays}
    months = {k: {'verified': True, 'at': v['at']} for k, v in src.get('exchangeMonths', {}).items()
              if re.fullmatch(r'20[0-9]{2}-[01][0-9]', k) and k[:4] in remote and v.get('verified') is True
              and isinstance(v.get('at'), int)}
    now = int(datetime.now(CST).timestamp()*1000)
    needed = {(date.fromisoformat(day)+timedelta(days=shift)).strftime('%Y-%m') for shift in (-24,0,8)}
    for month in sorted(needed):
        year = month[:4]
        if year in holidays and year not in remote:
            continue
        if month in months and 0 <= now - months[month]['at'] < 21600000:
            continue
        try:
            dates = exchange_month(month)
        except (OSError, KeyError, TypeError, ValueError):
            continue
        remote.add(year)
        holidays[year] = sorted([h for h in holidays.get(year, []) if h[:2] != month[5:]] + dates)
        months[month] = {'verified': True, 'at': now}
    return {'remoteYears': sorted(remote), 'exchangeMonths': months}


def history(src, z):
    listings = {c: public(pick(q, 'name industry concepts board_codes')) for c, q in src['universe'].items()
                if CODE.fullmatch(c) and isinstance(q.get('name'), str)}
    for c, q in z['quotes'].items():
        if CODE.fullmatch(c) and q.get('name'):
            listings.setdefault(c, {}).update(public({k: q[k] for k in ('name', 'industry') if q.get(k)}))
    if len(listings) < 4500:
        raise ValueError('Incomplete listing universe')
    holidays = {y: [x for x in v if re.fullmatch(r'\d\d-\d\d', x)] for y, v in src['holidays'].items()
                if re.fullmatch(r'20\d\d', y)}
    calendar_fields = update_calendar(src, holidays, z['date'])
    expected = list(dict.fromkeys(z['cloud']['days']))
    if not expected or expected[-1] != z['previous'] or expected != sorted(expected) or z['previous'] >= z['date']:
        raise ValueError('Missing closing calendar')
    if z.get('closedVerified'):
        expected.append(z['date'])
    expected = expected[-15:]
    dates = [date.fromisoformat(d) for d in expected]
    for a, b in zip(dates, dates[1:]):
        cur = a + timedelta(days=1)
        while cur < b:
            if (cur.weekday() < 5 and str(cur.year) in holidays and
                    cur.strftime('%m-%d') not in holidays[str(cur.year)]):
                raise ValueError('Missing trading day')
            cur += timedelta(days=1)
    records = {d['date']: daily(d) for d in src['days'] if d['date'] in expected and d.get('market_closed', True)}
    if z.get('closedVerified'):
        records[z['date']] = daily(z)
    pending = [d for d in expected if d not in records]
    with concurrent.futures.ThreadPoolExecutor(3) as pool:
        jobs = {day: pool.submit(historical, day) for day in pending}
        for day, job in jobs.items():
            try:
                record = job.result()
                if record['date'] == day:
                    records[day] = record
            except (OSError, KeyError, ValueError, TypeError):
                continue
    # Do not splice over gaps. selectHistory also checks that the last session
    # really is the predecessor of the browser's current trading day.
    missing = [d for d in expected if d not in records]
    end = max(records, default=None)
    contiguous = []
    for d in reversed(expected):
        if not end or d > end:
            continue
        if d not in records:
            break
        contiguous.append(records[d])
    status = 'verified' if len(contiguous) >= 10 and end == expected[-1] else 'pending'
    return {'asof': end, 'universe': listings, 'meta': public(pick(src['meta'], 'sectors concepts')),
            'holidays': holidays, 'days': contiguous[::-1], 'history_status': status,
            'history_missing': missing, **calendar_fields}


def unpack(path):
    with gzip.open(path) as f:
        return json.load(f)


def encode(obj):
    raw = json.dumps(obj, ensure_ascii=False, allow_nan=False, separators=(',', ':')).encode()
    return gzip.compress(raw, compresslevel=6, mtime=0)


def persist(path, buf):
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as tmp:
        try:
            tmp.write(buf)
            tmp.flush()
            tmp.close()
            os.chmod(tmp.name, 0o644)
            os.replace(tmp.name, path)
        finally:
            Path(tmp.name).unlink(missing_ok=True)


def merge(old, z, op, prior):
    prev = old.get('frame')
    if prev:
        if z['at'] < prev['at']:
            raise ValueError('Refusing stale sample')
        if prev['date'] == z['date']:
            saved = prev['review']
            if prev.get('closedVerified') and not z.get('closedVerified'):
                raise ValueError('Refusing loss of verified close')
            if saved.get('publication_status') == 'verified' and z['review'] != saved:
                raise ValueError('Refusing replacement of a confirmed plan')
        if prev['date'] == z.get('previous') and prev['review'].get('publication_status') == 'verified':
            prior = prev['review']
    office = old.get('office') or {}
    if office and op['now'] < office['now']:
        raise ValueError('Refusing stale office')
    if office.get('verified') and office.get('signal_date') == op.get('signal_date') and not op.get('verified'):
        raise ValueError('Lost publication confirmation')
    if op['day'] < z['date'] or op['day'] > z['date'] and z.get('nextDay') and op['day'] > z['nextDay']:
        raise ValueError('Office date mismatch')
    if op.get('verified'):
        source = z['review'] if op['signal_date'] == z['date'] else prior
        if not source or source.get('publication_status') != 'verified' or source.get('day') != op['signal_date']:
            raise ValueError('Missing confirmed report')
        if source.get('pool_codes') != [x['code'] for x in op['candidates']]:
            raise ValueError('Confirmed pool mismatch')
    return {'frame': z, 'office': op, 'prior': prior, 'synced_at': datetime.now(CST).isoformat(timespec='seconds')}


def sync(out, bootstrap=None):
    dest = Path(out) / 'data'
    dest.mkdir(exist_ok=True, parents=True)
    latest, ref = dest / 'latest.json.gz', dest / 'ref.json.gz'
    old = unpack(latest) if latest.exists() else {}
    if not ref.exists() and bootstrap is None:
        raise ValueError('First run needs a public reference')
    src = unpack(ref if ref.exists() else bootstrap)
    z = frame(read('engine'))
    op = office_state(read('operations'))
    prior = old.get('prior')
    if not prior or prior.get('day') != z.get('previous') or prior.get('publication_status') != 'verified':
        try:
            prior = card(read('archive', day=z['previous']), z['previous'])
        except (OSError, ValueError, KeyError):
            if not prior or prior.get('day') != z['previous']:
                prior = None
    current = merge(old, z, op, prior)
    data = history(src, z)
    ref_buf, latest_buf = encode(data), encode(current)
    persist(ref, ref_buf)
    persist(latest, latest_buf)
    print('Market', z['at'], 'history', len(data['days']), 'publication', op.get('publication_status'),
          'research', len(z['analysis']['research']['ranking']), 'swing', len((z.get('swing') or {}).get('items', [])))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--out', type=Path, required=True)
    parser.add_argument('--bootstrap', type=Path)
    args = parser.parse_args()
    try:
        sync(args.out, args.bootstrap)
    except (OSError, ValueError, KeyError, TypeError, AttributeError) as exc:
        raise SystemExit('No update. Check source availability and consistency. '+type(exc).__name__+
                         (': '+str(exc)[:64] if type(exc) is ValueError else '')) from None
