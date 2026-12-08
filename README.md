# CTS-S

Cross-venue perpetual desk for **BingX** and **Bybit**. Eight agents, one in-memory book, paper by default.

The desk reads live public books. Paper orders walk that book and pay the venue taker fee. Live orders exist only after the exact phrase `go live, max $X` is typed twice, three clean paper days are on the log, and a trade-only key is in memory. There is no withdraw path and no transfer path.

## Agents

HOUND reads trade flow. VAULT blocks a bad or stale book. FLASH is the only agent that sends an order. SHADOW reads large prints on the public tape (it does not have wallet keys). ALARM watches open positions. CASHOUT banks a third at +25%, +60% and +120%. ECHO can add at most 15% to a score and cannot open a trade alone. CHIEF writes the morning report.

## Risk

Hard caps live in `src/lib/desk/settings.ts`. Max 35% of equity per trade, 3 positions, 5% stop placed with the fill, 2% slippage cancel, 15% daily loss kill, 3 losses pause 30 minutes. Agents cannot loosen these. A lesson can only block.

## Venues

BingX symbols are `BTC-USDT`. Bybit symbols are `BTCUSDT`. If Bybit answers HTTP 403 from the host country, that sleeve stays offline and its prices stay `unknown`. The desk does not invent them.

Not financial advice. A stop is not a promise if the book gaps.

## Replay defaults

The coordinated replay uses 120 symbols, 56 days of contiguous prehistory after indicator warm-up, and a five-day forward period. It processes independent Last-N sets in order from Base to Main, Real and Exec.

| Stage | Long | Short | Negative Last |
| --- | --- | --- | --- |
| Base | 10, 20, 30, 40, 50, 60 | 6, 9, 12 | 0, 1, 2, 3, 4, 5 |
| Main | 0 | 0 | 0, 1, 2, 3, 4, 5 |
| Real | 0 | 0 | 0, 1, 2, 3, 4, 5 |
| Exec | 0 | 20 | 0, 1, 2, 3, 4, 5 |
| Exec End | — | 20 | — |

Exec End uses 20 previous settled outcomes that qualified for the exact Exec path. The current trade does not vote on itself. This gate applies before replay allocation and signed entry.

A nonzero stage window requires its full sample count. Long, Short and Last are disjoint, oldest to newest. Last is negative-only and zero bypasses its check. Main and Real can each enable an extra positive Long or Short window in Settings. Exec uses one positive Short window of 20 closes with independent Last branches. Settings can enable an extra Exec Long window. Auto PF applies to each window using its size. Each approved configuration creates an exact child identity and feeds only its own chronological admitted closes into the next stage. Account and replay exposure limits apply to allocation after evaluation.

Axis is an additional coordination strategy. It can project Previous 0/4/6/8/10/12, Last sign 0–4 and actual-position Continuous and Pause inputs as separate coordination identities. The candle replay has no confirmed active-position source for Continuous, so its Continuous coordinate is zero. Axis comparisons and holdout checks do not change stage evidence. Replay may allocate independently qualified Axis candidates subject to budget and duplicate-entry protection.

Block Counts 1–6 have independent modeled books by exact parent set, market and direction. An immature Count reads its exact normal parent and a mature Count reads its own closed modeled positions. Count windows require five closes, with up to 25 retained. Their pause and settlement histories are separate. Block shadow positions are excluded from physical trade PF and signed eligibility. There is no signed Block add-on path.

The replay loader reports an incomplete 120-symbol roster when it cannot obtain the full requested contiguous window. The signed entry path continues to require scoped evidence from completed, verified paper trades. Simulated results do not seed signed-entry eligibility.

### Experimental replay

The optional signal pack includes directional-movement breakouts, RSI trend resets, PSAR and ADX confirmation, Bollinger re-entry and expansion, triangle breaks, BTC-relative residual fades, impulse failures, and efficiency pullbacks. These lanes evaluate closed candles only.

The default initial stop cap in evidence replay is 3% of entry price. A tighter general stop setting still applies. The optional position sweep crosses ATR stops at 1.2, 1.8, and 2.4 with ATR targets at 2.2, 3.2, and 4.6. It compares no trail, fixed trail, three dynamic peak distances, a 2.5 ATR Chandelier, and a cost-adjusted break-even stop. Short, medium, and long lookbacks run at 8, 16, and 32 bars. These settings control replay research. They do not activate signed orders.

### Hold and cost experiments

Replay settings can cap the native duration, cap tight-target positions separately, or evaluate distinct hold variants for every enabled lane. Each hold variant has its own Block history. The Exec ranking option scores completed historical Exec admissions when enough are available, and strict mode requires them; a follow-up window can also require the prior confirmed Exec outcomes to stay profitable. Directional Block scopes the rolling evidence to the same lane and side.

The cost-calibrated auto-hold preset applies a common higher-cost qualification rate and charges the chosen replay rate to each allocated fill. This lets two fee scenarios use the same positions and timestamps while the booked P&L reflects the selected costs. Native coordination is available separately. Tight-target sleeve weights can be raised to the configured overall ratio within Axis's existing notional budget and lead allocation.

### Cross-project research candidates

The cross-project replay switch adds a CTS-C Donchian confirmation, a CTS-A-O reclaim confirmation, and a price-only CTS-K-N momentum variant. Each tests the existing ATR and trailing profiles in both directions. The CTS-K-N candidate also tests 1.8% fixed stop and target configurations. These are CTS-S adaptations at the replay timeframe. The OHLC input does not contain volume for the CTS-K-N liquidity filter or a confirmed engine position for CTS-A-O's original signal confirmation.

### Micro, Minimal, and Short positions

The replay range switches add separate position configurations based on CTS-C's price steps and indicator variants. Each profile has its own signal, lookback, direction, bracket, hold, and trail identity. One step is 0.1% of entry. The modeled round-trip cost is added once to each protection distance; trading P&L charges the cost once. Trailing activates after its own profit threshold and can tighten only after the current bar's bracket checks.

Micro, Minimal and Short are enabled in the replay defaults. Replay evaluates every enabled configuration and admits each set through its own Last-N results. Historical rankings and the previous 30-minute exclusions are available for explicit replay comparisons. Physical allocation applies account exposure and duplicate-entry controls after qualification. Signed stage eligibility uses the Exec windows above, while these position catalogs and evidence exclusions are replay controls.

### Symbol coverage

Evidence replays walk each selected symbol independently through the cutoff. The symbol owns its signal cursor, position outcomes and Last-N path. Shared market features such as BTC context and cross-sectional ranking still use the full market cohort. After every symbol has run, the physical allocator resolves duplicate or concurrent proposals under the existing exposure limits. The replay shows per-symbol evaluated configurations, Exec opportunities, passes and allocated trades. The historical shortlist comparison retains the earlier basket-level scope when explicitly requested.

The live scanner intersects the quote feed with the configured exchange book's open contracts before ranking. On startup it can begin scanning the volume-ranked roster while the requested hourly ranks load. Hourly ranks for closed candles are cached within the hour. The scanner reports the actual roster size when the book has fewer open contracts than requested.

Each replay set keeps its own parent, outcome history, and qualification. At allocation, simultaneous proposals for the same market, direction, position configuration and size share one physical order. The report counts those duplicate paths separately from occupied markets, the concurrent-position limit, and the notional limit. Entry-hour coverage includes empty hours, while hourly profitability is measured on closes.

The desk checks every active signal and enabled trailing mode on each symbol before routing the next candidate. Fixed and dynamic trails in mixed mode require separate paper evidence. Existing pooled mixed-trail samples cannot qualify either exact lane.
