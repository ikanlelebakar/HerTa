import { useState } from "react";
import { AlertTriangle, ChevronRight, ReceiptText, BarChart3, TrendingUp, Settings as SettingsIcon, Plus, Wallet } from "lucide-react";
import { isDockItemLocked, useHerTa } from "@/lib/store";
import { useT, useTf } from "@/lib/i18n";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { IbkrFlexSettings } from "@/components/market/ibkr-flex-settings";
import { OnChainWatchSettings } from "@/components/market/onchain-watch-settings";
import { SyncSettings } from "@/components/sync/sync-settings";
import { PluginsSettings } from "@/components/plugins/plugins-settings";
import { cn } from "@/lib/utils";

const dockIcons: Record<string, typeof ReceiptText> = {
  history: ReceiptText,
  stats: BarChart3,
  "quick-add": Plus,
  invest: TrendingUp,
  settings: SettingsIcon,
  budget: Wallet,
};

export function MobileSettings() {
  const { dock, themeMode, baseCurrency, locale, setThemeMode, setBaseCurrency } = useHerTa();
  const openConflictCount = useHerTa((s) => s.openConflictCount);
  const t = useT();
  const tf = useTf();
  const [resetDialogOpen, setResetDialogOpen] = useState(false);
  const [pluginsOpen, setPluginsOpen] = useState(false);
  const pinned = dock.filter((d) => d.pinned);

  return (
    <div className="space-y-3 pt-1">
      <h1 className="text-2xl font-bold tracking-tight">Settings</h1>

      {openConflictCount > 0 && (
        <a
          href="#sync-conflict-inbox"
          role="status"
          className="flex items-center justify-between gap-2 rounded-lg border border-border bg-muted/60 px-4 py-3 text-sm"
        >
          <span className="flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 shrink-0" />
            {tf("syncConflictBanner", { count: openConflictCount })}
          </span>
          <span className="shrink-0 font-medium underline underline-offset-2">{t("syncConflictBannerAction")}</span>
        </a>
      )}

      <SyncSettings />

      <div className="rounded-lg border border-border bg-card px-4 py-3.5">
        <div className="text-sm font-semibold">Customize Floating Dock</div>
        <div className="mt-3 flex items-center justify-center gap-3 rounded-full bg-muted px-4 py-3">
          {pinned.map((d) => {
            const Icon = dockIcons[d.id] ?? ReceiptText;
            return d.id === "quick-add" ? (
              <span key={d.id} className="flex h-9 w-9 items-center justify-center rounded-full bg-primary text-primary-foreground">
                <Icon className="h-4 w-4" />
              </span>
            ) : (
              <span key={d.id} className="flex h-8 w-8 items-center justify-center rounded-full bg-card">
                <Icon className="h-4 w-4" />
              </span>
            );
          })}
        </div>
        <div className="mt-2 text-[11px] text-muted-foreground">Tap an icon to reorder · max 6 items</div>
        <div className="mt-3 space-y-1 border-t border-border pt-2">
          {dock.map((d) => (
            <button
              key={d.id}
              disabled={isDockItemLocked(d.id)}
              onClick={() => useHerTa.getState().toggleDockPin(d.id)}
              className="flex w-full cursor-pointer items-center justify-between py-1.5 text-xs disabled:cursor-not-allowed disabled:opacity-50"
            >
              <span className="capitalize">{d.id.replace("-", " ")}</span>
              <span className={cn("rounded-full px-2 py-0.5 font-mono text-[9px]", d.pinned ? "bg-primary text-primary-foreground" : "bg-muted text-muted-foreground")}>
                {d.pinned ? "Pinned" : "Hidden"}
              </span>
            </button>
          ))}
        </div>
      </div>

      <RowGroup title="Appearance">
        <Row label="Theme Mode" value={themeMode === "light" ? "Monochrome Light" : themeMode === "dark" ? "Monochrome Dark" : "System"} onClick={() => void setThemeMode(themeMode === "light" ? "dark" : "light")} />
      </RowGroup>

      <RowGroup title="General">
        <Row label="Base Currency" value={baseCurrency === "IDR" ? "IDR (Rp)" : "USD ($)"} onClick={() => void setBaseCurrency(baseCurrency === "IDR" ? "USD" : "IDR")} />
        <Row label="Language" value={locale === "en" ? "English (en-US)" : "Bahasa Indonesia"} onClick={() => void useHerTa.getState().setLocale(locale === "en" ? "id" : "en")} />
      </RowGroup>

      <RowGroup title={t("onchainPluginsSection")}>
        <Row
          label={t("onchainPluginsSection")}
          value={pluginsOpen ? "Hide" : "IBKR · On-Chain"}
          onClick={() => setPluginsOpen((prev) => !prev)}
        />
      </RowGroup>
      {pluginsOpen && (
        <div className="space-y-3">
          <PluginsSettings />
          <IbkrFlexSettings />
          <OnChainWatchSettings />
        </div>
      )}

      <RowGroup title="Data">
        <Row label={t("resetAllData")} value="" onClick={() => setResetDialogOpen(true)} />
      </RowGroup>

      <Dialog open={resetDialogOpen} onOpenChange={setResetDialogOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("resetAllDataTitle")}</DialogTitle>
            <DialogDescription>{t("resetAllDataDesc")}</DialogDescription>
          </DialogHeader>
          <div className="flex justify-end gap-2">
            <Button variant="outline" size="sm" onClick={() => setResetDialogOpen(false)}>
              {t("resetCancel")}
            </Button>
            <Button
              size="sm"
              onClick={async () => {
                await useHerTa.getState().resetAllData();
                setResetDialogOpen(false);
              }}
            >
              {t("resetConfirm")}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function RowGroup({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="overflow-hidden rounded-lg border border-border bg-card">
      <div className="border-b border-border bg-muted/50 px-4 py-2.5 text-sm font-semibold">{title}</div>
      {children}
    </div>
  );
}

function Row({ label, value, onClick }: { label: string; value: string; onClick: () => void }) {
  return (
    <button onClick={onClick} className="flex w-full cursor-pointer items-center justify-between border-b border-border/60 px-4 py-3 text-sm last:border-0">
      <span>{label}</span>
      <span className="flex items-center gap-1 text-muted-foreground">
        {value}
        <ChevronRight className="h-3.5 w-3.5" />
      </span>
    </button>
  );
}
