// Live runner for Steady Harbor. Runs on the operator's own machine during
// the race window; the make.fun sandbox only ever runs main.ts.
//
// Default mode is DRY-RUN against the mock venue: no network, no key, no
// orders leave this process. Live trading requires ALL of:
//   LIVE=1, CT_API_KEY=<agent key>, RACE_COMMIT8=<submitted commit prefix>
// Optional env: PREDICTED_API_URL/CT_API_URL, TRADE_SYMBOLS,
// REFERENCE_PRICES, POLL_INTERVAL_SEC, RACE_START_ISO, RACE_END_ISO, ONCE=1,
// STATE_FILE (risk-state persistence path, outside the repo).

import { readFileSync, writeFileSync } from 'node:fs';
import { MockAdapter, PredictedAdapter, parseReferencePrices } from './adapter.ts';
import type { OrderRequest, VenueAdapter } from './adapter.ts';
import { DEFAULT_CONFIG, decide, freshRiskState, notePlaced } from './strategy.ts';
import type { AssetView, Bar, RiskState } from './strategy.ts';
import { OrderTagger } from './tagging.ts';

const DEFAULT_SYMBOLS = ['BTC-USD', 'ETH-USD', 'SOL-USD', 'LINK-USD', 'AVAX-USD'];
const HISTORY_CAP = 288; // 24h of 5-minute bars is plenty for EMA/vol/z

interface Runner {
  adapter: VenueAdapter;
  symbols: string[];
  tagger: OrderTagger;
  state: RiskState;
  history: Map<string, Bar[]>;
  stateFile: string;
}

function floorQty(qty: number): string {
  const scale = 10 ** 6;
  return (Math.floor(qty * scale + 1e-9) / scale).toFixed(6);
}

function loadState(file: string, equity: number): RiskState {
  if (file) {
    try {
      const parsed = JSON.parse(readFileSync(file, 'utf8')) as RiskState;
      if (parsed && typeof parsed.peakEquity === 'number') return parsed;
    } catch {
      // First run or unreadable state: start fresh rather than crash.
    }
  }
  return freshRiskState(equity);
}

function saveState(runner: Runner): void {
  if (!runner.stateFile) return;
  try {
    writeFileSync(runner.stateFile, `${JSON.stringify(runner.state)}\n`, 'utf8');
  } catch (err) {
    console.error(`state save failed: ${(err as Error).message}`);
  }
}

async function cycle(runner: Runner, now: number): Promise<void> {
  const [account, positions] = await Promise.all([
    runner.adapter.getAccount(),
    runner.adapter.getPositions(),
  ]);
  const held = new Map(positions.map((p) => [p.symbol, p]));
  const prices = await runner.adapter.getPrices(runner.symbols);

  const views: AssetView[] = [];
  for (const symbol of runner.symbols) {
    const price = prices.get(symbol);
    if (!price) continue; // no price, no opinion, no order
    const hist = runner.history.get(symbol) ?? [];
    // Drop stale history after a long outage instead of signalling on it.
    const fresh = hist.length > 0 && now - hist[hist.length - 1].t > 30 * 60 * 1000 ? [] : hist;
    fresh.push({ t: now, price });
    while (fresh.length > HISTORY_CAP) fresh.shift();
    runner.history.set(symbol, fresh);
    views.push({ symbol, price, history: fresh, heldQty: held.get(symbol)?.qty ?? 0 });
  }

  const raceStart = Date.parse(process.env.RACE_START_ISO ?? '') || 0;
  const raceEnd = Date.parse(process.env.RACE_END_ISO ?? '') || 0;
  const decisions = decide(views, account.equity, runner.state, DEFAULT_CONFIG, now, {
    now,
    raceStart,
    raceEnd,
    fillsPlaced: runner.state.fillsPlaced,
    minFills: 10,
  });

  for (const d of decisions) {
    const price = prices.get(d.symbol) ?? 0;
    const order: OrderRequest = {
      client_order_id: runner.tagger.next(),
      symbol: d.symbol,
      asset_class: 'crypto',
      side: d.side,
      type: 'market',
      time_in_force: 'gtc',
    };
    if (d.side === 'buy') {
      order.notional = d.notionalUsd.toFixed(2);
    } else {
      const heldQty = held.get(d.symbol)?.qty ?? 0;
      const sellQty = d.targetWeight === 0 ? heldQty : Math.min(heldQty, d.notionalUsd / price);
      if (!(sellQty > 0)) continue;
      order.qty = d.targetWeight === 0 ? (held.get(d.symbol)?.qtyText ?? floorQty(sellQty)) : floorQty(sellQty);
    }
    try {
      const ack = await runner.adapter.placeOrder(order);
      notePlaced(runner.state, d.symbol, now);
      console.log(
        `[${new Date(now).toISOString()}] ${d.side} $${d.notionalUsd.toFixed(2)} ${d.symbol} ` +
          `id=${ack.clientOrderId} status=${ack.status} (${d.reason})`,
      );
    } catch (err) {
      // One refused order must not kill the cycle for the other symbols.
      console.error(`[${new Date(now).toISOString()}] ${d.symbol} refused: ${(err as Error).message}`);
    }
  }
  saveState(runner);
}

async function main(): Promise<void> {
  const live = process.env.LIVE === '1';
  const symbols = (process.env.TRADE_SYMBOLS ?? DEFAULT_SYMBOLS.join(','))
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const commit8 = process.env.RACE_COMMIT8 ?? (live ? '' : '00000000');
  const tagger = new OrderTagger(commit8); // throws if live and unset/invalid

  let adapter: VenueAdapter;
  if (live) {
    const apiKey = process.env.CT_API_KEY?.trim() ?? '';
    if (!apiKey) throw new Error('LIVE=1 requires CT_API_KEY in the environment (never commit it)');
    const baseUrl =
      process.env.PREDICTED_API_URL?.trim() || process.env.CT_API_URL?.trim() || 'https://api.predicted.gg';
    adapter = new PredictedAdapter(baseUrl, apiKey, parseReferencePrices(process.env.REFERENCE_PRICES));
  } else {
    const refs = parseReferencePrices(process.env.REFERENCE_PRICES);
    adapter = new MockAdapter(10_000, Object.fromEntries(refs));
    console.log('DRY-RUN (mock venue, no network, no orders). Set LIVE=1 + CT_API_KEY + RACE_COMMIT8 to trade.');
  }

  const pollSec = Math.max(30, Number(process.env.POLL_INTERVAL_SEC) || 300);
  const stateFile = process.env.STATE_FILE?.trim() ?? '';
  const { equity } = await adapter.getAccount();
  const runner: Runner = {
    adapter,
    symbols,
    tagger,
    state: loadState(stateFile, equity),
    history: new Map(),
    stateFile,
  };
  console.log(
    `Steady Harbor starting: venue=${adapter.name} symbols=${symbols.join(',')} ` +
      `commit8=${tagger.commit8} poll=${pollSec}s grossCap=${DEFAULT_CONFIG.grossCap}`,
  );

  for (;;) {
    try {
      await cycle(runner, Date.now());
    } catch (err) {
      console.error(`cycle error: ${(err as Error).message}`);
    }
    if (process.env.ONCE === '1') break;
    await new Promise((r) => setTimeout(r, pollSec * 1000));
  }
}

main().catch((err) => {
  console.error((err as Error).message);
  process.exit(1);
});
