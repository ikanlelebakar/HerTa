import type { Timeframe } from "./timeframe";

export type SeriesGranularity = "daily" | "weekly" | "monthly";

export interface NetWorthSeriesInput {
  timeframe: Timeframe;
  /** Injected clock so series are deterministic in tests. */
  today: string;
  transactions: readonly { date: string; type: string; amount: number }[];
  /** HLC timestamps stand in for wallet opening dates (no separate date column yet). */
  wallets?: readonly { hlcTimestamp?: string }[];
  lots?: readonly { openedAt: string }[];
  current: { net: number; assets: number; liabilities: number };
}

export interface NetWorthSeriesPoint {
  /** Bucket end as YYYY-MM-DD. */
  date: string;
  net: number;
  /** Cumulative income − expense through this bucket. */
  cash: number;
}

export interface NetWorthSeries {
  windowStart: string;
  windowEnd: string;
  rawStart: string;
  earliestDate: string;
  clamped: boolean;
  spanDays: number;
  granularity: SeriesGranularity;
  points: NetWorthSeriesPoint[];
}

const pad = (n: number) => String(n).padStart(2, "0");
const DAY_MS = 86_400_000;
const utc = (s: string) => Date.parse(`${s.slice(0, 10)}T00:00:00Z`);
const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const addDays = (s: string, n: number) => iso(utc(s) + n * DAY_MS);
const dayDiff = (from: string, to: string) => Math.round((utc(to) - utc(from)) / DAY_MS);

function shiftMonths(s: string, delta: number): string {
  const [y, m, d] = s.slice(0, 10).split("-").map(Number);
  const total = y * 12 + m - 1 + delta;
  const year = Math.floor(total / 12);
  const month = (total % 12 + 12) % 12 + 1;
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return `${year}-${pad(month)}-${pad(Math.min(d, lastDay))}`;
}

function monthEnd(month: string, clampDay: number): string {
  const [y, m] = month.split("-").map(Number);
  const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return `${y}-${pad(m)}-${pad(Math.min(clampDay, lastDay))}`;
}

function bucketEnds(start: string, end: string, granularity: SeriesGranularity): string[] {
  if (granularity === "daily") {
    const out: string[] = [];
    for (let d = start; d <= end; d = addDays(d, 1)) out.push(d);
    return out;
  }
  if (granularity === "weekly") {
    const out: string[] = [];
    for (let d = end; d >= start; d = addDays(d, -7)) out.push(d);
    return out.reverse();
  }
  const out: string[] = [];
  const endDay = Number(end.slice(8, 10));
  for (let m = end.slice(0, 7); m >= start.slice(0, 7); m = shiftMonths(`${m}-01`, -1).slice(0, 7)) {
    const d = monthEnd(m, endDay);
    if (d >= start) out.push(d);
  }
  return out.reverse();
}

/**
 * Chart domain and values from the user's actual record span. Journal entries
 * carry no date of their own — they share their transaction's date, so
 * transaction dates already cover postings.
 */
export function buildNetWorthSeries(input: NetWorthSeriesInput): NetWorthSeries {
  const today = input.today.slice(0, 10);
  const activityDates = [
    ...input.transactions.map((t) => t.date.slice(0, 10)).filter(Boolean),
    ...(input.lots ?? []).map((l) => l.openedAt.slice(0, 10)).filter(Boolean),
  ];
  const walletDates = (input.wallets ?? []).map((w) => (w.hlcTimestamp ?? "").slice(0, 10)).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d));
  const earliestDate = [...activityDates, ...walletDates].sort()[0] ?? today;
  const windowEnd = activityDates.sort().at(-1) ?? today;

  const months = input.timeframe === "ALL" ? 0 : ({ "1M": 1, "3M": 3, "6M": 6, "1Y": 12 } as const)[input.timeframe];
  const rawStart = input.timeframe === "ALL" ? earliestDate : shiftMonths(windowEnd, -months);
  const windowStart = rawStart > earliestDate ? rawStart : earliestDate;
  const clamped = earliestDate > rawStart;
  const spanDays = dayDiff(windowStart, windowEnd) + 1;
  const granularity: SeriesGranularity = spanDays <= 60 ? "daily" : spanDays <= 210 ? "weekly" : "monthly";

  const deltas = input.transactions.map((t) => ({
    date: t.date.slice(0, 10),
    delta: t.type === "INCOME" ? t.amount : t.type === "EXPENSE" ? -t.amount : 0,
  }));
  const points = bucketEnds(windowStart, windowEnd, granularity).map((date) => {
    let cash = 0;
    let after = 0;
    for (const d of deltas) {
      if (d.date <= date) cash += d.delta;
      else after += d.delta;
    }
    return { date, cash, net: input.current.net - after };
  });

  return { windowStart, windowEnd, rawStart, earliestDate, clamped, spanDays, granularity, points };
}
