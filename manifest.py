"""Write a small landing payload. Restore only previously published, same-origin public data."""
import gzip
import hashlib
import json
from pathlib import Path
import sys
from urllib.request import urlopen

DATA = Path('docs/data')
SITE = 'https://wuhaopengpm.github.io/ashare/data/'


def digest(raw):
    return hashlib.sha256(raw).hexdigest()


def read_site(path):
    with urlopen(SITE+path, timeout=40) as r:
        if r.geturl() != SITE+path:
            raise ValueError('Unexpected redirect')
        b = r.read(18*1024**2)
        if len(b) >= 18*1024**2:
            raise ValueError('Unexpected size')
        return b


def restore():
    prev = json.loads(read_site('manifest.json'))
    if prev.get('month'):
        latest_month = read_site('month.json')
        if digest(latest_month) != prev['month']:
            raise ValueError('Inconsistent monthly report')
        if json.loads(latest_month)['end'] > json.loads((DATA/'month.json').read_text())['end']:
            (DATA/'month.json').write_bytes(latest_month)
    seed = json.loads(gzip.decompress((DATA/'latest.json.gz').read_bytes()))
    if seed['synced_at'] >= prev['synced_at']:
        return
    for name in ['ref', 'latest']:
        path = name+'.json.gz'
        b = read_site(path)
        if digest(b) != prev[name]:
            raise ValueError('Inconsistent deployment: '+name)
        (DATA/path).write_bytes(b)


def generate():
    result = {n:digest((DATA/(n+'.json.gz')).read_bytes()) for n in ['ref','latest']}
    result['month'] = digest((DATA/'month.json').read_bytes())
    latest = json.loads(gzip.decompress((DATA/'latest.json.gz').read_bytes()))
    frame = latest['frame']
    def thin(d):
        keys = ['text','kind','entry_date','day','pool_codes','observation_codes','publication_status',
                'candidates','market_closed','primary_code','backup_codes','entry_windows','observation_windows']
        return {k:d[k] for k in keys if d and k in d}
    result.update(at=frame['at'], synced_at=latest['synced_at'], office=latest['office'],
                  signal=latest['office'].get('signal_date'), card=thin(frame['review']), prior=thin(latest.get('prior')))
    (DATA/'manifest.json').write_text(json.dumps(result,ensure_ascii=False,separators=(',',':')),encoding='utf8')


if __name__ == '__main__':
    if '--restore' in sys.argv:
        from sync import unpack, backfill_ohl
        seed = unpack(DATA/'ref.json.gz')
        restore()
        backfill_ohl(DATA.parent, seed)
    else:
        generate()
