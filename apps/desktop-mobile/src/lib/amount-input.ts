export const MAX_AMOUNT = 1_000_000_000_000;

const SLIDER_MAX = 1000;
const GROUPING = new Intl.NumberFormat("id-ID");

export function sanitizeAmount(raw: string): number {
  const digits = raw.replace(/\D/g, "");
  return digits ? Math.min(MAX_AMOUNT, Number(digits)) : 0;
}

export function formatAmountInput(amount: number): string {
  return GROUPING.format(Math.min(MAX_AMOUNT, Math.max(0, amount)));
}

export function heroFontClass(amount: number): string {
  const length = `${amount < 0 ? "-" : ""}${formatAmountInput(Math.abs(amount))}`.length;
  if (length <= 10) return "text-4xl";
  if (length <= 14) return "text-3xl";
  if (length <= 18) return "text-2xl";
  return "text-xl";
}

/** Slider position is a log sweep from 0 to MAX; steps keep scrubbing clean. */
export function sliderToAmount(position: number): number {
  const p = Math.min(SLIDER_MAX, Math.max(0, position));
  if (p === 0) return 0;
  const raw = Math.expm1((p / SLIDER_MAX) * Math.log1p(MAX_AMOUNT));
  const step = raw < 100_000 ? 1_000 : raw < 1_000_000_000 ? 1_000_000 : 1_000_000_000;
  return Math.min(MAX_AMOUNT, Math.round(raw / step) * step);
}

export function amountToSlider(amount: number): number {
  const capped = Math.min(MAX_AMOUNT, Math.max(0, amount));
  return capped === 0 ? 0 : Math.round((Math.log1p(capped) / Math.log1p(MAX_AMOUNT)) * SLIDER_MAX);
}
