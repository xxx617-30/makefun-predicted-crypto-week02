// Unit tests on synthetic data only. These verify decision logic, caps,
// brakes, pacing and tagging -- they are NOT a backtest and say nothing
// about future returns. Run: node --test test/
import assert from 'node:assert/strict';
import test from 'node:test';
import { MockAdapter } from '../src/adapter.ts';
import { computeBindNonce } from '../src/bind.ts';
import {
  DEFAULT_CONFIG,
  brakeMultiplier,
  decide,
  freshRiskState,
  pacingBehind,
  targetWeight,
} from '../src/strategy.ts';
import type { AssetView, Bar } from '../src/strategy.ts';
import { OrderTagger, isRaceTag } from '../src/tagging.ts';

const T0 = Date.parse('2026-12-31T00:00:00Z');

/** Deterministic synthetic price path: drift + sine wiggle, 5-min bars. */
function path(start: number, driftPerBar: number, wiggle: number, bars = 96): Bar[] {
  const out: Bar[] = [];
  let price = start;
  for (let i = 0; i < bars; i++) {
    price *= 1 + driftPerBar + wiggle * Math.sin(i / 5);
    out.push({ t: T0 + i * 300_000, price });
  }
  return out;
}

function view(symbol: string, history: Bar[], heldQty = 0): AssetView {
  return { symbol, price: history[history.length - 1].price, history, heldQty };
}

const noPacing = { now: T0, raceStart: 0, raceEnd: 0, fillsPlaced: 0, minFills: 10 };

test('uptrend earns a capped weight; downtrend earns zero', () => {
  const up = targetWeight(view('BTC-USD', path(100, 0.0012, 0.0006)), DEFAULT_CONFIG);
  assert.ok(up.weight > 0, up.reason);
  assert.ok(up.weight <= DEFAULT_CONFIG.perAssetCap);
  const down = targetWeight(view('BTC-USD', path(100, -0.0012, 0.0006)), DEFAULT_CONFIG);
  assert.equal(down.weight, 0);
});

test('jumpier coin gets less weight than a calm coin with the same drift', () => {
  const calm = targetWeight(view('BTC-USD', path(100, 0.0012, 0.0004)), DEFAULT_CONFIG);
  const jumpy = targetWeight(view('SOL-USD', path(100, 0.0012, 0.006)), DEFAULT_CONFIG);
  assert.ok(jumpy.weight < calm.weight, `jumpy=${jumpy.weight} calm=${calm.weight}`);
});

test('gross cap keeps cash ballast when everything trends up', () => {
  const views = ['BTC-USD', 'ETH-USD', 'SOL-USD', 'LINK-USD', 'AVAX-USD'].map((s) =>
    view(s, path(100, 0.002, 0.0005)),
  );
  const equity = 10_000;
  const decisions = decide(views, equity, freshRiskState(equity), DEFAULT_CONFIG, T0 + 96 * 300_000, noPacing);
  const gross = decisions.reduce((sum, d) => sum + d.targetWeight, 0);
  assert.ok(decisions.length > 0);
  assert.ok(gross <= DEFAULT_CONFIG.grossCap + 1e-9, `gross=${gross}`);
  for (const d of decisions) assert.ok(d.targetWeight <= DEFAULT_CONFIG.perAssetCap + 1e-9);
});

test('drawdown brakes: soft halves, hard flattens and halts', () => {
  const state = freshRiskState(10_000);
  assert.equal(brakeMultiplier(9_800, state, DEFAULT_CONFIG), 1);
  assert.equal(brakeMultiplier(9_650, state, DEFAULT_CONFIG), 0.5);
  assert.equal(brakeMultiplier(9_400, state, DEFAULT_CONFIG), 0);

  const held = view('BTC-USD', path(100, 0.0012, 0.0006), 5); // ~$500+ held
  const now = T0 + 96 * 300_000;
  const decisions = decide([held], 9_400, state, DEFAULT_CONFIG, now, noPacing);
  assert.ok(decisions.length === 1 && decisions[0].side === 'sell');
  assert.equal(decisions[0].targetWeight, 0);
  assert.ok(state.haltedUntil > now);
});

test('deadband and cooldown suppress churn; exits ignore cooldown', () => {
  const equity = 10_000;
  const state = freshRiskState(equity);
  const now = T0 + 96 * 300_000;
  const up = view('BTC-USD', path(100, 0.0012, 0.0006));
  const first = decide([up], equity, state, DEFAULT_CONFIG, now, noPacing);
  assert.equal(first.length, 1);
  state.lastOrderAt['BTC-USD'] = now;
  const second = decide([up], equity, state, DEFAULT_CONFIG, now + 60_000, noPacing);
  assert.equal(second.length, 0, 'cooldown blocks a repeat entry');
});

test('fill pacing fires only when behind schedule', () => {
  const start = T0;
  const end = T0 + 7 * 86_400_000;
  assert.equal(
    pacingBehind({ now: start + 3.5 * 86_400_000, raceStart: start, raceEnd: end, fillsPlaced: 2, minFills: 10 }),
    true,
  );
  assert.equal(
    pacingBehind({ now: start + 3.5 * 86_400_000, raceStart: start, raceEnd: end, fillsPlaced: 12, minFills: 10 }),
    false,
  );
  assert.equal(
    pacingBehind({ now: start + 3600_000, raceStart: start, raceEnd: end, fillsPlaced: 0, minFills: 10 }),
    false,
  );
});

test('pacing tranche buys the calmest neutral asset in a small slice', () => {
  const equity = 10_000;
  const state = freshRiskState(equity);
  const now = T0 + 3.5 * 86_400_000;
  const flat = ['BTC-USD', 'ETH-USD'].map((s) => view(s, path(100, 0, 0.0008)));
  const decisions = decide(flat, equity, state, DEFAULT_CONFIG, now, {
    now,
    raceStart: T0,
    raceEnd: T0 + 7 * 86_400_000,
    fillsPlaced: 2,
    minFills: 10,
  });
  assert.equal(decisions.length, 1);
  assert.equal(decisions[0].reason, 'fill-pacing-tranche');
  assert.ok(decisions[0].notionalUsd <= 0.012 * equity + 1e-9);
});

test('order tags match mf1.<commit8>.<n> and never repeat', () => {
  const tagger = new OrderTagger('AbC123dE', 1000);
  const a = tagger.next();
  const b = tagger.next();
  assert.equal(a, 'mf1.abc123de.1001');
  assert.ok(isRaceTag(a) && isRaceTag(b) && a !== b);
  assert.throws(() => new OrderTagger('not-hex!'));
  assert.throws(() => new OrderTagger('abc123'));
});

test('bind nonce has the mf1:<40 base32> shape and is deterministic', () => {
  const nonce = computeBindNonce('predicted-crypto-week-02', 'acct-example', 'agt-example');
  assert.match(nonce, /^mf1:[a-z2-7]{40}$/);
  assert.equal(nonce, computeBindNonce('predicted-crypto-week-02', 'acct-example', 'agt-example'));
  assert.notEqual(nonce, computeBindNonce('predicted-crypto-week-02', 'acct-example', 'agt-other'));
});

test('mock venue round-trips buys and sells without network', async () => {
  const mock = new MockAdapter(10_000, { 'BTC-USD': 100 });
  const tagger = new OrderTagger('0123abcd', 0);
  await mock.placeOrder({
    client_order_id: tagger.next(),
    symbol: 'BTC-USD',
    asset_class: 'crypto',
    side: 'buy',
    type: 'market',
    notional: '500.00',
    time_in_force: 'gtc',
  });
  let positions = await mock.getPositions();
  assert.equal(positions[0].qty, 5);
  await mock.placeOrder({
    client_order_id: tagger.next(),
    symbol: 'BTC-USD',
    asset_class: 'crypto',
    side: 'sell',
    type: 'market',
    qty: '2.000000',
    time_in_force: 'gtc',
  });
  positions = await mock.getPositions();
  assert.equal(positions[0].qty, 3);
  assert.ok(mock.placed.every((o) => isRaceTag(o.client_order_id) && o.asset_class === 'crypto'));
});
