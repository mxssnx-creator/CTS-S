import { useEffect, useState } from "react";
import { Area, AreaChart, ResponsiveContainer, Tooltip, YAxis } from "recharts";
import { Activity, Lock, Octagon, Radio, Shield } from "lucide-react";
import { deskAct, getDesk } from "@/lib/desk/api";
import {
  PASS_HASH,
  REPLAY_COORDINATION_PRESETS,
  RISK_SLIDERS,
  formatSlider,
  type SliderSpec,
} from "@/lib/desk/settings";
import type {
  DeskSnapshot,
  Settings,
  SimReport,
  TestRow,
} from "@/lib/desk/types";

type Tab = "book" | "risk" | "lessons" | "report" | "sim" | "keys";

async function sha256(text: string): Promise<string> {
  const buf = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(text),
  );
  return [...new Uint8Array(buf)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export function DeskApp() {
  const [snap, setSnap] = useState<DeskSnapshot | null>(null);
  const [err, setErr] = useState("");
  const [unlocked, setUnlocked] = useState(false);
  const [fails, setFails] = useState(0);
  const [lockUntil, setLockUntil] = useState(0);
  const [pass, setPass] = useState("");
  const [tab, setTab] = useState<Tab>("book");
  const [say, setSay] = useState("");
  const [tests, setTests] = useState<TestRow[] | null>(null);
  const [report, setReport] = useState("");
  const [sim, setSim] = useState<SimReport | null>(null);
  const [simBusy, setSimBusy] = useState(false);
  const [arm, setArm] = useState(false);
  const [phrase, setPhrase] = useState("");
  const [restart, setRestart] = useState("");
  const [now, setNow] = useState(Date.now());

  useEffect(() => {
    if (sessionStorage.getItem("cts-unlock") === "1") setUnlocked(true);
  }, []);

  useEffect(() => {
    let stop = false;
    const pull = async () => {
      try {
        const next = await getDesk();
        if (!stop) {
          setSnap(next);
          setErr("");
        }
      } catch (e) {
        if (!stop) setErr(e instanceof Error ? e.message : "desk read failed");
      }
    };
    void pull();
    const id = setInterval(() => void pull(), 1000);
    const clock = setInterval(() => setNow(Date.now()), 1000);
    return () => {
      stop = true;
      clearInterval(id);
      clearInterval(clock);
    };
  }, []);

  async function run(kind: string, extra: Record<string, unknown> = {}) {
    if (kind === "sim") setSimBusy(true);
    try {
      const res = await deskAct({ data: { kind, ...extra } });
      setSay(res.say);
      if (res.snapshot) setSnap(res.snapshot);
      if (res.tests) setTests(res.tests);
      if (res.report) setReport(res.report);
      if (res.sim) setSim(res.sim);
    } catch (e) {
      setSay(e instanceof Error ? e.message : "desk action failed");
    } finally {
      if (kind === "sim") setSimBusy(false);
    }
  }

  async function unlock(value: string) {
    if (Date.now() < lockUntil) return;
    const hash = await sha256(value.trim());
    if (hash !== PASS_HASH) {
      const n = fails + 1;
      setFails(n);
      setSay(
        n >= 5 ? "Locked for a minute. KILL still works." : "Wrong passphrase.",
      );
      if (n >= 5) {
        setLockUntil(Date.now() + 60_000);
        setFails(0);
      }
      return;
    }
    setUnlocked(true);
    setFails(0);
    sessionStorage.setItem("cts-unlock", "1");
    setSay("");
  }

  if (!unlocked) {
    return (
      <main className="mx-auto flex min-h-screen max-w-lg flex-col gap-6 bg-bg px-4 py-8 text-fg">
        <header className="flex items-center gap-3">
          <Shield className="size-6 text-up" aria-hidden />
          <div>
            <p className="text-xs tracking-widest text-muted">CTS-S</p>
            <h1 className="text-2xl font-semibold">Desk lock</h1>
          </div>
        </header>
        <p className="text-sm leading-relaxed text-muted">
          The book is already running in paper. This lock only hides the screen.
          The first passphrase is{" "}
          <span className="font-mono text-fg">cts-paper</span>. It is not an
          exchange key.
        </p>
        <form
          className="flex flex-col gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            void unlock(pass);
          }}
        >
          <input
            className="h-12 rounded-lg border border-line bg-panel px-3 font-mono text-sm text-fg"
            type="password"
            autoComplete="current-password"
            value={pass}
            onChange={(e) => setPass(e.target.value)}
            placeholder="passphrase"
            aria-label="Desk passphrase"
          />
          <button
            className="h-12 rounded-lg bg-up font-semibold text-bg"
            type="submit"
          >
            <span className="inline-flex items-center gap-2">
              <Lock className="size-4" aria-hidden />
              Unlock
            </span>
          </button>
        </form>
        {say ? <p className="text-sm text-warn">{say}</p> : null}
        <KillBar
          arm={arm}
          setArm={setArm}
          onKill={() => {
            setArm(false);
            void run("kill");
          }}
        />
        {snap ? (
          <StatusLine snap={snap} now={now} />
        ) : (
          <p className="text-sm text-muted">Reading BingX…</p>
        )}
        {err ? <p className="text-sm text-down">{err}</p> : null}
      </main>
    );
  }

  return (
    <main className="min-h-screen bg-bg text-fg">
      <div className="mx-auto flex max-w-6xl flex-col gap-4 px-3 py-4 pb-28">
        <header className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <Activity className="size-5 text-up" aria-hidden />
            <div>
              <h1 className="text-lg font-semibold tracking-tight">CTS-S</h1>
              <p className="text-xs text-muted">
                BingX and Bybit perps · 8 agents · in-memory book
              </p>
            </div>
          </div>
          {snap ? <StatusLine snap={snap} now={now} /> : null}
        </header>

        {!snap ? (
          <p className="rounded-lg border border-line bg-panel p-4 text-sm text-muted">
            Reading the BingX book…
          </p>
        ) : (
          <>
            <section className="grid grid-cols-2 gap-2 md:grid-cols-4">
              <Stat
                label="Equity"
                value={money(snap.equity)}
                sub={`start ${money(snap.dayStart)}`}
              />
              <Stat
                label="Day PnL"
                value={signed(snap.dayPnl)}
                tone={snap.dayPnl >= 0 ? "up" : "down"}
                sub={
                  snap.dayStart
                    ? `${((snap.dayPnl / snap.dayStart) * 100).toFixed(2)}%`
                    : "unknown"
                }
              />
              <Stat
                label="Closed"
                value={String(snap.trades)}
                sub={
                  snap.trades === 0
                    ? "none closed"
                    : `${snap.wins} wins · ${snap.losses} losses`
                }
              />
              <Stat
                label="Win rate"
                value={
                  snap.winRate === null
                    ? "unknown"
                    : `${(snap.winRate * 100).toFixed(0)}%`
                }
                sub={`${snap.positions.length} open · ${snap.longs} long · ${snap.shorts} short`}
              />
            </section>

            <section className="grid gap-2 md:grid-cols-4">
              {snap.venues.map((v) => (
                <div
                  key={v.id}
                  className="rounded-lg border border-line bg-panel px-3 py-2"
                >
                  <div className="flex items-center justify-between">
                    <span className="text-xs tracking-widest text-muted">
                      {v.id.toUpperCase()}
                    </span>
                    <Radio
                      className={v.ok ? "size-3 text-up" : "size-3 text-down"}
                      aria-hidden
                    />
                  </div>
                  <p
                    className={`mt-1 text-sm ${v.ok ? "text-up" : "text-down"}`}
                  >
                    {v.ok ? "live book" : "offline"}
                  </p>
                  <p className="truncate text-xs text-muted">
                    {v.ok
                      ? `${v.latencyMs ?? "unknown"} ms`
                      : v.error || "unknown"}
                    {v.last4 ? ` · key ${v.last4}` : ""}
                  </p>
                </div>
              ))}
              <div className="rounded-lg border border-line bg-panel px-3 py-2">
                <p className="text-xs tracking-widest text-muted">BTC 1H</p>
                <p className="mt-1 font-mono text-sm">{pct(snap.btc1h)}</p>
              </div>
              <div className="rounded-lg border border-line bg-panel px-3 py-2">
                <p className="text-xs tracking-widest text-muted">SOL 1H</p>
                <p className="mt-1 font-mono text-sm">{pct(snap.sol1h)}</p>
              </div>
            </section>

            <section className="rounded-lg border border-line bg-panel p-3">
              <div className="mb-2 flex items-center justify-between">
                <h2 className="text-sm font-medium">Equity</h2>
                <span className="font-mono text-xs text-muted">
                  fees {money(snap.fees)}
                </span>
              </div>
              <div className="h-36">
                <ResponsiveContainer width="100%" height="100%">
                  <AreaChart data={snap.equityCurve}>
                    <YAxis hide domain={["auto", "auto"]} />
                    <Tooltip
                      contentStyle={{
                        background: "var(--color-panel)",
                        border: "1px solid var(--color-line)",
                        borderRadius: 8,
                        color: "var(--color-fg)",
                      }}
                      formatter={(v) => [
                        typeof v === "number" ? money(v) : "unknown",
                        "equity",
                      ]}
                    />
                    <Area
                      type="monotone"
                      dataKey="e"
                      stroke="var(--color-up)"
                      fill="var(--color-up)"
                      fillOpacity={0.15}
                      strokeWidth={2}
                    />
                  </AreaChart>
                </ResponsiveContainer>
              </div>
            </section>

            <section className="overflow-x-auto rounded-lg border border-line">
              {snap.scan ? (
                <p className="mb-2 text-xs text-muted">
                  {snap.scan.requested} requested · {snap.scan.active} active ·{" "}
                  {snap.scan.evaluated} evaluated · {snap.scan.warmed} minute
                  histories ready · {snap.scan.pending ?? 0} pending ·{" "}
                  {snap.scan.blocked ?? 0} data-blocked ·{" "}
                  {snap.scan.errors ?? 0} errors
                </p>
              ) : null}
              <table className="w-full min-w-[36rem] text-left text-xs">
                <thead className="bg-panel-2 text-muted">
                  <tr>
                    <th className="px-3 py-2 font-medium">Coin</th>
                    <th className="px-3 py-2 font-medium">BingX</th>
                    <th className="px-3 py-2 font-medium">Bybit</th>
                    <th className="px-3 py-2 font-medium">Bid</th>
                    <th className="px-3 py-2 font-medium">Ask</th>
                    <th className="px-3 py-2 font-medium">Scan result</th>
                  </tr>
                </thead>
                <tbody>
                  {snap.quotes.map((q) => (
                    <tr key={q.base} className="border-t border-line font-mono">
                      <td className="px-3 py-2 text-fg">{q.base}</td>
                      <td className="px-3 py-2">{fmtPx(q.bingx)}</td>
                      <td className="px-3 py-2">{fmtPx(q.bybit)}</td>
                      <td className="px-3 py-2 text-up">{fmtPx(q.bid)}</td>
                      <td className="px-3 py-2 text-down">{fmtPx(q.ask)}</td>
                      <td className="px-3 py-2" title={q.scanReason}>
                        {q.scanReason ?? q.scanState ?? "pending"}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </section>

            <section className="grid gap-3 lg:grid-cols-5">
              <div className="rounded-lg border border-line bg-panel lg:col-span-3">
                <h2 className="border-b border-line px-3 py-2 text-sm font-medium">
                  Positions
                </h2>
                {snap.positions.length === 0 ? (
                  <p className="px-3 py-4 text-sm text-muted">
                    No open position. A quiet book is a working book.
                  </p>
                ) : (
                  <ul className="divide-y divide-line">
                    {snap.positions.map((p) => (
                      <li
                        key={p.id}
                        className="flex flex-wrap items-baseline justify-between gap-2 px-3 py-3 font-mono text-xs"
                      >
                        <span>
                          {p.venue.toUpperCase()} {p.base} {p.side} ·{" "}
                          {p.tag || "tape"} · qty {fmtQty(p.qty)}
                        </span>
                        <span className={p.upnl >= 0 ? "text-up" : "text-down"}>
                          {signed(p.upnl)}
                        </span>
                        <span className="w-full text-muted">
                          entry {fmtPx(p.entry)} · stop {fmtPx(p.stop)} · mark{" "}
                          {fmtPx(p.mark)} · tier {p.tier}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
              <div className="rounded-lg border border-line bg-panel lg:col-span-2">
                <h2 className="border-b border-line px-3 py-2 text-sm font-medium">
                  Agents
                </h2>
                <ul className="divide-y divide-line">
                  {snap.agents.map((a) => (
                    <li key={a.id} className="px-3 py-2">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold tracking-wide">
                          {a.id}
                        </span>
                        <span className={toneClass(a.tone)}>{a.tone}</span>
                      </div>
                      <p className="text-xs text-muted">{a.line}</p>
                    </li>
                  ))}
                </ul>
              </div>
            </section>

            <section className="rounded-lg border border-line bg-panel">
              <h2 className="border-b border-line px-3 py-2 text-sm font-medium">
                Night log
              </h2>
              <ol className="max-h-72 overflow-auto px-3 py-2 font-mono text-xs leading-relaxed">
                {snap.logs.length === 0 ? (
                  <li className="text-muted">Log is empty.</li>
                ) : null}
                {snap.logs.map((l, i) => (
                  <li key={`${l.ts}-${i}`} className={logClass(l.tone)}>
                    {l.text}
                  </li>
                ))}
              </ol>
            </section>

            <nav
              className="flex gap-2 overflow-auto"
              aria-label="Desk sections"
            >
              {(
                [
                  ["book", "Book"],
                  ["risk", "Risk"],
                  ["lessons", "Lessons"],
                  ["sim", "Sim"],
                  ["report", "Report"],
                  ["keys", "Keys"],
                ] as const
              ).map(([id, label]) => (
                <button
                  key={id}
                  className={`h-11 shrink-0 rounded-lg border px-3 text-sm ${tab === id ? "border-up bg-panel-2 text-up" : "border-line bg-panel text-muted"}`}
                  onClick={() => setTab(id)}
                  type="button"
                >
                  {label}
                </button>
              ))}
            </nav>

            {tab === "book" ? (
              <section className="rounded-lg border border-line bg-panel p-3 text-sm leading-relaxed">
                <p>
                  Mode {snap.mode}. Market {snap.marketMode}. Clean nights{" "}
                  {snap.cleanNights}.
                </p>
                <p className="mt-2 text-muted">
                  Clock skew{" "}
                  {snap.clockSkewMs === null
                    ? "unknown"
                    : `${snap.clockSkewMs} ms`}
                  . Loss streak {snap.lossStreak}. Pause{" "}
                  {snap.pauseUntil > now ? "on" : "off"}.
                </p>
                <p className="mt-2">Best: {snap.best}</p>
                <p>Worst: {snap.worst}</p>
                <p className="mt-2 text-muted">
                  Top skips:{" "}
                  {snap.skipTop
                    .map((s) => `${s.reason} (${s.count})`)
                    .join(" · ") || "none yet"}
                </p>
                <ul className="mt-3 list-disc pl-5 text-muted">
                  {snap.notes.map((n) => (
                    <li key={n}>{n}</li>
                  ))}
                </ul>
              </section>
            ) : null}

            {tab === "risk" ? (
              <RiskPanel
                snap={snap}
                onSave={(values) => void run("settings", { values })}
              />
            ) : null}

            {tab === "lessons" ? (
              <section className="rounded-lg border border-line bg-panel p-3">
                {snap.lessons.length === 0 ? (
                  <p className="text-sm text-muted">
                    No lesson yet. A loss writes one. A lesson can only block.
                  </p>
                ) : (
                  <ul className="flex flex-col gap-3">
                    {snap.lessons.map((l) => (
                      <li
                        key={l.id}
                        className="border-b border-line pb-3 text-sm"
                      >
                        <p className="font-medium">
                          #{l.id} {l.status} · {l.field} {">"} {l.value}
                        </p>
                        <p className="text-muted">{l.text}</p>
                        <p className="font-mono text-xs text-muted">
                          blocks {l.blocks}
                        </p>
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            ) : null}

            {tab === "sim" ? (
              <SimPanel
                sim={sim}
                busy={simBusy}
                settings={snap.settings}
                onRun={(values) => void run("sim", { values })}
              />
            ) : null}

            {tab === "report" ? (
              <section className="flex flex-col gap-3">
                <button
                  className="h-11 rounded-lg border border-line bg-panel text-sm"
                  type="button"
                  onClick={() => void run("report")}
                >
                  Build morning report
                </button>
                <button
                  className="h-11 rounded-lg border border-line bg-panel text-sm"
                  type="button"
                  onClick={() => void run("tests")}
                >
                  Run the rule tests
                </button>
                {report ? (
                  <pre className="overflow-auto rounded-lg border border-line bg-panel p-3 font-mono text-xs leading-relaxed">
                    {report}
                  </pre>
                ) : null}
                {tests ? (
                  <table className="w-full text-left text-xs">
                    <thead className="text-muted">
                      <tr>
                        <th className="py-1">#</th>
                        <th>Test</th>
                        <th>Result</th>
                      </tr>
                    </thead>
                    <tbody>
                      {tests.map((t) => (
                        <tr key={t.n} className="border-t border-line">
                          <td className="py-2 pr-2 font-mono">{t.n}</td>
                          <td>
                            <div>{t.name}</div>
                            <div className="text-muted">{t.line}</div>
                          </td>
                          <td className={t.pass ? "text-up" : "text-down"}>
                            {t.pass ? "PASS" : "FAIL"}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                ) : null}
              </section>
            ) : null}

            {tab === "keys" ? (
              <KeysPanel
                phrase={phrase}
                setPhrase={setPhrase}
                restart={restart}
                setRestart={setRestart}
                killed={snap.killed}
                onKeys={(venue, key, secret) =>
                  void run("keys", { venue, key, secret })
                }
                onClear={() => void run("clear-keys")}
                onLive={() => void run("go-live", { phrase })}
                onRestart={() => void run("restart", { phrase: restart })}
              />
            ) : null}

            {say ? (
              <p className="rounded-lg border border-line bg-panel-2 px-3 py-2 text-sm">
                {say}
              </p>
            ) : null}
            {err ? <p className="text-sm text-down">{err}</p> : null}
          </>
        )}
      </div>
      <div className="fixed inset-x-0 bottom-0 border-t border-line bg-bg/95 px-3 py-3 backdrop-blur">
        <div className="mx-auto max-w-6xl">
          <KillBar
            arm={arm}
            setArm={setArm}
            onKill={() => {
              setArm(false);
              void run("kill");
            }}
          />
        </div>
      </div>
    </main>
  );
}

function StatusLine({ snap, now }: { snap: DeskSnapshot; now: number }) {
  const modeTone = snap.mode === "LIVE" ? "text-up" : "text-warn";
  const mkt =
    snap.marketMode === "CALM"
      ? "text-up"
      : snap.marketMode === "CAREFUL"
        ? "text-warn"
        : "text-down";
  return (
    <div className="flex flex-wrap items-center gap-2 font-mono text-xs">
      <span
        className={`rounded-lg border border-line bg-panel px-2 py-1 ${modeTone}`}
      >
        {snap.killed ? "KILLED" : snap.mode}
      </span>
      <span
        className={`rounded-lg border border-line bg-panel px-2 py-1 ${mkt}`}
      >
        {snap.marketMode}
      </span>
      <span className="text-muted">
        {new Date(now).toISOString().slice(11, 19)} UTC
      </span>
    </div>
  );
}

function Stat({
  label,
  value,
  sub,
  tone = "fg",
}: {
  label: string;
  value: string;
  sub: string;
  tone?: "fg" | "up" | "down";
}) {
  const color =
    tone === "up" ? "text-up" : tone === "down" ? "text-down" : "text-fg";
  return (
    <div className="rounded-lg border border-line bg-panel px-3 py-3">
      <p className="text-xs text-muted">{label}</p>
      <p className={`font-mono text-lg ${color}`}>{value}</p>
      <p className="text-xs text-muted">{sub}</p>
    </div>
  );
}

function KillBar({
  arm,
  setArm,
  onKill,
}: {
  arm: boolean;
  setArm: (v: boolean) => void;
  onKill: () => void;
}) {
  return arm ? (
    <div className="grid grid-cols-2 gap-2">
      <button
        className="h-12 rounded-lg bg-down font-semibold text-bg"
        type="button"
        onClick={onKill}
      >
        <span className="inline-flex items-center gap-2">
          <Octagon className="size-4" aria-hidden />
          Confirm KILL
        </span>
      </button>
      <button
        className="h-12 rounded-lg border border-line bg-panel text-sm"
        type="button"
        onClick={() => setArm(false)}
      >
        Cancel
      </button>
    </div>
  ) : (
    <button
      className="h-12 w-full rounded-lg bg-down font-semibold text-bg"
      type="button"
      onClick={() => setArm(true)}
    >
      KILL
    </button>
  );
}

function RiskPanel({
  snap,
  onSave,
}: {
  snap: DeskSnapshot;
  onSave: (values: Settings) => void;
}) {
  const [form, setForm] = useState<Settings>({ ...snap.settings });
  const set = (k: keyof Settings, n: number) => setForm({ ...form, [k]: n });
  const groups = ["Universe", "Windows", "Risk", "Costs"] as const;
  return (
    <form
      className="flex flex-col gap-4 rounded-lg border border-line bg-panel p-3"
      onSubmit={(e) => {
        e.preventDefault();
        onSave(form);
      }}
    >
      {groups.map((group) => (
        <fieldset key={group} className="grid gap-3 sm:grid-cols-2">
          <legend className="mb-1 text-sm font-medium text-fg">{group}</legend>
          {RISK_SLIDERS.filter((spec) => spec.group === group).map((spec) => (
            <SliderField
              key={spec.key}
              spec={spec}
              value={form[spec.key] as number}
              onChange={(n) => set(spec.key, n)}
            />
          ))}
        </fieldset>
      ))}
      <fieldset className="grid gap-3 sm:grid-cols-2">
        <legend className="mb-1 text-sm font-medium text-fg">
          Exact TP-step PF overrides
        </legend>
        <label className="flex flex-col gap-1 text-xs text-muted">
          <span>TP target step overrides (JSON)</span>
          <textarea
            className="min-h-20 rounded border border-line bg-bg p-2 font-mono text-xs text-fg"
            value={form.stepPfByStep}
            aria-label="TP target step PF overrides"
            onChange={(e) => setForm({ ...form, stepPfByStep: e.target.value })}
          />
          <span>Key 2 means a 0.2% target step; values must exceed 1.</span>
        </label>
        <label className="flex flex-col gap-1 text-xs text-muted">
          <span>Stop / target ratio overrides (JSON)</span>
          <textarea
            className="min-h-20 rounded border border-line bg-bg p-2 font-mono text-xs text-fg"
            value={form.stepPfBySlRatio}
            aria-label="Stop to target PF overrides"
            onChange={(e) =>
              setForm({ ...form, stepPfBySlRatio: e.target.value })
            }
          />
          <span>Example: {`{"0.5":1.2,"1":1.3}`}.</span>
        </label>
      </fieldset>
      <button
        className="h-11 rounded-lg bg-up font-semibold text-bg"
        type="submit"
      >
        Save settings
      </button>
      <p className="text-xs leading-relaxed text-muted">
        Sliders stop at the new ceilings. Forced symbols BTC ETH SOL DOGE XRP
        SUI AVAX LINK always stay. Extras fill up to the symbol count, default
        120, ranked by 24-hour volume. BingX book 0 is the real account. Book 1,
        the default, is the x02 simulated account. Trail 0 is off, 1 fixed, 2
        dynamic, 3 both. The sim uses the windows, the symbol count, and the
        order. The live scan uses the same symbol count. Bybit quotes stay on
        the eight majors.
      </p>
    </form>
  );
}

function SliderField({
  spec,
  value,
  onChange,
}: {
  spec: SliderSpec;
  value: number;
  onChange: (n: number) => void;
}) {
  const shown = Number.isFinite(value) ? value : spec.min;
  return (
    <label className="flex flex-col gap-1 text-xs text-muted">
      <span className="flex items-center justify-between gap-3">
        <span>{spec.label}</span>
        <span className="font-mono text-sm text-fg">
          {formatSlider(spec, shown)}
        </span>
      </span>
      <input
        type="range"
        min={spec.min}
        max={spec.max}
        step={spec.step}
        value={shown}
        aria-label={spec.label}
        onChange={(e) => onChange(Number(e.target.value))}
      />
    </label>
  );
}

function KeysPanel(props: {
  phrase: string;
  setPhrase: (v: string) => void;
  restart: string;
  setRestart: (v: string) => void;
  killed: boolean;
  onKeys: (venue: string, key: string, secret: string) => void;
  onClear: () => void;
  onLive: () => void;
  onRestart: () => void;
}) {
  const [venue, setVenue] = useState("bingx");
  const [key, setKey] = useState("");
  const [secret, setSecret] = useState("");
  return (
    <section className="flex flex-col gap-4 rounded-lg border border-line bg-panel p-3 text-sm">
      <p className="text-muted">
        Keys stay in server memory for this process only. The desk has no
        withdraw call. If a key can withdraw, delete it on the exchange. Signed
        BingX orders follow the BingX book slider. The default is x02, the
        simulated book, so a stored key does not touch the real account. Live
        also needs 3 clean paper nights and the exact phrase.
      </p>
      <form
        className="grid gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          props.onKeys(venue, key, secret);
          setSecret("");
        }}
      >
        <select
          className="h-11 rounded-lg border border-line bg-bg px-3"
          value={venue}
          onChange={(e) => setVenue(e.target.value)}
          aria-label="Venue"
        >
          <option value="bingx">BingX</option>
          <option value="bybit">Bybit</option>
        </select>
        <input
          className="h-11 rounded-lg border border-line bg-bg px-3 font-mono text-xs"
          placeholder="API key"
          value={key}
          onChange={(e) => setKey(e.target.value)}
          aria-label="API key"
        />
        <input
          className="h-11 rounded-lg border border-line bg-bg px-3 font-mono text-xs"
          placeholder="API secret"
          type="password"
          value={secret}
          onChange={(e) => setSecret(e.target.value)}
          aria-label="API secret"
        />
        <button className="h-11 rounded-lg border border-line" type="submit">
          Store key in memory
        </button>
      </form>
      <button
        className="h-11 rounded-lg border border-line"
        type="button"
        onClick={props.onClear}
      >
        Clear keys
      </button>
      <form
        className="grid gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          props.onLive();
        }}
      >
        <input
          className="h-11 rounded-lg border border-line bg-bg px-3 font-mono text-xs"
          placeholder="go live, max $250"
          value={props.phrase}
          onChange={(e) => props.setPhrase(e.target.value)}
          aria-label="Go-live phrase"
        />
        <button
          className="h-11 rounded-lg border border-up text-up"
          type="submit"
        >
          Submit go-live phrase
        </button>
      </form>
      {props.killed ? (
        <form
          className="grid gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            props.onRestart();
          }}
        >
          <input
            className="h-11 rounded-lg border border-line bg-bg px-3 font-mono text-xs"
            placeholder="restart"
            value={props.restart}
            onChange={(e) => props.setRestart(e.target.value)}
            aria-label="Restart phrase"
          />
          <button className="h-11 rounded-lg border border-line" type="submit">
            Restart in paper
          </button>
        </form>
      ) : null}
    </section>
  );
}

function showPf(n: number | null | undefined): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return "—";
  if (n >= 99) return "99+";
  return n.toFixed(2);
}

const SIM_KEYS = [
  "symbolCount",
  "rankMode",
  "forwardDays",
  "preHistoryDays",
  "longN",
  "shortN",
  "lastN",
  "evidenceHistory",
  "evidenceLast",
  "blockPauseBars",
  "indicationWinPauseMin",
  "indicationLossPauseMin",
  "autoIndicationPause",
  "holdMin",
  "maxHoldMin",
  "autoMaxHold",
  "stepPfEnabled",
  "stepPfMode",
  "stepPfRatio",
  "stepPfMax",
  "stepPfMaxStepPct",
  "stepPfAutoRatio",
  "crossProjectSignals",
  "replayMicro",
  "replayMinimal",
  "replayShort",
  "replayLowRange",
  "stageMainLong",
  "stageMainShort",
  "stageRealLong",
  "stageRealShort",
  "stageExecLong",
  "researchSignals",
  "researchPositions",
  "replayStopCap",
  "replayAutoHold",
  "replayHoldCapBars",
  "replayTightTpHoldBars",
  "replayTightTpAtr",
  "replayCostBuffer",
  "replayExecAligned",
  "replayDirectionalBlock",
  "replayTightTpEqualVolume",
  "replayTightTpCostFloor",
  "replayQualificationSlip",
  "autoPf",
  "posNeed",
  "minPf",
  "pfOrderRatio",
  "axisVolume",
] as const;

function SimPanel({
  sim,
  busy,
  settings,
  onRun,
}: {
  sim: SimReport | null;
  busy: boolean;
  settings: Settings;
  onRun: (values: Settings) => void;
}) {
  const [form, setForm] = useState<Settings>({ ...settings });
  const specs = RISK_SLIDERS.filter((spec) =>
    (SIM_KEYS as readonly string[]).includes(spec.key),
  );
  return (
    <section className="flex flex-col gap-3">
      <div className="rounded-lg border border-line bg-panel p-3 text-sm leading-relaxed">
        <p>
          The replay evaluates 30-minute BingX candles with disjoint Last-N
          windows and exact parent-to-child stage progression. Exec Short uses a
          positive PF window of {settings.execShortN} completed samples. TP-step
          PF and per-lane win/loss pauses apply to both replay and live
          qualification. Axis sizes the qualified sleeves. The deck defaults to
          120 symbols ranked by 24-hour volume. Signed orders default to the x02
          simulated book.
        </p>
        <div className="mt-3 flex flex-wrap gap-2">
          <button
            type="button"
            className="rounded border border-line px-3 py-1 text-xs"
            onClick={() =>
              setForm((current) => ({
                ...current,
                ...REPLAY_COORDINATION_PRESETS.native,
              }))
            }
          >
            Native coordination
          </button>
          <button
            type="button"
            className="rounded border border-line px-3 py-1 text-xs"
            onClick={() =>
              setForm((current) => ({
                ...current,
                ...REPLAY_COORDINATION_PRESETS.costCalibratedAuto,
              }))
            }
          >
            Cost-calibrated auto hold
          </button>
        </div>
        <div className="mt-3 grid gap-3 sm:grid-cols-2">
          {specs.map((spec) => (
            <SliderField
              key={spec.key}
              spec={spec}
              value={form[spec.key] as number}
              onChange={(n) => setForm({ ...form, [spec.key]: n })}
            />
          ))}
        </div>
        <button
          className="mt-3 h-11 rounded-lg bg-up px-4 font-semibold text-bg disabled:opacity-60"
          type="button"
          onClick={() => onRun(form)}
          disabled={busy}
        >
          {busy
            ? "Reading candles…"
            : sim
              ? "Run the sim again"
              : "Run the multi-day sim"}
        </button>
      </div>
      {sim ? (
        <>
          <div className="grid grid-cols-2 gap-2 md:grid-cols-4">
            <Stat
              label="Forward net"
              value={signed(sim.book.net)}
              tone={sim.book.net >= 0 ? "up" : "down"}
              sub={sim.book.mode}
            />
            <Stat
              label="Profit factor"
              value={showPf(sim.book.pf)}
              sub={
                sim.book.trades
                  ? `${sim.book.wins} won · ${sim.book.losses} lost · 1.00 is breakeven`
                  : "no closes · 1.00 would be breakeven"
              }
            />
            <Stat
              label="Hourly"
              value={
                sim.book.hours
                  ? `${sim.book.winHours}/${sim.book.hours}`
                  : "none"
              }
              tone={
                sim.book.hours && sim.book.winHours * 2 >= sim.book.hours
                  ? "up"
                  : "down"
              }
              sub={
                sim.book.hours
                  ? `${Math.round((sim.book.winHours / sim.book.hours) * 100)}% of hours green`
                  : "no close in an hour"
              }
            />
            <Stat
              label="Drawdown"
              value={money(sim.book.maxDd)}
              sub={`${sim.book.trades} closes`}
            />
          </div>
          <p className="text-xs text-muted">{sim.headline}</p>
          {sim.exec && (
            <p className="text-xs text-muted">
              Exec short {sim.exec.shortWindows.join("/")} ·{" "}
              {sim.exec.incoming.trades} opportunities at PF{" "}
              {showPf(sim.exec.incoming.pf)}
              {" → "}
              {sim.exec.passed.trades} passed candidates at PF{" "}
              {showPf(sim.exec.passed.pf)}
              {" → Executed "}
              {sim.exec.executed?.trades ?? sim.book.trades} at PF{" "}
              {showPf(sim.exec.executed?.pf ?? sim.book.pf)}
              {" · "}
              {sim.exec.insufficient} lacked samples · {sim.exec.belowPf} failed
              PF · {sim.exec.overlap} unallocated proposals
            </p>
          )}
          {sim.exec?.end && (
            <p className="text-xs text-muted">
              Exec End Short {sim.exec.end.short} · {sim.exec.end.candidates}{" "}
              candidates · {sim.exec.end.insufficient} lacked closes ·{" "}
              {sim.exec.end.belowPf} failed PF
            </p>
          )}
          {sim.exec?.allocation && (
            <p className="text-xs text-muted">
              Allocation · {sim.exec.allocation.duplicate} duplicate paths ·{" "}
              {sim.exec.allocation.occupied} occupied markets
              {" · "}
              {sim.exec.allocation.concurrent} position limit ·{" "}
              {sim.exec.allocation.notional} notional limit
            </p>
          )}
          {sim.exec?.continuation && (
            <p className="text-xs text-muted">
              Continuation PF · {sim.exec.continuation.minSamples}–
              {sim.exec.continuation.maxSamples} closed samples ·{" "}
              {sim.exec.continuation.mature} mature candidate checks ·{" "}
              {sim.exec.continuation.unseasoned} awaiting 12 exact Exec core closes ·{" "}
              {sim.exec.continuation.blocked} blocked ·{" "}
              {sim.exec.continuation.requalified} fresh-history requalifications
              · {sim.exec.continuation.actualRanked} ranked by allocated closes
            </p>
          )}
          {sim.entryHours && (
            <p className="text-xs text-muted">
              Entry coverage ·{" "}
              {sim.entryHours.filter((row) => row.orders > 0).length}/
              {sim.entryHours.length} replay hours with orders
              {" · "}
              {(sim.book.trades / Math.max(1, sim.entryHours.length)).toFixed(
                2,
              )}{" "}
              orders per replay hour
            </p>
          )}
          {sim.symbolCoverage && (
            <details className="rounded-lg border border-line bg-panel px-3 py-2 text-xs">
              <summary className="cursor-pointer">
                Symbol coverage · {sim.symbolCoverage.length} processed
              </summary>
              <div className="mt-2 max-h-80 overflow-auto">
                <table className="w-full text-left">
                  <thead>
                    <tr>
                      <th>Market</th>
                      <th>Sets tested</th>
                      <th>Exec inputs</th>
                      <th>Exec passed</th>
                      <th>Allocated</th>
                    </tr>
                  </thead>
                  <tbody>
                    {sim.symbolCoverage.map((row) => (
                      <tr key={row.base}>
                        <td>{row.base}</td>
                        <td>{row.lanes}</td>
                        <td>{row.execInputs}</td>
                        <td>{row.execPassed}</td>
                        <td>{row.allocated}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </details>
          )}
          <div className="h-36 rounded-lg border border-line bg-panel p-2">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={sim.equity}>
                <YAxis hide domain={["auto", "auto"]} />
                <Tooltip
                  contentStyle={{
                    background: "var(--color-panel)",
                    border: "1px solid var(--color-line)",
                    borderRadius: 8,
                    color: "var(--color-fg)",
                  }}
                  labelFormatter={(v) =>
                    typeof v === "number"
                      ? new Date(v).toISOString().slice(5, 16) + "Z"
                      : ""
                  }
                  formatter={(v) => [
                    typeof v === "number" ? money(v) : "unknown",
                    "equity",
                  ]}
                />
                <Area
                  type="monotone"
                  dataKey="e"
                  stroke="var(--color-up)"
                  fill="var(--color-up)"
                  fillOpacity={0.15}
                  strokeWidth={2}
                />
              </AreaChart>
            </ResponsiveContainer>
          </div>
          <div className="grid gap-3 lg:grid-cols-2">
            <div className="rounded-lg border border-line bg-panel p-3 text-xs leading-relaxed text-muted">
              <p className="mb-2 text-sm text-fg">Baseline vs coordinated</p>
              <p>
                Ungated mom {money(sim.baseline.net)} · PF{" "}
                {showPf(sim.baseline.pf)} · hours {sim.baseline.winHours}/
                {sim.baseline.hours} · {sim.baseline.trades} trades
              </p>
              <p className="mt-1">
                Coordinated{" "}
                {sim.coordinated
                  ? `${money(sim.coordinated.net)} · PF ${showPf(sim.coordinated.pf)} · hours ${sim.coordinated.winHours}/${sim.coordinated.hours} · ${sim.coordinated.trades} trades`
                  : "no gate passed validation"}
              </p>
              {sim.gate ? (
                <p className="mt-1">
                  Chosen on validation only: long {sim.gate.longN}, short{" "}
                  {sim.gate.shortN}, last {sim.gate.lastN}, pos windows{" "}
                  {sim.gate.posNeed}
                  /4, min PF {sim.gate.minPf}, trail {sim.gate.trail}. Val PF{" "}
                  {showPf(sim.gate.valPf)} · {money(sim.gate.valNet)}.
                </p>
              ) : null}
              <p className="mt-1">
                {sim.processed} lanes processed. {sim.rank}
              </p>
            </div>
            <div className="overflow-x-auto rounded-lg border border-line">
              <table className="w-full min-w-[18rem] text-left text-xs">
                <thead className="bg-panel-2 text-muted">
                  <tr>
                    <th className="px-3 py-2 font-medium">UTC</th>
                    <th className="px-3 py-2 font-medium">Trades</th>
                    <th className="px-3 py-2 font-medium">Net</th>
                  </tr>
                </thead>
                <tbody>
                  {sim.hours.length === 0 ? (
                    <tr>
                      <td className="px-3 py-3 text-muted" colSpan={3}>
                        No closed hour in the forward book.
                      </td>
                    </tr>
                  ) : null}
                  {sim.hours.map((h) => (
                    <tr key={h.hour} className="border-t border-line font-mono">
                      <td className="px-3 py-2">
                        {new Date(h.hour * 3_600_000)
                          .toISOString()
                          .slice(5, 16)
                          .replace("T", " ")}
                      </td>
                      <td className="px-3 py-2">{h.trades}</td>
                      <td
                        className={`px-3 py-2 ${h.net >= 0 ? "text-up" : "text-down"}`}
                      >
                        {signed(h.net)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
          <div className="overflow-x-auto rounded-lg border border-line">
            <table className="w-full min-w-[40rem] text-left text-xs">
              <thead className="bg-panel-2 text-muted">
                <tr>
                  <th className="px-3 py-2 font-medium">Lane</th>
                  <th className="px-3 py-2 font-medium">Pre PF</th>
                  <th className="px-3 py-2 font-medium">Pre net</th>
                  <th className="px-3 py-2 font-medium">Fwd PF</th>
                  <th className="px-3 py-2 font-medium">Fwd net</th>
                  <th className="px-3 py-2 font-medium">Stages</th>
                  <th className="px-3 py-2 font-medium">Axis L/S/N</th>
                  {sim.exec && (
                    <th className="px-3 py-2 font-medium">Block / Axis</th>
                  )}
                </tr>
              </thead>
              <tbody>
                {sim.lanes.map((l) => (
                  <tr key={l.id} className="border-t border-line font-mono">
                    <td className="px-3 py-2 text-fg">{l.id}</td>
                    <td className="px-3 py-2">{showPf(l.prePf)}</td>
                    <td
                      className={`px-3 py-2 ${l.preNet >= 0 ? "text-up" : "text-down"}`}
                    >
                      {signed(l.preNet)}
                    </td>
                    <td className="px-3 py-2">
                      {l.fwdTrades ? showPf(l.fwdPf) : "—"}
                    </td>
                    <td
                      className={`px-3 py-2 ${l.fwdNet >= 0 ? "text-up" : "text-down"}`}
                    >
                      {l.fwdTrades ? signed(l.fwdNet) : "—"}
                    </td>
                    <td className="px-3 py-2">{l.stages}</td>
                    <td className="px-3 py-2">
                      {showPf(l.axisLongPf)}/{showPf(l.axisShortPf)}/
                      {showPf(l.axisLastPf)}
                    </td>
                    {sim.exec && (
                      <td className="px-3 py-2">
                        {l.block?.reason}
                        {l.block?.stepPfFloor
                          ? ` · TP-step PF floor ${showPf(l.block.stepPfFloor)}`
                          : ""}
                        {l.block?.baseShortN
                          ? ` · Base ≥${l.block.baseRequired} closes · ${l.block.baseValidationAdmissions} admissions`
                          : ""}
                        {l.block?.coordination
                          ? ` / ${l.block.coordination}`
                          : ""}
                        {l.block?.stageEvaluated ? (
                          <details className="mt-1 whitespace-nowrap">
                            <summary className="cursor-pointer">
                              Stage windows, Axis and Block
                            </summary>
                            {l.block.samples && (
                              <p>
                                Raw fit/validation/recent {l.block.samples.fit}/
                                {l.block.samples.validation}/
                                {l.block.samples.recent} (min{" "}
                                {l.block.samples.rawRequired} each)
                              </p>
                            )}
                            {(["base", "main", "real", "exec"] as const).map(
                              (stage) => (
                                <p key={stage}>
                                  {stage} · visited{" "}
                                  {l.block?.stageEvaluated?.[stage]} · admitted{" "}
                                  {l.block?.stageReached?.[stage]}
                                  {" · "}sample misses{" "}
                                  {l.block?.stageShortages?.[stage]}
                                  {" · "}validation PF{" "}
                                  {l.block?.stageValidationStats?.[stage]
                                    ? showPf(
                                        l.block.stageValidationStats[stage].pf,
                                      )
                                    : "—"}
                                </p>
                              ),
                            )}
                            {l.block.axisCoordination && (
                              <p>
                                Axis · {l.block.axisCoordination.sets}{" "}
                                coordinated sets ·{" "}
                                {l.block.axisCoordination.qualifiedSets}{" "}
                                qualified
                              </p>
                            )}
                            {l.block.stageValidation?.map((path) => (
                              <p key={`validation-${path.key}`}>
                                Validation {path.key} · {path.side} L
                                {path.window.long}/ S{path.window.short}/N
                                {path.window.last} · {path.real} Real /{" "}
                                {path.exec} Exec closes · PF {path.pfSource}{" "}
                                {showPf(path.pf)} (min {showPf(path.minPf)}) ·
                                Real {showPf(path.realPf)} / Exec{" "}
                                {showPf(path.execPf)} · {path.reason}
                              </p>
                            ))}
                            {l.block.stageForward?.map((path) => (
                              <p key={`forward-${path.key}`}>
                                Forward {path.key} · {path.side} L
                                {path.window.long}/ S{path.window.short}/N
                                {path.window.last} · {path.real} Real /{" "}
                                {path.exec} Exec closes · Exec PF{" "}
                                {showPf(path.execPf)} (min {showPf(path.minPf)})
                              </p>
                            ))}
                            {l.block.blockForward?.map((b) => (
                              <p key={b.count}>
                                Block {b.count} · qualified {b.qualified} ·
                                insufficient {b.insufficient} · PF rejected{" "}
                                {b.belowPf}
                              </p>
                            ))}
                          </details>
                        ) : null}
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="rounded-lg border border-line bg-panel">
            <h2 className="border-b border-line px-3 py-2 text-sm font-medium">
              Forward stages and fills
            </h2>
            <ul className="max-h-64 overflow-auto px-3 py-2 font-mono text-xs leading-relaxed">
              {sim.stages.slice(-12).map((s, i) => (
                <li key={`${s.ts}-${s.lane}-${i}`} className="text-muted">
                  {new Date(s.ts).toISOString().slice(5, 16)}Z {s.lane}{" "}
                  {s.pf === null ? "flat" : `PF ${showPf(s.pf)}`} {s.pos}
                </li>
              ))}
              {sim.fills.slice(-8).map((f, i) => (
                <li
                  key={`${f.exitTs}-${f.base}-${f.side}-${i}`}
                  className={f.net >= 0 ? "text-up" : "text-down"}
                >
                  {new Date(f.exitTs).toISOString().slice(5, 16)}Z {f.base}{" "}
                  {f.side} {signed(f.net)} {f.reason}
                </li>
              ))}
            </ul>
          </div>
          <ul className="list-disc pl-5 text-xs leading-relaxed text-muted">
            {sim.notes.map((n) => (
              <li key={n}>{n}</li>
            ))}
          </ul>
        </>
      ) : null}
    </section>
  );
}

function fmtPx(n: number | null): string {
  if (n === null || !Number.isFinite(n)) return "unknown";
  if (n >= 1000) return n.toFixed(1);
  if (n >= 1) return n.toFixed(3);
  if (n >= 0.01) return n.toFixed(5);
  return n.toFixed(6);
}

function fmtQty(n: number): string {
  if (!Number.isFinite(n)) return "unknown";
  if (n >= 100) return n.toFixed(0);
  if (n >= 1) return n.toFixed(2);
  return n.toFixed(4);
}
function money(n: number): string {
  const abs = Math.abs(n).toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  return n < 0 ? `-$${abs}` : `$${abs}`;
}

function signed(n: number): string {
  return n > 0 ? `+${money(n)}` : money(n);
}

function pct(n: number | null): string {
  if (n === null) return "unknown";
  return `${(n * 100).toFixed(2)}%`;
}

function toneClass(tone: string): string {
  if (tone === "run") return "text-xs text-up";
  if (tone === "down") return "text-xs text-down";
  if (tone === "wait") return "text-xs text-warn";
  return "text-xs text-muted";
}

function logClass(tone: string): string {
  if (tone === "up") return "text-up";
  if (tone === "down") return "text-down";
  if (tone === "warn") return "text-warn";
  if (tone === "kill") return "text-down font-semibold";
  return "text-fg";
}
