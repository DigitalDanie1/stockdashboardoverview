// Theme-card market caps and share volume from TradingView's public screener.
// The universe is fixed in the repository; callers cannot choose scanner symbols.
const universe = require('../data/theme-universe.json');
const URL = 'https://scanner.tradingview.com/global/scan';

function candidates(stock) {
  if (stock.proxy || stock.id === 'DNNON') return [];
  if (stock.tv) return [stock.tv];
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
  try {
    for (let i = 0; i < symbols.length; i += 100) {
      const upstream = await fetch(URL, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'user-agent': 'Mozilla/5.0' },
        body: JSON.stringify({
          symbols: { tickers: symbols.slice(i, i + 100), query: { types: [] } },
          columns: ['market_cap_basic', 'volume', 'type', 'currency'],
          price_conversion: { to_currency: 'usd' },
        }),
        signal: AbortSignal.timeout(10000),
      });
      if (!upstream.ok) throw new Error('Scanner ' + upstream.status);
      const result = await upstream.json();
      for (const row of result.data || []) {
        const id = mapping.get(row.s);
        if (!id || found[id]) continue;
        const [cap, volume, type] = row.d || [];
        if (type !== 'stock') continue;
        found[id] = {
          capUsd: Number.isFinite(cap) && cap > 0 ? cap : null,
          volume: Number.isFinite(volume) && volume >= 0 ? volume : null,
        };
      }
    }
    res.setHeader('Cache-Control', 'public, s-maxage=300, stale-while-revalidate=600');
    return res.status(200).json({ source: 'TradingView Stock Screener', asof: new Date().toISOString(), quotes: found });
  } catch (_) {
    return res.status(502).json({ error: 'Market metrics unavailable' });
  }
};
