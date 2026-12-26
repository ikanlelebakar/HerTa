/** Chart timeframes ordered from shortest to longest. `ALL` is opt-in only. */
export type Timeframe = "1M" | "3M" | "6M" | "1Y" | "ALL";

const RANK: Record<Timeframe, number> = { "1M": 1, "3M": 3, "6M": 6, "1Y": 12, ALL: Number.POSITIVE_INFINITY };

/** Whole months between a YYYY-MM (or ISO date) start and the active month. */
export function dataSpanMonths(earliestMonth: string | null | undefined, activeMonth: string): number {
  if (!earliestMonth) return 0;
  const [ey, em] = earliestMonth.slice(0, 7).split("-").map(Number);
  const [ay, am] = activeMonth.slice(0, 7).split("-").map(Number);
  if (!Number.isFinite(ey) || !Number.isFinite(em) || !Number.isFinite(ay) || !Number.isFinite(am)) return 0;
  return Math.max(0, (ay - ey) * 12 + (am - em));
}

/**
 * Pick the smallest option covering the available data span. `ALL` is never
 * chosen automatically — it is only reachable through an explicit user click.
 */
export function resolveDefaultTimeframe(availableOptions: readonly Timeframe[], dataSpan: number): Timeframe {
  const options = availableOptions.filter((o) => o !== "ALL").sort((a, b) => RANK[a] - RANK[b]);
  if (options.length === 0) return "1M";
  const span = Math.max(0, Math.floor(dataSpan));
  if (span <= 1) return options[0];
  if (span <= 3) return options.includes("3M") ? "3M" : options[0];
  if (span <= 6) return options.includes("6M") ? "6M" : options.includes("1Y") ? "1Y" : options[0];
  return options.includes("1Y") ? "1Y" : options[options.length - 1];
}
