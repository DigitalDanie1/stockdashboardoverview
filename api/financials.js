// Revenue and profit for every company in the universe, from TradingView's public screener.
// History columns are in the listing currency; the rest arrive in USD and are rescaled to match.
const universe = require('../data/theme-universe.json');
const URL = 'https://scanner.tradingview.com/global/scan';
const COLS = ['type', 'currency', 'fiscal_period_fy_h', 'total_revenue_fy_h', 'net_income_fy_h', 'total_revenue_ttm_h', 'net_income_ttm_h', 'net_income_ttm', 'oper_income_ttm', 'total_revenue_ttm', 'fiscal_period_end_fq'];

function candidates(s) {
  if (s.proxy || s.id === 'DNNON') return [];
  if (s.tv) return [s.tv.replace(/^KOSDAQ:/, 'KRX:')];
  return /^[A-Z.]+$/.test(s.id) ? ['NASDAQ:', 'NYSE:', 'AMEX:'].map(e => e + s.id) : [];
}
const round = v => Number.isFinite(v) ? Math.round(v) : null;

module.exports = async (req, res) => {
  if (req.method !== 'GET') return res.status(405).json({ error: 'GET only' });
  const ids = new Map();
  for (const s of universe) for (const c of candidates(s)) if (!ids.has(c)) ids.set(c, s.id);
  const symbols = [...ids.keys()], companies = {};
  try {
    const parts = [];
    for (let i = 0; i < symbols.length; i += 100) parts.push(symbols.slice(i, i + 100));
    const pages = await Promise.all(parts.map(tickers => fetch(URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'user-agent': 'Mozilla/5.0' },
      body: JSON.stringify({ symbols: { tickers, query: { types: [] } }, columns: COLS }),
      signal: AbortSignal.timeout(15000),
    }).then(r => { if (!r.ok) throw new Error('Scanner ' + r.status); return r.json(); })));
    for (const row of pages.flatMap(p => p.data || [])) {
      const id = ids.get(row.s), d = Object.fromEntries(COLS.map((c, i) => [c, row.d[i]]));
      if (!id || companies[id] || (d.type !== 'stock' && d.type !== 'dr')) continue;
      const rev = d.total_revenue_ttm_h?.[0], net = d.net_income_ttm_h?.[0];
      const scale = rev && d.total_revenue_ttm ? rev / d.total_revenue_ttm : net && d.net_income_ttm ? net / d.net_income_ttm : d.currency === 'USD' ? 1 : null;
      companies[id] = {
        cur: d.currency,
        asof: d.fiscal_period_end_fq ? new Date(d.fiscal_period_end_fq * 1000).toISOString().slice(0, 7) : null,
        rev: round(rev), net: round(net), op: scale && d.oper_income_ttm != null ? round(d.oper_income_ttm * scale) : null,
        years: (d.fiscal_period_fy_h || []).slice(0, 4).map((y, i) => [y, round(d.total_revenue_fy_h?.[i]), round(d.net_income_fy_h?.[i])]).reverse(),
      };
    }
    res.setHeader('Cache-Control', 'public, s-maxage=43200, stale-while-revalidate=604800');
    return res.status(200).json({ source: 'TradingView', asof: new Date().toISOString(), companies });
  } catch (_) {
    return res.status(502).json({ error: 'Financials unavailable' });
  }
};
