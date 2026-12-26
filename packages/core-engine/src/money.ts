import type { Locale } from "./types";

/**
 * Amounts are stored as integers in the currency's minor unit.
 * IDR has no practical minor unit; USD uses cents. This keeps all
 * arithmetic exact (no float drift in ledgers).
 */

const LOCALE_TAG: Record<Locale, string> = { en: "en-US", id: "id-ID" };

/** Number grouping follows the design's Indonesian format (Rp 19.812.500). */
const NUM_TAG = "id-ID";

export type CurrencyFormatOptions = {
  notation?: "compact" | "standard";
  showSign?: boolean;
  currency?: "IDR" | "USD";
  locale?: Locale;
};

/** Compact totals (3 decimals, M/B/T); standard for full line items. */
export function formatCurrency(amount: number, options: CurrencyFormatOptions = {}): string {
  const { notation = "standard", showSign = false, currency = "IDR" } = options;
  const value = Number.isFinite(amount) ? amount : 0;
  const abs = Math.abs(value);
  const sign = value < 0 ? "-" : showSign ? "+" : "";

  if (currency === "USD") {
    const usd = new Intl.NumberFormat(NUM_TAG, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    return `${sign}$${usd.format(abs / 100)}`;
  }

  if (notation === "compact" && abs >= 1_000_000) {
    const [divisor, suffix] = abs >= 1_000_000_000_000 ? [1_000_000_000_000, "T"] : abs >= 1_000_000_000 ? [1_000_000_000, "B"] : [1_000_000, "M"];
    const compact = new Intl.NumberFormat(NUM_TAG, { minimumFractionDigits: 3, maximumFractionDigits: 3 });
    return `${sign}Rp ${compact.format(abs / divisor)}${suffix}`;
  }

  return `${sign}Rp ${new Intl.NumberFormat(NUM_TAG).format(abs)}`;
}

export function formatMoney(amount: number, currency: "IDR" | "USD" = "IDR", locale: Locale = "en"): string {
  return formatCurrency(amount, { currency, locale });
}

export function formatMoneyCompact(amount: number, currency: "IDR" | "USD" = "IDR", locale: Locale = "en"): string {
  return formatCurrency(amount, { notation: "compact", currency, locale });
}

export function formatPercent(ratio: number, _locale: Locale = "en", digits = 1): string {
  return new Intl.NumberFormat("en-US", {
    style: "percent",
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  }).format(ratio);
}

export function formatQuantity(qty: number, _locale: Locale = "en"): string {
  return new Intl.NumberFormat("en-US", { maximumFractionDigits: 6 }).format(qty);
}

export function formatDate(iso: string, locale: Locale = "en"): string {
  return new Intl.DateTimeFormat(LOCALE_TAG[locale], { day: "numeric", month: "short", year: "numeric" }).format(new Date(iso));
}

export function formatMonth(month: string, locale: Locale = "en"): string {
  const [y, m] = month.split("-").map(Number);
  return new Intl.DateTimeFormat(LOCALE_TAG[locale], { month: "long", year: "numeric" }).format(new Date(y, m - 1, 1));
}

export function monthKey(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`;
}

export function addMonths(month: string, delta: number): string {
  const [y, m] = month.split("-").map(Number);
  const d = new Date(y, m - 1 + delta, 1);
  return monthKey(d);
}

/**
 * Banker's rounding at calculation boundaries only. Ledger amounts are
 * already integer minor units; this is for FX conversion, cost basis and
 * interest accrual.
 */
export function roundHalfEven(value: number): number {
  if (!Number.isFinite(value)) return 0;
  const floor = Math.floor(value);
  const diff = value - floor;
  if (diff < 0.5) return floor;
  if (diff > 0.5) return floor + 1;
  return floor % 2 === 0 ? floor : floor + 1;
}

/**
 * Convert absolute native amounts to base minor units, absorbing the ±1
 * rounding residue into the final leg so the signed sum can be exactly zero.
 */
export function allocateBase(amounts: number[], fxRate: number): number[] {
  if (amounts.length === 0) return [];
  const converted = amounts.slice(0, -1).map((a) => roundHalfEven(a * fxRate));
  const total = roundHalfEven(amounts.reduce((s, a) => s + a, 0) * fxRate);
  return [...converted, total - converted.reduce((s, v) => s + v, 0)];
}

/** Tabular numerals are enforced via CSS (`tabular-nums`); charts and ledgers rely on it. */
