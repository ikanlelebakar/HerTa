import { useRef, useState } from "react";
import { Link } from "react-router-dom";
import {
  AlertTriangle,
  ArrowRight,
  Check,
  Globe,
  Palette,
  Puzzle,
  ShieldAlert,
  Trash2,
  Upload,
} from "lucide-react";
import { REFERENCE_PLUGINS, type PluginBundle } from "@herta/plugin-sdk";
import { useHerTa } from "@/lib/store";
import { useT, useTf } from "@/lib/i18n";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import {
  PermissionReviewModal,
  capabilityLabelKey,
  type PendingPluginReview,
} from "./permission-review-modal";
import { activityStatus } from "@/lib/activity-status";

export function PluginsSettings() {
  const t = useT();
  const tf = useTf();
  const {
    installedPlugins,
    pluginsSafeMode,
    activeThemePluginId,
    pluginBusy,
    pluginLastError,
    pluginSecretStatus,
    pluginConnectorResults,
  } = useHerTa();
  const previewPluginBundle = useHerTa((s) => s.previewPluginBundle);
  const fetchPluginBundleFromUrl = useHerTa((s) => s.fetchPluginBundleFromUrl);
  const confirmInstallPlugin = useHerTa((s) => s.confirmInstallPlugin);
  const togglePluginEnabled = useHerTa((s) => s.togglePluginEnabled);
  const uninstallPlugin = useHerTa((s) => s.uninstallPlugin);
  const setActiveThemePlugin = useHerTa((s) => s.setActiveThemePlugin);
  const setPluginsSafeMode = useHerTa((s) => s.setPluginsSafeMode);
  const savePluginSecret = useHerTa((s) => s.savePluginSecret);
  const deletePluginSecret = useHerTa((s) => s.deletePluginSecret);
  const runPluginConnector = useHerTa((s) => s.runPluginConnector);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const [urlInput, setUrlInput] = useState("");
  const [localError, setLocalError] = useState<string | null>(null);
  const [pendingReview, setPendingReview] = useState<PendingPluginReview | null>(null);
  const [secretDrafts, setSecretDrafts] = useState<Record<string, string>>({});

  const handleFileSelected = async (file?: File) => {
    if (!file) return;
    setLocalError(null);
    activityStatus.start(t("activityPluginLoading"), file.name);
    try {
      const text = await file.text();
      const parsed: unknown = JSON.parse(text);
      const preview = previewPluginBundle(parsed, { kind: "file", location: file.name });
      setPendingReview({ bundle: preview.bundle, source: preview.source });
      activityStatus.dismiss();
    } catch (error) {
      const reason = error instanceof Error ? error.message : "Failed to parse plugin bundle.";
      setLocalError(reason);
      activityStatus.fail(t("activityPluginFailed"), reason);
    } finally {
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  };

  const handleFetchUrl = async () => {
    setLocalError(null);
    activityStatus.start(t("activityPluginFetching"), urlInput.trim());
    try {
      const res = await fetchPluginBundleFromUrl(urlInput);
      setPendingReview({
        bundle: res.bundle,
        source: res.source,
        resolvedHost: res.resolvedHost,
      });
      activityStatus.dismiss();
    } catch (error) {
      const reason = error instanceof Error ? error.message : "Failed to fetch plugin URL.";
      setLocalError(reason);
      activityStatus.fail(t("activityPluginFailed"), reason);
    }
  };

  const handleReviewReference = (bundle: PluginBundle) => {
    setLocalError(null);
    try {
      const preview = previewPluginBundle(bundle, { kind: "builtin", location: bundle.manifest.id });
      setPendingReview({ bundle: preview.bundle, source: preview.source });
    } catch (error) {
      setLocalError(error instanceof Error ? error.message : "Invalid reference plugin.");
    }
  };

  const handleConfirmInstall = async (enableImmediately: boolean) => {
    if (!pendingReview) return;
    const pluginName = pendingReview.bundle.manifest.name;
    setLocalError(null);
    activityStatus.start(tf("activityPluginInstalling", { name: pluginName }), pendingReview.bundle.manifest.id);
    try {
      await confirmInstallPlugin(pendingReview.bundle, pendingReview.source, enableImmediately);
      setPendingReview(null);
      setUrlInput("");
      activityStatus.succeed(tf("activityPluginInstalled", { name: pluginName }), pendingReview.bundle.manifest.id);
    } catch (error) {
      const reason = error instanceof Error ? error.message : "Failed to install plugin.";
      setLocalError(reason);
      activityStatus.fail(t("activityPluginFailed"), reason);
    }
  };

  const handleUninstall = async (pluginId: string, pluginName: string) => {
    activityStatus.start(tf("activityPluginUninstalling", { name: pluginName }), pluginId);
    try {
      await uninstallPlugin(pluginId);
      activityStatus.succeed(tf("activityPluginUninstalled", { name: pluginName }), pluginId);
    } catch (error) {
      const reason = error instanceof Error ? error.message : "Failed to remove plugin.";
      setLocalError(reason);
      activityStatus.fail(t("activityPluginFailed"), reason);
    }
  };

  const errorBanner = localError ?? pluginLastError;

  return (
    <div className="space-y-4">
      {/* Safe Mode Control Card */}
      <Card className="p-4">
        <div className="flex items-start justify-between gap-4">
          <div className="min-w-0">
            <div className="flex items-center gap-2 text-sm font-semibold">
              <ShieldAlert className="h-4 w-4 shrink-0" />
              {t("pluginsSafeModeTitle")}
            </div>
            <p className="mt-1 text-xs text-muted-foreground">{t("pluginsSafeModeHint")}</p>
          </div>
          <Switch
            aria-label={t("pluginsSafeModeTitle")}
            checked={pluginsSafeMode}
            disabled={pluginBusy}
            onCheckedChange={(checked) => void setPluginsSafeMode(checked)}
          />
        </div>
        {pluginsSafeMode && (
          <div
            role="status"
            className="mt-3 flex items-center gap-2 rounded-md border border-border bg-muted/60 px-3 py-2 text-xs text-foreground"
          >
            <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
            <span>{t("pluginsSafeModeBanner")}</span>
          </div>
        )}
      </Card>

      {/* Install Plugin Card */}
      <Card className="space-y-4 p-4">
        <div>
          <div className="flex items-center gap-2 text-sm font-semibold">
            <Puzzle className="h-4 w-4 shrink-0" />
            {t("pluginsInstallTitle")}
          </div>
          <p className="mt-1 text-xs text-muted-foreground">{t("pluginsInstallHint")}</p>
        </div>

        {/* Upload & Public URL */}
        <div className="grid gap-3 md:grid-cols-[auto_minmax(0,1fr)] md:items-end">
          <div>
            <input
              ref={fileInputRef}
              type="file"
              accept=".json,.herta-plugin.json"
              className="sr-only"
              aria-label={t("pluginsUploadBtn")}
              onChange={(event) => void handleFileSelected(event.target.files?.[0])}
            />
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={pluginBusy}
              onClick={() => fileInputRef.current?.click()}
            >
              <Upload className="h-3.5 w-3.5" />
              {t("pluginsUploadBtn")}
            </Button>
          </div>

          <div className="space-y-1">
            <label htmlFor="plugin-url-input" className="label-mono block">
              {t("pluginsUrlLabel")}
            </label>
            <div className="flex flex-wrap gap-2 sm:flex-nowrap">
              <Input
                id="plugin-url-input"
                type="url"
                value={urlInput}
                onChange={(e) => setUrlInput(e.target.value)}
                placeholder={t("pluginsUrlPlaceholder")}
                className="h-8 text-xs"
              />
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="shrink-0"
                disabled={pluginBusy || !urlInput.trim()}
                onClick={() => void handleFetchUrl()}
              >
                <Globe className="h-3.5 w-3.5" />
                {pluginBusy ? t("pluginsFetchingBtn") : t("pluginsFetchReviewBtn")}
              </Button>
            </div>
          </div>
        </div>

        {errorBanner && (
          <div role="alert" className="rounded-md border border-border bg-muted/60 px-3 py-2 text-xs text-foreground">
            {errorBanner}
          </div>
        )}

        {/* Bundled Reference Plugins */}
        <div className="border-t border-border pt-3.5">
          <div className="text-xs font-semibold">{t("pluginsRefTitle")}</div>
          <p className="mt-0.5 text-[11px] text-muted-foreground">{t("pluginsRefHint")}</p>
          <div className="mt-2.5 grid gap-2 sm:grid-cols-2">
            {REFERENCE_PLUGINS.map((bundle) => {
              const alreadyInstalled = installedPlugins.some((p) => p.id === bundle.manifest.id);
              return (
                <div
                  key={bundle.manifest.id}
                  data-ref-plugin={bundle.manifest.id}
                  className="flex flex-col justify-between gap-2 rounded-lg border border-border bg-muted/30 p-3"
                >
                  <div>
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold">{bundle.manifest.name}</span>
                      <span className="font-mono text-[10px] text-muted-foreground">v{bundle.manifest.version}</span>
                    </div>
                    <p className="mt-1 text-[11px] text-muted-foreground">{bundle.manifest.description}</p>
                    <div className="mt-2 flex flex-wrap gap-1">
                      {bundle.manifest.capabilities.map((cap) => (
                        <span
                          key={cap}
                          className="rounded-full border border-border bg-background px-1.5 py-0.5 font-mono text-[9px] uppercase text-muted-foreground"
                        >
                          {t(capabilityLabelKey(cap))}
                        </span>
                      ))}
                    </div>
                  </div>
                  <div className="flex justify-end">
                    <Button
                      type="button"
                      variant={alreadyInstalled ? "outline" : "default"}
                      size="sm"
                      disabled={pluginBusy}
                      onClick={() => handleReviewReference(bundle)}
                    >
                      {t("pluginsReviewInstallBtn")}
                    </Button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </Card>

      {/* Installed Plugins List */}
      <Card className="space-y-3 p-4">
        <div className="flex items-center justify-between">
          <div className="text-sm font-semibold">{t("pluginsInstalledTitle")}</div>
          <span className="font-mono text-[11px] text-muted-foreground">{installedPlugins.length}</span>
        </div>

        {installedPlugins.length === 0 ? (
          <div className="rounded-lg border border-dashed border-border px-4 py-6 text-center text-xs text-muted-foreground">
            {t("pluginsEmptyState")}
          </div>
        ) : (
          <div className="space-y-3">
            {installedPlugins.map((record) => {
              const { manifest } = record.bundle;
              const isTheme = Boolean(record.bundle.theme);
              const isActiveTheme = activeThemePluginId === record.id && record.enabled && !pluginsSafeMode;
              const isConnector = manifest.capabilities.includes("connector");
              const secrets = manifest.permissions.secrets ?? [];
              const secretStatus = pluginSecretStatus[record.id] ?? {};
              const connectorResult = pluginConnectorResults[record.id];
              const widgetCount = record.bundle.layout?.widgets?.length ?? 0;

              return (
                <div
                  key={record.id}
                  data-installed-plugin={record.id}
                  className="space-y-3 rounded-lg border border-border bg-card p-3.5"
                >
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-semibold">{manifest.name}</span>
                        <span className="font-mono text-[11px] text-muted-foreground">v{manifest.version}</span>
                        {isActiveTheme && (
                          <span className="inline-flex items-center gap-1 rounded-full bg-foreground px-2 py-0.5 font-mono text-[10px] uppercase text-background">
                            <Check className="h-2.5 w-2.5" />
                            {t("pluginsActiveThemeBadge")}
                          </span>
                        )}
                      </div>
                      <div className="mt-0.5 font-mono text-[11px] text-muted-foreground">
                        {manifest.id} · {manifest.author}
                      </div>
                      <p className="mt-1 text-xs text-muted-foreground">{manifest.description}</p>
                      <div className="mt-2 flex flex-wrap gap-1.5">
                        {manifest.capabilities.map((cap) => (
                          <span
                            key={cap}
                            className="rounded-full border border-border bg-muted/60 px-2 py-0.5 font-mono text-[10px] uppercase text-foreground"
                          >
                            {t(capabilityLabelKey(cap))}
                          </span>
                        ))}
                        {widgetCount > 0 && (
                          <span className="rounded-full border border-border px-2 py-0.5 font-mono text-[10px] text-muted-foreground">
                            {tf("pluginsLayoutBadge", { n: widgetCount })}
                          </span>
                        )}
                      </div>
                    </div>

                    <div className="flex shrink-0 items-center gap-2">
                      <Switch
                        aria-label={`Toggle ${manifest.name}`}
                        checked={record.enabled}
                        disabled={pluginBusy}
                        onCheckedChange={(checked) => void togglePluginEnabled(record.id, checked)}
                      />
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={pluginBusy}
                        aria-label={`${t("pluginsUninstallBtn")} ${manifest.name}`}
                        onClick={() => void handleUninstall(record.id, manifest.name)}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        {t("pluginsUninstallBtn")}
                      </Button>
                    </div>
                  </div>

                  {/* Theme Controls */}
                  {isTheme && (
                    <div className="flex flex-wrap items-center gap-2 border-t border-border pt-2.5">
                      <Button
                        type="button"
                        variant={isActiveTheme ? "outline" : "default"}
                        size="sm"
                        disabled={pluginBusy || !record.enabled || pluginsSafeMode || isActiveTheme}
                        onClick={() => void setActiveThemePlugin(record.id)}
                      >
                        <Palette className="h-3.5 w-3.5" />
                        {isActiveTheme ? t("pluginsActiveThemeBadge") : t("pluginsApplyThemeBtn")}
                      </Button>
                      {activeThemePluginId === record.id && (
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          disabled={pluginBusy}
                          onClick={() => void setActiveThemePlugin(null)}
                        >
                          {t("pluginsResetThemeBtn")}
                        </Button>
                      )}
                    </div>
                  )}

                  {/* Device-Local Secrets (Masked — Never Echoes Raw Values) */}
                  {secrets.length > 0 && (
                    <div className="space-y-2 border-t border-border pt-2.5">
                      <div className="label-mono">{t("pluginsSecretsTitle")}</div>
                      {secrets.map((decl) => {
                        const draftKey = `${record.id}:${decl.key}`;
                        const draftValue = secretDrafts[draftKey] ?? "";
                        const isSaved = Boolean(secretStatus[decl.key]);
                        return (
                          <div key={decl.key} className="space-y-1">
                            <div className="flex items-center justify-between gap-2 text-xs">
                              <span className="font-medium">{decl.label}</span>
                              {isSaved && (
                                <span className="rounded-full border border-border bg-muted px-2 py-0.5 font-mono text-[10px] text-foreground">
                                  {t("pluginsSecretsSavedBadge")}
                                </span>
                              )}
                            </div>
                            <div className="flex flex-wrap gap-2 sm:flex-nowrap">
                              <Input
                                type="password"
                                autoComplete="off"
                                value={draftValue}
                                onChange={(e) =>
                                  setSecretDrafts((prev) => ({ ...prev, [draftKey]: e.target.value }))
                                }
                                placeholder={t("pluginsSecretsPlaceholder")}
                                aria-label={decl.label}
                                className="h-8 text-xs"
                              />
                              <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                disabled={pluginBusy || !draftValue.trim()}
                                onClick={async () => {
                                  await savePluginSecret(record.id, decl.key, draftValue);
                                  setSecretDrafts((prev) => ({ ...prev, [draftKey]: "" }));
                                }}
                              >
                                {t("pluginsSecretsSaveBtn")}
                              </Button>
                              {isSaved && (
                                <Button
                                  type="button"
                                  variant="outline"
                                  size="sm"
                                  disabled={pluginBusy}
                                  onClick={() => void deletePluginSecret(record.id, decl.key)}
                                >
                                  {t("pluginsSecretsClearBtn")}
                                </Button>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}

                  {/* Connector Actions */}
                  {isConnector && (
                    <div className="space-y-2 border-t border-border pt-2.5">
                      <div className="label-mono">{t("pluginsConnectorTitle")}</div>
                      <div className="flex flex-wrap gap-2">
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          disabled={pluginBusy || !record.enabled || pluginsSafeMode}
                          onClick={() => void runPluginConnector(record.id, "test").catch(() => {})}
                        >
                          {t("pluginsConnectorTestBtn")}
                        </Button>
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          disabled={pluginBusy || !record.enabled || pluginsSafeMode}
                          onClick={() => void runPluginConnector(record.id, "push").catch(() => {})}
                        >
                          {t("pluginsConnectorPushBtn")}
                        </Button>
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          disabled={pluginBusy || !record.enabled || pluginsSafeMode}
                          onClick={() => void runPluginConnector(record.id, "pull").catch(() => {})}
                        >
                          {t("pluginsConnectorPullBtn")}
                        </Button>
                      </div>
                      {connectorResult && (
                        <div
                          role="status"
                          className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border bg-muted/50 px-3 py-2 text-xs"
                        >
                          <span>{connectorResult.summary}</span>
                          {(connectorResult.draftedCount ?? 0) > 0 && (
                            <Link
                              to="/smart-import"
                              className="inline-flex items-center gap-1 font-medium text-foreground underline underline-offset-2"
                            >
                              {t("pluginsConnectorOpenImport")}
                              <ArrowRight className="h-3 w-3" />
                            </Link>
                          )}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </Card>

      <PermissionReviewModal
        pending={pendingReview}
        busy={pluginBusy}
        onClose={() => setPendingReview(null)}
        onConfirm={(enableImmediately) => void handleConfirmInstall(enableImmediately)}
      />
    </div>
  );
}
