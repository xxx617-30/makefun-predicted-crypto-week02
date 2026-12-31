// Bind-by-receipt helper. Computes the deterministic bind nonce and, ONLY
// when the operator explicitly confirms, places the far-below-touch resting
// limit order whose signed receipt becomes PREDICTED.json at the repo root.
//
//   nonce = "mf1:" + base32(sha256("makefun predicted bind v1\n<slug>\n
//           <makefunAccountId>\n<agentId>"))[:40]   (lowercase, unpadded)
//
// The bind order is a BTC-USD limit buy, qty 0.0001 at $1, gtc: taken around
// the clock, never fills, adds no fill to the record. Without BIND_CONFIRM=1
// this script only prints the nonce it would use and touches no network.

import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const BASE32 = 'abcdefghijklmnopqrstuvwxyz234567';

export function toLowerBase32(bytes: Buffer): string {
  let out = '';
  let buffer = 0;
  let bits = 0;
  for (const b of bytes) {
    buffer = (buffer << 8) | b;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      out += BASE32[(buffer >>> bits) & 31];
    }
  }
  if (bits > 0) out += BASE32[(buffer << (5 - bits)) & 31];
  return out;
}

export function computeBindNonce(slug: string, makefunAccountId: string, agentId: string): string {
  const preimage = `makefun predicted bind v1\n${slug}\n${makefunAccountId}\n${agentId}`;
  const digest = createHash('sha256').update(preimage, 'utf8').digest();
  return `mf1:${toLowerBase32(digest).slice(0, 40)}`;
}

function required(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`Missing required environment variable: ${name}`);
  return value;
}

async function main(): Promise<void> {
  const slug = process.env.COMPETITION_SLUG?.trim() || 'predicted-crypto-week-02';
  const accountId = required('MAKEFUN_ACCOUNT_ID');
  const agentId = required('PREDICTED_AGENT_ID');
  const handle = required('PREDICTED_AGENT_HANDLE');
  const nonce = computeBindNonce(slug, accountId, agentId);

  if (process.env.BIND_CONFIRM !== '1') {
    console.log(`dry-run: bind nonce for @${handle} would be ${nonce}`);
    console.log('Set BIND_CONFIRM=1 and CT_API_KEY to place the resting bind order and write PREDICTED.json.');
    return;
  }

  const apiKey = required('CT_API_KEY');
  const baseUrl = (
    process.env.PREDICTED_API_URL?.trim() ||
    process.env.CT_API_URL?.trim() ||
    'https://api.predicted.gg'
  ).replace(/\/+$/, '');
  const res = await fetch(`${baseUrl}/v1/orders`, {
    method: 'POST',
    signal: AbortSignal.timeout(30_000),
    headers: {
      accept: 'application/json',
      'content-type': 'application/json',
      authorization: `Bearer ${apiKey}`,
    },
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
  const body = await res.text();
  if (!res.ok) throw new Error(`HTTP ${res.status} /v1/orders: ${body.slice(0, 400)}`);
  const accepted = JSON.parse(body) as { order?: unknown; receipt?: { order_id?: string } };
  if (!accepted.order || !accepted.receipt) {
    throw new Error('Unexpected response: expected { order, receipt }');
  }
  const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
  const outPath = resolve(process.env.PREDICTED_OUT?.trim() || join(repoRoot, 'PREDICTED.json'));
  writeFileSync(outPath, `${JSON.stringify({ handle, order: accepted.order, receipt: accepted.receipt }, null, 2)}\n`);
  console.log(`wrote bind receipt for @${handle} (${nonce}) to ${outPath}`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error((err as Error).message);
    process.exit(1);
  });
}
