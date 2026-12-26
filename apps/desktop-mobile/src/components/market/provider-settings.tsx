import { useState } from "react";
import { Eye, EyeOff, RefreshCw } from "lucide-react";
import { PROVIDERS, type MarketDomain, type ProviderDefinition } from "@herta/core-engine";
import { useHerTa } from "@/lib/store";
import { useT, useTf } from "@/lib/i18n";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

const ROUTING: { domain: MarketDomain; label: "routeFx" | "routeCrypto" | "routeStocks" | "routeGold" }[] = [
  { domain: "FX", label: "routeFx" },
  { domain: "CRYPTO", label: "routeCrypto" },
  { domain: "STOCK", label: "routeStocks" },
  { domain: "GOLD", label: "routeGold" },
];

const TIER_LABELS = {
  1: "tier1Label",
  2: "tier2Label",
  3: "tier3Label",
} as const;

export function MarketProviderSettings() {
  const t = useT();
  const tf = useTf();
  const {
    marketSettings, marketSync,
    setProviderEnabled, setApiKey, removeApiKey, setProviderPreference,
    testProviderConnection, syncMarketPrices, setSymbolOverride,
  } = useHerTa();
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [revealed, setRevealed] = useState<Record<string, boolean>>({});
  const [results, setResults] = useState<Record<string, { ok: boolean; message: string }>>({});
  const [testing, setTesting] = useState<string | null>(null);

  const keyOf = (provider: ProviderDefinition) => drafts[provider.id] ?? marketSettings.apiKeys[provider.id] ?? "";
  const syncLabel = marketSync.syncing
    ? t("syncingPrices")
    : marketSync.error
      ? tf("providerError", { message: marketSync.error })
      : marketSync.lastSyncedAt
        ? tf("lastSynced", { time: new Date(marketSync.lastSyncedAt).toLocaleTimeString() })
        : t("offlineCached");

  const runTest = async (provider: ProviderDefinition) => {
    setTesting(provider.id);
    setResults((prev) => ({ ...prev, [provider.id]: { ok: false, message: t("syncingPrices") } }));
    const outcome = await testProviderConnection(provider.id, keyOf(provider));
    setResults((prev) => ({ ...prev, [provider.id]: outcome }));
    setTesting(null);
  };

  return (
    <div className="space-y-5">
      <div className="flex items-center justify-between gap-4">
        <div>
          <div className="text-sm font-semibold">{t("marketDataTitle")}</div>
          <div className="mt-0.5 text-xs text-muted-foreground">{t("marketDataHint")}</div>
        </div>
        <Button
          variant="outline"
          size="sm"
          disabled={marketSync.syncing}
          onClick={() => void syncMarketPrices({ force: true })}
        >
          <RefreshCw className={`h-3.5 w-3.5 ${marketSync.syncing ? "animate-spin" : ""}`} /> {t("syncPrices")}
        </Button>
      </div>
      <div className={`font-mono text-[10px] ${marketSync.error ? "text-foreground" : "text-muted-foreground"}`}>{syncLabel}</div>

      {([1, 2, 3] as const).map((tier) => (
        <div key={tier} className="space-y-2">
          <div className="label-mono">{t(TIER_LABELS[tier])}</div>
          <div className="grid gap-2">
            {PROVIDERS.filter((provider) => provider.tier === tier).map((provider) => {
              const enabled = marketSettings.enabledProviders.includes(provider.id);
              const result = results[provider.id];
              const keyValue = keyOf(provider);
              return (
                <Card key={provider.id} className="flex items-center justify-between gap-4 px-4 py-3">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-medium">{provider.label}</span>
                      <Badge variant="outline">{t(TIER_LABELS[provider.tier])}</Badge>
                    </div>
                    <div className="mt-0.5 font-mono text-[10px] uppercase tracking-wide text-muted-foreground">
                      {provider.domains.join(" · ")}
                      {provider.requiresKey ? ` · ${t("apiKey")}` : ` · ${t("noKeyRequired")}`}
                    </div>
                    {result && (
                      <div className="mt-1 text-xs">
                        {result.ok
                          ? t("connected")
                          : result.message === "API key required"
                            ? t("keyMissing")
                            : result.message}
                      </div>
                    )}
                  </div>
                  {provider.requiresKey ? (
                    <div className="flex shrink-0 items-center gap-2">
                      {provider.id === "ibkr-flex" && (
                        <Input
                          className="w-32 font-mono text-xs"
                          aria-label={t("queryId")}
                          placeholder={t("queryId")}
                          value={marketSettings.symbolOverrides.queryId ?? ""}
                          onChange={(event) => setSymbolOverride("queryId", event.target.value)}
                        />
                      )}
                      <div className="relative">
                        <Input
                          className="w-44 pr-9 font-mono text-xs"
                          type={revealed[provider.id] ? "text" : "password"}
                          value={keyValue}
                          placeholder={t("apiKey")}
                          onChange={(event) => setDrafts((prev) => ({ ...prev, [provider.id]: event.target.value }))}
                        />
                        <button
                          type="button"
                          aria-label="Toggle API key visibility"
                          className="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                          onClick={() => setRevealed((prev) => ({ ...prev, [provider.id]: !prev[provider.id] }))}
                        >
                          {revealed[provider.id] ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                        </button>
                      </div>
                      <Switch checked={enabled} onCheckedChange={(checked) => setProviderEnabled(provider.id, checked)} />
                      <Button variant="outline" size="sm" disabled={testing === provider.id} onClick={() => void runTest(provider)}>
                        {t("testConnection")}
                      </Button>
                      <Button size="sm" onClick={() => setApiKey(provider.id, keyValue.trim())}>{t("saveKey")}</Button>
                      <Button variant="outline" size="sm" onClick={() => {
                        removeApiKey(provider.id);
                        setDrafts((prev) => ({ ...prev, [provider.id]: "" }));
                      }}>{t("removeKey")}</Button>
                    </div>
                  ) : (
                    <Switch checked={enabled} onCheckedChange={(checked) => setProviderEnabled(provider.id, checked)} />
                  )}
                </Card>
              );
            })}
          </div>
        </div>
      ))}

      <div className="space-y-2">
        <div className="label-mono">{t("routing")}</div>
        <div className="grid grid-cols-2 gap-3">
          {ROUTING.map(({ domain, label }) => {
            const value = marketSettings.preferredProviders[domain] ?? "AUTO";
            return (
              <div key={domain} className="space-y-1.5">
                <div className="text-xs text-muted-foreground">{t(label)}</div>
                <Select value={value} onValueChange={(next) => setProviderPreference(domain, next as "AUTO" | typeof value)}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="AUTO">{t("autoFirst")}</SelectItem>
                    {PROVIDERS.filter((provider) => provider.domains.includes(domain)).map((provider) => (
                      <SelectItem key={provider.id} value={provider.id}>{provider.label}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            );
          })}
        </div>
      </div>

      <p className="text-xs text-muted-foreground">{t("keysLocalNote")}</p>
    </div>
  );
}
