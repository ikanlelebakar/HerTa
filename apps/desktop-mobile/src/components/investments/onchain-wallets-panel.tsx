import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { RefreshCw, Settings2, Wallet } from "lucide-react";
import { formatTradeQuantity } from "@herta/core-engine";
import { CHAIN_METADATA, type OnChainReconciliationRow, type ReconciliationStatus } from "@herta/importers-feeds";
import { useHerTa } from "@/lib/store";
import { useOnChainReconciliation, useReconcileOnChainPosition } from "@/lib/queries";
import { useCurrencyFormat } from "@/lib/currency-format";
import { useT, useTf } from "@/lib/i18n";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { cn } from "@/lib/utils";

function statusLabel(status: ReconciliationStatus, t: ReturnType<typeof useT>): string {
  switch (status) {
    case "MATCHED":
      return t("onchainStatusMatched");
    case "DRIFT_POSITIVE":
      return t("onchainStatusDriftPositive");
    case "DRIFT_NEGATIVE":
      return t("onchainStatusDriftNegative");
    case "UNTRACKED_ASSET":
      return t("onchainStatusUntracked");
  }
}

export function OnChainWalletsPanel() {
  const t = useT();
  const tf = useTf();
  const locale = useHerTa((s) => s.locale);
  const { formatCurrency } = useCurrencyFormat();
  const wallets = useHerTa((s) => s.wallets);
  const onChainWallets = useHerTa((s) => s.onChainWallets);
  const onChainSnapshots = useHerTa((s) => s.onChainSnapshots);
  const onChainSync = useHerTa((s) => s.onChainSync);
  const syncOnChainBalances = useHerTa((s) => s.syncOnChainBalances);

  const reconciliationRows = useOnChainReconciliation();
  const reconcileMutation = useReconcileOnChainPosition();

  const [activeRow, setActiveRow] = useState<OnChainReconciliationRow | null>(null);
  const [side, setSide] = useState<"BUY" | "DIVIDEND_UNIT" | "SELL">("BUY");
  const [unitPriceInput, setUnitPriceInput] = useState("0");
  const [targetWalletId, setTargetWalletId] = useState("");
  const [dialogError, setDialogError] = useState<string | null>(null);
  const [successNote, setSuccessNote] = useState<string | null>(null);

  const activeWallets = useMemo(() => wallets.filter((w) => !w.isArchived), [wallets]);
  const snapshotById = useMemo(
    () => new Map(onChainSnapshots.map((s) => [s.watchId, s])),
    [onChainSnapshots],
  );

  const openReconcile = (row: OnChainReconciliationRow) => {
    const defaultSide = row.status === "DRIFT_NEGATIVE" ? "SELL" : "BUY";
    const preferredWallet =
      row.linkedWalletId ||
      activeWallets.find((w) => w.typeId === "wt-broker" || w.typeId === "wt-crypto")?.id ||
      activeWallets[0]?.id ||
      "";
    setActiveRow(row);
    setSide(defaultSide);
    setUnitPriceInput(row.cachedUnitPriceBase > 0 ? String(Math.round(row.cachedUnitPriceBase)) : "0");
    setTargetWalletId(preferredWallet);
    setDialogError(null);
  };

  const handleConfirmReconcile = async () => {
    if (!activeRow) return;
    setDialogError(null);
    const cleaned = unitPriceInput.trim().replace(/[^\d.]/g, "");
    const parsedPrice = cleaned === "" ? 0 : Number(cleaned);
    if (!Number.isFinite(parsedPrice) || parsedPrice < 0) {
      setDialogError("Unit price basis must be zero or a positive number.");
      return;
    }
    if (!targetWalletId) {
      setDialogError("Select a target crypto or investment wallet before reconciling.");
      return;
    }
    try {
      await reconcileMutation.mutateAsync({
        chain: activeRow.chain,
        symbol: activeRow.symbol,
        assetName: activeRow.name,
        side,
        quantity: activeRow.absDeltaQty,
        unitPriceBase: Math.round(parsedPrice),
        walletId: targetWalletId,
        publicAddress: activeRow.contractAddress ?? undefined,
      });
      setSuccessNote(
        tf("onchainReconcileDone", {
          symbol: activeRow.symbol,
          qty: formatTradeQuantity(activeRow.absDeltaQty, "CRYPTO"),
        }),
      );
      setActiveRow(null);
    } catch (err) {
      setDialogError(err instanceof Error ? err.message : "Could not reconcile position.");
    }
  };

  const parsedPreviewPrice = Number(unitPriceInput.trim().replace(/[^\d.]/g, "")) || 0;

  return (
    <div className="space-y-4">
      <Card className="overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border bg-muted/40 px-5 py-3">
          <div>
            <div className="text-sm font-semibold">{t("onchainTitle")}</div>
            <div className="mt-0.5 text-xs text-muted-foreground">{t("onchainReconcileHint")}</div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={onChainWallets.length === 0 || onChainSync.syncing}
              onClick={() => void syncOnChainBalances({ force: true })}
            >
              <RefreshCw className={`h-3.5 w-3.5 ${onChainSync.syncing ? "animate-spin" : ""}`} aria-hidden="true" />
              {onChainSync.syncing ? t("onchainSyncing") : t("onchainSyncButton")}
            </Button>
            <Link
              to="/settings"
              className="inline-flex h-8 items-center gap-1.5 rounded-md border border-border px-3 text-xs font-medium text-foreground hover:bg-muted"
            >
              <Settings2 className="h-3.5 w-3.5" aria-hidden="true" />
              {t("onchainManageSettings")}
            </Link>
          </div>
        </div>

        {onChainSync.error && (
          <div role="alert" className="border-b border-border bg-muted/50 px-5 py-2.5 text-xs text-foreground">
            {onChainSync.error}
          </div>
        )}

        {successNote && (
          <div className="border-b border-border bg-muted/30 px-5 py-2.5 text-xs text-foreground">
            {successNote}
          </div>
        )}

        {onChainWallets.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-2 px-5 py-8 text-center">
            <Wallet className="h-5 w-5 text-muted-foreground" aria-hidden="true" />
            <p className="text-xs text-muted-foreground">{t("onchainNoWallets")}</p>
            <Link
              to="/settings"
              className="mt-1 inline-flex h-8 items-center rounded-md border border-border px-3 text-xs font-medium text-foreground hover:bg-muted"
            >
              {t("onchainManageSettings")}
            </Link>
          </div>
        ) : (
          <div className="space-y-4 p-5">
            <div className="grid gap-3 md:grid-cols-2">
              {onChainWallets.map((entry) => {
                const snap = snapshotById.get(entry.id);
                return (
                  <div key={entry.id} className="rounded-lg border border-border bg-muted/20 p-3.5">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0">
                        <span className="truncate text-sm font-medium">{entry.label}</span>
                        <span className="rounded border border-border bg-background px-1.5 py-0.5 font-mono text-[10px] uppercase text-muted-foreground">
                          {CHAIN_METADATA[entry.chain].label}
                        </span>
                      </div>
                      {snap?.isStale && (
                        <span className="rounded border border-border px-1.5 py-0.5 font-mono text-[10px] uppercase text-muted-foreground">
                          {t("onchainStaleBadge")}
                        </span>
                      )}
                    </div>
                    <div className="mt-1 truncate font-mono text-[11px] text-muted-foreground">{entry.address}</div>
                    {!snap ? (
                      <div className="mt-2.5 text-xs text-muted-foreground">{t("onchainNoBalances")}</div>
                    ) : (
                      <div className="mt-2.5 space-y-1 border-t border-border/60 pt-2">
                        {snap.balances.map((bal) => (
                          <div key={`${entry.id}-${bal.symbol}-${bal.contractAddress ?? "native"}`} className="flex items-center justify-between text-xs">
                            <span className="text-muted-foreground">{bal.symbol}</span>
                            <span className="num font-medium text-foreground">
                              {bal.formattedBalance} {bal.symbol}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>

            {reconciliationRows.length > 0 && (
              <div className="overflow-hidden rounded-lg border border-border">
                <div className="border-b border-border bg-muted/40 px-4 py-2 text-xs font-semibold">
                  {t("onchainReconcileTitle")}
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[640px] text-xs">
                    <thead>
                      <tr className="border-b border-border text-left">
                        <th className="label-mono px-4 py-2 font-medium">Asset</th>
                        <th className="label-mono py-2 font-medium">{t("onchainChain")}</th>
                        <th className="label-mono py-2 text-right font-medium">{t("onchainColOnChain")}</th>
                        <th className="label-mono py-2 text-right font-medium">{t("onchainColLedger")}</th>
                        <th className="label-mono py-2 text-right font-medium">{t("onchainColDelta")}</th>
                        <th className="label-mono py-2 font-medium">{t("siStatus")}</th>
                        <th className="label-mono px-4 py-2 text-right font-medium">Action</th>
                      </tr>
                    </thead>
                    <tbody>
                      {reconciliationRows.map((row) => (
                        <tr key={row.id} className="border-b border-border/60 last:border-0">
                          <td className="px-4 py-2.5 font-medium">
                            {row.symbol}
                            <span className="ml-1.5 text-muted-foreground font-normal">{row.name}</span>
                          </td>
                          <td className="py-2.5 font-mono text-[10px] uppercase text-muted-foreground">
                            {row.chains.map((c) => CHAIN_METADATA[c].label).join(", ")}
                          </td>
                          <td className="num py-2.5 text-right">{row.onChainFormatted}</td>
                          <td className="num py-2.5 text-right text-muted-foreground">
                            {formatTradeQuantity(row.ledgerQty, "CRYPTO")}
                          </td>
                          <td className="num py-2.5 text-right font-medium">
                            {row.deltaQty > 0 ? "+" : ""}
                            {formatTradeQuantity(row.deltaQty, "CRYPTO")}
                          </td>
                          <td className="py-2.5">
                            <span
                              className={cn(
                                "rounded-full px-2 py-0.5 font-mono text-[10px] uppercase",
                                row.status === "MATCHED"
                                  ? "bg-muted text-muted-foreground"
                                  : "bg-foreground text-background",
                              )}
                            >
                              {statusLabel(row.status, t)}
                            </span>
                          </td>
                          <td className="px-4 py-2.5 text-right">
                            <Button
                              type="button"
                              size="sm"
                              variant={row.status === "MATCHED" ? "outline" : "default"}
                              disabled={row.status === "MATCHED"}
                              aria-label={`${t("onchainReconcileAction")} ${row.symbol}`}
                              onClick={() => openReconcile(row)}
                            >
                              {t("onchainReconcileAction")}
                            </Button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </div>
        )}
      </Card>

      <Dialog open={Boolean(activeRow)} onOpenChange={(open) => { if (!open) setActiveRow(null); }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {t("onchainReconcileDialogTitle")}: {activeRow?.symbol}
            </DialogTitle>
            <DialogDescription>{t("onchainReconcileDialogDesc")}</DialogDescription>
          </DialogHeader>

          {activeRow && (
            <div className="space-y-4">
              <div className="grid grid-cols-3 gap-2 rounded-md border border-border bg-muted/40 p-3 text-xs">
                <div>
                  <div className="label-mono text-[10px] text-muted-foreground">{t("onchainColOnChain")}</div>
                  <div className="num mt-1 font-medium">{activeRow.onChainFormatted}</div>
                </div>
                <div>
                  <div className="label-mono text-[10px] text-muted-foreground">{t("onchainColLedger")}</div>
                  <div className="num mt-1 font-medium">{formatTradeQuantity(activeRow.ledgerQty, "CRYPTO")}</div>
                </div>
                <div>
                  <div className="label-mono text-[10px] text-muted-foreground">{t("onchainColDelta")}</div>
                  <div className="num mt-1 font-semibold">
                    {activeRow.deltaQty > 0 ? "+" : ""}
                    {formatTradeQuantity(activeRow.deltaQty, "CRYPTO")}
                  </div>
                </div>
              </div>

              {activeRow.status === "UNTRACKED_ASSET" && (
                <div className="rounded-md border border-border bg-muted/30 px-3 py-2 text-xs text-muted-foreground">
                  {tf("onchainAutoRegisterNote", { symbol: activeRow.symbol })}
                </div>
              )}

              <div className="space-y-1.5">
                <span className="label-mono block">{t("onchainReconcileSide")}</span>
                <Select value={side} onValueChange={(v) => setSide(v as "BUY" | "DIVIDEND_UNIT" | "SELL")}>
                  <SelectTrigger className="h-9 text-xs" aria-label={t("onchainReconcileSide")}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {activeRow.status === "DRIFT_NEGATIVE" ? (
                      <SelectItem value="SELL">{t("onchainSideSell")}</SelectItem>
                    ) : (
                      <>
                        <SelectItem value="BUY">{t("onchainSideBuy")}</SelectItem>
                        <SelectItem value="DIVIDEND_UNIT">{t("onchainSideDividendUnit")}</SelectItem>
                      </>
                    )}
                  </SelectContent>
                </Select>
              </div>

              <div className="space-y-1.5">
                <label htmlFor="reconcile-unit-price" className="label-mono block">
                  {t("onchainUnitPrice")}
                </label>
                <Input
                  id="reconcile-unit-price"
                  type="text"
                  inputMode="numeric"
                  className="num text-right text-xs"
                  value={unitPriceInput}
                  onChange={(event) => {
                    setUnitPriceInput(event.target.value);
                    setDialogError(null);
                  }}
                />
                <p className="text-[11px] text-muted-foreground">{t("onchainUnitPriceHint")}</p>
              </div>

              <div className="space-y-1.5">
                <span className="label-mono block">{t("onchainReconcileWallet")}</span>
                <Select value={targetWalletId} onValueChange={setTargetWalletId}>
                  <SelectTrigger className="h-9 text-xs" aria-label={t("onchainReconcileWallet")}>
                    <SelectValue placeholder={t("ibkrSelectWallet")} />
                  </SelectTrigger>
                  <SelectContent>
                    {activeWallets.map((w) => (
                      <SelectItem key={w.id} value={w.id}>
                        {w.name} ({w.currency})
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <div className="flex items-center justify-between rounded-md border border-border bg-muted/40 px-3 py-2 text-xs">
                <span className="text-muted-foreground">{t("tradePreviewSubtotal")}</span>
                <span className="num font-semibold">
                  {formatCurrency(Math.round(activeRow.absDeltaQty * parsedPreviewPrice), { locale })}
                </span>
              </div>

              {dialogError && (
                <div role="alert" className="rounded-md border border-border bg-muted/60 px-3 py-2 text-xs text-foreground">
                  {dialogError}
                </div>
              )}

              <div className="flex justify-end gap-2">
                <Button type="button" variant="outline" size="sm" onClick={() => setActiveRow(null)}>
                  {t("cancel")}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  disabled={!targetWalletId || reconcileMutation.isPending}
                  onClick={() => void handleConfirmReconcile()}
                >
                  {reconcileMutation.isPending ? t("onchainReconciling") : t("onchainConfirmReconcile")}
                </Button>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
