import { Globe, KeyRound, Lock, ShieldCheck } from "lucide-react";
import type { PluginBundle, PluginCapability, PluginReadScope } from "@herta/plugin-sdk";
import type { PluginInstallSource } from "@/lib/plugin-host";
import { useT, useTf, type TranslationKey } from "@/lib/i18n";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";

export interface PendingPluginReview {
  bundle: PluginBundle;
  source: PluginInstallSource;
  resolvedHost?: string;
}

const CAPABILITY_KEYS: Record<PluginCapability, TranslationKey> = {
  theme: "pluginsCapTheme",
  layout: "pluginsCapLayout",
  importer: "pluginsCapImporter",
  market_feed: "pluginsCapMarketFeed",
  connector: "pluginsCapConnector",
};

const SCOPE_KEYS: Record<PluginReadScope, TranslationKey> = {
  "wallets:read": "pluginsScopeWallets",
  "transactions:read": "pluginsScopeTransactions",
  "budgets:read": "pluginsScopeBudgets",
  "portfolio:read": "pluginsScopePortfolio",
  "debts:read": "pluginsScopeDebts",
  "health:read": "pluginsScopeHealth",
  "net_worth:read": "pluginsScopeNetWorth",
};

export function capabilityLabelKey(cap: PluginCapability): TranslationKey {
  return CAPABILITY_KEYS[cap];
}

export function PermissionReviewBody({
  pending,
  busy,
  onClose,
  onConfirm,
}: {
  pending: PendingPluginReview;
  busy?: boolean;
  onClose: () => void;
  onConfirm: (enableImmediately: boolean) => void;
}) {
  const t = useT();
  const tf = useTf();

  const { manifest } = pending.bundle;
  const { readScopes, networkDomains, secrets = [] } = manifest.permissions;

  const sourceLabel =
    pending.source.kind === "url"
      ? tf("pluginsReviewSourceUrl", { host: pending.resolvedHost ?? pending.source.location ?? "" })
      : pending.source.kind === "builtin"
        ? t("pluginsReviewSourceBuiltin")
        : t("pluginsReviewSourceFile");

  return (
    <div className="space-y-3.5 text-sm">
      <div className="rounded-lg border border-border bg-muted/40 p-3.5">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <div className="font-semibold text-foreground">{manifest.name}</div>
          <span className="font-mono text-[11px] text-muted-foreground">v{manifest.version}</span>
        </div>
        <div className="mt-0.5 font-mono text-[11px] text-muted-foreground">
          {manifest.id} · {manifest.author} · {sourceLabel}
        </div>
        <p className="mt-2 text-xs text-muted-foreground">{manifest.description}</p>
        <div className="mt-2.5 flex flex-wrap gap-1.5">
          {manifest.capabilities.map((cap) => (
            <span
              key={cap}
              className="rounded-full border border-border bg-background px-2 py-0.5 font-mono text-[10px] uppercase text-foreground"
            >
              {t(CAPABILITY_KEYS[cap])}
            </span>
          ))}
        </div>
      </div>

      <div className="grid gap-2.5">
        <div className="rounded-lg border border-border bg-card p-3">
          <div className="flex items-center gap-1.5 text-xs font-semibold">
            <ShieldCheck className="h-3.5 w-3.5 shrink-0" />
            {t("pluginsReviewDbTitle")}
          </div>
          <div className="mt-1 text-xs text-muted-foreground">{t("pluginsReviewDbGuarantee")}</div>
        </div>

        <div className="rounded-lg border border-border bg-card p-3">
          <div className="flex items-center gap-1.5 text-xs font-semibold">
            <Lock className="h-3.5 w-3.5 shrink-0" />
            {t("pluginsReviewScopesTitle")}
          </div>
          {readScopes.length === 0 ? (
            <div className="mt-1 text-xs text-muted-foreground">{t("pluginsReviewScopesNone")}</div>
          ) : (
            <ul className="mt-1.5 space-y-1 text-xs text-muted-foreground">
              {readScopes.map((scope) => (
                <li key={scope} className="flex items-center justify-between gap-2">
                  <span>{t(SCOPE_KEYS[scope])}</span>
                  <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-[10px] text-foreground">{scope}</code>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="rounded-lg border border-border bg-card p-3">
          <div className="flex items-center gap-1.5 text-xs font-semibold">
            <Globe className="h-3.5 w-3.5 shrink-0" />
            {t("pluginsReviewNetworkTitle")}
          </div>
          {networkDomains.length === 0 ? (
            <div className="mt-1 text-xs text-muted-foreground">{t("pluginsReviewNetworkOffline")}</div>
          ) : (
            <div className="mt-1.5 flex flex-wrap gap-1.5">
              {networkDomains.map((domain) => (
                <code key={domain} className="rounded bg-muted px-2 py-0.5 font-mono text-[11px] text-foreground">
                  https://{domain}
                </code>
              ))}
            </div>
          )}
        </div>

        <div className="rounded-lg border border-border bg-card p-3">
          <div className="flex items-center gap-1.5 text-xs font-semibold">
            <KeyRound className="h-3.5 w-3.5 shrink-0" />
            {t("pluginsReviewSecretsTitle")}
          </div>
          {secrets.length === 0 ? (
            <div className="mt-1 text-xs text-muted-foreground">{t("pluginsReviewSecretsNone")}</div>
          ) : (
            <div className="mt-1.5 space-y-1">
              <div className="text-[11px] text-muted-foreground">{t("pluginsReviewSecretsNote")}</div>
              <ul className="space-y-1 text-xs">
                {secrets.map((secret) => (
                  <li key={secret.key} className="flex items-center justify-between gap-2">
                    <span>{secret.label}</span>
                    <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-[10px]">{secret.key}</code>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      </div>

      <div className="flex flex-wrap justify-end gap-2 pt-1">
        <Button variant="outline" size="sm" disabled={busy} onClick={onClose}>
          {t("pluginsReviewCancel")}
        </Button>
        <Button variant="outline" size="sm" disabled={busy} onClick={() => onConfirm(false)}>
          {t("pluginsReviewInstallDisabled")}
        </Button>
        <Button size="sm" disabled={busy} onClick={() => onConfirm(true)}>
          {t("pluginsReviewApproveEnable")}
        </Button>
      </div>
    </div>
  );
}

export function PermissionReviewModal({
  pending,
  busy,
  onClose,
  onConfirm,
}: {
  pending: PendingPluginReview | null;
  busy?: boolean;
  onClose: () => void;
  onConfirm: (enableImmediately: boolean) => void;
}) {
  const t = useT();
  if (!pending) return null;

  return (
    <Dialog open={Boolean(pending)} onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{t("pluginsReviewTitle")}</DialogTitle>
          <DialogDescription>{t("pluginsReviewDesc")}</DialogDescription>
        </DialogHeader>
        <PermissionReviewBody pending={pending} busy={busy} onClose={onClose} onConfirm={onConfirm} />
      </DialogContent>
    </Dialog>
  );
}
