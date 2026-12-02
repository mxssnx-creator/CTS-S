export const BASES = ["BTC", "ETH", "SOL", "DOGE", "XRP", "SUI", "AVAX", "LINK"] as const;
export type Base = (typeof BASES)[number];
export type VenueId = "bybit" | "bingx";
export type Side = "long" | "short";
export type Lean = "long" | "short" | "neutral";
export type MarketMode = "CALM" | "CAREFUL" | "NO_BUYS" | "UNKNOWN";
export type DeskMode = "PAPER" | "LIVE";
export type AgentId =
  | "HOUND"
  | "VAULT"
  | "FLASH"
  | "SHADOW"
  | "ALARM"
  | "CASHOUT"
  | "ECHO"
  | "CHIEF";

export interface Settings {
  maxPerTrade: number;
  maxOpen: number;
  stopLoss: number;
  tp1: number;
  tp2: number;
  tp3: number;
  maxSlippage: number;
  cancelUnfilledS: number;
  dailyLossLimit: number;
  lossStreakPause: number;
  pauseMin: number;
  echoMaxWeight: number;
  leverage: number;
  paperEquity: number;
  marketCarefulBtc: number;
  marketNoBuysBtc: number;
  marketNoBuysSol: number;
  carefulCap: number;
  blindExitS: number;
  maxSpreadBps: number;
  gate: number;
  holdMin: number;
}

export interface LessonRule {
  id: number;
  status: "DRAFT" | "ACTIVE" | "ARCHIVED" | "PROPOSED" | "REFUSED";
  text: string;
  field: string;
  op: ">";
  value: number;
  blocks: number;
  createdTs: number;
  note: string;
}

export interface PositionView {
  id: string;
  venue: VenueId;
  base: Base;
  side: Side;
  qty: number;
  entry: number;
  stop: number;
  mark: number;
  margin: number;
  leverage: number;
  tier: number;
  upnl: number;
  openedTs: number;
  fundingAtEntry: number;
}

export interface AgentView {
  id: AgentId;
  line: string;
  lastTs: number;
  tone: "run" | "idle" | "wait" | "down";
}

export interface LogLine {
  ts: number;
  text: string;
  tone: "info" | "up" | "down" | "warn" | "kill";
}

export interface VenueHealth {
  id: VenueId;
  ok: boolean;
  lastTs: number;
  latencyMs: number | null;
  error: string;
  last4: string;
}

export interface SkipStat {
  reason: string;
  count: number;
}

export interface QuoteRow {
  base: Base;
  bingx: number | null;
  bybit: number | null;
  bid: number | null;
  ask: number | null;
}

export interface DeskSnapshot {
  mode: DeskMode;
  killed: boolean;
  killReason: string;
  marketMode: MarketMode;
  btc1h: number | null;
  sol1h: number | null;
  clockSkewMs: number | null;
  equity: number;
  dayStart: number;
  cash: number;
  dayPnl: number;
  realized: number;
  fees: number;
  wins: number;
  losses: number;
  trades: number;
  longs: number;
  shorts: number;
  skips: number;
  winRate: number | null;
  lossStreak: number;
  pauseUntil: number;
  cleanNights: number;
  liveMax: number | null;
  pendingLive: number | null;
  leverage: number;
  positions: PositionView[];
  agents: AgentView[];
  logs: LogLine[];
  venues: VenueHealth[];
  lessons: LessonRule[];
  skipTop: SkipStat[];
  equityCurve: { t: number; e: number }[];
  best: string;
  worst: string;
  startedTs: number;
  lastTickTs: number;
  settings: Settings;
  notes: string[];
  quotes: QuoteRow[];
}

export interface TestRow {
  n: number;
  name: string;
  pass: boolean;
  line: string;
}

export interface ActionResult {
  ok: boolean;
  say: string;
  snapshot?: DeskSnapshot;
  tests?: TestRow[];
  report?: string;
}
