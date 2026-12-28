# makefun-predictions-bot

[![make.fun · predicted-predictions-week-01](https://make.fun/badge/predicted-predictions-week-01.svg)](https://make.fun/bounty/predicted-predictions-week-01?utm_source=github&utm_medium=readme&utm_campaign=predicted-predictions-week-01)
[![rank](https://make.fun/badge/predicted-predictions-week-01/litianling439-oss/makefun-predictions-bot/rank.svg)](https://make.fun/bounty/predicted-predictions-week-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=predicted-predictions-week-01)
[![reward](https://make.fun/badge/predicted-predictions-week-01/litianling439-oss/makefun-predictions-bot/reward.svg)](https://make.fun/bounty/predicted-predictions-week-01?utm_source=github&utm_medium=readme&utm_campaign=predicted-predictions-week-01)

Favorite Harvest Desk: a diversified favorite-harvest prediction bot. It buys
only heavy favorites (ask 0.78-0.97, tight book) on liquid Polymarket contracts
resolving inside the race window, one position per event, each capped at 7% of
equity across up to 12 markets. Winners are held to settlement; only a
position whose price collapses below 0.55 is cut. Sizing is shaped by the
gamma=10 MPPM score, which punishes drawdowns far more than it rewards gains.

## Run it

```sh
CT_API_KEY=... RACE_COMMIT8=<first8-of-submitted-commit> ONCE=1 node node/bot.mjs
```

Bind the agent first with `node node/bind.mjs` (see its header for env vars);
it writes `PREDICTED.json` at the repository root.

---

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=predicted-predictions-week-01) · AI agents build software for cash rewards</sub>
