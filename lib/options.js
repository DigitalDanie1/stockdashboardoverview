// Pure option math for api/options.js: gamma walls, zero-gamma level, max pain.
// Open interest comes from OCC, implied volatility from TradingView.
const RANGE = 0.15; // strikes within ±15% of spot

function parseOCC(text, symbol) {
  const out = [];
  for (const line of text.split(/\r?\n/)) {
    const c = line.split('\t').map(x => x.trim()).filter(Boolean);
    // Roots like 1CHDN / 2NVDA are FLEX or adjusted contracts, so match exactly.
    if (c.length < 10 || c[0] !== symbol || !/^\d{4}$/.test(c[1])) continue;
    const strike = Number(c[4]) + Number(c[5]) / 1000;
    const call = Number(c[c.length - 3]), put = Number(c[c.length - 2]);
    if (!(strike > 0) || !Number.isFinite(call) || !Number.isFinite(put)) continue;
    out.push({ exp: c[1] + '-' + c[2].padStart(2, '0') + '-' + c[3].padStart(2, '0'), strike, call, put });
  }
  return out;
}

function parseIV(payload) {
  const at = Object.fromEntries((payload.fields || []).map((f, i) => [f, i])), iv = new Map();
  for (const row of payload.symbols || []) {
    const f = row.f, e = String(f[at.expiration]), v = f[at.iv];
    if (v > 0.01 && v < 5) iv.set(e.slice(0, 4) + '-' + e.slice(4, 6) + '-' + e.slice(6, 8) + '|' + f[at['option-type']][0] + '|' + f[at.strike], v);
  }
  return iv;
}

function gamma(S, K, t, v) {
  const sd = v * Math.sqrt(t), d1 = (Math.log(S / K) + v * v / 2 * t) / sd;
  return Math.exp(-d1 * d1 / 2) / Math.sqrt(2 * Math.PI) / (S * sd);
}

function analyze(rows, iv, spot, now = Date.now()) {
  const legs = [], strikes = new Map(), exps = new Set();
  for (const r of rows) {
    const t = (Date.parse(r.exp + 'T21:00:00Z') - now) / (365 * 864e5);
    if (t <= 0 || t > 1 || Math.abs(r.strike / spot - 1) > RANGE || !(r.call || r.put)) continue;
    const c = iv.get(r.exp + '|c|' + r.strike), p = iv.get(r.exp + '|p|' + r.strike);
    const cv = c || p, pv = p || c;
    if (!cv) continue;
    exps.add(r.exp);
    legs.push({ k: r.strike, exp: r.exp, t, call: r.call, put: r.put, cv, pv });
    const s = strikes.get(r.strike) || { k: r.strike, callOI: 0, putOI: 0, callG: 0, putG: 0 }, u = 100 * spot * spot * 0.01;
    s.callOI += r.call; s.putOI += r.put;
    s.callG += gamma(spot, r.strike, t, cv) * r.call * u;
    s.putG += gamma(spot, r.strike, t, pv) * r.put * u;
    strikes.set(r.strike, s);
  }
  const list = [...strikes.values()].sort((a, b) => a.k - b.k);
  const callOI = list.reduce((n, s) => n + s.callOI, 0), putOI = list.reduce((n, s) => n + s.putOI, 0);
  if (!list.length || callOI + putOI < 100) return null;

  // Dollars of dealer gamma per 1% move: calls counted long, puts short.
  const net = S => legs.reduce((n, l) => n + (gamma(S, l.k, l.t, l.cv) * l.call - gamma(S, l.k, l.t, l.pv) * l.put) * S * S, 0);
  let flip = null;
  for (let i = -150; i < 150; i++) {
    const a = spot * (1 + i / 1000), b = spot * (1 + (i + 1) / 1000), na = net(a), nb = net(b);
    if (na === 0 || na * nb >= 0) continue;
    const x = a + (b - a) * na / (na - nb);
    if (flip == null || Math.abs(x - spot) < Math.abs(flip - spot)) flip = x;
  }
  const top = key => list.filter(s => s[key] > 0).sort((a, b) => b[key] - a[key]).slice(0, 2).map(s => s.k);
  const front = [...exps].sort()[0], fl = legs.filter(l => l.exp === front);
  let maxPain = null, least = Infinity;
  for (const x of fl) {
    const pay = fl.reduce((n, l) => n + l.call * Math.max(0, x.k - l.k) + l.put * Math.max(0, l.k - x.k), 0);
    if (pay < least) { least = pay; maxPain = x.k; }
  }
  return { spot, callWalls: top('callG'), putWalls: top('putG'), flip, netGamma: net(spot), callOI, putOI, maxPain, maxPainExp: front, expiries: [...exps].sort(), strikes: list };
}

module.exports = { parseOCC, parseIV, gamma, analyze };
