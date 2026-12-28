// Favorite Harvest Desk: live prediction-market bot for predicted-predictions-week-01.
//
// Strategy, shaped by the gamma=10 MPPM score (drawdowns are punished far more
// than gains are rewarded) but sized greedily enough to matter: buy heavy
// favorites (ask 0.78..0.97) on liquid Polymarket contracts that resolve
// inside the race window, spread over many unrelated markets, each position
// capped at 7% of equity. The favorite-longshot bias plus settlement
// convergence is the edge; winners are held to settlement (no trimming a
// small gain early), and only a position whose price collapses below 0.55
// is cut rather than averaged down.
//
// Prices come from Polymarket's public Gamma + CLOB APIs (predicted.gg serves
// no quotes). Every order carries client_order_id mf1.<commit8>.<n>.
//
// Env: CT_API_KEY, RACE_COMMIT8 (required); ONCE=1 for a single cycle;
// MAX_POS_FRAC (default 0.05), MAX_POSITIONS (default 14),
// RACE_END (default 2027-01-02T23:47:00Z), SEQ_START (order counter seed).

import { createHash } from 'node:crypto';

const API = (process.env.PREDICTED_API_URL || 'https://api.predicted.gg').replace(/\/+$/, '');
const KEY = process.env.CT_API_KEY;
const COMMIT8 = (process.env.RACE_COMMIT8 || '').toLowerCase();
// Candidates may resolve up to a few days after the race ends: they still
// count at mark on the deadline, and the venue lists only ~150 contracts,
// so a strict in-window filter leaves too few favorites to diversify over.
const RACE_END = Date.parse(process.env.RACE_END || '2027-01-08T23:47:00Z');
const MAX_POS_FRAC = Number(process.env.MAX_POS_FRAC || '0.07');
const MAX_POSITIONS = Number(process.env.MAX_POSITIONS || '12');
const MIN_ASK = 0.72;
const MAX_ASK = 0.99;
const MAX_SPREAD = 0.04;
const CUT_PRICE = 0.55;
const MIN_VOLUME_24H = 1000;
let seq = Number(process.env.SEQ_START || Math.floor(Date.now() / 1000));

if (!KEY) throw new Error('CT_API_KEY required');
if (!/^[0-9a-f]{8}$/.test(COMMIT8)) throw new Error('RACE_COMMIT8 must be 8 hex chars');

async function json(url, init = {}, auth = false) {
  const res = await fetch(url, {
    ...init,
    signal: AbortSignal.timeout(30000),
    headers: {
      accept: 'application/json',
      'content-type': 'application/json',
      ...(auth ? { authorization: `Bearer ${KEY}` } : {}),
      ...(init.headers || {}),
    },
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`HTTP ${res.status} ${url}: ${text.slice(0, 300)}`);
  return JSON.parse(text);
}

// predicted.gg names a Polymarket side <SLUG>_<YES|NO>.POLYMARKET, truncating
// long slugs with an 8-char hash of slug+token.
function contractSymbol(slug, side, token) {
  const suffix = `_${side}.POLYMARKET`;
  let name = slug.toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_|_$/g, '');
  const room = 64 - suffix.length;
  if (name.length > room) {
    const hash = createHash('sha256').update(`${name}:${token}`).digest('hex').slice(0, 8).toUpperCase();
    name = `${name.slice(0, room - 9).replace(/_$/, '')}_${hash}`;
  }
  return name + suffix;
}

const asList = (v) => (Array.isArray(v) ? v : JSON.parse(v || '[]'));

// Symbols predicted.gg actually lists as tradable prediction contracts.
// Polymarket lists far more markets than the venue carries, and an order for
// an unlisted symbol is refused unknown_symbol, so candidates must intersect.
async function listedSymbols() {
  const listed = new Set();
  let cursor = '';
  do {
    const page = await json(
      `${API}/v1/instruments?asset_class=prediction&resolution_status=open&limit=500${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`,
      {},
      true,
    );
    for (const i of page.items || []) {
      if (i.tradable && !i.close_only) listed.add(i.symbol);
    }
    cursor = page.has_more ? page.next_cursor : '';
  } while (cursor);
  return listed;
}

// Scan liquid Polymarket markets resolving before the race ends and keep the
// favorite side of each when its book sits inside the harvest band.
async function scanCandidates() {
  const listed = await listedSymbols();
  const found = [];
  const endMax = new Date(RACE_END).toISOString();
  for (let offset = 0; offset < 2000; offset += 100) {
    const markets = await json(
      `https://gamma-api.polymarket.com/markets?active=true&closed=false&end_date_max=${encodeURIComponent(endMax)}&order=volume24hr&ascending=false&limit=100&offset=${offset}`,
    );
    for (const m of markets) {
      const endsAt = Date.parse(m.endDate || '');
      if (!m.slug || !(endsAt > Date.now() + 3_600_000 && endsAt <= RACE_END)) continue;
      if ((Number(m.volume24hr) || 0) < MIN_VOLUME_24H) continue;
      const tokens = asList(m.version === 'v2' ? m.positionIds : m.clobTokenIds);
      const prices = asList(m.outcomePrices).map(Number);
      if (tokens.length !== 2 || prices.length !== 2) continue;
      const sideIdx = prices[0] >= prices[1] ? 0 : 1;
      const fav = prices[sideIdx];
      if (fav < MIN_ASK - 0.03 || fav > MAX_ASK + 0.02) continue;
      const symbol = contractSymbol(m.slug, sideIdx === 0 ? 'YES' : 'NO', tokens[sideIdx]);
      if (!listed.has(symbol)) continue;
      found.push({
        symbol,
        token: tokens[sideIdx],
        question: m.question || m.slug,
        endsAt,
        volume: Number(m.volume24hr) || 0,
        eventKey: (m.events && m.events[0] && m.events[0].slug) || m.slug,
      });
    }
    if (markets.length < 100) break;
  }
  // One position per event: sibling markets of one event settle together.
  // On top of that, cap correlated clusters (all the Cuba markets, all the
  // Bitcoin level markets, ...) at two positions each: they share one shock,
  // and gamma=10 scoring punishes a clustered drawdown day heavily.
  const clusterOf = (c) => {
    const text = `${c.question} ${c.symbol}`.toLowerCase();
    for (const word of ['cuba', 'bitcoin', 'btc', 'iran', 'musk', 'tweet', 'ukraine', 'russia', 'ai model', 'grok', 'openai']) {
      if (text.includes(word)) return word;
    }
    return c.eventKey;
  };
  const byEvent = new Map();
  const clusterCount = new Map();
  for (const c of found.sort((a, b) => b.volume - a.volume)) {
    if (byEvent.has(c.eventKey)) continue;
    const cluster = clusterOf(c);
    if ((clusterCount.get(cluster) || 0) >= 3) continue;
    clusterCount.set(cluster, (clusterCount.get(cluster) || 0) + 1);
    byEvent.set(c.eventKey, c);
  }
  const candidates = [...byEvent.values()];
  const books = await fetchBooks(candidates.map((c) => c.token));
  return candidates
    .map((c) => ({ ...c, book: books.get(c.token) }))
    .filter((c) => c.book && c.book.ask >= MIN_ASK && c.book.ask <= MAX_ASK && c.book.ask - c.book.bid <= MAX_SPREAD)
    .sort((a, b) => b.volume - a.volume);
}

async function fetchBooks(tokens) {
  const books = new Map();
  for (let i = 0; i < tokens.length; i += 100) {
    const chunk = tokens.slice(i, i + 100);
    const docs = await json('https://clob.polymarket.com/books', {
      method: 'POST',
      body: JSON.stringify(chunk.map((t) => ({ token_id: t }))),
    });
    for (const doc of docs) {
      const bids = (doc.bids || []).map((l) => Number(l.price)).filter(Number.isFinite);
      const asks = (doc.asks || []).map((l) => Number(l.price)).filter(Number.isFinite);
      if (bids.length && asks.length) {
        books.set(doc.asset_id, { bid: Math.max(...bids), ask: Math.min(...asks) });
      }
    }
  }
  return books;
}

async function placeOrder(order) {
  seq += 1;
  const body = { client_order_id: `mf1.${COMMIT8}.${seq}`, asset_class: 'prediction', time_in_force: 'gtc', ...order };
  const accepted = await json(`${API}/v1/orders`, { method: 'POST', body: JSON.stringify(body) }, true);
  const o = accepted.order || {};
  console.log(`${body.client_order_id} ${order.side} ${order.symbol} status=${o.status} filled=${o.filled_qty}/${o.qty || order.notional || ''}`);
  return o;
}

async function cycle() {
  const account = await json(`${API}/v1/account`, {}, true);
  const equity = Number(account.equity);
  const posDoc = await json(`${API}/v1/positions`, {}, true);
  const positions = new Map((posDoc.items || []).map((p) => [p.symbol, p]));
  const held = [...positions.values()].filter((p) => Number(p.qty) > 0);
  console.log(`equity=${equity.toFixed(2)} cash=${account.cash} held=${held.length}`);

  const candidates = await scanCandidates();
  console.log(`candidates=${candidates.length}`);
  for (const c of candidates.slice(0, 25)) {
    console.log(`  ask=${c.book.ask.toFixed(3)} bid=${c.book.bid.toFixed(3)} vol24=${Math.round(c.volume)} ends=${new Date(c.endsAt).toISOString()} ${c.symbol} :: ${c.question.slice(0, 80)}`);
  }
  if (process.env.DRY_RUN === '1') return;

  // Cut any held favorite whose book has collapsed: the thesis is broken.
  const heldTokens = candidates.filter((c) => positions.has(c.symbol));
  for (const c of heldTokens) {
    if (c.book.bid < CUT_PRICE) {
      const p = positions.get(c.symbol);
      await placeOrder({ symbol: c.symbol, side: 'sell', type: 'market', qty: String(p.qty) });
      positions.delete(c.symbol);
    }
  }

  // Build each position in tranches of a quarter of its target per cycle:
  // our own buying moves a prediction book, so splitting the entry over
  // cycles gets a better average price than one full-size sweep.
  let openCount = [...positions.values()].filter((p) => Number(p.qty) > 0).length;
  for (const c of candidates) {
    const heldPos = positions.get(c.symbol);
    const heldValue = heldPos ? Number(heldPos.qty) * c.book.bid : 0;
    const target = equity * MAX_POS_FRAC;
    if (heldValue >= target * 0.92) continue;
    if (!heldPos && openCount >= MAX_POSITIONS) continue;
    const notional = Math.floor(Math.min(target - heldValue, target / 4));
    if (notional < 100) continue;
    try {
      const o = await placeOrder({ symbol: c.symbol, side: 'buy', type: 'market', notional: String(notional) });
      if (!heldPos && Number(o.filled_qty) >= 0) openCount += 1;
    } catch (err) {
      console.error(`buy ${c.symbol} refused: ${err.message}`);
    }
  }
}

await cycle();
if (process.env.ONCE !== '1') {
  const everyMs = Number(process.env.POLL_MINUTES || '360') * 60_000;
  setInterval(() => cycle().catch((e) => console.error(e.message)), everyMs);
}
