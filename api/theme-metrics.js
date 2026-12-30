// Theme-card market caps and share volume from TradingView's public screener.
// The universe is fixed in the repository; callers cannot choose scanner symbols.
const universe = require('../data/theme-universe.json');
const URL = 'https://scanner.tradingview.com/global/scan';

function candidates(stock) {
  if (stock.proxy || stock.id === 'DNNON') return [];
  if (stock.tv) return [stock.tv.replace(/^KOSDAQ:/, 'KRX:')]; // TradingView lists KOSDAQ under KRX
  if (!/^[A-Z.]+$/.test(stock.id)) return [];
  return ['NASDAQ:', 'NYSE:', 'AMEX:', 'NYSEARCA:'].map(exchange => exchange + stock.id);
}

module.exports = async (req, res) => {
  if (req.method !== 'GET') return res.status(405).json({ error: 'GET only' });
  const mapping = new Map();
  for (const stock of universe) for (const symbol of candidates(stock)) {
    if (!mapping.has(symbol)) mapping.set(symbol, stock.id);
  }
  const symbols = [...mapping.keys()];
  const found = {};
  let usdkrw = null;
  try {
    for (let i = 0; i < symbols.length; i += 100) {
      const upstream = await fetch(URL, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'user-agent': 'Mozilla/5.0' },
        body: JSON.stringify({
          symbols: { tickers: symbols.slice(i, i + 100), query: { types: [] } },
          columns: ['market_cap_basic', 'volume', 'type', 'currency', 'aum'],
          price_conversion: { to_currency: 'usd' },
        }),
        signal: AbortSignal.timeout(10000),
      });
      if (!upstream.ok) throw new Error('Scanner ' + upstream.status);
      const result = await upstream.json();
      for (const row of result.data || []) {
        const id = mapping.get(row.s);
        if (!id || found[id]) continue;
        const [cap, volume, type, , aum] = row.d || [];
        // Funds have net assets, not a market cap; keep them out of theme averages.
        if (type === 'fund') { if (aum > 0) found[id] = { capUsd: null, volume: null, aumUsd: aum }; continue; }
        if (type !== 'stock' && type !== 'dr') continue;
        found[id] = {
          capUsd: Number.isFinite(cap) && cap > 0 ? cap : null,
          volume: Number.isFinite(volume) && volume >= 0 ? volume : null,
        };
      }
    }
    const fx = await fetch(URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'user-agent': 'Mozilla/5.0' },
      body: JSON.stringify({ symbols: { tickers: ['FX_IDC:USDKRW'], query: { types: [] } }, columns: ['close'] }),
      signal: AbortSignal.timeout(10000),
    }).then(r => r.json()).catch(() => null);
    const rate = fx?.data?.[0]?.d?.[0];
    if (rate > 0) usdkrw = rate;
    res.setHeader('Cache-Control', 'public, s-maxage=300, stale-while-revalidate=600');
    return res.status(200).json({ source: 'TradingView Stock Screener', asof: new Date().toISOString(), usdkrw, quotes: found });
  } catch (_) {
    return res.status(502).json({ error: 'Market metrics unavailable' });
  }
};
