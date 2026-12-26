import { useEffect, useState } from "react";
import type { HealthCheckupSettings } from "@herta/core-engine";
import { useHerTa } from "@/lib/store";
import { useT } from "@/lib/i18n";
import { resolveValidationError } from "@/lib/validation-errors";
import { FormError } from "@/components/form-error";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";

type Source = "none" | "wallet" | "envelope";

const WINDOWS = [1, 3, 6, 12];

/** Edit health_checkup_settings and the mutually exclusive emergency-fund source. */
export function HealthSettingsDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const t = useT();
  const settings = useHerTa((s) => s.healthSettings);
  const updateHealthSettings = useHerTa((s) => s.updateHealthSettings);
  const setEmergencyFundSource = useHerTa((s) => s.setEmergencyFundSource);
  const wallets = useHerTa((s) => s.wallets);
  const categories = useHerTa((s) => s.categories);

  const [windowMonths, setWindowMonths] = useState(3);
  const [savingsTarget, setSavingsTarget] = useState("");
  const [debtTarget, setDebtTarget] = useState("");
  const [liquidityTarget, setLiquidityTarget] = useState("");
  const [emergencyTarget, setEmergencyTarget] = useState("");
  const [source, setSource] = useState<Source>("none");
  const [sourceId, setSourceId] = useState("");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setError(null);
    setWindowMonths(settings.evaluationWindowMonths ?? 3);
    setSavingsTarget(String(settings.savingsRateTargetPct ?? 20));
    setDebtTarget(String(settings.debtServiceMaxPct ?? 30));
    setLiquidityTarget(String(settings.liquidityMinMonths ?? 3));
    setEmergencyTarget(String(settings.emergencyFundTargetMonths ?? 6));
    const emergencyWallet = wallets.find((w) => w.isEmergencyFund);
    const emergencyEnvelope = categories.find((c) => c.isEmergencyFund && !c.isSystemManaged);
    if (emergencyWallet) {
      setSource("wallet");
      setSourceId(emergencyWallet.id);
    } else if (emergencyEnvelope) {
      setSource("envelope");
      setSourceId(emergencyEnvelope.id);
    } else {
      setSource("none");
      setSourceId("");
    }
  }, [open, settings, wallets, categories]);

  const emergencyWallets = wallets.filter((w) => !w.archived);
  const emergencyEnvelopes = categories.filter((c) => !c.isSystemManaged && !c.isArchived && c.cashflowClass === "SAVING_INVESTMENT");

  const parsed = (v: string) => Math.round(Number(v) || 0);
  const valid = parsed(savingsTarget) >= 0 && parsed(debtTarget) >= 0 && parsed(liquidityTarget) > 0 && parsed(emergencyTarget) > 0
    && (source === "none" || sourceId !== "");

  const save = async () => {
    if (!valid) return;
    try {
      const patch: Partial<HealthCheckupSettings> = {
        evaluationWindowMonths: windowMonths,
        windowMonths,
        savingsRateTargetPct: parsed(savingsTarget),
        savingsRatioTarget: parsed(savingsTarget) / 100,
        debtServiceMaxPct: parsed(debtTarget),
        debtServiceRatioTarget: parsed(debtTarget) / 100,
        liquidityMinMonths: parsed(liquidityTarget),
        liquidityMonthsTarget: [parsed(liquidityTarget), parsed(liquidityTarget) * 2],
        emergencyFundTargetMonths: parsed(emergencyTarget),
      };
      await updateHealthSettings(patch);
      await setEmergencyFundSource(source, source === "none" ? undefined : sourceId);
      onOpenChange(false);
    } catch (e) {
      setError(resolveValidationError(e, t));
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t("configureTargets")}</DialogTitle>
          <DialogDescription>{t("healthEmergencySource")}</DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <FormError message={error} />

          <div className="space-y-1.5">
            <div className="text-xs text-muted-foreground">{t("healthWindow")}</div>
            <div className="flex gap-1 rounded-md bg-muted p-1">
              {WINDOWS.map((m) => (
                <button
                  key={m}
                  onClick={() => setWindowMonths(m)}
                  className={cn("flex-1 cursor-pointer rounded-sm py-1.5 text-xs font-medium", windowMonths === m ? "bg-primary text-primary-foreground" : "text-muted-foreground")}
                >
                  {m}m
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <div className="text-xs text-muted-foreground">{t("healthSavingsTarget")}</div>
              <Input value={savingsTarget} onChange={(e) => { setSavingsTarget(e.target.value.replace(/[^\d]/g, "")); setError(null); }} inputMode="numeric" className="num text-right" />
            </div>
            <div className="space-y-1.5">
              <div className="text-xs text-muted-foreground">{t("healthDebtTarget")}</div>
              <Input value={debtTarget} onChange={(e) => { setDebtTarget(e.target.value.replace(/[^\d]/g, "")); setError(null); }} inputMode="numeric" className="num text-right" />
            </div>
            <div className="space-y-1.5">
              <div className="text-xs text-muted-foreground">{t("healthLiquidityTarget")}</div>
              <Input value={liquidityTarget} onChange={(e) => { setLiquidityTarget(e.target.value.replace(/[^\d]/g, "")); setError(null); }} inputMode="numeric" className="num text-right" />
            </div>
            <div className="space-y-1.5">
              <div className="text-xs text-muted-foreground">{t("healthEmergencyTarget")}</div>
              <Input value={emergencyTarget} onChange={(e) => { setEmergencyTarget(e.target.value.replace(/[^\d]/g, "")); setError(null); }} inputMode="numeric" className="num text-right" />
            </div>
          </div>

          <div className="space-y-2 rounded-md border border-border p-3">
            <div className="text-xs font-medium">{t("healthEmergencySource")}</div>
            <div className="flex gap-1 rounded-md bg-muted p-1">
              {(["none", "wallet", "envelope"] as Source[]).map((kind) => (
                <button
                  key={kind}
                  onClick={() => { setSource(kind); setSourceId(""); setError(null); }}
                  className={cn("flex-1 cursor-pointer rounded-sm py-1.5 text-[11px] font-medium", source === kind ? "bg-primary text-primary-foreground" : "text-muted-foreground")}
                >
                  {kind === "none" ? t("healthSourceNone") : kind === "wallet" ? t("healthSourceWallet") : t("healthSourceEnvelope")}
                </button>
              ))}
            </div>
            {source === "wallet" && (
              <select
                value={sourceId}
                onChange={(e) => setSourceId(e.target.value)}
                className="w-full rounded-md border border-border bg-background px-2 py-1.5 text-sm outline-none"
              >
                <option value="">—</option>
                {emergencyWallets.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
              </select>
            )}
            {source === "envelope" && (
              <select
                value={sourceId}
                onChange={(e) => setSourceId(e.target.value)}
                className="w-full rounded-md border border-border bg-background px-2 py-1.5 text-sm outline-none"
              >
                <option value="">—</option>
                {emergencyEnvelopes.map((c) => <option key={c.id} value={c.id}>{c.label ?? c.name}</option>)}
              </select>
            )}
            <p className="text-[11px] leading-relaxed text-muted-foreground">
              {t("healthSourceWallet")} · {t("healthSourceEnvelope")} — {t("healthEmergencySource")}.
            </p>
          </div>

          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={() => onOpenChange(false)}>{t("cancel")}</Button>
            <Button disabled={!valid} onClick={() => void save()}>{t("save")}</Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
