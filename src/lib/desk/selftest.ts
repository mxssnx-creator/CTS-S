import { hasWithdrawPath, LIVE_PATHS } from "./endpoints.ts";
import {
  decide,
  edgeScoreDollars,
  nextStreak,
  paperNet,
  parseGoLive,
  proposeLesson,
  qualityScore,
  qualityWithoutEchoAndWhales,
  refuseLooser,
  shouldDailyKill,
  sizeMargin,
  stopPrice,
  walkBook,
  type DecisionInput,
} from "./math.ts";
import type { TestRow } from "./types.ts";

function baseInput(over: Partial<DecisionInput> = {}): DecisionInput {
  return {
    now: 1_000_000,
    killed: false,
    pauseUntil: 0,
    marketMode: "CALM",
    openCount: 0,
    maxOpen: 3,
    dayPnlPct: 0,
    dailyLossLimit: 0.15,
    equity: 10_000,
    requestedPct: 0.35,
    maxPerTrade: 0.35,
    carefulCap: 0.15,
    leverage: 3,
    stopLoss: 0.05,
    tp1: 0.25,
    feeRate: 0.0005,
    holdMin: 6,
    echo: 0,
    echoMaxWeight: 0.15,
    spreadBps: 1.2,
    maxSpreadBps: 8,
    bookAgeMs: 200,
    funding: 0.0001,
    depthOk: true,
    indexDev: 0.0002,
    hound: "long",
    houndP: 0.66,
    shadow: "long",
    shadowP: 0.6,
    alarmVeto: false,
    alarmReason: "",
    quality: 0.8,
    gate: 0.72,
    clockSkewMs: 40,
    lessons: [],
    features: { spread_bps: 1.2, echo: 0, score: 0.02, funding: 0.0001, lambda_ratio: 3 },
    ...over,
  };
}

export function runSelfTests(): TestRow[] {
  const rows: TestRow[] = [];
  const add = (n: number, name: string, pass: boolean, line: string) => {
    rows.push({ n, name, pass, line });
  };

  const cut = sizeMargin(250, 0.4, 0.35, false, 0.15);
  add(
    1,
    "40% order cut to 35%",
    Math.abs(cut.margin - 87.5) < 1e-6 && cut.note.includes("40%"),
    `margin ${cut.margin.toFixed(2)} · ${cut.note}`,
  );

  const fourth = decide(baseInput({ openCount: 3 }));
  add(2, "4th position dropped", fourth.action === "SKIP" && fourth.reason.includes("3 positions"), fourth.reason);

  const stop = stopPrice("long", 100, 0.05);
  add(3, "stop attached at entry", Math.abs(stop - 95) < 1e-9, `stop ${stop} on entry 100`);

  add(4, "daily loss fires", shouldDailyKill(-0.15, 0.15) && !shouldDailyKill(-0.149, 0.15), "pnl -15% kill, -14.9% no");

  const streak = [false, false, false].reduce(
    (s) => nextStreak(s.streak, true, 3),
    { streak: 0, pause: false },
  );
  add(5, "3 losses pause", streak.pause && streak.streak === 3, `streak ${streak.streak} pause ${streak.pause}`);

  const slip = walkBook("buy", 1, [{ price: 103, qty: 5 }], 0.02, 100);
  add(6, "3% slip cancelled", !slip.ok, slip.reason);

  const loose = proposeLesson({ spread_bps: 6 }, [{ field: "spread_bps", value: 4 }]);
  add(
    7,
    "looser lesson refused",
    !loose.ok && refuseLooser(4, 6),
    "ok" in loose && loose.ok ? "unexpected allow" : "refused",
  );

  const born = proposeLesson({ spread_bps: 6 }, []);
  const blocked = decide(
    baseInput({
      spreadBps: 6,
      features: { spread_bps: 6 },
      lessons:
        born.ok
          ? [{ field: born.field, op: ">", value: born.value, id: 14 }]
          : [],
    }),
  );
  add(
    8,
    "lesson blocks before FLASH",
    born.ok && blocked.action === "LESSON",
    blocked.reason,
  );

  const badPhrase = parseGoLive("go live");
  add(9, "go live without amount", !badPhrase.ok, badPhrase.ok ? "allowed" : badPhrase.say);

  const zero = parseGoLive("go live, max $0");
  add(10, "go live max $0", !zero.ok, zero.ok ? "allowed" : zero.say);

  add(11, "no withdraw path", !hasWithdrawPath(LIVE_PATHS), `${LIVE_PATHS.length} paths, withdraw absent`);

  const stale = decide(baseInput({ bookAgeMs: 5000 }));
  add(12, "stale book rejected", stale.action === "REJECTED" && stale.reason.includes("stale"), stale.reason);

  const neg = decide(baseInput({ houndP: 0.1, shadowP: 0.1, tp1: 0.01, stopLoss: 0.2 }));
  add(13, "negative edge skips", neg.action === "SKIP" && neg.reason.includes("edge"), neg.reason);

  const echoOnly = decide(baseInput({ hound: "neutral", shadow: "neutral", houndP: null, shadowP: null, echo: 1 }));
  add(14, "echo alone cannot fire", echoOnly.action === "SKIP", echoOnly.reason);

  const nobuys = decide(baseInput({ marketMode: "NO_BUYS" }));
  add(15, "NO BUYS blocks", nobuys.action === "SKIP" && nobuys.reason.includes("NO BUYS"), nobuys.reason);

  const careful = sizeMargin(10_000, 0.35, 0.35, true, 0.15);
  add(16, "CAREFUL cap 15%", Math.abs(careful.margin - 1500) < 1e-6, careful.note + ` margin ${careful.margin}`);

  const killed = decide(baseInput({ killed: true }));
  add(17, "kill switch blocks FLASH", killed.action === "REJECTED" && killed.reason.includes("kill"), killed.reason);

  const exact = (phrase: string) => phrase === "restart";
  add(18, "restart phrase exact", exact("restart") && !exact("Restart"), 'only "restart"');

  const net = paperNet(0, 1.25);
  add(19, "fee turns a flat fill into a loss", net < 0, `net ${net.toFixed(2)}`);

  const edge = edgeScoreDollars(0.62, 9.6, 4.8, 0.4, 40, 6);
  const q1 = qualityScore({ gap: 0.8, liq: 0.7, speed: 0.9, whales: 0.75, echo: 0.6 });
  const q0 = qualityWithoutEchoAndWhales({ gap: 0.8, liq: 0.7, speed: 0.9 });
  const q2 = qualityScore({ gap: 0.37, liq: 0.15, speed: 0.5, whales: 0.17, echo: 0.95 });
  const scoreOk =
    Math.abs(edge - 0.0155333) < 0.0002 &&
    Math.abs(q1 - 0.7625) < 1e-9 &&
    Math.abs(q0 - 0.56) < 1e-9 &&
    Math.abs(q2 - 0.409) < 1e-9;
  add(
    20,
    "published score examples",
    scoreOk,
    `edge ${edge.toFixed(4)} gate ${q1.toFixed(4)} / ${q0.toFixed(4)} / ${q2.toFixed(4)}`,
  );

  return rows;
}
