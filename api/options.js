// Option walls and gamma for one US stock in the dashboard universe.
// Open interest: OCC series search (published once a day). IV: TradingView. Spot: Yahoo.
const universe = require('../data/theme-universe.json');
const { parseOCC, parseIV, analyze } = require('../lib/options.js');

const US = ['NASDAQ', 'NYSE', 'AMEX', 'NYSEARCA'];
const allowed = new Set(universe
  .filter(s => /^[A-Z]{1,5}$/.test(s.id) && !s.proxy && s.id !== 'DNNON' && (!s.tv || US.includes(s.tv.split(':')[0])))
  .map(s => s.id));
const HEAD = { 'user-agent': 'Mozilla/5.0' };
const DAYS = 35; // same near-term window a reader sees on the chart

async function get(url, options, ms) {
  const r = await fetch(url, { ...options, signal: AbortSignal.timeout(ms) });
  if (!r.ok) throw new Error(new URL(url).hostname + ' ' + r.status);
  return r;
}

module.exports = async (req, res) => {
  if (req.method !== 'GET') return res.status(405).json({ error: 'GET only' });
  const symbol = String(req.query.symbol || '');
  if (!allowed.has(symbol)) return res.status(404).json({ error: 'No US options for this symbol' });
  try {
    const [occ, tv, yahoo] = await Promise.all([
      get('https://marketdata.theocc.com/series-search?symbolType=U&symbol=' + symbol, { headers: HEAD }, 50000).then(r => r.text()),
      get('https://scanner.tradingview.com/options/scan2', {
        method: 'POST', headers: { ...HEAD, 'content-type': 'application/json' },
        body: JSON.stringify({
          columns: ['expiration', 'iv', 'option-type', 'strike'],
          filter: [{ left: 'type', operation: 'equal', right: 'option' }, { left: 'root', operation: 'equal', right: symbol }],
          ignore_unknown_fields: true,
          index_filters: [{ name: 'underlying_symbol', values: US.slice(0, 3).map(x => x + ':' + symbol) }],
        }),
      }, 20000).then(r => r.json()),
      get('https://query1.finance.yahoo.com/v8/finance/chart/' + symbol + '?range=1d&interval=1d', { headers: HEAD }, 12000).then(r => r.json()),
    ]);
    const spot = yahoo.chart.result[0].meta.regularMarketPrice;
    const rows = parseOCC(occ, symbol).filter(r => Date.parse(r.exp + 'T21:00:00Z') > Date.now());
    const near = rows.filter(r => Date.parse(r.exp) < Date.now() + DAYS * 864e5);
    const iv = parseIV(tv);
    let options = analyze(near, iv, spot);
    if (!options) {
      const next = [...new Set(rows.map(r => r.exp))].sort().find(e => analyze(rows.filter(r => r.exp === e), iv, spot));
      if (next) options = analyze(rows.filter(r => r.exp === next), iv, spot);
    }
    res.setHeader('Cache-Control', 'public, s-maxage=3600, stale-while-revalidate=86400');
    return res.status(200).json({ symbol, asof: new Date().toISOString(), options });
  } catch (err) {
    return res.status(502).json({ error: 'Options data unavailable' });
  }
};
