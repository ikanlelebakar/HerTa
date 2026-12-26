import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { Pencil, RefreshCw, ShieldAlert, ShieldCheck, Trash2 } from "lucide-react";
import {
  CHAIN_METADATA,
  ONCHAIN_IDS,
  validateOnChainAddress,
  validateRpcUrl,
  type OnChainId,
  type WatchWalletEntry,
} from "@herta/importers-feeds";
import { useHerTa } from "@/lib/store";
import { useT, useTf } from "@/lib/i18n";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

const NONE_WALLET = "__none__";

export function OnChainWatchSettings() {
  const t = useT();
  const tf = useTf();
  const wallets = useHerTa((s) => s.wallets);
  const onChainWallets = useHerTa((s) => s.onChainWallets);
  const onChainRpcConfig = useHerTa((s) => s.onChainRpcConfig);
  const onChainSnapshots = useHerTa((s) => s.onChainSnapshots);
  const onChainSync = useHerTa((s) => s.onChainSync);
  const addWatchWallet = useHerTa((s) => s.addWatchWallet);
  const updateWatchWallet = useHerTa((s) => s.updateWatchWallet);
  const removeWatchWallet = useHerTa((s) => s.removeWatchWallet);
  const setOnChainRpcUrl = useHerTa((s) => s.setOnChainRpcUrl);
  const syncOnChainBalances = useHerTa((s) => s.syncOnChainBalances);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [label, setLabel] = useState("");
  const [chain, setChain] = useState<OnChainId>("ethereum");
  const [address, setAddress] = useState("");
  const [linkedWalletId, setLinkedWalletId] = useState<string>(NONE_WALLET);
  const [rpcUrl, setRpcUrl] = useState(() => onChainRpcConfig.ethereum ?? "");
  const [formError, setFormError] = useState<string | null>(null);

  const activeWallets = wallets.filter((w) => !w.isArchived);
  const snapshotById = useMemo(
    () => new Map(onChainSnapshots.map((s) => [s.watchId, s])),
    [onChainSnapshots],
  );

  const addressCheck = useMemo(() => {
    if (!address.trim()) return null;
    return validateOnChainAddress(address, chain);
  }, [address, chain]);

  const rpcCheck = useMemo(() => validateRpcUrl(rpcUrl), [rpcUrl]);

  const isSecretWarning =
    addressCheck !== null &&
    !addressCheck.ok &&
    (addressCheck.code === "PRIVATE_KEY_DETECTED" || addressCheck.code === "MNEMONIC_DETECTED");

  const handleChainChange = (nextChain: OnChainId) => {
    setChain(nextChain);
    setRpcUrl(onChainRpcConfig[nextChain] ?? "");
    setFormError(null);
  };

  const resetForm = () => {
    setEditingId(null);
    setLabel("");
    setAddress("");
    setLinkedWalletId(NONE_WALLET);
    setFormError(null);
  };

  const handleStartEdit = (entry: WatchWalletEntry) => {
    setEditingId(entry.id);
    setLabel(entry.label);
    setChain(entry.chain);
    setAddress(entry.address);
    setLinkedWalletId(entry.linkedWalletId ?? NONE_WALLET);
    setRpcUrl(onChainRpcConfig[entry.chain] ?? "");
    setFormError(null);
  };

  const handleSubmit = () => {
    setFormError(null);
    const addrRes = validateOnChainAddress(address, chain);
    if (!addrRes.ok) {
      setFormError(addrRes.reason);
      return;
    }
    const rpcRes = validateRpcUrl(rpcUrl);
    if (!rpcRes.ok) {
      setFormError(rpcRes.reason);
      return;
    }
    try {
      setOnChainRpcUrl(chain, rpcRes.normalizedUrl);
      const resolvedLinked = linkedWalletId === NONE_WALLET ? undefined : linkedWalletId;
      if (editingId) {
        updateWatchWallet(editingId, {
          label: label.trim() || `${CHAIN_METADATA[chain].label} Wallet`,
          chain,
          address: addrRes.normalizedAddress,
          linkedWalletId: resolvedLinked,
        });
      } else {
        addWatchWallet({
          label: label.trim() || `${CHAIN_METADATA[chain].label} Wallet`,
          chain,
          address: addrRes.normalizedAddress,
          linkedWalletId: resolvedLinked,
          trackedTokens: [],
        });
      }
      resetForm();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "Could not save watch wallet.");
    }
  };

  const canSave =
    address.trim().length > 0 &&
    Boolean(addressCheck?.ok) &&
    rpcCheck.ok;

  return (
    <Card role="region" aria-label={t("onchainTitle")} className="space-y-4 px-4 py-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="text-sm font-semibold">{t("onchainTitle")}</div>
          <div className="mt-0.5 text-xs text-muted-foreground">{t("onchainHint")}</div>
        </div>
        <Link
          to="/investments"
          className="inline-flex h-8 items-center rounded-md border border-border px-3 text-xs font-medium text-foreground hover:bg-muted"
        >
          {t("onchainOpenInvestments")}
        </Link>
      </div>

      <div className="grid gap-3 md:grid-cols-2">
        <div className="space-y-1.5">
          <label htmlFor="onchain-label" className="label-mono block">
            {t("onchainLabel")}
          </label>
          <Input
            id="onchain-label"
            value={label}
            onChange={(event) => setLabel(event.target.value)}
            placeholder={t("onchainLabelPlaceholder")}
            className="text-xs"
            autoComplete="off"
          />
        </div>

        <div className="space-y-1.5">
          <span className="label-mono block">{t("onchainChain")}</span>
          <Select value={chain} onValueChange={(val) => handleChainChange(val as OnChainId)}>
            <SelectTrigger className="h-9 text-xs" aria-label={t("onchainChain")}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {ONCHAIN_IDS.map((cid) => (
                <SelectItem key={cid} value={cid}>
                  {CHAIN_METADATA[cid].label} ({CHAIN_METADATA[cid].nativeSymbol})
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <div className="space-y-1.5 md:col-span-2">
          <label htmlFor="onchain-address" className="label-mono block">
            {t("onchainAddress")}
          </label>
          <Input
            id="onchain-address"
            value={address}
            onChange={(event) => {
              setAddress(event.target.value);
              setFormError(null);
            }}
            placeholder={t("onchainAddressPlaceholder")}
            className="font-mono text-xs"
            autoComplete="off"
          />
          {addressCheck && !addressCheck.ok && (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-md border border-foreground bg-muted px-3 py-2 text-xs text-foreground"
            >
              <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              <span className={isSecretWarning ? "font-medium" : undefined}>{addressCheck.reason}</span>
            </div>
          )}
        </div>

        <div className="space-y-1.5">
          <span className="label-mono block">{t("onchainLinkedWallet")}</span>
          <Select value={linkedWalletId} onValueChange={setLinkedWalletId}>
            <SelectTrigger className="h-9 text-xs" aria-label={t("onchainLinkedWallet")}>
              <SelectValue placeholder={t("onchainLinkedWalletNone")} />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={NONE_WALLET}>{t("onchainLinkedWalletNone")}</SelectItem>
              {activeWallets.map((w) => (
                <SelectItem key={w.id} value={w.id}>
                  {w.name} ({w.currency})
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <div className="space-y-1.5">
          <label htmlFor="onchain-rpc-url" className="label-mono block">
            {t("onchainCustomRpc")}
          </label>
          <Input
            id="onchain-rpc-url"
            value={rpcUrl}
            onChange={(event) => {
              setRpcUrl(event.target.value);
              setFormError(null);
            }}
            placeholder={t("onchainCustomRpcPlaceholder")}
            className="font-mono text-xs"
            autoComplete="off"
          />
          {!rpcCheck.ok && (
            <p role="alert" className="text-[11px] text-foreground">
              {rpcCheck.reason}
            </p>
          )}
        </div>
      </div>

      {formError && (
        <div role="alert" className="rounded-md border border-border bg-muted/60 px-3 py-2 text-xs text-foreground">
          {formError}
        </div>
      )}

      <div className="flex flex-wrap items-center justify-end gap-2">
        {editingId && (
          <Button type="button" variant="outline" size="sm" onClick={resetForm}>
            {t("cancel")}
          </Button>
        )}
        <Button type="button" size="sm" disabled={!canSave} onClick={handleSubmit}>
          {editingId ? t("onchainUpdateWallet") : t("onchainAddWallet")}
        </Button>
      </div>

      <div className="space-y-2 border-t border-border pt-3">
        {onChainWallets.length === 0 ? (
          <p className="py-2 text-xs text-muted-foreground">{t("onchainNoWallets")}</p>
        ) : (
          onChainWallets.map((entry) => {
            const snap = snapshotById.get(entry.id);
            const linked = entry.linkedWalletId ? wallets.find((w) => w.id === entry.linkedWalletId) : undefined;
            const summaryText = snap
              ? snap.balances
                  .filter((b) => b.isNative || b.quantity > 0)
                  .slice(0, 3)
                  .map((b) => `${b.formattedBalance} ${b.symbol}`)
                  .join(" · ")
              : null;
            return (
              <div
                key={entry.id}
                className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-border bg-muted/30 px-3 py-2.5"
              >
                <div className="min-w-0 flex-1 space-y-0.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-xs font-semibold text-foreground">{entry.label}</span>
                    <span className="rounded border border-border bg-background px-1.5 py-0.5 font-mono text-[10px] uppercase text-muted-foreground">
                      {CHAIN_METADATA[entry.chain].label}
                    </span>
                    {linked && (
                      <span className="text-[11px] text-muted-foreground">
                        {linked.name}
                      </span>
                    )}
                    {snap?.isStale && (
                      <span className="rounded border border-border px-1.5 py-0.5 font-mono text-[10px] uppercase text-muted-foreground">
                        {t("onchainStaleBadge")}
                      </span>
                    )}
                  </div>
                  <div className="truncate font-mono text-[11px] text-muted-foreground">{entry.address}</div>
                  {summaryText && <div className="num text-xs font-medium text-foreground">{summaryText}</div>}
                </div>
                <div className="flex items-center gap-1.5">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    aria-label={`${t("onchainEdit")} ${entry.label}`}
                    onClick={() => handleStartEdit(entry)}
                  >
                    <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                    <span className="sr-only sm:not-sr-only">{t("onchainEdit")}</span>
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    aria-label={`${t("onchainRemove")} ${entry.label}`}
                    onClick={() => removeWatchWallet(entry.id)}
                  >
                    <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                    <span className="sr-only sm:not-sr-only">{t("onchainRemove")}</span>
                  </Button>
                </div>
              </div>
            );
          })
        )}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-3">
        <div className="font-mono text-[10px] text-muted-foreground">
          {onChainSync.lastSyncedAt
            ? tf("lastSynced", { time: new Date(onChainSync.lastSyncedAt).toLocaleTimeString() })
            : t("ibkrNotSynced")}
        </div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={onChainWallets.length === 0 || onChainSync.syncing}
          onClick={() => void syncOnChainBalances({ force: true })}
        >
          <RefreshCw className={`h-3.5 w-3.5 ${onChainSync.syncing ? "animate-spin" : ""}`} aria-hidden="true" />
          {onChainSync.syncing ? t("onchainSyncing") : t("onchainSyncBalances")}
        </Button>
      </div>

      {onChainSync.error && (
        <div role="alert" className="rounded-md border border-border bg-muted/40 px-3 py-2 text-xs text-foreground">
          {onChainSync.error}
        </div>
      )}

      <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
        <ShieldCheck className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        <span>{t("onchainLocalOnlyNote")}</span>
      </div>
    </Card>
  );
}
