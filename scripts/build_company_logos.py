#!/usr/bin/env python3
"""Fetch and pin stock logos for every security in data/theme-universe.json."""
from concurrent.futures import ThreadPoolExecutor, as_completed
import json
from pathlib import Path
import re
import urllib.parse
import urllib.request

ROOT = Path(__file__).resolve().parents[1]
UNIVERSE = json.loads((ROOT / 'data/theme-universe.json').read_text())
ASSETS = ROOT / 'assets/company-logos'
ASSETS.mkdir(parents=True, exist_ok=True)
HEADERS = {'User-Agent': 'Mozilla/5.0'}

# Only resolve securities that have no logo yet. Looking an existing one up again
# can swap in another company once a ticker is delisted and its symbol is still
# used elsewhere (NYSE:VAL Valaris became LSE:VAL ValiRx in December 2026).
PINNED_JS = ROOT / 'data/company-logos.js'
PINNED = json.loads(re.search(r'\{.*\}', PINNED_JS.read_text()).group(0)) if PINNED_JS.exists() else {}
TODO = [stock for stock in UNIVERSE if stock['id'] not in PINNED]

# TradingView has reused older parent-company icons for these listings.
# Use the current company's own domain instead.
DOMAIN_OVERRIDES = {
    '000660': 'skhynix.com',
    '207940': 'samsungbiologics.com',
    '319400': 'hyundaimovex.com',
    '010120': 'ls-electric.com',
    '006260': 'ls.com',
    '103590': 'iljin.co.kr',
    '127120': 'jslink.co.kr',
    '042660': 'hanwhaocean.com',
    '003670': 'poscofuturem.com',
    '298040': 'hyosungheavyindustries.com',
    'EKSO': 'eksobionics.com',
    'HSAI': 'hesaitech.com',
    'BRSL': 'brightstarlottery.com',
}
URL_OVERRIDES = {
    '042660': 'https://commons.wikimedia.org/wiki/Special:Redirect/file/Hanwha_Ocean_Logo.svg',
    '267260': 'https://commons.wikimedia.org/wiki/Special:Redirect/file/HD_Hyundai_Electric_logo_EN.png',
    '336260': 'https://www.doosanfuelcell.com/images/logo.png',
}


def candidates(stock):
    ticker = stock['id']
    if ticker == 'DNNON':
        return ['AMEX:DNN']  # Ondo's Denison token uses its underlying issuer.
    if stock.get('tv'):
        tv = stock['tv']
        return [tv, 'KRX:' + ticker] if tv.startswith('KOSDAQ:') else [tv]
    if re.fullmatch(r'[A-Z.]+', ticker):
        return [exchange + ticker for exchange in
                ('NASDAQ:', 'NYSE:', 'AMEX:', 'NYSEARCA:', 'TSX:', 'LSE:')]
    return []


refs = {}
for security in TODO:
    for symbol in candidates(security):
        refs.setdefault(symbol, []).append(security['id'])
symbols = list(refs)
found = {}
for start in range(0, len(symbols), 100):
    payload = {
        'symbols': {'tickers': symbols[start:start + 100], 'query': {'types': []}},
        'columns': ['logoid'],
    }
    request = urllib.request.Request(
        'https://scanner.tradingview.com/global/scan',
        data=json.dumps(payload).encode(),
        headers={**HEADERS, 'Content-Type': 'application/json'},
    )
    with urllib.request.urlopen(request, timeout=20) as response:
        for row in json.load(response).get('data', []):
            slug = row['d'][0]
            if slug and re.fullmatch(r'[a-z0-9-]+', slug):
                for ticker in refs[row['s']]:
                    found.setdefault(ticker, slug)

missing = [stock['id'] for stock in TODO
           if stock['id'] not in found and stock['id'] not in DOMAIN_OVERRIDES
           and stock['id'] not in URL_OVERRIDES]
if missing:
    raise SystemExit('Unresolved company logos: ' + ', '.join(missing))

jobs = {}
paths = {}
for stock in TODO:
    ticker = stock['id']
    if ticker in URL_OVERRIDES:
        name = ticker + ('.png' if URL_OVERRIDES[ticker].lower().endswith('.png') else '.svg')
        url = URL_OVERRIDES[ticker]
    elif ticker in DOMAIN_OVERRIDES:
        name = ticker + '.png'
        domain = DOMAIN_OVERRIDES[ticker]
        url = ('https://www.google.com/s2/favicons?domain='
               + urllib.parse.quote(domain) + '&sz=128')
    else:
        slug = found[ticker]
        name = slug + '.svg'
        url = 'https://s3-symbol-logo.tradingview.com/' + slug + '.svg'
    paths[ticker] = '/assets/company-logos/' + name
    jobs[name] = url


def download(item):
    name, url = item
    target = ASSETS / name
    if target.exists() and target.stat().st_size > 100:
        return name
    try:
        with urllib.request.urlopen(urllib.request.Request(url, headers=HEADERS), timeout=20) as response:
            data = response.read()
    except Exception as error:
        raise RuntimeError(f'Failed to download {name}: {error}') from error
    if len(data) < 100 or (name.endswith('.svg') and b'<svg' not in data[:500]):
        raise ValueError('Invalid logo: ' + name)
    target.write_bytes(data)
    return name


with ThreadPoolExecutor(max_workers=12) as pool:
    failures = []
    for future in as_completed([pool.submit(download, item) for item in jobs.items()]):
        try:
            future.result()
        except Exception as error:
            failures.append(str(error))
if failures:
    raise SystemExit('\n'.join(failures))

paths = {stock['id']: paths.get(stock['id']) or PINNED[stock['id']] for stock in UNIVERSE}
script = 'const COMPANY_LOGOS=' + json.dumps(paths, ensure_ascii=False, separators=(',', ':')) + ';\n'
PINNED_JS.write_text(script)
print(f'Pinned {len(TODO)} new securities; {len(paths)} in total.')
