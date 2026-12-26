import type { TranslationKey } from "./i18n";

type Translate = (key: TranslationKey) => string;

/** Repository error messages → stable translation keys, most specific first. */
const PATTERNS: [RegExp, TranslationKey][] = [
  [/whole lots/i, "errorInvalidLots"],
  [/price per unit/i, "errorInvalidTradePrice"],
  [/fee cannot be negative/i, "errorInvalidTradeFee"],
  [/exceeds held position/i, "errorInsufficientHolding"],
  [/exceed gross proceeds/i, "errorNegativeProceeds"],
  [/positive whole number|greater than zero.*amount|amount must be/i, "errorInvalidAmount"],
  [/valid transaction date/i, "errorInvalidDate"],
  [/exchange rate/i, "errorInvalidFx"],
  [/split/i, "errorSplitMismatch"],
  [/cross-pool|envelope category/i, "errorTransferCategory"],
  [/principal, interest and fee|installment/i, "errorDebtPaymentSplit"],
  [/cash wallet|liability wallet/i, "errorDebtPaymentWallet"],
  [/not enough available/i, "errorNotEnoughAvailable"],
  [/unknown envelope|budget month/i, "errorUnknownEnvelope"],
  [/wallet/i, "errorRequiredWallet"],
  [/category/i, "errorRequiredCategory"],
];

/** Map a thrown repository invariant into a bilingual, user-facing message. */
export function resolveValidationError(error: unknown, t: Translate): string {
  const raw = error instanceof Error ? error.message : String(error);
  for (const [pattern, key] of PATTERNS) {
    if (pattern.test(raw)) return t(key);
  }
  return t("errorUnexpected");
}
