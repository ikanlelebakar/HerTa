import { createContext, useContext, useMemo, type ReactNode } from "react";
import type { Locale } from "@herta/core-engine";
import { useHerTa, type DisplayCurrency, type NumberTemplate } from "./store";
import { DEFAULT_EXCHANGE_RATES, ratesFromMarketPrices } from "./market-sync";

export type { DisplayCurrency, NumberTemplate };

export { DEFAULT_EXCHANGE_RATES };

const SYMBOLS: Record<string, string> = { IDR: "Rp", USD: "$", EUR: "€", SGD: "S$", JPY: "¥" };
const SEPARATORS: Record<NumberTemplate, { thousands: string; decimal: string }> = {
  "id-dot-comma": { thousands: ".", decimal: "," },
  "us-comma-dot": { thousands: ",", decimal: "." },
  "space-comma": { thousands: " ", decimal: "," },
  "space-dot": { thousands: " ", decimal: "." },
};

export type CurrencyFormatOptions = {
  compact?: boolean;
  showSymbol?: boolean;
  showSign?: boolean;
  /** Legacy call sites pass `notation: "compact"` instead of `compact: true`. */
  notation?: "compact" | "standard";
  locale?: Locale;
};

type CurrencyFormatValue = {
  baseCurrency: "IDR";
  displayCurrency: DisplayCurrency;
  exchangeRates: Record<string, number>;
  numberTemplate: NumberTemplate;
  setDisplayCurrency: (currency: DisplayCurrency) => void;
  setNumberTemplate: (template: NumberTemplate) => void;
  convertFromBase: (amountInIdr: number) => number;
  formatCurrency: (amountInIdr: number, options?: CurrencyFormatOptions) => string;
  /** Format a native amount without converting it (for foreign-currency entry). */
  formatNative: (amount: number, currency: string, options?: { compact?: boolean; showSymbol?: boolean; showSign?: boolean }) => string;
};

const CurrencyFormatContext = createContext<CurrencyFormatValue | null>(null);

function groupThousands(digits: string, separator: string): string {
  return digits.replace(/\B(?=(\d{3})+(?!\d))/g, separator);
}

function formatNumber(value: number, template: NumberTemplate, fractionDigits: number): string {
  const { thousands, decimal } = SEPARATORS[template];
  const [integer, fraction] = Math.abs(value).toFixed(fractionDigits).split(".");
  return fraction ? `${groupThousands(integer, thousands)}${decimal}${fraction}` : groupThousands(integer, thousands);
}

function formatCompact(value: number, template: NumberTemplate): string {
  const abs = Math.abs(value);
  const [divisor, suffix] = abs >= 1e12 ? [1e12, "T"] : abs >= 1e9 ? [1e9, "B"] : [1e6, "M"];
  const { decimal } = SEPARATORS[template];
  let text = formatNumber(abs / divisor, template, 3);
  if (text.includes(decimal)) {
    text = text.replace(/0+$/, "");
    if (text.endsWith(decimal)) text = text.slice(0, -decimal.length);
  }
  return `${text}${suffix}`;
}

export function CurrencyFormatProvider({ children }: { children: ReactNode }) {
  const displayCurrency = useHerTa((s) => s.displayCurrency);
  const numberTemplate = useHerTa((s) => s.numberTemplate);
  const setDisplayCurrency = useHerTa((s) => s.setDisplayCurrency);
  const setNumberTemplate = useHerTa((s) => s.setNumberTemplate);
  const prices = useHerTa((s) => s.prices);

  const value = useMemo<CurrencyFormatValue>(() => {
    const exchangeRates = ratesFromMarketPrices(prices, DEFAULT_EXCHANGE_RATES);
    const convertFromBase = (amountInIdr: number) =>
      (Number.isFinite(amountInIdr) ? amountInIdr : 0) * (exchangeRates[displayCurrency] ?? 1);
    const formatCurrency = (amountInIdr: number, options: CurrencyFormatOptions = {}) => {
      const converted = convertFromBase(amountInIdr);
      const compact = options.compact ?? options.notation === "compact";
      const fractionDigits = displayCurrency === "IDR" && Number.isInteger(converted) ? 0 : 2;
      const number = compact && Math.abs(converted) >= 1e6
        ? formatCompact(converted, numberTemplate)
        : formatNumber(converted, numberTemplate, fractionDigits);
      const sign = converted < 0 ? "-" : options.showSign ? "+" : "";
      const symbol = options.showSymbol === false ? "" : displayCurrency === "IDR" ? "Rp " : SYMBOLS[displayCurrency];
      return `${sign}${symbol}${number}`;
    };
    const formatNative: CurrencyFormatValue["formatNative"] = (amount, currency, options = {}) => {
      const value = Number.isFinite(amount) ? amount : 0;
      const fractionDigits = currency === "IDR" && Number.isInteger(value) ? 0 : 2;
      const number = options.compact && Math.abs(value) >= 1e6
        ? formatCompact(value, numberTemplate)
        : formatNumber(value, numberTemplate, fractionDigits);
      const sign = value < 0 ? "-" : options.showSign ? "+" : "";
      const symbol = options.showSymbol === false ? "" : currency === "IDR" ? "Rp " : SYMBOLS[currency];
      return `${sign}${symbol}${number}`;
    };
    return {
      baseCurrency: "IDR",
      displayCurrency,
      exchangeRates,
      numberTemplate,
      setDisplayCurrency,
      setNumberTemplate,
      convertFromBase,
      formatCurrency,
      formatNative,
    };
  }, [displayCurrency, numberTemplate, prices, setDisplayCurrency, setNumberTemplate]);

  return <CurrencyFormatContext.Provider value={value}>{children}</CurrencyFormatContext.Provider>;
}

export function useCurrencyFormat(): CurrencyFormatValue {
  const context = useContext(CurrencyFormatContext);
  if (!context) throw new Error("useCurrencyFormat must be used inside CurrencyFormatProvider");
  return context;
}
