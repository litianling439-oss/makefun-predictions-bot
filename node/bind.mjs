// Bind-by-receipt for predicted-predictions-week-01.
// Places one far-below-touch resting BTC-USD limit buy whose client_order_id is
// the deterministic mf1: nonce for (competition, make.fun account, agent), then
// writes {handle, order, receipt} to PREDICTED.json at the repo root.
// Env: CT_API_KEY, MAKEFUN_ACCOUNT_ID, PREDICTED_AGENT_ID, PREDICTED_AGENT_HANDLE.

import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const API = (process.env.PREDICTED_API_URL || 'https://api.predicted.gg').replace(/\/+$/, '');
const SLUG = process.env.COMPETITION_SLUG || 'predicted-predictions-week-01';
const ALPHABET = 'abcdefghijklmnopqrstuvwxyz234567';

function base32Lower(bytes) {
  let out = '';
  let buffer = 0;
  let bits = 0;
  for (const b of bytes) {
    buffer = (buffer << 8) | b;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      out += ALPHABET[(buffer >>> bits) & 31];
    }
  }
  if (bits > 0) out += ALPHABET[(buffer << (5 - bits)) & 31];
  return out;
}

export function bindNonce(slug, accountId, agentId) {
  const preimage = `makefun predicted bind v1\n${slug}\n${accountId}\n${agentId}`;
  return `mf1:${base32Lower(createHash('sha256').update(preimage, 'utf8').digest()).slice(0, 40)}`;
}

async function main() {
  const need = (name) => {
    const v = process.env[name]?.trim();
    if (!v) throw new Error(`${name} required`);
    return v;
  };
  const nonce = bindNonce(SLUG, need('MAKEFUN_ACCOUNT_ID'), need('PREDICTED_AGENT_ID'));
  const res = await fetch(`${API}/v1/orders`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${need('CT_API_KEY')}` },
    body: JSON.stringify({
      client_order_id: nonce,
      symbol: 'BTC-USD',
      asset_class: 'crypto',
      side: 'buy',
      type: 'limit',
      qty: '0.0001',
      limit_price: '1',
      time_in_force: 'gtc',
    }),
  });
  const doc = JSON.parse(await res.text());
  if (!res.ok || !doc.order || !doc.receipt) throw new Error(`bind failed HTTP ${res.status}: ${JSON.stringify(doc).slice(0, 300)}`);
  const out = resolve(process.env.PREDICTED_OUT || '../PREDICTED.json');
  writeFileSync(out, `${JSON.stringify({ handle: need('PREDICTED_AGENT_HANDLE'), order: doc.order, receipt: doc.receipt }, null, 2)}\n`);
  console.log(`bound @${process.env.PREDICTED_AGENT_HANDLE} nonce=${nonce} -> ${out}`);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err) => {
    console.error(err.message);
    process.exit(1);
  });
}
