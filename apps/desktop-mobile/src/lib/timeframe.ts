import { useEffect, useMemo, useState } from "react";
import { dataSpanMonths, resolveDefaultTimeframe, type Locale, type SeriesGranularity, type Timeframe } from "@herta/core-engine";
import { useHerTa } from "./store";

/** Months of history the user actually has, from the earliest record to the active month. */
export function useDataSpanMonths(): number {
  const transactions = useHerTa((s) => s.transactions);
  const netWorthHistory = useHerTa((s) => s.netWorthHistory);
  const activeMonth = useHerTa((s) => s.activeMonth);
  return useMemo(() => {
    const months = [
      ...transactions.map((t) => t.date?.slice(0, 7)),
      ...netWorthHistory.map((h) => h.month?.slice(0, 7)),
    ].filter((m): m is string => Boolean(m)).sort();
    return dataSpanMonths(months[0] ?? null, activeMonth);
  }, [transactions, netWorthHistory, activeMonth]);
}

const intlLocale = (locale: Locale) => (locale === "id" ? "id-ID" : "en-US");

/** Tick/tooltip label matching the active bucket granularity. */
export function formatBucketLabel(date: string, granularity: SeriesGranularity, locale: Locale): string {
  return new Intl.DateTimeFormat(intlLocale(locale), {
    ...(granularity === "monthly" ? { month: "short", year: "2-digit" } : { month: "short", day: "numeric" }),
    timeZone: "UTC",
  }).format(new Date(`${date}T00:00:00Z`));
}

/** Range subtitle date; the end carries the year. */
export function formatSeriesDate(date: string, locale: Locale, withYear = false): string {
  return new Intl.DateTimeFormat(intlLocale(locale), {
    month: "short", day: "numeric", ...(withYear ? { year: "numeric" } : {}), timeZone: "UTC",
  }).format(new Date(`${date}T00:00:00Z`));
}

/**
 * Timeframe that starts at the smallest window covering the user's data and
 * keeps a manual choice until the next factory reset.
 */
export function useAdaptiveTimeframe(options: readonly Timeframe[], spanMonths: number): [Timeframe, (value: Timeframe) => void] {
  const resetGeneration = useHerTa((s) => s.resetGeneration);
  const [override, setOverride] = useState<Timeframe | null>(null);

  useEffect(() => {
    setOverride(null);
  }, [resetGeneration]);

  const resolved = override ?? resolveDefaultTimeframe(options, spanMonths);
  return [resolved, setOverride];
}
