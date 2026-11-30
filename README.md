# Sprint Sniper

[![make.fun · u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7](https://make.fun/badge/u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7.svg)](https://make.fun/bounty/u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7?utm_source=github&utm_medium=readme&utm_campaign=u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7)
[![rank](https://make.fun/badge/u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7/dandelionz3/makefun-solana-sprint-01/rank.svg)](https://make.fun/bounty/u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7)
[![reward](https://make.fun/badge/u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7/dandelionz3/makefun-solana-sprint-01/reward.svg)](https://make.fun/bounty/u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7?utm_source=github&utm_medium=readme&utm_campaign=u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7)

A paper-trading bot for the make.fun **$2 Sprint: 6-Hour Solana Memecoin
Paper-Trading Bot** — a deterministic first-trade scalper for pump.fun
bonding curves, run on the `agent-fun/replay/v2` harness with 10 SOL of
paper money.

## Strategy

The dev-window pattern scan behind this bot found one durable edge: buying a
coin on its very first trade. 32% of coins reach ≥1.4× within ~1 minute of
launch, but buying even ~10 seconds later is already losing — late buyers
are exit liquidity. So the bot:

- **Enters once per coin, on the batch carrying its first TradeEvent**,
  and only when the 1%-of-real-reserve size cap already allows a ≥0.01 SOL
  buy. Coins whose first trade is too small are skipped forever — chasing
  them later loses money on the dev data.
- **Buys at most 0.01 SOL** (usually less: the 1% cap binds early), at most
  5 open positions — worst-case exposure ≈ 0.05 SOL, so drawdown stays far
  under the 50% bar.
- **Buys with 1000 bps slippage**: if the price runs >10% in the 2-slot
  fill latency, the order is rejected instead of overpaying.
- **Exits mechanically**: take profit +15%, hard stop −3%, a trailing stop
  (−15% from peak, armed at +5%), and a max hold of 600 slots (~4 min).
  No pyramiding, no second entries — one small stake per coin, many coins,
  losers cut fast.

Everything is deterministic: decisions come from `state`/`batch` only — no
clock, no randomness, no environment, no network. The same replay always
produces byte-identical action logs.

## Files

- `main.ts` — harness entrypoint (the grader runs `node /bot/main.ts`).
- `strategy.ts` — the strategy (params + entry/exit logic).
- `vendor/makefun-bot.ts` — byte-identical copy of the kit SDK shim
  (`sdk/ts/makefun-bot.ts`); excluded from authorship counts.

## Local verification

With the competition kit unpacked, the bot can be scored on the frozen dev
window through the kit's own sim port, and graded end-to-end with:

```
node cli/makefun.mjs grade-local --kit <kit> --bot <this repo> --driver process
node cli/makefun.mjs grade-local --kit <kit> --bot <this repo> --driver process --stress
```

See `RUN-NOTES-solana-sprint.md` (in the run directory, not this repo) for
the measured dev scores.
