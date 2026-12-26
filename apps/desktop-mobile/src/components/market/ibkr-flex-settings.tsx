import { useState } from "react";
import { Link } from "react-router-dom";
import { Eye, EyeOff, RefreshCw, ShieldCheck } from "lucide-react";
import { useHerTa } from "@/lib/store";
import { useT, useTf } from "@/lib/i18n";
import type { IbkrHostPreference } from "@/lib/ibkr-sync";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

export function IbkrFlexSettings() {
  const t = useT();
  const tf = useTf();
  const ibkrConfig = useHerTa((s) => s.ibkrConfig);
  const ibkrSync = useHerTa((s) => s.ibkrSync);
  const wallets = useHerTa((s) => s.wallets);
  const saveIbkrConfig = useHerTa((s) => s.saveIbkrConfig);
  const clearIbkrConfig = useHerTa((s) => s.clearIbkrConfig);
  const testIbkrConnection = useHerTa((s) => s.testIbkrConnection);

  const [token, setToken] = useState(ibkrConfig.token);
  const [queryId, setQueryId] = useState(ibkrConfig.queryId);
  const [defaultWalletId, setDefaultWalletId] = useState(ibkrConfig.defaultWalletId);
  const [host, setHost] = useState<IbkrHostPreference>(ibkrConfig.host);
  const [revealed, setRevealed] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  const activeWallets = wallets.filter((w) => !w.isArchived);

  const handleSave = () => {
    saveIbkrConfig({
      token: token.trim(),
      queryId: queryId.trim(),
      defaultWalletId,
      host,
    });
    setStatusMessage(t("synced"));
  };

  const handleClear = () => {
    clearIbkrConfig();
    setToken("");
    setQueryId("");
    setDefaultWalletId("");
    setHost("ndcdyn");
    setStatusMessage(null);
  };

  const handleTest = async () => {
    saveIbkrConfig({
      token: token.trim(),
      queryId: queryId.trim(),
      defaultWalletId,
      host,
    });
    setStatusMessage(t("ibkrTesting"));
    const outcome = await testIbkrConnection();
    setStatusMessage(outcome.message);
  };

  return (
    <Card role="region" aria-label={t("ibkrTitle")} className="space-y-4 px-4 py-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="text-sm font-semibold">{t("ibkrTitle")}</div>
          <div className="mt-0.5 text-xs text-muted-foreground">{t("ibkrHint")}</div>
        </div>
        <Link
          to="/smart-import?mode=ibkr"
          className="inline-flex h-8 items-center rounded-md border border-border px-3 text-xs font-medium text-foreground hover:bg-muted"
        >
          {t("ibkrOpenImport")}
        </Link>
      </div>

      <div className="grid gap-3 md:grid-cols-2">
        <div className="space-y-1.5">
          <label htmlFor="ibkr-flex-token" className="label-mono block">
            {t("ibkrToken")}
          </label>
          <div className="relative">
            <Input
              id="ibkr-flex-token"
              type={revealed ? "text" : "password"}
              value={token}
              onChange={(event) => setToken(event.target.value)}
              placeholder={t("ibkrTokenPlaceholder")}
              className="pr-9 font-mono text-xs"
              autoComplete="off"
            />
            <button
              type="button"
              aria-label={revealed ? "Hide Flex Token" : "Reveal Flex Token"}
              onClick={() => setRevealed((prev) => !prev)}
              className="absolute right-2 top-1/2 -translate-y-1/2 cursor-pointer text-muted-foreground hover:text-foreground"
            >
              {revealed ? <EyeOff className="h-3.5 w-3.5" aria-hidden="true" /> : <Eye className="h-3.5 w-3.5" aria-hidden="true" />}
            </button>
          </div>
        </div>

        <div className="space-y-1.5">
          <label htmlFor="ibkr-flex-query-id" className="label-mono block">
            {t("ibkrQueryId")}
          </label>
          <Input
            id="ibkr-flex-query-id"
            value={queryId}
            onChange={(event) => setQueryId(event.target.value)}
            placeholder={t("ibkrQueryIdPlaceholder")}
            className="num font-mono text-xs"
            autoComplete="off"
          />
        </div>

        <div className="space-y-1.5">
          <span className="label-mono block">{t("ibkrDefaultWallet")}</span>
          <Select value={defaultWalletId} onValueChange={setDefaultWalletId}>
            <SelectTrigger className="h-9 text-xs" aria-label={t("ibkrDefaultWallet")}>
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

        <div className="space-y-1.5">
          <span className="label-mono block">{t("ibkrHost")}</span>
          <Select value={host} onValueChange={(val) => setHost(val as IbkrHostPreference)}>
            <SelectTrigger className="h-9 font-mono text-xs" aria-label={t("ibkrHost")}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="ndcdyn">ndcdyn.interactivebrokers.com</SelectItem>
              <SelectItem value="gdcdyn">gdcdyn.interactivebrokers.com</SelectItem>
            </SelectContent>
          </Select>
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-3">
        <div className="font-mono text-[10px] text-muted-foreground">
          {ibkrSync.lastSyncedAt
            ? tf("lastSynced", { time: new Date(ibkrSync.lastSyncedAt).toLocaleTimeString() })
            : t("ibkrNotSynced")}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button type="button" variant="outline" size="sm" onClick={handleClear}>
            {t("ibkrClear")}
          </Button>
          <Button type="button" variant="outline" size="sm" disabled={ibkrSync.testing} onClick={() => void handleTest()}>
            <RefreshCw className={`h-3.5 w-3.5 ${ibkrSync.testing ? "animate-spin" : ""}`} aria-hidden="true" />
            {ibkrSync.testing ? t("ibkrTesting") : t("ibkrTestSync")}
          </Button>
          <Button type="button" size="sm" onClick={handleSave}>
            {t("ibkrSave")}
          </Button>
        </div>
      </div>

      {(statusMessage || ibkrSync.error) && (
        <div className="rounded-md border border-border bg-muted/40 px-3 py-2 text-xs text-foreground">
          {statusMessage ?? ibkrSync.error}
        </div>
      )}

      <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
        <ShieldCheck className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        <span>{t("ibkrLocalOnlyNote")}</span>
      </div>
    </Card>
  );
}
