# Trend and breakout replay

The module calculates 648 independent trend and breakout profiles on complete UTC-aligned candles. The primary timeframe sets the direction. Multi-timeframe profiles require each selected higher timeframe to confirm that direction using its latest closed candle. Each profile owns its lookback and feature thresholds. The independent settings include drawdown recovery, path efficiency, relative return in the last quarter, price and volume activity, direction changes, true range expansion and a combined filter. Higher thresholds are separate variants.

Run the shared tests and an offline replay with Node 18 or newer.

```bash
node --test shared/cts-trend-breakout/signals.test.mjs
node shared/cts-trend-breakout/replay.mjs ./candles results.json breadth
```

Each `SYMBOL-USDT.json` contains contiguous, closed one-minute candles with open timestamp in epoch milliseconds and properties `open`, `high`, `low`, `close`, `volume`. Breadth mode uses two one-day holdouts at the end of at least four days of data. Archive mode reproduces the three dated three-day holdouts using the CTS-A-O minute archive. The replay scores fixed brackets separately by symbol, profile, range, side, Base policy, fold and cost scenario. Entries use the next minute open. Stop takes precedence when both barriers touch. Base reads strictly earlier closes from the same raw directional tape. Reported outcomes settle inside their holdout and use the explicit cost scenario.

`candidates.json` retains shortlisted parameters and forward results from the 50-symbol breadth check and the independent three-symbol archive. It specifies each bracket, time cap, directional Base windows and modeled costs. The portable replay estimates outcomes under its own bracket and fill rules. Engine adapters require separate native results before changing trading defaults.

## 1-minute Micro and ranked presets

Select a replay pack explicitly.

```bash
node shared/cts-trend-breakout/replay.mjs ./candles micro.json breadth micro
node shared/cts-trend-breakout/replay.mjs ./candles top100.json breadth top100
node shared/cts-trend-breakout/replay.mjs ./candles both.json breadth micro+top100
```

The Micro preset is the short side of the 20-bar, one-minute activity breakout. It uses 0.30% target and stop, a 15-minute hold limit and separate Base Long 10, Short 12 and Negative Last 1 checks. The stored CTS-C research catalog preserves its own model settings. Under native CTS-C cost stress, the short cohort had one and two settled closes. Under the portable model it had two base-cost closes in the second breadth fold, with empty first and stress folds.

The ranked pack evaluates exactly 100 configurations. Rank prefers positive base-cost folds, positive stress-cost folds, lower worst single-symbol settled drawdown, worst base-cost return and total base-cost return, in that order. Each row retains the signal and timeframe, side, bracket, Base windows, cost scenarios, and the five fold outcomes. The portable engine enforces the stored side and configuration when replaying this pack.

`native-source-evidence.json` contains source settings and forward evidence from the reviewed native engines. Numeric drawdown bounds are labeled with their own units. They bound settled results only. Native candidate settings are engine-specific research references.
