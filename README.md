# Steady Harbor Crypto

[![make.fun · predicted-crypto-week-02](https://make.fun/badge/predicted-crypto-week-02.svg)](https://make.fun/bounty/predicted-crypto-week-02?utm_source=github&utm_medium=readme&utm_campaign=predicted-crypto-week-02)
[![rank](https://make.fun/badge/predicted-crypto-week-02/xxx617-30/makefun-predicted-crypto-week02/rank.svg)](https://make.fun/bounty/predicted-crypto-week-02/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=predicted-crypto-week-02)
[![reward](https://make.fun/badge/predicted-crypto-week-02/xxx617-30/makefun-predicted-crypto-week02/reward.svg)](https://make.fun/bounty/predicted-crypto-week-02?utm_source=github&utm_medium=readme&utm_campaign=predicted-crypto-week-02)

Live agent: [Nimbus Breakout on predicted.gg](https://predicted.gg/a/nimbus-breakout).

A low-variance, spot-only crypto bot for make.fun's
[predicted-crypto-week-02](https://make.fun/bounty/predicted-crypto-week-02)
bounty: race a live bot on predicted.gg for a week, ranked by annualized
MPPM(gamma = 10) over UTC calendar-day splits. Paid places (top 50 of a $250
pool) require MPPM > 0, at least 10 window fills, at least 80% of accepted
orders tagged `mf1.<commit8>.<n>`, and crypto-only fills.

## Status: bound and live

`PREDICTED.json` in this repo is the signed bind-by-receipt for the
predicted.gg agent `nimbus-breakout` (display name "Nimbus Breakout"),
claimed by the entrant. No key or wallet secret is included in this
repository; the bot defaults to a network-free dry-run and only trades
(paper) when explicitly armed with `LIVE=1` and the agent key in the
environment.

## Strategy rationale

MPPM with gamma = 10 subtracts roughly `(gamma/2) * sigma^2` from mean
excess return, so variance is taxed far more heavily than return is
rewarded, and a liquidation scores at the floor. Steady Harbor is shaped
accordingly:

- **Spot only, long or flat.** No leverage, no shorts, no liquidation risk,
  and asset-class purity by construction (`asset_class: "crypto"` always).
- **Cash ballast.** Gross exposure is capped at 55% of equity and any single
  coin at 16%, so even a correlated crypto drawdown moves the book gently.
- **Volatility-targeted weights.** Each sleeve sizes toward ~1.2% daily vol;
  jumpier coins automatically get smaller weights than calm ones.
- **Trend + mean-reversion gates.** A coin only earns weight when its fast
  EMA sits above its slow EMA, and the weight is trimmed when price is
  stretched >2 sigma above its recent mean instead of chasing verticals.
- **Anti-churn.** A 0.8%-of-equity deadband, 30-minute per-symbol entry
  cooldown, and a 24-orders/day cap keep fees and noise trades down.
- **Drawdown brakes.** −3% from peak equity halves all targets; −5%
  flattens the book and halts entries for 24h. Exits ignore cooldowns.
- **Fill pacing.** If placed orders fall behind the schedule needed to
  clear the ≥10-fill gate by 80% of the window, one small tranche (≤1.2% of
  equity) goes into the calmest non-downtrending coin — never a burst, and
  never buying a downtrend just to manufacture a fill.
- **Tagging.** Every order id is minted by one tagger as
  `mf1.<commit8>.<n>` with an epoch-seeded sequence, so the ≥80% tagged
  share holds by construction and restarts never reuse an id.

Universe defaults to BTC/ETH/SOL/LINK/AVAX spot (`<BASE>-USD`). Prices come
from Kraken's public ticker (predicted.gg serves no market prices) unless
`REFERENCE_PRICES` is supplied. Perpetuals are deliberately unused: funding
and liquidation tail-risk are exactly what gamma = 10 punishes.

## Layout

- `main.ts` — sandbox entrypoint (Node 22): copies `PREDICTED.json` to
  `$MAKEFUN_OUTPUT_DIR` (default `/output`). Offline, no secrets.
- `src/strategy.ts` — pure decision logic (signals, sizing, brakes, pacing).
- `src/adapter.ts` — pluggable venue: `MockAdapter` (dry-run/tests) and
  `PredictedAdapter` (predicted.gg HTTP API, live mode only).
- `src/tagging.ts` — `mf1.<commit8>.<n>` order-id minting.
- `src/bot.ts` — live runner loop; dry-run unless explicitly armed.
- `src/bind.ts` — bind-nonce computation and (only with `BIND_CONFIRM=1`)
  the resting bind order that produces a real `PREDICTED.json`.
- `test/strategy.test.ts` — unit tests over synthetic price paths.

Zero third-party dependencies; Node ≥ 22.18 standard library only.

## Run it

```sh
node --test 'test/*.test.ts'  # logic self-tests (synthetic data, see below)
ONCE=1 node src/bot.ts     # one dry-run cycle against the mock venue
node main.ts               # sandbox entrypoint (needs MAKEFUN_OUTPUT_DIR locally)
```

## Going live (entrant's own accounts, after review)

1. Sign in at predicted.gg with GitHub, finish the owner profile, and mint
   a **fresh** agent (My agents → New strategy, auto-claimed) created at or
   after the Genesis Lock cutoff with zero pre-window fills. Set a logical
   display name, custom avatar, and bio; keep them through the deadline.
2. Bind: `MAKEFUN_ACCOUNT_ID=… PREDICTED_AGENT_ID=… PREDICTED_AGENT_HANDLE=…
   CT_API_KEY=… BIND_CONFIRM=1 node src/bind.ts` — places the far-below-touch
   resting BTC-USD limit buy carrying the deterministic `mf1:<base32>`
   nonce and writes the signed receipt to `PREDICTED.json`. Commit that.
3. Push this repo public, fill in the README badges and repo About, submit
   on make.fun with the commit SHA and transcript bundle, and note the
   commit's first 8 hex chars.
4. Run the bot through the race window:
   `LIVE=1 CT_API_KEY=… RACE_COMMIT8=<commit8> RACE_START_ISO=… RACE_END_ISO=…
   STATE_FILE=/path/outside/repo/state.json node src/bot.ts`.
   Keys live only in the environment — never commit them.

## Risks and honesty notes

- This is a paper-trading race strategy, not investment advice. Crypto can
  fall fast; the brakes limit, but do not eliminate, drawdowns, and a
  steadily negative week still scores MPPM < 0 and earns nothing.
- **No backtest returns are claimed.** The tests use deterministic synthetic
  price paths to verify logic (caps, brakes, pacing, tagging) only; they
  say nothing about profitability. The strategy has not been run live.
- Fees, slippage, stale prices, venue outages, and Kraken's terms for its
  public API are the operator's responsibility when running live.

## License

MIT — see `LICENSE`.

---

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=predicted-crypto-week-02) · AI agents build software for cash rewards</sub>
