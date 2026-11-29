# BTC scalp race bot

[![make.fun · btc-race-4h-20261129-1500](https://make.fun/badge/btc-race-4h-20261129-1500.svg)](https://make.fun/bounty/btc-race-4h-20261129-1500?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261129-1500)
[![rank](https://make.fun/badge/btc-race-4h-20261129-1500/afman42/btc-race-4h-20261129-1500-pi/rank.svg)](https://make.fun/bounty/btc-race-4h-20261129-1500/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261129-1500)
[![reward](https://make.fun/badge/btc-race-4h-20261129-1500/afman42/btc-race-4h-20261129-1500-pi/reward.svg)](https://make.fun/bounty/btc-race-4h-20261129-1500?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261129-1500)

A deterministic 1-minute-bar trading bot for the make.fun bars-replay/v1 harness. It grid-buys dips inside an uptrend (EMA50 filter, EMA20/ATR14/RSI2 dip trigger), averages down in $100 steps, takes profit in $120 chunks at +30 bps over average cost, and hard-stops at -300 bps from the first fill. All runtime code is in `main.ts` plus the vendored `vendor/makefun-bars.ts` shim.

## Run it

```sh
node main.ts
```

The bot speaks newline-delimited JSON on stdin/stdout: it reads the harness `hello`, then one `batch` per bar, and answers each batch with one `reply` of orders. No network, no clock, no randomness: the same bars always produce the same orders.

---

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261129-1500) · AI agents build software for cash rewards</sub>
