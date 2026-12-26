import type {
  Asset,
  AssetLot,
  AssetTrade,
  BudgetAllocation,
  Category,
  CategoryGroup,
  CategorizationRule,
  DebtPayoffPlan,
  DebtProfile,
  FinanceSnapshot,
  HealthCheckupSettings,
  JournalEntry,
  MarketPrice,
  RecurringTemplate,
  Transaction,
  TransactionTypeMeta,
  Wallet,
  WalletType,
} from "../types";
import { buildSnapshotIndex } from "../formulas/snapshot";
import { postTransaction } from "../formulas/ledger";

export const MONTH = "2025-12";
const DEVICE = "device-demo";
let seq = 0;
function stamp(): { hlcTimestamp: string; deviceId: string; deletedAt: null } {
  seq += 1;
  return { hlcTimestamp: `2026-01-01T00:00:00.000Z-${String(seq).padStart(4, "0")}-${DEVICE}`, deviceId: DEVICE, deletedAt: null };
}

// ── Master data ─────────────────────────────────────────────────────────────

export const walletTypes: WalletType[] = [
  { id: "wt-bank", name: "Bank Account", accountingNature: "ASSET", sortOrder: 1, isArchived: false, kind: "BANK", liquidity: "LIQUID", countsAsAsset: true, ...stamp() },
  { id: "wt-ewallet", name: "E-Wallet", accountingNature: "ASSET", sortOrder: 2, isArchived: false, kind: "E_WALLET", liquidity: "LIQUID", countsAsAsset: true, ...stamp() },
  { id: "wt-cash", name: "Cash", accountingNature: "ASSET", sortOrder: 3, isArchived: false, kind: "CASH", liquidity: "LIQUID", countsAsAsset: true, ...stamp() },
  { id: "wt-broker", name: "Brokerage Cash", accountingNature: "ASSET", sortOrder: 4, isArchived: false, kind: "INVESTMENT_BROKER", liquidity: "SEMI_LIQUID", countsAsAsset: true, ...stamp() },
  { id: "wt-mutual-fund", name: "Mutual Fund Cash", accountingNature: "ASSET", sortOrder: 5, isArchived: false, kind: "MUTUAL_FUND", liquidity: "SEMI_LIQUID", countsAsAsset: true, ...stamp() },
  { id: "wt-credit-card", name: "Credit Card", accountingNature: "LIABILITY", sortOrder: 6, isArchived: false, kind: "CREDIT_CARD", liquidity: "ILLIQUID", countsAsAsset: false, ...stamp() },
  { id: "wt-loan", name: "Loan", accountingNature: "LIABILITY", sortOrder: 7, isArchived: false, kind: "LOAN", liquidity: "ILLIQUID", countsAsAsset: false, ...stamp() },
];

export const transactionTypes: TransactionTypeMeta[] = [
  { id: "INCOME", name: "Income", flowBehavior: "INFLOW", requiresCategory: true, isArchived: false, ...stamp() },
  { id: "EXPENSE", name: "Expense", flowBehavior: "OUTFLOW", requiresCategory: true, isArchived: false, ...stamp() },
  { id: "TRANSFER", name: "Transfer", flowBehavior: "TRANSFER", requiresCategory: false, isArchived: false, ...stamp() },
  { id: "DEBT_BORROW", name: "Debt Borrow", flowBehavior: "DEBT_BORROW", requiresCategory: false, isArchived: false, ...stamp() },
  { id: "DEBT_REPAY", name: "Debt Repay", flowBehavior: "DEBT_REPAY", requiresCategory: false, isArchived: false, ...stamp() },
  { id: "CREDIT_CARD_PAYMENT", name: "Credit Card Payment", flowBehavior: "DEBT_REPAY", requiresCategory: false, isArchived: false, ...stamp() },
  { id: "INVESTMENT_BUY", name: "Investment Buy", flowBehavior: "INVESTMENT_BUY", requiresCategory: true, isArchived: false, ...stamp() },
  { id: "INVESTMENT_SELL", name: "Investment Sell", flowBehavior: "INVESTMENT_SELL", requiresCategory: true, isArchived: false, ...stamp() },
];

const w = (
  id: string,
  typeId: string,
  name: string,
  institution: string,
  initialBalance: number,
  extra: Partial<Wallet> = {},
): Wallet => ({
  id,
  typeId,
  name,
  institution,
  initialBalance,
  openingBalance: initialBalance,
  currency: "IDR",
  includeInNetWorth: true,
  includeInZbb: true,
  liquidityTier: "LIQUID",
  isEmergencyFund: false,
  isArchived: false,
  archived: false,
  ...stamp(),
  ...extra,
});

export const wallets: Wallet[] = [
  w("wal-bca", "wt-bank", "BCA Tahapan", "BCA", 18_240_000),
  w("wal-mandiri", "wt-bank", "Mandiri Payroll", "Mandiri", 9_310_000),
  w("wal-gopay", "wt-ewallet", "GoPay / E-Wallet", "GoPay", 2_450_000),
  w("wal-cash", "wt-cash", "Cash Wallet", "Cash", 12_500_000),
  w("wal-emergency", "wt-bank", "Blu Emergency Vault", "Blu by BCA", 60_000_000, {
    includeInZbb: false,
    isEmergencyFund: true,
    liquidityTier: "SEMI_LIQUID",
  }),
  w("wal-rdn", "wt-broker", "RDN BCA Sekuritas", "BCA Sekuritas", 8_200_000, { includeInZbb: false, liquidityTier: "SEMI_LIQUID" }),
  w("wal-bibit", "wt-mutual-fund", "Bibit — Reksa Dana", "Bibit", 4_850_000, { includeInZbb: false, liquidityTier: "SEMI_LIQUID" }),
  w("wal-stockbit", "wt-broker", "Stockbit — IDX Cash", "Stockbit", 2_175_000, { includeInZbb: false, liquidityTier: "SEMI_LIQUID" }),
  w("wal-ibkr", "wt-broker", "IBKR — USD Cash", "Interactive Brokers", 1_975_000, { includeInZbb: false, liquidityTier: "SEMI_LIQUID" }),
  w("wal-bca-cc", "wt-credit-card", "BCA Visa Platinum", "BCA", -3_450_000, {
    includeInZbb: false,
    includeInNetWorth: true,
    liquidityTier: "ILLIQUID",
    creditLimit: 25_000_000,
    statementDueDay: 28,
  }),
];

export const categoryGroups: CategoryGroup[] = [
  { id: "grp-essentials", name: "Essentials", kind: "LIVING", ...stamp() },
  { id: "grp-lifestyle", name: "Lifestyle", kind: "LIVING", ...stamp() },
  { id: "grp-savings", name: "Savings & Goals", kind: "SAVINGS", ...stamp() },
  { id: "grp-cc", name: "Credit Card Payments", kind: "SYSTEM", ...stamp() },
  { id: "grp-income", name: "Income", kind: "INCOME", ...stamp() },
];

const c = (
  id: string,
  groupId: string,
  name: string,
  cashflowClass: Category["cashflowClass"],
  extra: Partial<Category> = {},
): Category => ({
  id,
  groupId,
  categoryGroup: groupId,
  name,
  cashflowClass,
  defaultFlow: cashflowClass === "INCOME" ? "INFLOW" : "OUTFLOW",
  isSystemManaged: false,
  isEmergencyFund: false,
  isArchived: false,
  archived: false,
  monthlyTarget: 0,
  rollover: false,
  ...stamp(),
  ...extra,
});

export const categories: Category[] = [
  c("cat-rent", "grp-essentials", "Rent & Utilities", "ESSENTIAL_EXPENSE", { monthlyTarget: 22_190_000 }),
  c("cat-groceries", "grp-essentials", "Groceries", "ESSENTIAL_EXPENSE", { monthlyTarget: 7_925_000 }),
  c("cat-transport", "grp-essentials", "Transport", "ESSENTIAL_EXPENSE", { monthlyTarget: 1_902_000 }),
  c("cat-dining", "grp-lifestyle", "Dining Out", "DISCRETIONARY_EXPENSE", { monthlyTarget: 3_170_000 }),
  c("cat-entertainment", "grp-lifestyle", "Entertainment", "DISCRETIONARY_EXPENSE", { monthlyTarget: 1_902_000 }),
  c("cat-shopping", "grp-lifestyle", "Shopping", "DISCRETIONARY_EXPENSE", { monthlyTarget: 3_962_500, rollover: true }),
  c("cat-bank-fees", "grp-lifestyle", "Bank Fees", "DISCRETIONARY_EXPENSE", { monthlyTarget: 50_000 }),
  c("cat-gold", "grp-savings", "Gold & Metals", "SAVING_INVESTMENT", { rollover: true }),
  c("cat-emergency", "grp-savings", "Emergency Fund", "SAVING_INVESTMENT", { monthlyTarget: 6_340_000, rollover: true, isEmergencyFund: true }),
  c("cat-japan", "grp-savings", "Japan Trip 2026", "SAVING_INVESTMENT", { monthlyTarget: 4_755_000, rollover: true }),
  c("cat-cc-bill", "grp-cc", "BCA Credit Card", "DEBT_SERVICE", {
    isSystemManaged: true,
    linkedWalletId: "wal-bca-cc",
    rollover: true,
  }),
  c("cat-income", "grp-income", "Income", "INCOME", { defaultFlow: "INFLOW" }),
];

// ── Budget allocations ──────────────────────────────────────────────────────

const a = (id: string, monthKey: string, categoryId: string, amount: number, rolloverEnabled = true): BudgetAllocation => ({
  id,
  monthKey,
  month: monthKey,
  categoryId,
  assignedAmount: amount,
  assigned: amount,
  rolloverEnabled,
  ...stamp(),
});

export const budgetAllocations: BudgetAllocation[] = [
  a("ba-1", MONTH, "cat-rent", 22_190_000, false),
  a("ba-2", MONTH, "cat-groceries", 7_925_000, false),
  a("ba-3", MONTH, "cat-transport", 1_902_000, false),
  a("ba-4", MONTH, "cat-dining", 3_170_000, false),
  a("ba-5", MONTH, "cat-entertainment", 1_902_000, false),
  a("ba-6", MONTH, "cat-shopping", 3_962_500),
  a("ba-7", MONTH, "cat-emergency", 6_340_000),
  a("ba-8", MONTH, "cat-japan", 4_755_000),
];

export const priorAllocations: BudgetAllocation[] = [
  a("ba-p1", "2025-11", "cat-emergency", 6_340_000),
  a("ba-p2", "2025-11", "cat-japan", 4_755_000),
  a("ba-p3", "2025-11", "cat-shopping", 3_500_000),
];

// ── Transactions ────────────────────────────────────────────────────────────

let txnSeq = 0;
function tx(t: Partial<Transaction> & Pick<Transaction, "date" | "type" | "walletId" | "amount">): Transaction {
  txnSeq += 1;
  return {
    id: `tx-${txnSeq}`,
    status: "CLEARED",
    imported: false,
    createdAt: Date.now() - txnSeq * 1000,
    currency: "IDR",
    fxRate: 1,
    ...stamp(),
    ...t,
  } as Transaction;
}

type SeedTx = Parameters<typeof tx>[0];

export const transactions: Transaction[] = [
  tx({ date: "2025-12-18", type: "EXPENSE", payee: "Whole Foods Market", note: "Weekly groceries for the family", walletId: "wal-bca", amount: 1_017_570, categoryId: "cat-groceries", splits: [
    { id: "sp-1", categoryId: "cat-groceries", payee: "Fresh Produce", amount: 608_640 },
    { id: "sp-2", categoryId: "cat-groceries", payee: "Household", amount: 408_930 },
  ] } as SeedTx),
  tx({ date: "2025-12-17", type: "EXPENSE", payee: "Shell Station", walletId: "wal-cash", amount: 507_200, categoryId: "cat-transport" } as SeedTx),
  tx({ date: "2025-12-16", type: "EXPENSE", status: "PENDING", payee: "Uniqlo — Bundle", walletId: "wal-mandiri", amount: 1_424_915, categoryId: "cat-shopping", splits: [
    { id: "sp-3", categoryId: "cat-shopping", payee: "Clothes", amount: 924_915 },
    { id: "sp-4", categoryId: "cat-bank-fees", payee: "Installment fee", amount: 500_000 },
  ] } as SeedTx),
  tx({ date: "2025-12-15", type: "INCOME", payee: "Salary — Acme Corp", walletId: "wal-bca", amount: 66_570_000, categoryId: "cat-income" } as SeedTx),
  tx({ date: "2025-12-14", type: "TRANSFER", payee: "Transfer → Investments", walletId: "wal-bca", toWalletId: "wal-rdn", amount: 7_925_000, categoryId: "cat-japan" } as SeedTx),
  tx({ date: "2025-12-13", type: "EXPENSE", payee: "Grab Ride", walletId: "wal-gopay", amount: 138_688, categoryId: "cat-transport" } as SeedTx),
  tx({ date: "2025-12-12", type: "EXPENSE", status: "PENDING", payee: "Starbucks Reserve", walletId: "wal-cash", amount: 196_540, categoryId: "cat-dining" } as SeedTx),
  tx({ date: "2025-12-11", type: "EXPENSE", payee: "Netflix Subscription", walletId: "wal-bca-cc", amount: 245_517, categoryId: "cat-entertainment" } as SeedTx),
  tx({ date: "2025-12-10", type: "TRANSFER", payee: "Antam Gold Buy 5g", walletId: "wal-bca", toWalletId: "wal-bibit", amount: 97_477_500 } as SeedTx),
  tx({ date: "2025-12-09", type: "INCOME", payee: "Freelance — Logo Job", walletId: "wal-gopay", amount: 11_887_500, categoryId: "cat-income" } as SeedTx),
  tx({ date: "2025-12-08", type: "EXPENSE", payee: "Indomaret Kelapa Gading", walletId: "wal-gopay", amount: 250_000, categoryId: "cat-groceries" } as SeedTx),
  tx({ date: "2025-12-07", type: "EXPENSE", payee: "PLN Electricity", walletId: "wal-bca", amount: 760_000, categoryId: "cat-rent" } as SeedTx),
  tx({ date: "2025-12-06", type: "EXPENSE", payee: "IndiHome Internet", walletId: "wal-bca", amount: 520_000, categoryId: "cat-rent" } as SeedTx),
  tx({ date: "2025-12-05", type: "EXPENSE", payee: "Gojek — Makan Siang", walletId: "wal-gopay", amount: 86_500, categoryId: "cat-dining" } as SeedTx),
  tx({ date: "2025-12-04", type: "EXPENSE", payee: "Carrefour", walletId: "wal-bca", amount: 1_523_185, categoryId: "cat-groceries" } as SeedTx),
  tx({ date: "2025-12-03", type: "EXPENSE", payee: "Cinema XXI", walletId: "wal-cash", amount: 350_000, categoryId: "cat-entertainment" } as SeedTx),
  tx({ date: "2025-12-02", type: "EXPENSE", payee: "Kopi Kenangan — Sudirman", walletId: "wal-bca-cc", amount: 35_000, categoryId: "cat-dining" } as SeedTx),
  tx({ date: "2025-12-01", type: "EXPENSE", status: "RECONCILED", payee: "Rent — December", walletId: "wal-bca", amount: 14_265_000, categoryId: "cat-rent" } as SeedTx),
  tx({ date: "2025-11-30", type: "INCOME", status: "RECONCILED", payee: "Salary — Acme Corp", walletId: "wal-bca", amount: 66_570_000, categoryId: "cat-income" } as SeedTx),
  tx({ date: "2025-11-28", type: "EXPENSE", status: "RECONCILED", payee: "Tokopedia — Home Office", walletId: "wal-bca", amount: 2_980_000, categoryId: "cat-shopping" } as SeedTx),
  tx({ date: "2025-11-25", type: "EXPENSE", status: "RECONCILED", payee: "Hypermart", walletId: "wal-bca", amount: 3_860_000, categoryId: "cat-groceries" } as SeedTx),
  tx({ date: "2025-11-20", type: "EXPENSE", status: "RECONCILED", payee: "Gojek — Makan Siang", walletId: "wal-gopay", amount: 86_500, categoryId: "cat-dining" } as SeedTx),
  tx({ date: "2025-11-18", type: "TRANSFER", status: "RECONCILED", payee: "Top Up GoPay", walletId: "wal-bca", toWalletId: "wal-gopay", amount: 500_000, categoryId: "cat-transport" } as SeedTx),
  tx({ date: "2025-11-15", type: "INCOME", status: "RECONCILED", payee: "Freelance — Dashboard UI", walletId: "wal-bca", amount: 9_500_000, categoryId: "cat-income" } as SeedTx),
  tx({ date: "2025-11-12", type: "EXPENSE", status: "RECONCILED", payee: "Spotify Family", walletId: "wal-bca-cc", amount: 89_000, categoryId: "cat-entertainment" } as SeedTx),
  tx({ date: "2025-11-10", type: "EXPENSE", status: "RECONCILED", payee: "Shell Energy Station", walletId: "wal-cash", amount: 320_400, categoryId: "cat-transport" } as SeedTx),
  tx({ date: "2025-11-05", type: "EXPENSE", status: "RECONCILED", payee: "Pertamina Solar", walletId: "wal-cash", amount: 640_000, categoryId: "cat-transport" } as SeedTx),
  tx({ date: "2025-11-03", type: "EXPENSE", status: "RECONCILED", payee: "Bijak Maunya Coffee", walletId: "wal-gopay", amount: 1_800_000, categoryId: "cat-dining" } as SeedTx),
  tx({ date: "2025-11-01", type: "EXPENSE", status: "RECONCILED", payee: "Rent — November", walletId: "wal-bca", amount: 14_265_000, categoryId: "cat-rent" } as SeedTx),
  tx({ date: "2025-10-31", type: "INCOME", status: "RECONCILED", payee: "Salary — Acme Corp", walletId: "wal-bca", amount: 66_570_000, categoryId: "cat-income" } as SeedTx),
  tx({ date: "2025-10-15", type: "EXPENSE", status: "RECONCILED", payee: "Zara — Grand Indonesia", walletId: "wal-bca-cc", amount: 1_743_500, categoryId: "cat-shopping" } as SeedTx),
  tx({ date: "2025-10-08", type: "EXPENSE", status: "RECONCILED", payee: "Indomaret", walletId: "wal-gopay", amount: 1_120_000, categoryId: "cat-groceries" } as SeedTx),
];

// ── Investments ─────────────────────────────────────────────────────────────

const asset = (id: string, symbol: string, name: string, assetClass: string, currencyCode = "IDR", extra: Partial<Asset> = {}): Asset => ({
  id,
  symbol,
  name,
  assetClass,
  currencyCode,
  currency: currencyCode === "USD" ? "USD" : "IDR",
  ...stamp(),
  ...extra,
});

export const assets: Asset[] = [
  asset("ast-bbca", "BBCA.JK", "BBCA — Bank Central Asia", "IDX_STOCK", "IDR", { walletId: "wal-rdn" }),
  asset("ast-aapl", "AAPL", "AAPL — Apple Inc.", "US_STOCK", "USD", { walletId: "wal-ibkr" }),
  asset("ast-btc", "BTC", "BTC — Bitcoin", "CRYPTO", "IDR", { walletId: "wal-stockbit", publicAddress: "bc1q…x7f2" }),
  asset("ast-eth", "ETH", "ETH — Ethereum", "CRYPTO", "IDR", { walletId: "wal-stockbit" }),
  asset("ast-gold", "XAU_IDR", "Antam Gold", "GOLD", "IDR", { walletId: "wal-bibit", manualBuybackPrice: 1_895_000 }),
  asset("ast-bbcif", "BBCIF", "BBCIF — Reksa Dana Pasar Uang", "MUTUAL_FUND", "IDR", { walletId: "wal-bibit" }),
];

export const assetLots: AssetLot[] = [
  { id: "lot-1", assetId: "ast-bbca", quantity: 90, costBasisPerUnit: 11_598, openedAt: "2024-12-02", ...stamp() },
  { id: "lot-2", assetId: "ast-bbca", quantity: 70, costBasisPerUnit: 11_512, openedAt: "2025-09-18", ...stamp() },
  { id: "lot-3", assetId: "ast-bbca", quantity: 50, costBasisPerUnit: 10_240, openedAt: "2025-06-07", ...stamp() },
  { id: "lot-4", assetId: "ast-aapl", quantity: 75, costBasisPerUnit: 2_732_540, openedAt: "2025-03-11", ...stamp() },
  { id: "lot-5", assetId: "ast-btc", quantity: 0.25, costBasisPerUnit: 1_400_396_000, openedAt: "2024-08-04", ...stamp() },
  { id: "lot-6", assetId: "ast-eth", quantity: 2.4, costBasisPerUnit: 48_255_000, openedAt: "2025-01-22", ...stamp() },
  { id: "lot-7", assetId: "ast-gold", quantity: 190, costBasisPerUnit: 1_512_000, openedAt: "2023-05-10", ...stamp() },
  { id: "lot-8", assetId: "ast-bbcif", quantity: 2_150, costBasisPerUnit: 14_582, openedAt: "2024-02-14", ...stamp() },
];

const trade = (id: string, assetId: string, side: AssetTrade["tradeSide"], quantity: number, price: number, fee: number, date: string, walletId: string, costBasisDelta: number, realizedPnl = 0): AssetTrade => ({
  id,
  transactionId: `tx-trade-${id}`,
  assetId,
  walletId,
  tradeSide: side,
  side,
  quantity,
  pricePerUnit: price,
  feeAmount: fee,
  fee,
  costBasisDelta,
  realizedPnl,
  date,
  cashWalletId: walletId,
  ...stamp(),
});

export const assetTrades: AssetTrade[] = [
  trade("trd-1", "ast-bbcif", "SELL", 500, 15_533, 0, "2025-11-28", "wal-bibit", -7_291_000, 476_500),
  trade("trd-2", "ast-aapl", "BUY", 15, 2_548_900, 95_583, "2025-07-02", "wal-ibkr", 38_329_083),
  trade("trd-3", "ast-bbcif", "BUY", 500, 14_102, 0, "2025-09-01", "wal-bibit", 7_051_000),
  trade("trd-4", "ast-gold", "BUY", 40, 1_642_000, 250_000, "2025-10-10", "wal-bca", 65_930_000),
];

export const marketPrices: MarketPrice[] = [
  { symbol: "BBCA.JK", price: 9_975, currencyCode: "IDR", currency: "IDR", updatedAt: "2025-12-18", asOf: "2025-12-18" },
  { symbol: "AAPL", price: 3_052_800, currencyCode: "IDR", currency: "IDR", updatedAt: "2025-12-18", asOf: "2025-12-18" },
  { symbol: "BTC", price: 1_619_705_000, currencyCode: "IDR", currency: "IDR", updatedAt: "2025-12-18", asOf: "2025-12-18" },
  { symbol: "ETH", price: 54_207_000, currencyCode: "IDR", currency: "IDR", updatedAt: "2025-12-18", asOf: "2025-12-18" },
  { symbol: "XAU_IDR", price: 1_895_000, manualOverridePrice: 1_895_000, currencyCode: "IDR", currency: "IDR", updatedAt: "2025-12-18", asOf: "2025-12-18" },
  { symbol: "BBCIF", price: 15_533, currencyCode: "IDR", currency: "IDR", updatedAt: "2025-12-18", asOf: "2025-12-18" },
];

// ── Debt & settings ─────────────────────────────────────────────────────────

const debt = (id: string, walletId: string, name: string, principal: number, apr: number, minimum: number, dueDay: number): DebtProfile => ({
  id,
  walletId,
  name,
  principal,
  principalInitial: principal,
  apr,
  interestRateApr: apr,
  minimumPayment: minimum,
  dueDay,
  dueDayOfMonth: dueDay,
  debtType: "AMORTIZING_LOAN",
  interestCompounding: "MONTHLY",
  isIncludedInPlanner: true,
  ...stamp(),
});

export const debtProfiles: DebtProfile[] = [
  debt("debt-motor", "wal-cash", "Kredit Motor — Adira", 66_570_000, 18.5, 2_853_000, 15),
  debt("debt-bca-cc", "wal-bca-cc", "Kartu Kredit — BCA", 107_780_000, 22, 4_279_500, 28),
  debt("debt-gopay", "wal-gopay", "Paylater — GoPay Later", 18_227_500, 29, 1_505_750, 10),
  debt("debt-kpr", "wal-bca", "KPR — Top-up", 99_062_500, 9.5, 1_664_250, 5),
];

export const debtPayoffPlans: DebtPayoffPlan[] = [{
  id: "active_plan",
  strategy: "AVALANCHE",
  monthlyExtraBudget: 10_302_500,
  extraMonthlyBudget: 10_302_500,
  ...stamp(),
}];

export const healthCheckupSettings: HealthCheckupSettings[] = [{
  id: "default",
  emergencyFundTargetMonths: 6,
  savingsRateTargetPct: 20,
  debtServiceMaxPct: 30,
  liquidityMinMonths: 3,
  evaluationWindowMonths: 3,
  windowMonths: 3,
  savingsRatioTarget: 0.2,
  debtServiceRatioTarget: 0.3,
  liquidityMonthsTarget: [3, 6],
  ...stamp(),
}];

// ── Recurring & rules ───────────────────────────────────────────────────────

const recurring = (id: string, name: string, payee: string, amount: number, categoryId: string, walletId: string, type: string, nextDue: string, everyMonths = 1, autoPost = false): RecurringTemplate => ({
  id,
  name,
  payee,
  amount,
  categoryId,
  walletId,
  type,
  frequency: "MONTHLY",
  everyMonths,
  nextDue,
  nextDueDate: nextDue,
  autoPost,
  ...stamp(),
});

export const recurringSchedules: RecurringTemplate[] = [
  recurring("rec-1", "PLN Electricity", "PLN", 760_000, "cat-rent", "wal-bca", "EXPENSE", "2025-12-22", 1, true),
  recurring("rec-2", "IndiHome Internet", "Telkom Indonesia", 520_000, "cat-rent", "wal-bca", "EXPENSE", "2025-12-24", 1, true),
  recurring("rec-3", "Netflix Premium", "Netflix", 245_000, "cat-entertainment", "wal-bca-cc", "EXPENSE", "2025-12-26", 1, true),
  recurring("rec-4", "Salary — PT Maju", "Acme Corp", 21_500_000, "cat-income", "wal-bca", "INCOME", "2025-12-25"),
  recurring("rec-5", "GoPay Top-up", "GoPay", 300_000, "cat-transport", "wal-bca", "TRANSFER", "2025-12-21"),
  recurring("rec-6", "Antam Silver Buy", "Antam", 12_000_000, "cat-gold", "wal-rdn", "EXPENSE", "2026-01-05", 12),
];

const rule = (id: string, pattern: string, categoryId: string, priority: number): CategorizationRule => ({
  id,
  keywordPattern: pattern,
  pattern,
  matchType: "CONTAINS",
  targetCategoryId: categoryId,
  categoryId,
  priority,
  ...stamp(),
});

export const categorizationRules: CategorizationRule[] = [
  rule("rule-1", "INDOMARET", "cat-groceries", 1),
  rule("rule-2", "GOJEK|GOJEK FOOD", "cat-dining", 2),
  rule("rule-3", "BIAYA ADM", "cat-bank-fees", 3),
  rule("rule-4", "NETFLIX", "cat-entertainment", 4),
  rule("rule-5", "SHELL", "cat-transport", 5),
  rule("rule-6", "TOP UP GOPAY", "cat-transport", 6),
];

// ── Chart-only history ──────────────────────────────────────────────────────

export const netWorthHistory: { month: string; assets: number; liabilities: number; net: number }[] = [
  { month: "2025-01", assets: 3_120_000_000, liabilities: 712_000_000, net: 2_408_000_000 },
  { month: "2025-02", assets: 3_180_000_000, liabilities: 705_000_000, net: 2_475_000_000 },
  { month: "2025-03", assets: 3_260_000_000, liabilities: 698_000_000, net: 2_562_000_000 },
  { month: "2025-04", assets: 3_310_000_000, liabilities: 690_000_000, net: 2_620_000_000 },
  { month: "2025-05", assets: 3_405_000_000, liabilities: 684_000_000, net: 2_721_000_000 },
  { month: "2025-06", assets: 3_480_000_000, liabilities: 678_000_000, net: 2_802_000_000 },
  { month: "2025-07", assets: 3_560_000_000, liabilities: 671_000_000, net: 2_889_000_000 },
  { month: "2025-08", assets: 3_640_000_000, liabilities: 666_000_000, net: 2_974_000_000 },
  { month: "2025-09", assets: 3_716_750_000, liabilities: 660_000_000, net: 3_056_750_000 },
  { month: "2025-10", assets: 3_800_000_000, liabilities: 658_000_000, net: 3_142_000_000 },
  { month: "2025-11", assets: 3_824_400_000, liabilities: 656_450_000, net: 3_167_950_000 },
];

export const cashflowHistory: { month: string; income: number; expense: number }[] = [
  { month: "2025-07", income: 78_500_000, expense: 42_100_000 },
  { month: "2025-08", income: 82_300_000, expense: 44_800_000 },
  { month: "2025-09", income: 76_900_000, expense: 39_500_000 },
  { month: "2025-10", income: 88_400_000, expense: 46_200_000 },
  { month: "2025-11", income: 76_070_000, expense: 24_505_000 },
  { month: "2025-12", income: 78_457_500, expense: 124_639_915 },
];

/** Build the complete RAM snapshot with ledger postings for every seed transaction. */
export function buildSeedSnapshot(): FinanceSnapshot {
  const snapshot: FinanceSnapshot = {
    walletTypes,
    wallets,
    transactionTypes,
    categoryGroups,
    categories,
    transactions: [...transactions],
    journalEntries: [],
    categorizationRules,
    budgetAllocations: [...budgetAllocations, ...priorAllocations],
    recurringSchedules,
    assets,
    assetLots,
    assetTrades,
    marketPrices,
    debtProfiles,
    debtPayoffPlans,
    healthCheckupSettings,
    watchWallets: [],
    appSettings: [],
    localConfig: [],
    crdtOplog: [],
    syncMetadata: [],
    syncConflicts: [],
  };
  const stub = buildSnapshotIndex(snapshot);
  const journalEntries: JournalEntry[] = [];
  for (const t of transactions) {
    const posted = postTransaction(stub, {
      id: t.id,
      date: t.date,
      type: t.type,
      amount: t.amount,
      currency: t.currency ?? "IDR",
      fxRate: t.fxRate ?? 1,
      walletId: t.walletId,
      toWalletId: t.toWalletId,
      categoryId: t.categoryId,
      splits: t.splits,
      payee: t.payee,
      note: t.note,
      importHash: t.importHash,
    }, { hlcTimestamp: t.hlcTimestamp, deviceId: t.deviceId });
    journalEntries.push(...posted.journalEntries);
  }
  for (const trade of assetTrades) {
    const asset = assets.find((a) => a.id === trade.assetId);
    const cost = trade.tradeSide === "BUY" ? trade.feeAmount + trade.quantity * trade.pricePerUnit : trade.quantity * (assetLots.filter((l) => l.assetId === trade.assetId).reduce((s, l) => s + l.costBasisPerUnit * l.quantity, 0) / Math.max(1, assetLots.filter((l) => l.assetId === trade.assetId).reduce((s, l) => s + l.quantity, 0)));
    const native = trade.tradeSide === "BUY" ? cost : trade.quantity * trade.pricePerUnit - trade.feeAmount;
    const txId = trade.transactionId!;
    snapshot.transactions.push({
      id: txId,
      date: trade.date!,
      type: trade.tradeSide === "BUY" ? "INVESTMENT_BUY" : "INVESTMENT_SELL",
      walletId: trade.walletId,
      amount: Math.abs(native),
      currency: "IDR",
      fxRate: 1,
      status: "CLEARED",
      payee: asset?.name ?? trade.assetId,
      imported: false,
      ...stamp(),
    } as Transaction);
    journalEntries.push(
      ...postTradeLegacy(txId, trade.walletId, trade.assetId, trade.tradeSide, cost, Math.abs(native), trade.hlcTimestamp, trade.deviceId),
    );
  }
  return { ...snapshot, journalEntries };
}

// ── Clean-slate defaults ────────────────────────────────────────────────────

type DefaultCategorySeed = [string, string, string, CashflowClass, string, boolean?, boolean?];
type CashflowClass = Category["cashflowClass"];

/** Standard everyday envelopes: [id, en, id, cashflowClass, icon, rollover, emergency]. */
export const DEFAULT_CATEGORIES: DefaultCategorySeed[] = [
  ["cat-salary", "Salary & Wages", "Gaji & Upah", "INCOME", "work"],
  ["cat-freelance", "Freelance & Side Hustle", "Freelance & Sampingan", "INCOME", "work"],
  ["cat-business", "Business & Profit", "Usaha & Keuntungan", "INCOME", "landmark"],
  ["cat-bonus", "Bonus & Allowance", "Bonus & Tunjangan", "INCOME", "gift"],
  ["cat-dividends", "Investment Returns & Dividends", "Dividen & Imbal Hasil", "INCOME", "coins"],
  ["cat-gifts-refunds", "Gifts & Refunds", "Hadiah & Pengembalian Dana", "INCOME", "handshake"],
  ["cat-other-income", "Other Income", "Pemasukan Lainnya", "INCOME", "wallet"],

  ["cat-groceries", "Groceries & Household", "Belanja Harian & Rumah Tangga", "ESSENTIAL_EXPENSE", "cart"],
  ["cat-housing", "Housing & Rent", "Tempat Tinggal & Sewa", "ESSENTIAL_EXPENSE", "home"],
  ["cat-utilities", "Utilities — Electricity, Water & Gas", "Listrik, Air & Gas", "ESSENTIAL_EXPENSE", "zap"],
  ["cat-internet", "Internet & Mobile", "Internet & Pulsa", "ESSENTIAL_EXPENSE", "wifi"],
  ["cat-transport", "Transportation & Fuel", "Transportasi & BBM", "ESSENTIAL_EXPENSE", "fuel"],
  ["cat-healthcare", "Healthcare & Pharmacy", "Kesehatan & Obat", "ESSENTIAL_EXPENSE", "stethoscope"],
  ["cat-insurance", "Insurance", "Asuransi", "ESSENTIAL_EXPENSE", "receipt"],
  ["cat-education", "Education & Courses", "Pendidikan & Kursus", "ESSENTIAL_EXPENSE", "graduation"],

  ["cat-dining", "Dining Out & Coffee", "Makan di Luar & Kopi", "DISCRETIONARY_EXPENSE", "coffee"],
  ["cat-shopping", "Shopping & Clothing", "Belanja & Pakaian", "DISCRETIONARY_EXPENSE", "shopping"],
  ["cat-entertainment", "Entertainment & Subscriptions", "Hiburan & Langganan", "DISCRETIONARY_EXPENSE", "repeat"],
  ["cat-personal-care", "Personal Care & Fitness", "Perawatan Diri & Olahraga", "DISCRETIONARY_EXPENSE", "dumbbell"],
  ["cat-travel", "Travel & Vacation", "Liburan & Perjalanan", "DISCRETIONARY_EXPENSE", "travel"],
  ["cat-donations", "Gifts & Donations", "Hadiah, Donasi & Amal", "DISCRETIONARY_EXPENSE", "gift"],

  ["cat-emergency", "Emergency Fund", "Dana Darurat", "SAVING_INVESTMENT", "savings", true, true],
  ["cat-savings-goals", "Savings Goals", "Tabungan & Tujuan Keuangan", "SAVING_INVESTMENT", "savings", true],
  ["cat-investments", "Investments", "Investasi", "SAVING_INVESTMENT", "coins", true],
];

function defaultCategoryGroup(cashflowClass: CashflowClass): string {
  if (cashflowClass === "INCOME") return "grp-income";
  if (cashflowClass === "SAVING_INVESTMENT") return "grp-savings";
  return cashflowClass === "ESSENTIAL_EXPENSE" ? "grp-essentials" : "grp-lifestyle";
}

const cleanCategories: Category[] = DEFAULT_CATEGORIES.map(([id, name, nameId, cashflowClass, icon, rollover, emergency]) => ({
  ...c(id, defaultCategoryGroup(cashflowClass), name, cashflowClass, {
    nameId, icon, rollover: rollover ?? false, isEmergencyFund: emergency ?? false,
  }),
}));

/** Fresh-user snapshot: master reference data + standard envelopes, zero history. */
export function buildCleanSnapshot(): FinanceSnapshot {
  return {
    walletTypes: walletTypes.map((t) => ({ ...t })),
    transactionTypes: transactionTypes.map((t) => ({ ...t })),
    categoryGroups: categoryGroups.map((g) => ({ ...g })),
    categories: cleanCategories.map((category) => ({ ...category })),
    wallets: [],
    transactions: [],
    journalEntries: [],
    categorizationRules: [],
    budgetAllocations: [],
    recurringSchedules: [],
    assets: [],
    assetLots: [],
    assetTrades: [],
    marketPrices: [],
    debtProfiles: [],
    debtPayoffPlans: [{
      id: "active_plan", strategy: "AVALANCHE", monthlyExtraBudget: 0, extraMonthlyBudget: 0, ...stamp(),
    }],
    healthCheckupSettings: healthCheckupSettings.map((h) => ({ ...h })),
    watchWallets: [],
    appSettings: [],
    localConfig: [],
    crdtOplog: [],
    syncMetadata: [],
    syncConflicts: [],
  };
}

function postTradeLegacy(
  transactionId: string,
  walletId: string,
  assetId: string,
  side: AssetTrade["tradeSide"],
  cost: number,
  proceeds: number,
  hlc: string,
  device: string,
): JournalEntry[] {
  const realized = side === "SELL" ? proceeds - cost : 0;
  const lines: { walletId: string | null; assetId: string | null; sign: 1 | -1; native: number }[] = side === "BUY"
    ? [{ walletId, assetId, sign: -1, native: proceeds }, { walletId: null, assetId, sign: 1, native: proceeds }]
    : [
        { walletId: null, assetId, sign: -1, native: cost },
        { walletId: null, assetId: null, sign: realized >= 0 ? -1 : 1, native: Math.abs(realized) },
        { walletId, assetId: null, sign: 1, native: proceeds },
      ];
  return lines.map((l, i) => ({
    id: `je-${transactionId}-${i}`,
    transactionId,
    walletId: l.walletId ?? null,
    categoryId: null,
    assetId: l.assetId ?? null,
    entrySide: l.sign === 1 ? "DEBIT" : "CREDIT",
    entryRole: "STANDARD",
    amount: l.native,
    signedAmount: l.sign * l.native,
    currencyCode: "IDR",
    exchangeRate: 1,
    baseSignedAmount: l.sign * l.native,
    hlcTimestamp: hlc,
    deviceId: device,
    deletedAt: null,
  }));
}

