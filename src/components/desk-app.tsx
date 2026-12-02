import { useEffect, useState } from "react";
import { Area, AreaChart, ResponsiveContainer, Tooltip, YAxis } from "recharts";
import { Activity, Lock, Octagon, Radio, Shield } from "lucide-react";
import { deskAct, getDesk } from "@/lib/desk/api";
import { PASS_HASH } from "@/lib/desk/settings";
import type { DeskSnapshot, TestRow } from "@/lib/desk/types";

type Tab = "book" | "risk" | "lessons" | "report" | "keys";

async function sha256(text: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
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
    const res = await deskAct({ data: { kind, ...extra } });
    setSay(res.say);
    if (res.snapshot) setSnap(res.snapshot);
    if (res.tests) setTests(res.tests);
    if (res.report) setReport(res.report);
  }

  async function unlock(value: string) {
    if (Date.now() < lockUntil) return;
    const hash = await sha256(value.trim());
    if (hash !== PASS_HASH) {
      const n = fails + 1;
      setFails(n);
      setSay(n >= 5 ? "Locked for a minute. KILL still works." : "Wrong passphrase.");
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
          The book is already running in paper. This lock only hides the screen. The first passphrase is{" "}
          <span className="font-mono text-fg">cts-paper</span>. It is not an exchange key.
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
          <button className="h-12 rounded-lg bg-up font-semibold text-bg" type="submit">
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
        {snap ? <StatusLine snap={snap} now={now} /> : <p className="text-sm text-muted">Reading BingX…</p>}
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
              <p className="text-xs text-muted">BingX and Bybit perps · 8 agents · in-memory book</p>
            </div>
          </div>
          {snap ? <StatusLine snap={snap} now={now} /> : null}
        </header>

        {!snap ? (
          <p className="rounded-lg border border-line bg-panel p-4 text-sm text-muted">Reading the BingX book…</p>
        ) : (
          <>
            <section className="grid grid-cols-2 gap-2 md:grid-cols-4">
              <Stat label="Equity" value={money(snap.equity)} sub={`start ${money(snap.dayStart)}`} />
              <Stat
                label="Day PnL"
                value={signed(snap.dayPnl)}
                tone={snap.dayPnl >= 0 ? "up" : "down"}
                sub={snap.dayStart ? `${((snap.dayPnl / snap.dayStart) * 100).toFixed(2)}%` : "unknown"}
              />
              <Stat
                label="Closed"
                value={String(snap.trades)}
                sub={snap.trades === 0 ? "none closed" : `${snap.wins} wins · ${snap.losses} losses`}
              />
              <Stat
                label="Win rate"
                value={snap.winRate === null ? "unknown" : `${(snap.winRate * 100).toFixed(0)}%`}
                sub={`${snap.positions.length} open · ${snap.longs} long · ${snap.shorts} short`}
              />
            </section>

            <section className="grid gap-2 md:grid-cols-4">
              {snap.venues.map((v) => (
                <div key={v.id} className="rounded-lg border border-line bg-panel px-3 py-2">
                  <div className="flex items-center justify-between">
                    <span className="text-xs tracking-widest text-muted">{v.id.toUpperCase()}</span>
                    <Radio className={v.ok ? "size-3 text-up" : "size-3 text-down"} aria-hidden />
                  </div>
                  <p className={`mt-1 text-sm ${v.ok ? "text-up" : "text-down"}`}>{v.ok ? "live book" : "offline"}</p>
                  <p className="truncate text-xs text-muted">
                    {v.ok ? `${v.latencyMs ?? "unknown"} ms` : v.error || "unknown"}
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
                <span className="font-mono text-xs text-muted">fees {money(snap.fees)}</span>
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
                      formatter={(v) => [typeof v === "number" ? money(v) : "unknown", "equity"]}
                    />
                    <Area type="monotone" dataKey="e" stroke="var(--color-up)" fill="var(--color-up)" fillOpacity={0.15} strokeWidth={2} />
                  </AreaChart>
                </ResponsiveContainer>
              </div>
            </section>

            <section className="overflow-x-auto rounded-lg border border-line">
              <table className="w-full min-w-[36rem] text-left text-xs">
                <thead className="bg-panel-2 text-muted">
                  <tr>
                    <th className="px-3 py-2 font-medium">Coin</th>
                    <th className="px-3 py-2 font-medium">BingX</th>
                    <th className="px-3 py-2 font-medium">Bybit</th>
                    <th className="px-3 py-2 font-medium">Bid</th>
                    <th className="px-3 py-2 font-medium">Ask</th>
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
                    </tr>
                  ))}
                </tbody>
              </table>
            </section>

            <section className="grid gap-3 lg:grid-cols-5">
              <div className="rounded-lg border border-line bg-panel lg:col-span-3">
                <h2 className="border-b border-line px-3 py-2 text-sm font-medium">Positions</h2>
                {snap.positions.length === 0 ? (
                  <p className="px-3 py-4 text-sm text-muted">No open position. A quiet book is a working book.</p>
                ) : (
                  <ul className="divide-y divide-line">
                    {snap.positions.map((p) => (
                      <li key={p.id} className="flex flex-wrap items-baseline justify-between gap-2 px-3 py-3 font-mono text-xs">
                        <span>
                          {p.venue.toUpperCase()} {p.base} {p.side} · qty {fmtQty(p.qty)}
                        </span>
                        <span className={p.upnl >= 0 ? "text-up" : "text-down"}>{signed(p.upnl)}</span>
                        <span className="w-full text-muted">
                          entry {fmtPx(p.entry)} · stop {fmtPx(p.stop)} · mark {fmtPx(p.mark)} · tier {p.tier}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
              <div className="rounded-lg border border-line bg-panel lg:col-span-2">
                <h2 className="border-b border-line px-3 py-2 text-sm font-medium">Agents</h2>
                <ul className="divide-y divide-line">
                  {snap.agents.map((a) => (
                    <li key={a.id} className="px-3 py-2">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold tracking-wide">{a.id}</span>
                        <span className={toneClass(a.tone)}>{a.tone}</span>
                      </div>
                      <p className="text-xs text-muted">{a.line}</p>
                    </li>
                  ))}
                </ul>
              </div>
            </section>

            <section className="rounded-lg border border-line bg-panel">
              <h2 className="border-b border-line px-3 py-2 text-sm font-medium">Night log</h2>
              <ol className="max-h-72 overflow-auto px-3 py-2 font-mono text-xs leading-relaxed">
                {snap.logs.length === 0 ? <li className="text-muted">Log is empty.</li> : null}
                {snap.logs.map((l, i) => (
                  <li key={`${l.ts}-${i}`} className={logClass(l.tone)}>
                    {l.text}
                  </li>
                ))}
              </ol>
            </section>

            <nav className="flex gap-2 overflow-auto" aria-label="Desk sections">
              {(
                [
                  ["book", "Book"],
                  ["risk", "Risk"],
                  ["lessons", "Lessons"],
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
                <p>Mode {snap.mode}. Market {snap.marketMode}. Clean nights {snap.cleanNights}.</p>
                <p className="mt-2 text-muted">
                  Clock skew {snap.clockSkewMs === null ? "unknown" : `${snap.clockSkewMs} ms`}. Loss streak {snap.lossStreak}.
                  Pause {snap.pauseUntil > now ? "on" : "off"}.
                </p>
                <p className="mt-2">Best: {snap.best}</p>
                <p>Worst: {snap.worst}</p>
                <p className="mt-2 text-muted">Top skips: {snap.skipTop.map((s) => `${s.reason} (${s.count})`).join(" · ") || "none yet"}</p>
                <ul className="mt-3 list-disc pl-5 text-muted">
                  {snap.notes.map((n) => (
                    <li key={n}>{n}</li>
                  ))}
                </ul>
              </section>
            ) : null}

            {tab === "risk" ? <RiskPanel snap={snap} onSave={(values) => void run("settings", { values })} /> : null}

            {tab === "lessons" ? (
              <section className="rounded-lg border border-line bg-panel p-3">
                {snap.lessons.length === 0 ? (
                  <p className="text-sm text-muted">No lesson yet. A loss writes one. A lesson can only block.</p>
                ) : (
                  <ul className="flex flex-col gap-3">
                    {snap.lessons.map((l) => (
                      <li key={l.id} className="border-b border-line pb-3 text-sm">
                        <p className="font-medium">
                          #{l.id} {l.status} · {l.field} {">"} {l.value}
                        </p>
                        <p className="text-muted">{l.text}</p>
                        <p className="font-mono text-xs text-muted">blocks {l.blocks}</p>
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            ) : null}

            {tab === "report" ? (
              <section className="flex flex-col gap-3">
                <button className="h-11 rounded-lg border border-line bg-panel text-sm" type="button" onClick={() => void run("report")}>
                  Build morning report
                </button>
                <button className="h-11 rounded-lg border border-line bg-panel text-sm" type="button" onClick={() => void run("tests")}>
                  Run the rule tests
                </button>
                {report ? <pre className="overflow-auto rounded-lg border border-line bg-panel p-3 font-mono text-xs leading-relaxed">{report}</pre> : null}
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
                          <td className={t.pass ? "text-up" : "text-down"}>{t.pass ? "PASS" : "FAIL"}</td>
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
                onKeys={(venue, key, secret) => void run("keys", { venue, key, secret })}
                onClear={() => void run("clear-keys")}
                onLive={() => void run("go-live", { phrase })}
                onRestart={() => void run("restart", { phrase: restart })}
              />
            ) : null}

            {say ? <p className="rounded-lg border border-line bg-panel-2 px-3 py-2 text-sm">{say}</p> : null}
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
    snap.marketMode === "CALM" ? "text-up" : snap.marketMode === "CAREFUL" ? "text-warn" : "text-down";
  return (
    <div className="flex flex-wrap items-center gap-2 font-mono text-xs">
      <span className={`rounded-lg border border-line bg-panel px-2 py-1 ${modeTone}`}>{snap.killed ? "KILLED" : snap.mode}</span>
      <span className={`rounded-lg border border-line bg-panel px-2 py-1 ${mkt}`}>{snap.marketMode}</span>
      <span className="text-muted">{new Date(now).toISOString().slice(11, 19)} UTC</span>
    </div>
  );
}

function Stat({ label, value, sub, tone = "fg" }: { label: string; value: string; sub: string; tone?: "fg" | "up" | "down" }) {
  const color = tone === "up" ? "text-up" : tone === "down" ? "text-down" : "text-fg";
  return (
    <div className="rounded-lg border border-line bg-panel px-3 py-3">
      <p className="text-xs text-muted">{label}</p>
      <p className={`font-mono text-lg ${color}`}>{value}</p>
      <p className="text-xs text-muted">{sub}</p>
    </div>
  );
}

function KillBar({ arm, setArm, onKill }: { arm: boolean; setArm: (v: boolean) => void; onKill: () => void }) {
  return arm ? (
    <div className="grid grid-cols-2 gap-2">
      <button className="h-12 rounded-lg bg-down font-semibold text-bg" type="button" onClick={onKill}>
        <span className="inline-flex items-center gap-2">
          <Octagon className="size-4" aria-hidden />
          Confirm KILL
        </span>
      </button>
      <button className="h-12 rounded-lg border border-line bg-panel text-sm" type="button" onClick={() => setArm(false)}>
        Cancel
      </button>
    </div>
  ) : (
    <button className="h-12 w-full rounded-lg bg-down font-semibold text-bg" type="button" onClick={() => setArm(true)}>
      KILL
    </button>
  );
}

function RiskPanel({ snap, onSave }: { snap: DeskSnapshot; onSave: (values: Record<string, number>) => void }) {
  const s = snap.settings;
  const [form, setForm] = useState({
    maxPerTrade: s.maxPerTrade,
    maxOpen: s.maxOpen,
    stopLoss: s.stopLoss,
    leverage: s.leverage,
    dailyLossLimit: s.dailyLossLimit,
    paperEquity: s.paperEquity,
  });
  return (
    <form
      className="grid gap-3 rounded-lg border border-line bg-panel p-3 sm:grid-cols-2"
      onSubmit={(e) => {
        e.preventDefault();
        onSave(form);
      }}
    >
      <Field label="Max per trade" value={form.maxPerTrade} onChange={(n) => setForm({ ...form, maxPerTrade: n })} />
      <Field label="Max open" value={form.maxOpen} onChange={(n) => setForm({ ...form, maxOpen: n })} />
      <Field label="Stop loss" value={form.stopLoss} onChange={(n) => setForm({ ...form, stopLoss: n })} />
      <Field label="Leverage" value={form.leverage} onChange={(n) => setForm({ ...form, leverage: n })} />
      <Field label="Daily loss limit" value={form.dailyLossLimit} onChange={(n) => setForm({ ...form, dailyLossLimit: n })} />
      <Field label="Paper equity" value={form.paperEquity} onChange={(n) => setForm({ ...form, paperEquity: n })} />
      <button className="h-11 rounded-lg bg-up font-semibold text-bg sm:col-span-2" type="submit">
        Save risk numbers
      </button>
      <p className="text-xs text-muted sm:col-span-2">
        Numbers cannot be loosened past the hard caps. Leverage cannot be raised from here. Agents never write this file.
      </p>
    </form>
  );
}

function Field({ label, value, onChange }: { label: string; value: number; onChange: (n: number) => void }) {
  return (
    <label className="flex flex-col gap-1 text-xs text-muted">
      {label}
      <input
        className="h-11 rounded-lg border border-line bg-bg px-3 font-mono text-sm text-fg"
        value={String(value)}
        onChange={(e) => onChange(Number(e.target.value))}
        inputMode="decimal"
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
        Keys stay in server memory for this process only. The desk has no withdraw call. If a key can withdraw, delete it on the exchange.
        Live also needs 3 clean paper nights and the exact phrase.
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
        <input className="h-11 rounded-lg border border-line bg-bg px-3 font-mono text-xs" placeholder="API key" value={key} onChange={(e) => setKey(e.target.value)} aria-label="API key" />
        <input className="h-11 rounded-lg border border-line bg-bg px-3 font-mono text-xs" placeholder="API secret" type="password" value={secret} onChange={(e) => setSecret(e.target.value)} aria-label="API secret" />
        <button className="h-11 rounded-lg border border-line" type="submit">
          Store key in memory
        </button>
      </form>
      <button className="h-11 rounded-lg border border-line" type="button" onClick={props.onClear}>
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
        <button className="h-11 rounded-lg border border-up text-up" type="submit">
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
  const abs = Math.abs(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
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
