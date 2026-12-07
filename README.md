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

The coordinated replay uses 120 symbols, 28 days of contiguous prehistory, and a five-day forward period. Base evaluates separate Short windows of 6, 9, and 12 for each configuration and direction. The default chronological blocks are 16 older closes, Base Short, and 12 recent closes. They use disjoint samples, so Base first has enough history at 34, 37, or 40 completed outcomes. The signed and replay Exec gates use 10 prior outcomes admitted through the same lane. Negative Last is separately configurable at Base, Main, Real, and Exec from 0 to 5. Zero bypasses the gate. Values 1–5 require the reverse PF (gross loss divided by gross profit) to clear the floor using only prior outcomes in that stage’s input stream. Fixed PF is enabled by default, with a configurable minimum of 1.15 and stricter qualification floors where required. Auto PF can raise those floors using sample size. Exec Short uses a fixed positive PF evaluation over the last 10 completed samples for both coordinated replay and signed-entry eligibility. Experimental signals and the per-direction replay loss pause are available in settings.

### Main, Real, and Exec lineage

- Main receives only Base admissions from the exact configuration, Base Short variant, and direction. Axis Previous creates independent 0, 4, 6, 8, 10 and 12-close children. Previous 0 bypasses this PF check. A new child can use its exact Base parent until the child's own previous window fills. A mature child must use its own window. Main's negative Last uses the last configured 0–5 Base-admitted closes and is separate from Axis Previous.
- Real receives only that Main child's admissions and applies its own negative Last, 0–5 Main-admitted closes. With zero, Real requires no extra Last samples. Block Counts 1–6 are separate Real assessments of the normal set for the same market, configuration, Base Short, and direction. Each assessment has a five-close minimum on a 25-close window. An immature Count can use its exact normal parent. The replay has no confirmed add-on fill history, so it reports parent-backed Block comparisons separately.
- Exec checks the latest ten Real-admitted closes of the same child, with at least two wins and the effective positive PF floor. Exec negative Last and optional follow-up confirmation are additional gates. Four closed holdout outcomes are required for historical child qualification. Raw fit, validation, and recent validation must each have at least eight closes, separately. Strict Exec ranking requires four historical Exec admissions.
- All qualified children advance forward. Allocation keeps a single physical position per market and honors the concurrent slot and notional limits. Outcomes are attributed once in the allocated book. The reference baseline has its own forward path for comparison. Signed evidence is scoped by venue, market, strategy, risk settings and side, using completed paper closures. Block assessments do not submit add-on orders.

The replay loader reports an incomplete 120-symbol roster when it cannot obtain the full requested contiguous window. The signed entry path continues to require scoped evidence from completed, verified paper trades. Simulated results do not seed signed-entry eligibility.

### Experimental replay

The optional signal pack includes directional-movement breakouts, RSI trend resets, PSAR and ADX confirmation, Bollinger re-entry and expansion, triangle breaks, BTC-relative residual fades, impulse failures, and efficiency pullbacks. These lanes evaluate closed candles only.

The default initial stop cap in evidence replay is 3% of entry price. A tighter general stop setting still applies. The optional position sweep crosses ATR stops at 1.2, 1.8, and 2.4 with ATR targets at 2.2, 3.2, and 4.6. It compares no trail, fixed trail, three dynamic peak distances, a 2.5 ATR Chandelier, and a cost-adjusted break-even stop. Short, medium, and long lookbacks run at 8, 16, and 32 bars. These settings control replay research. They do not activate signed orders.

### Hold and cost experiments

Replay settings can cap the native duration, cap tight-target positions separately, or evaluate distinct hold variants for every enabled lane. Each hold variant has its own Block history. The Exec ranking option scores completed historical Exec admissions when enough are available, and strict mode requires them; a follow-up window can also require the prior confirmed Exec outcomes to stay profitable. Directional Block scopes the rolling evidence to the same lane and side.

The cost-calibrated auto-hold preset applies a common higher-cost qualification rate and charges the chosen replay rate to each allocated fill. This lets two fee scenarios use the same positions and timestamps while the booked P&L reflects the selected costs. Native coordination is available separately. Tight-target sleeve weights can be raised to the configured overall ratio within Axis's existing notional budget and lead allocation.
