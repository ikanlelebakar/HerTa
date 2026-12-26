import { useEffect, useMemo, useState } from "react";
import type { Asset, AssetClass, CurrencyCode } from "@herta/core-engine";
import { findDuplicateAsset, normalizeSymbol, searchSymbolCatalog, type SymbolCatalogEntry } from "@herta/core-engine";
import { useHerTa } from "@/lib/store";
import { useT, useTf } from "@/lib/i18n";
import { marketFetch } from "@/lib/market-transport";
import { resolveValidationError } from "@/lib/validation-errors";
import { FormError } from "@/components/form-error";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";

const CLASSES: { value: AssetClass; label: string }[] = [
  { value: "IDX_STOCK", label: "IDX Stock (1 lot = 100 shares)" },
  { value: "US_STOCK", label: "US Stock" },
  { value: "MUTUAL_FUND", label: "Mutual Fund" },
  { value: "CRYPTO", label: "Crypto" },
  { value: "GOLD", label: "Gold" },
];

/** Register an asset so it can receive trades and a cached valuation price. */
export function AddAssetDialog({
  open,
  onOpenChange,
  onAdded,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onAdded?: (asset: Asset) => void;
}) {
  const t = useT();
  const tf = useTf();
  const addAsset = useHerTa((s) => s.addAsset);
  // Select the stable array; derive in useMemo: an inline selector returning a
  // fresh array makes useSyncExternalStore re-render forever.
  const allWallets = useHerTa((s) => s.wallets);
  const allAssets = useHerTa((s) => s.assets);
  const wallets = useMemo(() => allWallets.filter((w) => !w.archived), [allWallets]);

  const [query, setQuery] = useState("");
  const [name, setName] = useState("");
  const [assetClass, setAssetClass] = useState<AssetClass>("IDX_STOCK");
  const [currencyCode, setCurrencyCode] = useState<CurrencyCode>("IDR");
  const [walletId, setWalletId] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [showList, setShowList] = useState(false);
  const [remote, setRemote] = useState<SymbolCatalogEntry[]>([]);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!open) return;
    setQuery("");
    setName("");
    setAssetClass("IDX_STOCK");
    setCurrencyCode("IDR");
    setWalletId(wallets[0]?.id ?? "");
    setError(null);
    setShowList(false);
    setRemote([]);
    setSubmitting(false);
  }, [open, wallets]);

  // Optional online discovery; offline, rate-limited or blocked requests are silent.
  useEffect(() => {
    if (!open || query.trim().length < 2) {
      setRemote([]);
      return;
    }
    let cancelled = false;
    void marketFetch(`https://api.coingecko.com/api/v3/search?query=${encodeURIComponent(query.trim())}`)
      .then((response) => (response.ok ? response.json() : null))
      .then((json) => {
        if (cancelled || !json || typeof json !== "object") return;
        const coins = (json as { coins?: { symbol?: string; name?: string }[] }).coins ?? [];
        setRemote(coins.slice(0, 5).flatMap((coin) => coin.symbol && coin.name ? [{
          symbol: coin.symbol.toUpperCase(),
          name: coin.name,
          assetClass: "CRYPTO" as AssetClass,
          currencyCode: "USD" as CurrencyCode,
        }] : []));
      })
      .catch(() => undefined);
    return () => { cancelled = true; };
  }, [open, query]);

  const suggestions = useMemo(() => {
    const local = searchSymbolCatalog(query);
    const seen = new Set(local.map((entry) => entry.symbol));
    return [...local, ...remote.filter((entry) => !seen.has(entry.symbol))].slice(0, 12);
  }, [query, remote]);

  const symbol = query.trim().toUpperCase();
  const duplicate = symbol ? findDuplicateAsset(allAssets, symbol, assetClass) : undefined;
  const valid = symbol.length > 0 && !duplicate && !submitting;

  const selectSuggestion = (entry: SymbolCatalogEntry) => {
    setQuery(entry.symbol);
    setName(entry.name);
    setAssetClass(entry.assetClass);
    setCurrencyCode(entry.currencyCode);
    setShowList(false);
    setError(null);
  };

  const save = async () => {
    if (!valid) return;
    setSubmitting(true);
    try {
      const asset = await addAsset({ symbol, name, assetClass, currencyCode, walletId: walletId || undefined });
      onAdded?.(asset);
      onOpenChange(false);
    } catch (e) {
      setError(resolveValidationError(e, t));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t("addAsset")}</DialogTitle>
          <DialogDescription>{allAssets.length === 0 ? t("emptyAssets") : t("addAssetHint")}</DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <FormError message={error} />

          <div className="relative space-y-1.5">
            <label className="text-xs text-muted-foreground" htmlFor="asset-symbol">{t("symbolSearch")}</label>
            <Input
              id="asset-symbol"
              role="combobox"
              aria-label="Symbol"
              aria-expanded={showList && suggestions.length > 0}
              autoComplete="off"
              value={query}
              onFocus={() => setShowList(true)}
              onChange={(event) => {
                setQuery(event.target.value.toUpperCase());
                setShowList(true);
                setError(null);
              }}
              placeholder="BBCA.JK"
            />
            {showList && query.trim().length > 0 && (
              <div role="listbox" aria-label="Symbol suggestions" className="absolute z-50 mt-1 max-h-60 w-full overflow-y-auto rounded-md border border-border bg-card shadow-lg">
                {suggestions.length === 0 ? (
                  <p className="px-3 py-2 text-xs text-muted-foreground">{t("addAssetHint")}</p>
                ) : suggestions.map((entry) => {
                  const added = findDuplicateAsset(allAssets, entry.symbol, entry.assetClass);
                  return (
                    <button
                      type="button"
                      key={`${entry.assetClass}:${entry.symbol}`}
                      role="option"
                      aria-label={`${entry.symbol} — ${entry.name}`}
                      onClick={() => selectSuggestion(entry)}
                      className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-xs hover:bg-muted"
                    >
                      <span className="flex min-w-0 flex-col">
                        <span className="num font-medium">{entry.symbol}</span>
                        <span className="truncate text-muted-foreground">{entry.name}</span>
                      </span>
                      {added ? <span className="shrink-0 rounded-full bg-muted px-2 py-0.5 font-mono text-[9px] uppercase">{t("addedBadge")}</span> : null}
                    </button>
                  );
                })}
              </div>
            )}
            {duplicate && (
              <p role="alert" className="text-xs text-muted-foreground">{tf("assetAlreadyAdded", { symbol: normalizeSymbol(symbol, assetClass) })}</p>
            )}
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <label className="text-xs text-muted-foreground" htmlFor="asset-name">{t("assetName")}</label>
              <Input id="asset-name" value={name} onChange={(event) => setName(event.target.value)} placeholder="Bank Central Asia" />
            </div>
            <div className="space-y-1.5">
              <div className="text-xs text-muted-foreground">Class</div>
              <Select value={assetClass} onValueChange={(value) => setAssetClass(value as AssetClass)}>
                <SelectTrigger aria-label="Class"><SelectValue /></SelectTrigger>
                <SelectContent>
                  {CLASSES.map((entry) => <SelectItem key={entry.value} value={entry.value}>{entry.label}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <div className="text-xs text-muted-foreground">{t("primaryCurrency")}</div>
              <Select value={currencyCode} onValueChange={(value) => setCurrencyCode(value as CurrencyCode)}>
                <SelectTrigger aria-label="Primary Currency"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="IDR">IDR</SelectItem>
                  <SelectItem value="USD">USD</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <div className="text-xs text-muted-foreground">{t("walletLabel")}</div>
              <Select value={walletId || undefined} onValueChange={setWalletId}>
                <SelectTrigger aria-label="Wallet"><SelectValue placeholder="—" /></SelectTrigger>
                <SelectContent>
                  {wallets.map((wallet) => <SelectItem key={wallet.id} value={wallet.id}>{wallet.name}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
          </div>

          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={() => onOpenChange(false)}>{t("cancel")}</Button>
            <Button disabled={!valid} onClick={() => void save()}>{t("add")}</Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
