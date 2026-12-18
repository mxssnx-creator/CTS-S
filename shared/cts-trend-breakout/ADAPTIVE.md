# Adaptive indications, offline research

Run from the repository root with Node 18 or newer.

```sh
node --test shared/cts-trend-breakout/*.test.mjs
node shared/cts-trend-breakout/replay.mjs ./candles results.json 72h adaptive
```

Supply one SYMBOL-USDT.json per symbol with an array of 4,320 contiguous closed UTC minute candles (timestamp in epoch milliseconds, open, high, low, close, volume). The last 24 hours score after 48 hours of history. Mode 48h takes 2,880 rows and warms up on the first day. Omit adaptive for the original 648 profiles. The adaptive suite scores four matched plain controls and ten independent research candidates. Each family uses either period 10 on 1/5/15 minutes or period 20 on 1/5/15/30 minutes. Only completed frames count. For a streaming consumer, call observeMinute once per symbol, addToBasket once for each current symbol, then adaptiveDirection for each profile. Retire old basket timestamps after evaluation.

- Acceleration requires an efficient path and a final-quarter move larger than the preceding segment.
- Relative strength compares signed recent returns against the same-minute mean of other symbols. It needs a confirming peer mean and 20% leadership.
- Expansion combines a prior-channel close breakout with relative volume, true range and path activity.
- Reclaim fades a one-sided sweep back inside the prior channel after an opposite move, following the slow trend.
- Adaptive uses reclaim in choppy paths, expansion in active conditions and acceleration otherwise.

The intraday momentum and reversal evidence in [Wen et al.](https://doi.org/10.1016/j.najef.2022.101733) motivated separate regimes. Thresholds are experimental. The replay uses the next open, stop-first ambiguity handling, four independent brackets and six directional Base windows. Long and short PF floors are 1.25 and 1.15 with optional inverse last PF 1.15. Costs are deducted once. Result keys encode profile index, range, side (0 short, 1 long), cost index and window index. Diagnostics count raw closes before Base. Missing result cells have no qualified settlements.

## Common replay evidence

BingX public BCH, SOL and XRP minute data from CTS-A-O docs/verification/strategy-features-20261111/public-bars-1m.json.gz. Five separate 72-hour blocks from 25 October 2026 UTC, scoring October 27, October 30, November 2, November 5 and November 8. Separate Binance USD-M check from CTS-A-O docs/micro-24-sim-2026-10-21/reproduction-feed.json.gz, October 18–19, scoring October 19. Each row pools gains and losses of closed post-Base lane entries. Coverage counts lane-folds with a qualifying settlement over all profile × symbol × direction × range × window × fold combinations including empty cells. Overlapping windows can count the same market move repeatedly. Net sums unit returns. DD is worst individual lane drawdown.

| Cohort at 11 bp | Coverage | Closes | PF | Net | DD | PF at 16 bp, requalified |
|---|---:|---:|---:|---:|---:|---:|
| BingX first three, new | 97/4320 | 194 | 0.519 | -0.41519 | 0.0242 | 0.476 |
| BingX final two, legacy 648 | 6599/186624 | 14387 | 0.553 | -18.43177 | 0.0386 | 0.447 |
| BingX final two, matched controls | 74/1152 | 169 | 0.410 | -0.32861 | 0.0268 | 0.240 |
| BingX final two, new | 89/2880 | 201 | 0.347 | -0.44482 | 0.0188 | 0.328 |
| BingX final two, expansion 10 | 7/288 | 17 | 1.146 | +0.00492 | 0.0073 | 0.886 |
| Binance 24 symbols, new | 168/11520 | 308 | 0.387 | -0.68071 | 0.0303 | 0.345 |
| Binance 24 symbols, expansion 10 | 29/1152 | 51 | 0.330 | -0.09834 | 0.0202 | 0.103 |

No promotion. Expansion 10 was marginal in the first three blocks (PF 1.002 on 20 closes) and failed stress and cross-market checks. Reclaim had no qualified settlements in the BingX blocks. This common comparison does not measure a project's native Main, Real, Exec, final Last-25 or exchange fills. No live defaults change.
