import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { X, Settings2, RefreshCw, Plus, FileDown } from "lucide-react";
import {
  IDX_LOT_SIZE,
  calculateTradeOrder,
  formatPercent,
  formatTradeQuantity,
  isLotBasedAssetClass,
  type AssetClass,
  type FractionalTradeMode,
  type TradeValidationErrorCode,
} from "@herta/core-engine";
import { useCurrencyFormat } from "@/lib/currency-format";
import { useHerTa } from "@/lib/store";
import { useT, useTf } from "@/lib/i18n";
import { EmptyState } from "@/components/empty-state";
import { FormError } from "@/components/form-error";
import { resolveValidationError } from "@/lib/validation-errors";
import { AddAssetDialog } from "@/components/investments/add-asset-dialog";
import { OnChainWalletsPanel } from "@/components/investments/onchain-wallets-panel";
import { FormattedCurrency } from "@/components/formatted-currency";
import { usePortfolio } from "@/lib/queries";
import { Card, StatCard } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { AllocationDonut } from "@/components/charts";
import { cn } from "@/lib/utils";

/** IDX quantities are stored in shares (lot × 100); display back in lots. */
function fmtQty(h: { quantity: number; asset: { assetClass: AssetClass } }): string {
  return formatTradeQuantity(h.quantity, h.asset.assetClass);
}

function unitOf(a: { assetClass: AssetClass; symbol: string }, quantity?: number): string {
  if (a.assetClass === "GOLD") return "g";
  if (a.assetClass === "CRYPTO") return a.symbol;
  if (a.assetClass === "IDX_STOCK") {
    const lots = quantity !== undefined ? quantity / IDX_LOT_SIZE : undefined;
    return lots === 1 ? "lot" : "lots";
  }
  return a.assetClass === "MUTUAL_FUND" ? "units" : "sh";
}

export function InvestmentsPage() {
  const { formatCurrency } = useCurrencyFormat();
  const t = useT();
  const tf = useTf();
  const locale = useHerTa((s) => s.locale);
  const { prices, assetClasses, trades, wallets, marketSync } = useHerTa();
  const syncMarketPrices = useHerTa((s) => s.syncMarketPrices);
  const portfolio = usePortfolio();
  const setBuyback = useHerTa((s) => s.setBuybackOverride);
  const recordTrade = useHerTa((s) => s.recordTrade);
  const [priceError, setPriceError] = useState<string | null>(null);
  const [assetOpen, setAssetOpen] = useState(false);
  const [filter, setFilter] = useState<string>("all");
  const [selected, setSelected] = useState<string | null>(null);
  const [trade, setTrade] = useState<{ assetId: string; side: "BUY" | "SELL" } | null>(null);

  const data = portfolio.data!;
  const filters = useMemo(
    () => [
      { key: "all", label: "All Assets", classes: [] as AssetClass[] },
      ...assetClasses.filter((a) => a.enabled).map((a) => ({ key: a.id, label: a.name, classes: a.classes })),
    ],
    [assetClasses],
  );
  const holdings = useMemo(() => {
    const f = filters.find((x) => x.key === filter) ?? filters[0];
    return filter === "all" ? data.holdings : data.holdings.filter((h) => f.classes.includes(h.asset.assetClass));
  }, [data.holdings, filter, filters]);

  const allocation = useMemo(() => {
    const nameOf = (c: string) => ({ IDX_STOCK: "Stocks (IDX & US)", US_STOCK: "Stocks (IDX & US)", CRYPTO: "Crypto", GOLD: "Gold", MUTUAL_FUND: "Mutual Funds" })[c] ?? c;
    const total = data.marketValue || 1;
    const agg = new Map<string, number>();
    for (const h of data.holdings) agg.set(nameOf(h.asset.assetClass), (agg.get(nameOf(h.asset.assetClass)) ?? 0) + h.marketValue);
    return [...agg.entries()].map(([name, value]) => ({ name, value, pct: Math.round((value / total) * 100) })).sort((a, b) => b.value - a.value);
  }, [data]);

  const sel = data.holdings.find((h) => h.asset.id === selected);
  const selTrade = sel ? trade : null;
  const cachedPrice = sel ? prices.find((p) => p.symbol === sel.asset.symbol) : undefined;
  const closedLots = trades.filter((t) => t.tradeSide === "SELL").length;
  const assetTrades = sel ? trades.filter((t) => t.assetId === sel.asset.id).slice(-4).reverse() : [];
  const linkedWallet = sel?.asset.walletId ? wallets.find((w) => w.id === sel.asset.walletId) : undefined;

  return (
    <div className="relative flex w-full min-w-0 flex-col gap-5 p-4 lg:p-6">
      <div className="@container">
        <div className="grid grid-cols-1 gap-3 @sm:grid-cols-2 @2xl:grid-cols-4 lg:gap-4">
          <StatCard label="Total Portfolio Value" value={<FormattedCurrency amount={data.marketValue} notation="compact" />} hint={t("noPriorMonthData")} />
          <StatCard label="Total Cost Basis" value={<FormattedCurrency amount={data.costBasis} notation="compact" />} hint={`${data.holdings.length} assets`} />
          <StatCard label="Unrealized P&L" value={<FormattedCurrency amount={data.unrealizedPnL} notation="compact" showSign />} hint={`${formatPercent(data.costBasis ? data.unrealizedPnL / data.costBasis : 0, locale)} overall`} />
          <StatCard label="Realized P&L (YTD)" value={<FormattedCurrency amount={data.realizedPnL} notation="compact" showSign />} hint={tf("closedLots", { n: closedLots })} />
        </div>
      </div>

      <div className={cn("grid grid-cols-1 gap-4", sel ? "lg:grid-cols-2 xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_360px]" : "md:grid-cols-2")}>
        <Card className="flex flex-col justify-center px-5 py-5">
          <div className="label-mono">Total Portfolio</div>
          <FormattedCurrency amount={data.marketValue} notation="compact" className="mt-3 text-[26px] font-medium tracking-tight" />
        </Card>
        <Card className="px-5 py-5">
          <div className="mb-3 text-sm font-semibold">Asset Allocation</div>
          <AllocationDonut data={allocation} centerLabel="Net Value" centerValue={<FormattedCurrency amount={data.marketValue} notation="compact" />} />
        </Card>
        {sel ? (
          <Card className="relative px-5 py-5">
            <button className="absolute right-4 top-4 cursor-pointer text-muted-foreground hover:text-foreground" onClick={() => setSelected(null)}>
              <X className="h-4 w-4" />
            </button>
            <div className="flex items-baseline gap-2">
              <h3 className="text-base font-semibold">{sel.asset.symbol}</h3>
              <span className="num text-xs text-muted-foreground">{formatPercent(sel.costBasis ? sel.unrealizedPnL / sel.costBasis : 0, locale, 1)}</span>
            </div>
            <div className="num whitespace-nowrap mt-2 text-2xl font-medium">{formatCurrency(sel.price, { locale })}</div>
            <div className="mt-1 font-mono text-[10px] uppercase tracking-wide text-muted-foreground">
              {cachedPrice?.asOf ?? cachedPrice?.updatedAt ?? t("noPriceHistory")}
            </div>

            <div className="mt-4 border-t border-border pt-3">
              <div className="label-mono">Buy / Sell Lots</div>
              <div className="mt-2 space-y-1.5 text-xs">
                {assetTrades.map((tradeRow) => (
                  <div key={tradeRow.id} className="flex items-center justify-between">
                    <span className="font-mono text-[10px] uppercase">{tradeRow.tradeSide}</span>
                    <span className="num text-muted-foreground">
                      {formatTradeQuantity(tradeRow.quantity, sel.asset.assetClass)} {unitOf(sel.asset, tradeRow.quantity)}
                    </span>
                    <span className="num whitespace-nowrap">{formatCurrency(tradeRow.pricePerUnit, { locale })}</span>
                    <span className="text-muted-foreground">{tradeRow.date?.slice(0, 10) ?? "—"}</span>
                  </div>
                ))}
                {assetTrades.length === 0 ? <p className="text-xs text-muted-foreground">{t("noHistory")}</p> : null}
              </div>
            </div>

            {linkedWallet ? (
              <div className="mt-4 border-t border-border pt-3">
                <div className="label-mono">{t("walletLabel")}</div>
                <div className="mt-2 flex justify-between text-xs">
                  <span>{linkedWallet.name}</span>
                  <FormattedCurrency amount={linkedWallet.openingBalance} notation="compact" />
                </div>
              </div>
            ) : null}

            <div className="mt-4 flex gap-2">
              <Button size="sm" className="flex-1" onClick={() => setTrade({ assetId: sel.asset.id, side: "BUY" })}>
                Buy
              </Button>
              <Button size="sm" variant="outline" className="flex-1" onClick={() => setTrade({ assetId: sel.asset.id, side: "SELL" })}>
                Sell
              </Button>
            </div>

            {sel.asset.assetClass === "GOLD" && (
              <div className="mt-4 border-t border-border pt-3">
                <div className="label-mono">Manual Buyback Override (XAU/IDR)</div>
                <input
                  className="num mt-2 w-full rounded-md border border-border bg-background px-2 py-1.5 text-right text-sm outline-none focus:ring-2 focus:ring-ring"
                  key={`${sel.asset.id}-${prices.find((p) => p.symbol === sel.asset.symbol)?.manualOverridePrice ?? ""}`}
                  defaultValue={prices.find((p) => p.symbol === sel.asset.symbol)?.manualOverridePrice ?? sel.asset.manualBuybackPrice ?? ""}
                  onBlur={(e) => {
                    setBuyback(sel.asset.id, Number(e.target.value.replace(/\D/g, "")) || undefined)
                      .catch((err) => setPriceError(resolveValidationError(err, t)));
                  }}
                />
                <FormError message={priceError} className="mt-1" />
                <p className="mt-1 text-[10px] text-muted-foreground">{t("buybackHint")}</p>
              </div>
            )}
            {sel.asset.publicAddress && (
              <div className="mt-3 flex items-center gap-1.5">
                <Badge variant="outline">{sel.asset.publicAddress}</Badge>
              </div>
            )}
          </Card>
        ) : null}
      </div>

      <div className="flex flex-wrap items-center gap-1.5">
        <Button size="sm" className="h-8 shrink-0 whitespace-nowrap rounded-md px-3.5 text-sm" onClick={() => setAssetOpen(true)}><Plus className="h-4 w-4" /> {t("add")}</Button>
        {filters.map((f) => (
          <button
            key={f.key}
            onClick={() => setFilter(f.key)}
            className={cn(
              "shrink-0 cursor-pointer whitespace-nowrap rounded-md px-3.5 py-1.5 text-sm",
              filter === f.key ? "bg-primary font-medium text-primary-foreground" : "text-muted-foreground hover:bg-muted",
            )}
          >
            {f.label}
          </button>
        ))}
        <span className="ml-auto flex items-center gap-1.5 font-mono text-[10px] uppercase tracking-wide text-muted-foreground">
          <Settings2 className="h-3 w-3 shrink-0" /> Manage asset classes in Settings
        </span>
      </div>

      <AddAssetDialog
        open={assetOpen}
        onOpenChange={setAssetOpen}
        onAdded={(asset) => {
          setFilter("all");
          setSelected(asset.id);
        }}
      />

      <Card className="overflow-hidden">
        <div className="overflow-x-auto">
        <table className="w-full min-w-[900px] text-sm">
          <thead>
            <tr className="border-b border-border bg-muted/60 text-left">
              <th className="label-mono px-5 py-3 font-medium">Asset</th>
              <th className="label-mono py-3 font-medium">Class</th>
              <th className="label-mono py-3 text-right font-medium">Qty / Weight</th>
              <th className="label-mono py-3 text-right font-medium">Avg Buy</th>
              <th className="label-mono py-3 text-right font-medium">Market Price</th>
              <th className="label-mono py-3 text-right font-medium">Value</th>
              <th className="label-mono py-3 text-right font-medium">Unrlzd P&L</th>
              <th className="label-mono px-5 py-3 text-right font-medium">Realized P&L</th>
            </tr>
          </thead>
          <tbody>
            {holdings.length === 0 ? (
              <tr>
                <td colSpan={8}>
                  <EmptyState title={t("emptyAssets")} />
                </td>
              </tr>
            ) : null}
            {holdings.map((h) => {
              const pnlPct = h.costBasis ? h.unrealizedPnL / h.costBasis : 0;
              return (
                <tr key={h.asset.id} onClick={() => setSelected(h.asset.id)} className="cursor-pointer border-b border-border/60 last:border-0 hover:bg-muted/40">
                  <td className="px-5 py-3">
                    <span className="flex items-center gap-2 font-medium">
                      <span className="flex h-7 w-7 items-center justify-center rounded bg-muted text-xs font-semibold">{h.asset.symbol.charAt(0)}</span>
                      <span className="truncate">
                        {h.asset.symbol} — {h.asset.name.split("— ")[1] ?? h.asset.name}
                      </span>
                    </span>
                  </td>
                  <td className="py-3 text-muted-foreground">
                    {({ IDX_STOCK: "Stocks IDX", US_STOCK: "Stocks US", CRYPTO: "Crypto", GOLD: "Gold · XAU/IDR", MUTUAL_FUND: "Mutual Funds" } as Record<string, string>)[h.asset.assetClass] ?? h.asset.assetClass}
                  </td>
                  <td className="num py-3 text-right">{fmtQty(h)} {unitOf(h.asset, h.quantity)}</td>
                  <td className="num whitespace-nowrap py-3 text-right text-muted-foreground">{formatCurrency(Math.round(h.avgCost), { locale })}</td>
                  <td className="num whitespace-nowrap py-3 text-right">{formatCurrency(h.price, { locale })}</td>
                  <td className="num whitespace-nowrap py-3 text-right font-medium">{formatCurrency(h.marketValue, { locale })}</td>
                  <td className="num py-3 text-right">
                    {h.unrealizedPnL > 0 ? "↗" : h.unrealizedPnL < 0 ? "↘" : "→"} {formatPercent(pnlPct, locale)}
                  </td>
                  <td className="num whitespace-nowrap px-5 py-3 text-right">{formatCurrency(h.realizedPnL, { locale, showSign: h.realizedPnL > 0 })}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
        </div>
      </Card>

      {selTrade && (
        <TradeModal
          side={selTrade.side}
          symbol={sel!.asset.symbol}
          assetClass={sel!.asset.assetClass}
          heldQuantity={sel!.quantity}
          initialPrice={sel!.price}
          onClose={() => setTrade(null)}
          onSave={async (qty, price, fee) => {
            await recordTrade({
              assetId: sel!.asset.id,
              side: selTrade.side,
              quantity: qty,
              pricePerUnit: price,
              fee,
              feeAmount: fee,
              date: new Date().toISOString().slice(0, 10),
              cashWalletId: sel!.asset.walletId,
            });
            setTrade(null);
          }}
        />
      )}

      <OnChainWalletsPanel />

      <div className="flex flex-wrap items-center gap-2">
        <Button variant="outline" disabled={marketSync.syncing} onClick={() => void syncMarketPrices({ force: true })}>
          <RefreshCw className={`h-4 w-4 ${marketSync.syncing ? "animate-spin" : ""}`} /> {t("syncPrices")}
        </Button>
        <Link
          to="/smart-import?mode=ibkr"
          className="inline-flex h-9 items-center gap-1.5 rounded-md border border-border px-3 text-sm font-medium text-foreground hover:bg-muted"
        >
          <FileDown className="h-4 w-4" aria-hidden="true" /> {t("ibkrSyncLink")}
        </Link>
        <span className="font-mono text-[10px] text-muted-foreground">
          {marketSync.syncing
            ? t("syncingPrices")
            : marketSync.error
              ? tf("providerError", { message: marketSync.error })
              : marketSync.lastSyncedAt
                ? tf("lastSynced", { time: new Date(marketSync.lastSyncedAt).toLocaleTimeString() })
                : t("offlineCached")}
        </span>
      </div>
    </div>
  );
}

function parseDecimalInput(raw: string): number {
  const cleaned = raw.trim().replace(/,/g, "");
  if (!cleaned) return Number.NaN;
  return Number(cleaned);
}

function parseWholeIdrInput(raw: string): number {
  const digits = raw.replace(/[^\d.-]/g, "");
  if (!digits) return Number.NaN;
  return Number(digits);
}

function tradeErrorMessage(code: TradeValidationErrorCode, t: ReturnType<typeof useT>): string {
  switch (code) {
    case "INVALID_LOTS":
      return t("errorInvalidLots");
    case "INVALID_PRICE":
      return t("errorInvalidTradePrice");
    case "INVALID_FEE":
      return t("errorInvalidTradeFee");
    case "INSUFFICIENT_HOLDING":
      return t("errorInsufficientHolding");
    case "NEGATIVE_PROCEEDS":
      return t("errorNegativeProceeds");
    case "INVALID_AMOUNT":
    case "INVALID_UNITS":
      return t("errorInvalidAmount");
  }
}

function TradeModal({
  side,
  symbol,
  assetClass,
  heldQuantity,
  initialPrice,
  onClose,
  onSave,
}: {
  side: "BUY" | "SELL";
  symbol: string;
  assetClass: AssetClass;
  heldQuantity: number;
  initialPrice: number;
  onClose: () => void;
  onSave: (qty: number, price: number, fee: number) => Promise<void>;
}) {
  const locale = useHerTa((s) => s.locale);
  const t = useT();
  const { formatCurrency } = useCurrencyFormat();
  const lotBased = isLotBasedAssetClass(assetClass);
  const [mode, setMode] = useState<FractionalTradeMode>("AMOUNT");
  const [lotsInput, setLotsInput] = useState("1");
  const [amountInput, setAmountInput] = useState("");
  const [unitsInput, setUnitsInput] = useState("");
  const [priceInput, setPriceInput] = useState(initialPrice > 0 ? String(initialPrice) : "");
  const [feeInput, setFeeInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  const parsedLots = parseDecimalInput(lotsInput);
  const parsedAmount = parseWholeIdrInput(amountInput);
  const parsedUnits = parseDecimalInput(unitsInput);
  const parsedPrice = parseWholeIdrInput(priceInput);
  const parsedFee = feeInput.trim() === "" ? 0 : parseWholeIdrInput(feeInput);

  const calc = useMemo(
    () =>
      calculateTradeOrder({
        assetClass,
        side,
        lots: lotBased ? parsedLots : undefined,
        mode: lotBased ? undefined : mode,
        amount: !lotBased && mode === "AMOUNT" ? parsedAmount : undefined,
        units: !lotBased && mode === "UNITS" ? parsedUnits : undefined,
        pricePerUnit: parsedPrice,
        fee: parsedFee,
        heldQuantity: side === "SELL" ? heldQuantity : undefined,
      }),
    [assetClass, side, lotBased, parsedLots, mode, parsedAmount, parsedUnits, parsedPrice, parsedFee, heldQuantity],
  );

  // Show inline validation when a user enters an invalid non-empty value (avoid flashing errors on blank initial fields).
  const inlineError = useMemo(() => {
    if (calc.ok) return null;
    if (calc.code === "INVALID_LOTS" && lotsInput.trim() !== "") return tradeErrorMessage(calc.code, t);
    if (calc.code === "INVALID_PRICE" && priceInput.trim() !== "") return tradeErrorMessage(calc.code, t);
    if (calc.code === "INVALID_AMOUNT" && amountInput.trim() !== "") return tradeErrorMessage(calc.code, t);
    if (calc.code === "INVALID_UNITS" && unitsInput.trim() !== "") return tradeErrorMessage(calc.code, t);
    if (calc.code === "INVALID_FEE" && feeInput.trim() !== "") return tradeErrorMessage(calc.code, t);
    if (calc.code === "INSUFFICIENT_HOLDING" || calc.code === "NEGATIVE_PROCEEDS") return tradeErrorMessage(calc.code, t);
    return null;
  }, [calc, lotsInput, priceInput, amountInput, unitsInput, feeInput, t]);

  const displayedError = submitError ?? inlineError;
  const assetUnitLabel = unitOf({ assetClass, symbol });

  const save = async () => {
    if (!calc.ok) {
      setSubmitError(tradeErrorMessage(calc.code, t));
      return;
    }
    setBusy(true);
    setSubmitError(null);
    try {
      await onSave(calc.quantity, calc.pricePerUnit, calc.fee);
    } catch (e) {
      setSubmitError(resolveValidationError(e, t));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[80] flex items-center justify-center bg-foreground/25 p-4">
      <div
        role="dialog"
        aria-modal="true"
        aria-label={`Record Trade — ${symbol}`}
        className="w-full max-w-[440px] max-h-[90vh] overflow-y-auto rounded-xl border border-border bg-card p-6 shadow-2xl"
      >
        <div className="flex items-start justify-between">
          <h2 className="text-base font-semibold">Record Trade — {symbol}</h2>
          <button type="button" aria-label={t("cancel")} onClick={onClose} className="cursor-pointer text-muted-foreground hover:text-foreground">
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="mt-3"><FormError message={displayedError} /></div>

        <div className="mt-3 grid grid-cols-2 gap-1 rounded-md bg-muted p-1">
          <div className={cn("rounded-sm py-1.5 text-center text-sm font-medium", side === "BUY" ? "bg-primary text-primary-foreground" : "text-muted-foreground")}>{side}</div>
          <div className="py-1.5 text-center text-xs text-muted-foreground">
            {side === "SELL"
              ? `${t("tradeHeldBalance")}: ${formatTradeQuantity(heldQuantity, assetClass)} ${unitOf({ assetClass, symbol }, heldQuantity)}`
              : "Proceeds → Investment Envelope on sale"}
          </div>
        </div>

        {lotBased ? (
          <div className="mt-4">
            <div className="flex items-baseline justify-between">
              <label htmlFor="trade-lots" className="label-mono block">{t("tradeLotsLabel")}</label>
              <span className="font-mono text-[10px] text-muted-foreground">{t("tradeLotsHint")}</span>
            </div>
            <input
              id="trade-lots"
              type="text"
              inputMode="numeric"
              value={lotsInput}
              onChange={(e) => {
                setLotsInput(e.target.value);
                setSubmitError(null);
              }}
              placeholder="1"
              className="num mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-right text-sm outline-none focus:ring-2 focus:ring-ring"
            />
          </div>
        ) : (
          <div className="mt-4">
            <div role="group" aria-label="Trade input mode" className="grid grid-cols-2 gap-1 rounded-md bg-muted p-1">
              <button
                type="button"
                aria-pressed={mode === "AMOUNT"}
                onClick={() => {
                  setMode("AMOUNT");
                  setSubmitError(null);
                }}
                className={cn(
                  "cursor-pointer rounded-sm py-1.5 text-xs font-medium transition-colors",
                  mode === "AMOUNT" ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground",
                )}
              >
                {t("tradeByAmount")}
              </button>
              <button
                type="button"
                aria-pressed={mode === "UNITS"}
                onClick={() => {
                  setMode("UNITS");
                  setSubmitError(null);
                }}
                className={cn(
                  "cursor-pointer rounded-sm py-1.5 text-xs font-medium transition-colors",
                  mode === "UNITS" ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground",
                )}
              >
                {t("tradeByUnits")}
              </button>
            </div>

            {mode === "AMOUNT" ? (
              <div className="mt-3">
                <label htmlFor="trade-amount" className="label-mono block">{t("tradeAmountLabel")}</label>
                <input
                  id="trade-amount"
                  type="text"
                  inputMode="numeric"
                  value={amountInput}
                  onChange={(e) => {
                    setAmountInput(e.target.value);
                    setSubmitError(null);
                  }}
                  placeholder="1000000"
                  className="num mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-right text-sm outline-none focus:ring-2 focus:ring-ring"
                />
              </div>
            ) : (
              <div className="mt-3">
                <label htmlFor="trade-units" className="label-mono block">{t("tradeUnitsLabel")} ({assetUnitLabel})</label>
                <input
                  id="trade-units"
                  type="text"
                  inputMode="decimal"
                  value={unitsInput}
                  onChange={(e) => {
                    setUnitsInput(e.target.value);
                    setSubmitError(null);
                  }}
                  placeholder="0.002"
                  className="num mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-right text-sm outline-none focus:ring-2 focus:ring-ring"
                />
              </div>
            )}
          </div>
        )}

        <div className="mt-3">
          <label htmlFor="trade-price" className="label-mono block">
            {lotBased ? t("tradePricePerShare") : t("tradePricePerUnit")}
          </label>
          <input
            id="trade-price"
            type="text"
            inputMode="numeric"
            value={priceInput}
            onChange={(e) => {
              setPriceInput(e.target.value);
              setSubmitError(null);
            }}
            placeholder="0"
            className="num mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-right text-sm outline-none focus:ring-2 focus:ring-ring"
          />
        </div>

        <div className="mt-3">
          <label htmlFor="trade-fee" className="label-mono block">{t("tradeFeeLabel")}</label>
          <input
            id="trade-fee"
            type="text"
            inputMode="numeric"
            value={feeInput}
            onChange={(e) => {
              setFeeInput(e.target.value);
              setSubmitError(null);
            }}
            placeholder="0"
            className="num mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-right text-sm outline-none focus:ring-2 focus:ring-ring"
          />
        </div>

        <div className="mt-4 space-y-1.5 rounded-md border border-border bg-muted/40 px-3 py-2.5 text-xs">
          {lotBased ? (
            <>
              <div className="flex items-center justify-between">
                <span className="text-muted-foreground">{t("tradePreviewShares")}</span>
                <span className="num font-medium">{calc.ok ? `${calc.quantity.toLocaleString("en-US")} shares` : "—"}</span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-muted-foreground">{t("tradePreviewSubtotal")}</span>
                <span className="num whitespace-nowrap">{calc.ok ? formatCurrency(calc.subtotal, { locale }) : "—"}</span>
              </div>
            </>
          ) : (
            <div className="flex items-center justify-between">
              <span className="text-muted-foreground">{t("tradePreviewUnits")}</span>
              <span className="num font-medium">{calc.ok ? `${formatTradeQuantity(calc.quantity, assetClass)} ${assetUnitLabel}` : "—"}</span>
            </div>
          )}
          <div className="flex items-center justify-between border-t border-border pt-1.5 text-sm">
            <span className="text-muted-foreground">
              {side === "BUY" ? t("tradePreviewTotalCost") : t("tradePreviewNetProceeds")}
            </span>
            <span className="num whitespace-nowrap font-semibold">
              {calc.ok ? formatCurrency(calc.totalCashImpact, { locale }) : "—"}
            </span>
          </div>
        </div>

        <div className="mt-4 grid grid-cols-2 gap-2">
          <Button type="button" variant="outline" onClick={onClose}>
            {t("cancel")}
          </Button>
          <Button type="button" disabled={!calc.ok || busy} onClick={() => void save()}>
            Record {side}
          </Button>
        </div>
      </div>
    </div>
  );
}
