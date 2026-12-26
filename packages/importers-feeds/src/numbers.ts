import type { CurrencyCode } from "@herta/core-engine";

/** IDR minor unit is the rupiah; USD minor unit is the cent. */
export function minorDigits(currency: CurrencyCode): number {
  const code = String(currency).toUpperCase();
  return code === "IDR" ? 0 : 2;
}

const CURRENCY_PREFIX = /^(?:rp|idr|usd|\$|¥|rm)\s*/i;

/**
 * Parse Indonesian (`1.250.000,00`, `Rp 1.250.000`) and international
 * (`1,250,000.00`) notation into an exact integer of minor units.
 * Returns null for anything that is not a number.
 */
export function parseMinorAmount(raw: string | number | null | undefined, currency: CurrencyCode = "IDR"): number | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === "number") {
    if (!Number.isFinite(raw)) return null;
    return Math.round(raw * 10 ** minorDigits(currency));
  }

  let text = String(raw).replace(/\u00a0/g, " ").trim().replace(CURRENCY_PREFIX, "").trim();
  if (!text) return null;

  let negative = false;
  if (/^\(.*\)$/.test(text)) {
    negative = true;
    text = text.slice(1, -1);
  }
  if (/^[-+]/.test(text)) {
    negative = text[0] === "-";
    text = text.slice(1);
  }

  const lastDot = text.lastIndexOf(".");
  const lastComma = text.lastIndexOf(",");
  const digits = minorDigits(currency);

  if (lastDot >= 0 && lastComma >= 0) {
    const decimalIsDot = lastDot > lastComma;
    const thousands = decimalIsDot ? "," : ".";
    const decimal = decimalIsDot ? "." : ",";
    text = text.split(thousands).join("").replace(decimal, ".");
  } else if (lastDot >= 0 || lastComma >= 0) {
    const sep = lastDot >= 0 ? "." : ",";
    const parts = text.split(sep);
    const onlyGrouping = parts.length > 2 || (parts.length === 2 && parts[1].length === 3 && digits === 0);
    text = onlyGrouping ? parts.join("") : parts.join(".");
  }

  if (!/^\d+(?:\.\d+)?$/.test(text)) return null;
  const value = Number(text) * 10 ** digits;
  if (!Number.isFinite(value)) return null;
  const minor = Math.round(value);
  return negative ? -minor : minor;
}
