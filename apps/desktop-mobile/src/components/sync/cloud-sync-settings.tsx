import { useEffect, useState, type ReactNode } from "react";
import {
  AlertTriangle,
  Archive,
  Check,
  ChevronDown,
  ChevronRight,
  Cloud,
  Copy,
  Database,
  Download,
  Flame,
  FolderOpen,
  FolderSync,
  KeyRound,
  Lock,
  RefreshCw,
  ShieldCheck,
  Unlock,
} from "lucide-react";
import type { Locale } from "@herta/core-engine";
import type { MultiProviderSyncStatus, SyncProviderKind } from "@herta/database-sync";
import { useHerTa } from "@/lib/store";
import { useT, useTf, type TranslationKey } from "@/lib/i18n";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import {
  hasAndroidAllFilesAccess,
  isSharedExternalStoragePath,
  requestAndroidAllFilesAccess,
} from "@/lib/android-bridge";
import { downloadTextFile } from "@/lib/file-download";
import { activityStatus } from "@/lib/activity-status";

const PROVIDERS: ReadonlyArray<{
  id: SyncProviderKind;
  nameKey: TranslationKey;
  subKey: TranslationKey;
  guideToggleKey: TranslationKey;
  guideStepKeys: ReadonlyArray<TranslationKey>;
  recommended?: boolean;
}> = [
  {
    id: "syncthing",
    nameKey: "syncProviderSyncthingName",
    subKey: "syncProviderSyncthingSub",
    guideToggleKey: "syncGuideToggleSyncthing",
    guideStepKeys: [
      "syncGuideSyncthing1",
      "syncGuideSyncthing2",
      "syncGuideSyncthing3",
      "syncGuideSyncthing4",
    ],
    recommended: true,
  },
  {
    id: "supabase",
    nameKey: "syncProviderSupabaseName",
    subKey: "syncProviderSupabaseSub",
    guideToggleKey: "syncGuideToggleSupabase",
    guideStepKeys: [
      "syncGuideSupabase1",
      "syncGuideSupabase2",
      "syncGuideSupabase3",
      "syncGuideSupabase4",
    ],
  },
  {
    id: "firebase",
    nameKey: "syncProviderFirebaseName",
    subKey: "syncProviderFirebaseSub",
    guideToggleKey: "syncGuideToggleFirebase",
    guideStepKeys: [
      "syncGuideFirebase1",
      "syncGuideFirebase2",
      "syncGuideFirebase3",
      "syncGuideFirebase4",
    ],
  },
  {
    id: "google_drive",
    nameKey: "syncProviderDriveName",
    subKey: "syncProviderDriveSub",
    guideToggleKey: "syncGuideToggleDrive",
    guideStepKeys: [
      "syncGuideDrive1",
      "syncGuideDrive2",
      "syncGuideDrive3",
      "syncGuideDrive4",
      "syncGuideDrive5",
    ],
  },
];

function isProviderReady(
  status: MultiProviderSyncStatus | null | undefined,
  provider: SyncProviderKind,
): boolean {
  if (!status) return false;
  if (provider === "syncthing") return status.syncthing.configured;
  if (provider === "supabase") return status.supabase.configured;
  if (provider === "firebase") return status.firebase.configured;
  return status.googleDrive.connected;
}

function ProviderIcon({ provider, className }: { provider: SyncProviderKind; className?: string }) {
  if (provider === "syncthing") return <FolderSync className={className} aria-hidden="true" />;
  if (provider === "supabase") return <Database className={className} aria-hidden="true" />;
  if (provider === "firebase") return <Flame className={className} aria-hidden="true" />;
  return <Cloud className={className} aria-hidden="true" />;
}

function formatCloudTimestamp(iso: string | null, locale: Locale): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString(locale === "id" ? "id-ID" : "en-US", {
    dateStyle: "medium",
    timeStyle: "short",
  });
}

function cloudStatusKey(status: string): TranslationKey {
  if (status === "SYNCED") return "syncCloudStatusSynced";
  if (status === "NEEDS_VAULT_SETUP") return "syncCloudStatusNeedsSetup";
  if (status === "NEEDS_VAULT_UNLOCK") return "syncCloudStatusNeedsUnlock";
  if (status === "VAULT_LOCKED") return "syncCloudStatusLocked";
  return "syncCloudStatusFailed";
}

async function copyToClipboard(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
    const area = document.createElement("textarea");
    area.value = text;
    area.style.position = "fixed";
    area.style.opacity = "0";
    document.body.appendChild(area);
    area.select();
    const copied = document.execCommand("copy");
    area.remove();
    return copied;
  } catch {
    return false;
  }
}

function downloadRecoveryKeyFile(
  recoveryKey: string,
  vaultId: string | null,
  labels: { loading: string; success: string; error: string },
): void {
  const fileName = `herta-recovery-key${vaultId ? `-${vaultId.slice(0, 8)}` : ""}.txt`;
  const content = [
    "HerTa End-to-End Encryption Recovery Key",
    vaultId ? `Vault ID: ${vaultId}` : null,
    `Recovery Key: ${recoveryKey}`,
    "",
    "Keep this file offline in a safe place. Never upload it unencrypted.",
  ]
    .filter((line): line is string => line !== null)
    .join("\n");
  downloadTextFile({
    fileName,
    content,
    mimeType: "text/plain;charset=utf-8",
    loadingLabel: labels.loading,
    successLabel: labels.success,
    errorLabel: labels.error,
  });
}

function activeProviderTarget(
  status: MultiProviderSyncStatus | null | undefined,
  provider: SyncProviderKind,
): string | null {
  if (!status) return null;
  if (provider === "syncthing") return status.syncthing.folderPath;
  if (provider === "supabase") {
    const parts = [status.supabase.bucket, status.supabase.prefix].filter(Boolean);
    return parts.length > 0 ? parts.join("/") : status.supabase.projectUrl;
  }
  if (provider === "firebase") {
    const parts = [status.firebase.bucket, status.firebase.prefix].filter(Boolean);
    return parts.length > 0 ? parts.join("/") : status.firebase.email;
  }
  return status.googleDrive.clientId;
}

function StatusPill({ children, active = false }: { children: ReactNode; active?: boolean }) {
  return (
    <span
      className={cn(
        "inline-flex max-w-full shrink-0 items-center gap-1 whitespace-nowrap rounded-full border px-2 py-0.5 text-[10px] font-medium uppercase tracking-wide",
        active ? "border-foreground text-foreground" : "border-border text-muted-foreground",
      )}
    >
      {children}
    </span>
  );
}

export function hasAnyConfiguredSyncProvider(
  status: MultiProviderSyncStatus | null | undefined,
): boolean {
  if (!status) return false;
  return Boolean(
    status.syncthing.configured ||
      status.supabase.configured ||
      status.firebase.configured ||
      status.googleDrive.connected,
  );
}

export function shouldAutoCollapseSyncSection(input: {
  supported: boolean;
  status: MultiProviderSyncStatus | null | undefined;
  error: string | null | undefined;
  openConflictCount: number;
}): boolean {
  if (!input.supported) return false;
  if (!hasAnyConfiguredSyncProvider(input.status)) return false;
  if (input.error || input.status?.lastSyncError) return false;
  if (input.openConflictCount > 0) return false;
  return true;
}

export function activeSyncProviderLabelKey(provider: SyncProviderKind): TranslationKey {
  return PROVIDERS.find((p) => p.id === provider)?.nameKey ?? "syncProviderSyncthingName";
}

export function CloudSyncSettings() {
  const t = useT();
  const tf = useTf();
  const locale = useHerTa((s) => s.locale);
  const cloudSync = useHerTa((s) => s.cloudSync);
  const setSyncProvider = useHerTa((s) => s.setSyncProvider);
  const pickSyncthingFolder = useHerTa((s) => s.pickSyncthingFolder);
  const saveSyncthingConfig = useHerTa((s) => s.saveSyncthingConfig);
  const saveSupabaseConfig = useHerTa((s) => s.saveSupabaseConfig);
  const saveFirebaseConfig = useHerTa((s) => s.saveFirebaseConfig);
  const clearSyncProviderConfig = useHerTa((s) => s.clearSyncProviderConfig);
  const testSyncProviderConnection = useHerTa((s) => s.testSyncProviderConnection);
  const createVault = useHerTa((s) => s.createVault);
  const unlockVault = useHerTa((s) => s.unlockVault);
  const unlockVaultWithRecoveryKey = useHerTa((s) => s.unlockVaultWithRecoveryKey);
  const lockVault = useHerTa((s) => s.lockVault);
  const connectDrive = useHerTa((s) => s.connectDrive);
  const disconnectDrive = useHerTa((s) => s.disconnectDrive);
  const inspectRemoteVault = useHerTa((s) => s.inspectRemoteVault);
  const syncCloudNow = useHerTa((s) => s.syncCloudNow);
  const setAutoSyncEnabled = useHerTa((s) => s.setAutoSyncEnabled);
  const dismissVaultRecoveryKey = useHerTa((s) => s.dismissVaultRecoveryKey);

  const status = cloudSync.status;
  const platformInfo = cloudSync.platformInfo;
  const supported = cloudSync.supported;
  const isMobileSync = Boolean(platformInfo?.isMobile);
  const supportsFolderPicker = platformInfo ? platformInfo.supportsFolderPicker : true;
  const [hasAllFilesAccess, setHasAllFilesAccess] = useState<boolean>(() =>
    hasAndroidAllFilesAccess(),
  );
  const [previewProvider, setPreviewProvider] = useState<SyncProviderKind>("syncthing");
  const activeProvider: SyncProviderKind = supported
    ? (status?.activeProvider ?? "syncthing")
    : previewProvider;

  // Per-provider form inputs (secrets are never echoed back from backend)
  const [folderPath, setFolderPath] = useState(status?.syncthing.folderPath ?? "");
  const [supabaseUrl, setSupabaseUrl] = useState(status?.supabase.projectUrl ?? "");
  const [supabaseBucket, setSupabaseBucket] = useState(status?.supabase.bucket ?? "");
  const [supabasePrefix, setSupabasePrefix] = useState(status?.supabase.prefix ?? "");
  const [supabaseApiKey, setSupabaseApiKey] = useState("");
  const [firebaseBucket, setFirebaseBucket] = useState(status?.firebase.bucket ?? "");
  const [firebasePrefix, setFirebasePrefix] = useState(status?.firebase.prefix ?? "");
  const [firebaseWebApiKey, setFirebaseWebApiKey] = useState("");
  const [firebaseEmail, setFirebaseEmail] = useState(status?.firebase.email ?? "");
  const [firebasePassword, setFirebasePassword] = useState("");
  const [clientId, setClientId] = useState(status?.googleDrive.clientId ?? cloudSync.connection?.clientId ?? "");
  const [clientSecret, setClientSecret] = useState("");

  const [guideOpen, setGuideOpen] = useState<Record<SyncProviderKind, boolean>>({
    syncthing: false,
    supabase: false,
    firebase: false,
    google_drive: false,
  });
  const [confirmClear, setConfirmClear] = useState<SyncProviderKind | null>(null);
  const [passphrase, setPassphrase] = useState("");
  const [confirmPassphrase, setConfirmPassphrase] = useState("");
  const [recoveryKeyInput, setRecoveryKeyInput] = useState("");
  const [unlockMode, setUnlockMode] = useState<"passphrase" | "recovery">("passphrase");
  const [vaultError, setVaultError] = useState<string | null>(null);
  const [recoveryCopied, setRecoveryCopied] = useState(false);
  const [recoveryConfirmed, setRecoveryConfirmed] = useState(false);

  // Sync non-secret fields from hydrated status when loaded
  useEffect(() => {
    if (!status) return;
    if (status.syncthing.folderPath && !folderPath) setFolderPath(status.syncthing.folderPath);
    if (status.supabase.projectUrl && !supabaseUrl) setSupabaseUrl(status.supabase.projectUrl);
    if (status.supabase.bucket && !supabaseBucket) setSupabaseBucket(status.supabase.bucket);
    if (status.supabase.prefix && !supabasePrefix) setSupabasePrefix(status.supabase.prefix);
    if (status.firebase.bucket && !firebaseBucket) setFirebaseBucket(status.firebase.bucket);
    if (status.firebase.prefix && !firebasePrefix) setFirebasePrefix(status.firebase.prefix);
    if (status.firebase.email && !firebaseEmail) setFirebaseEmail(status.firebase.email);
    if (status.googleDrive.clientId && !clientId) setClientId(status.googleDrive.clientId);
  }, [status]);

  // Re-check Android All Files Access when returning from Android Settings.
  useEffect(() => {
    if (!isMobileSync) return;
    const refreshPermission = () => setHasAllFilesAccess(hasAndroidAllFilesAccess());
    refreshPermission();
    const onVisibility = () => {
      if (document.visibilityState === "visible") refreshPermission();
    };
    window.addEventListener("focus", refreshPermission);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("focus", refreshPermission);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [isMobileSync]);

  const busy = cloudSync.busy;
  const needsSharedStoragePermission =
    isMobileSync && isSharedExternalStoragePath(folderPath) && !hasAllFilesAccess;
  const activeMeta = PROVIDERS.find((p) => p.id === activeProvider) ?? PROVIDERS[0];
  const activeProviderName = t(activeMeta.nameKey);
  const activeReady = isProviderReady(status, activeProvider);
  const activeTarget = activeProviderTarget(status, activeProvider);
  const remoteHeader = cloudSync.inspection?.remoteHeader ?? null;
  const hasLocalVault = Boolean(status?.vaultInitialized);
  const unlocked = Boolean(status?.vaultUnlocked);
  const canUnlockRemote = !hasLocalVault && remoteHeader !== null;
  const unlockHeader = hasLocalVault ? null : remoteHeader;
  const report = status?.lastSyncReport ?? null;
  const lastSyncError = status?.lastSyncError ?? null;

  const handleSyncNow = async (forceCompact = false) => {
    activityStatus.start(tf("activitySyncRunning", { provider: activeProviderName }), activeTarget);
    const res = await syncCloudNow(forceCompact);
    if (res && res.status === "SYNCED") {
      activityStatus.succeed(t("activitySyncDone"), activeProviderName);
    } else if (res) {
      activityStatus.fail(t("activitySyncFailed"), res.status);
    } else {
      activityStatus.fail(t("activitySyncFailed"), useHerTa.getState().cloudSync.error ?? undefined);
    }
  };

  const providerBadge = (id: SyncProviderKind): { label: string; active: boolean } => {
    if (!supported) return { label: t("syncCloudDesktopOnly"), active: false };
    const ready = isProviderReady(status, id);
    if (id === "google_drive") {
      return {
        label: ready ? t("syncCloudConnected") : t("syncCloudDisconnected"),
        active: ready,
      };
    }
    return {
      label: ready ? t("syncProviderReady") : t("syncProviderNotConfigured"),
      active: ready,
    };
  };

  const handleSelectProvider = async (id: SyncProviderKind) => {
    if (!supported) {
      setPreviewProvider(id);
      return;
    }
    if (id === activeProvider || busy) return;
    await setSyncProvider(id);
  };

  const handleBrowseFolder = async () => {
    if (!supported || busy) return;
    const picked = await pickSyncthingFolder();
    if (picked) setFolderPath(picked);
  };

  const handleSaveSyncthing = async () => {
    await saveSyncthingConfig(folderPath.trim());
  };

  const handleSaveSupabase = async () => {
    const ok = await saveSupabaseConfig({
      projectUrl: supabaseUrl.trim(),
      bucket: supabaseBucket.trim(),
      prefix: supabasePrefix.trim() || null,
      apiKey: supabaseApiKey.trim() || null,
    });
    if (ok) setSupabaseApiKey("");
  };

  const handleSaveFirebase = async () => {
    const ok = await saveFirebaseConfig({
      bucket: firebaseBucket.trim(),
      prefix: firebasePrefix.trim() || null,
      webApiKey: firebaseWebApiKey.trim() || null,
      email: firebaseEmail.trim(),
      password: firebasePassword.trim() || null,
    });
    if (ok) {
      setFirebaseWebApiKey("");
      setFirebasePassword("");
    }
  };

  const handleConnectDrive = async () => {
    await connectDrive(clientId.trim(), clientSecret.trim() || null);
    setClientSecret("");
  };

  const handleConfirmClear = async () => {
    if (!confirmClear) return;
    if (confirmClear === "google_drive") {
      await disconnectDrive();
    } else {
      await clearSyncProviderConfig(confirmClear);
    }
    if (confirmClear === "syncthing") setFolderPath("");
    if (confirmClear === "supabase") {
      setSupabaseUrl("");
      setSupabaseBucket("");
      setSupabasePrefix("");
      setSupabaseApiKey("");
    }
    if (confirmClear === "firebase") {
      setFirebaseBucket("");
      setFirebasePrefix("");
      setFirebaseWebApiKey("");
      setFirebaseEmail("");
      setFirebasePassword("");
    }
    setConfirmClear(null);
  };

  const handleCreateVault = async () => {
    setVaultError(null);
    if (!passphrase) {
      setVaultError(t("syncVaultPassphraseRequired"));
      return;
    }
    if (passphrase !== confirmPassphrase) {
      setVaultError(t("syncVaultPassphraseMismatch"));
      return;
    }
    const key = await createVault(passphrase);
    if (key) {
      setPassphrase("");
      setConfirmPassphrase("");
      setRecoveryCopied(false);
      setRecoveryConfirmed(false);
    }
  };

  const handleUnlockVault = async () => {
    setVaultError(null);
    if (unlockMode === "passphrase") {
      if (!passphrase) {
        setVaultError(t("syncVaultPassphraseRequired"));
        return;
      }
      const ok = await unlockVault(passphrase, unlockHeader);
      if (ok) setPassphrase("");
      return;
    }
    if (!recoveryKeyInput.trim()) {
      setVaultError(t("syncVaultRecoveryRequired"));
      return;
    }
    const ok = await unlockVaultWithRecoveryKey(recoveryKeyInput.trim(), unlockHeader);
    if (ok) setRecoveryKeyInput("");
  };

  const handleCopyRecovery = async () => {
    if (!cloudSync.recoveryKey) return;
    await copyToClipboard(cloudSync.recoveryKey);
    setRecoveryCopied(true);
  };

  const toggleGuide = (id: SyncProviderKind) => {
    setGuideOpen((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  return (
    <>
      <Card className="px-5 py-4">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="flex items-center gap-2">
            <ProviderIcon provider={activeProvider} className="h-4 w-4 text-muted-foreground" />
            <div>
              <div className="text-sm font-semibold">{t("syncCloudTitle")}</div>
              <div className="mt-0.5 text-xs text-muted-foreground">{t("syncCloudHint")}</div>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            {!supported ? (
              <StatusPill>{t("syncCloudDesktopOnly")}</StatusPill>
            ) : (
              status && (
                <>
                  <StatusPill active={activeReady}>{providerBadge(activeProvider).label}</StatusPill>
                  <StatusPill active={status.vaultUnlocked}>
                    {status.vaultUnlocked
                      ? t("syncCloudVaultUnlocked")
                      : status.vaultInitialized
                        ? t("syncCloudVaultLocked")
                        : t("syncCloudVaultMissing")}
                  </StatusPill>
                </>
              )
            )}
          </div>
        </div>

        {!supported && (
          <div className="mt-3 rounded-md border border-border bg-muted/30 px-3 py-2 text-xs text-muted-foreground">
            {t("syncCloudDesktopFallback")}
          </div>
        )}

        {/* Provider Switcher in strict priority order: Syncthing -> Supabase -> Firebase -> Google Drive */}
        <div className="@container mt-3">
          <div
            role="tablist"
            aria-label={t("syncCloudTitle")}
            className="grid grid-cols-1 gap-2 @sm:grid-cols-2 @4xl:grid-cols-4"
          >
            {PROVIDERS.map((provider) => {
              const selected = activeProvider === provider.id;
              const badge = providerBadge(provider.id);
              return (
                <button
                  key={provider.id}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  data-provider={provider.id}
                  disabled={busy}
                  onClick={() => void handleSelectProvider(provider.id)}
                  className={cn(
                    "flex min-w-0 cursor-pointer flex-col items-start overflow-hidden rounded-md border p-3 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-foreground",
                    selected
                      ? "border-foreground bg-muted/60"
                      : "border-border bg-background hover:bg-muted/30",
                    busy && "cursor-not-allowed opacity-60",
                  )}
                >
                  <div className="flex w-full min-w-0 flex-wrap items-center justify-between gap-1.5">
                    <span className="flex min-w-0 items-center gap-1.5 text-xs font-semibold">
                      <ProviderIcon provider={provider.id} className="h-3.5 w-3.5 shrink-0" />
                      <span className="truncate">{t(provider.nameKey)}</span>
                    </span>
                    {provider.recommended && (
                      <StatusPill active={selected}>{t("syncProviderRecommended")}</StatusPill>
                    )}
                  </div>
                  <div className="mt-1 text-[11px] leading-snug text-muted-foreground">
                    {t(provider.subKey)}
                  </div>
                  <div className="mt-2">
                    <StatusPill active={badge.active}>{badge.label}</StatusPill>
                  </div>
                </button>
              );
            })}
          </div>
        </div>

        {cloudSync.error && (
          <div
            className="mt-3 flex items-start gap-1.5 rounded-md border border-border bg-muted/40 px-3 py-2 text-xs"
            role="alert"
          >
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span>{tf("syncCloudErrorPrefix", { reason: cloudSync.error })}</span>
          </div>
        )}
        {lastSyncError && !cloudSync.error && (
          <div
            className="mt-3 flex items-start gap-1.5 rounded-md border border-border bg-muted/40 px-3 py-2 text-xs"
            role="alert"
          >
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span>{tf("syncCloudErrorPrefix", { reason: lastSyncError })}</span>
          </div>
        )}
        {cloudSync.testResult && (
          <div
            className="mt-3 flex items-start gap-1.5 rounded-md border border-border bg-muted/30 px-3 py-2 text-xs"
            role="status"
          >
            <Check className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span>{tf("syncTestSuccess", { message: cloudSync.testResult.message })}</span>
          </div>
        )}

        {supported && cloudSync.loading && !status && (
          <div className="mt-3 flex items-center gap-2 text-xs text-muted-foreground" role="status">
            <RefreshCw className="h-3.5 w-3.5 animate-spin" />
            <span>{t("syncCloudBusy")}</span>
          </div>
        )}

        {/* Active Provider Configuration Form */}
        <div className="mt-4 rounded-md border border-border p-3.5">
          {activeProvider === "syncthing" && (
            <div className="space-y-3">
              <div>
                <label htmlFor="sync-syncthing-folder" className="label-mono">
                  {t("syncFolderPathLabel")}
                </label>
                <div className="mt-1 flex flex-wrap gap-2 sm:flex-nowrap">
                  <Input
                    id="sync-syncthing-folder"
                    className="font-mono text-xs"
                    value={folderPath}
                    placeholder={
                      platformInfo?.defaultSyncDir ?? t("syncFolderPathPlaceholder")
                    }
                    autoComplete="off"
                    disabled={!supported || busy}
                    onChange={(event) => setFolderPath(event.target.value)}
                  />
                  {supportsFolderPicker && (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="shrink-0"
                      disabled={!supported || busy}
                      onClick={() => void handleBrowseFolder()}
                    >
                      <FolderOpen className="h-3.5 w-3.5" />
                      {t("syncBrowseFolder")}
                    </Button>
                  )}
                </div>
              </div>

              {isMobileSync && !supportsFolderPicker && (platformInfo?.defaultSyncDir || platformInfo?.appDataSyncDir) && (
                <div className="space-y-1.5">
                  <div className="label-mono">{t("syncFolderMobilePresets")}</div>
                  <div className="flex flex-wrap gap-2">
                    {platformInfo.defaultSyncDir && (
                      <Button
                        type="button"
                        variant={folderPath.trim() === platformInfo.defaultSyncDir ? "default" : "outline"}
                        size="sm"
                        disabled={!supported || busy}
                        onClick={() => setFolderPath(platformInfo.defaultSyncDir ?? "")}
                      >
                        {t("syncFolderPresetShared")}
                      </Button>
                    )}
                    {platformInfo.appDataSyncDir && (
                      <Button
                        type="button"
                        variant={folderPath.trim() === platformInfo.appDataSyncDir ? "default" : "outline"}
                        size="sm"
                        disabled={!supported || busy}
                        onClick={() => setFolderPath(platformInfo.appDataSyncDir ?? "")}
                      >
                        {t("syncFolderPresetPrivate")}
                      </Button>
                    )}
                  </div>
                </div>
              )}

              {isMobileSync && isSharedExternalStoragePath(folderPath) && (
                <div
                  className="space-y-2 rounded-md border border-border bg-muted/30 p-3 text-xs"
                  data-testid="android-storage-permission-panel"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-medium">{t("syncStoragePermissionLabel")}</span>
                    <StatusPill active={hasAllFilesAccess}>
                      {hasAllFilesAccess
                        ? t("syncStoragePermissionGranted")
                        : t("syncStoragePermissionRequired")}
                    </StatusPill>
                  </div>
                  {!hasAllFilesAccess && (
                    <>
                      <p className="text-[11px] leading-relaxed text-muted-foreground">
                        {t("syncStoragePermissionWarning")}
                      </p>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => requestAndroidAllFilesAccess()}
                      >
                        {t("syncStoragePermissionGrantBtn")}
                      </Button>
                    </>
                  )}
                </div>
              )}

              <div className="flex flex-wrap items-center gap-2">
                <Button
                  size="sm"
                  disabled={!supported || busy || !folderPath.trim() || needsSharedStoragePermission}
                  onClick={() => void handleSaveSyncthing()}
                >
                  {t("syncSaveFolder")}
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={
                    !supported ||
                    busy ||
                    !status?.syncthing.configured ||
                    needsSharedStoragePermission
                  }
                  onClick={() => void testSyncProviderConnection("syncthing")}
                >
                  {t("syncTestFolder")}
                </Button>
                {status?.syncthing.configured && (
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={!supported || busy}
                    onClick={() => setConfirmClear("syncthing")}
                  >
                    {t("syncClearConfig")}
                  </Button>
                )}
              </div>
            </div>
          )}

          {activeProvider === "supabase" && (
            <div className="space-y-3">
              <div className="grid gap-2 sm:grid-cols-2">
                <div>
                  <label htmlFor="sync-supabase-url" className="label-mono">
                    {t("syncSupabaseUrl")}
                  </label>
                  <Input
                    id="sync-supabase-url"
                    className="mt-1 font-mono text-xs"
                    value={supabaseUrl}
                    placeholder={t("syncSupabaseUrlPlaceholder")}
                    autoComplete="off"
                    disabled={!supported || busy}
                    onChange={(event) => setSupabaseUrl(event.target.value)}
                  />
                </div>
                <div>
                  <label htmlFor="sync-supabase-bucket" className="label-mono">
                    {t("syncSupabaseBucket")}
                  </label>
                  <Input
                    id="sync-supabase-bucket"
                    className="mt-1 font-mono text-xs"
                    value={supabaseBucket}
                    placeholder={t("syncSupabaseBucketPlaceholder")}
                    autoComplete="off"
                    disabled={!supported || busy}
                    onChange={(event) => setSupabaseBucket(event.target.value)}
                  />
                </div>
                <div>
                  <label htmlFor="sync-supabase-prefix" className="label-mono">
                    {t("syncSupabasePrefix")}
                  </label>
                  <Input
                    id="sync-supabase-prefix"
                    className="mt-1 font-mono text-xs"
                    value={supabasePrefix}
                    placeholder={t("syncSupabasePrefixPlaceholder")}
                    autoComplete="off"
                    disabled={!supported || busy}
                    onChange={(event) => setSupabasePrefix(event.target.value)}
                  />
                </div>
                <div>
                  <div className="flex items-center justify-between gap-2">
                    <label htmlFor="sync-supabase-key" className="label-mono">
                      {t("syncSupabaseApiKey")}
                    </label>
                    {status?.supabase.hasApiKey && (
                      <StatusPill active>{t("syncSavedOnDevice")}</StatusPill>
                    )}
                  </div>
                  <Input
                    id="sync-supabase-key"
                    type="password"
                    className="mt-1 font-mono text-xs"
                    value={supabaseApiKey}
                    placeholder={
                      status?.supabase.hasApiKey
                        ? t("syncSupabaseApiKeyKeepHint")
                        : t("syncSupabaseApiKeyPlaceholder")
                    }
                    autoComplete="off"
                    disabled={!supported || busy}
                    onChange={(event) => setSupabaseApiKey(event.target.value)}
                  />
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  size="sm"
                  disabled={
                    !supported ||
                    busy ||
                    !supabaseUrl.trim() ||
                    !supabaseBucket.trim() ||
                    (!supabaseApiKey.trim() && !status?.supabase.hasApiKey)
                  }
                  onClick={() => void handleSaveSupabase()}
                >
                  {t("syncSaveConfig")}
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={!supported || busy || !status?.supabase.configured}
                  onClick={() => void testSyncProviderConnection("supabase")}
                >
                  {t("syncTestConnection")}
                </Button>
                {(status?.supabase.configured || status?.supabase.hasApiKey) && (
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={!supported || busy}
                    onClick={() => setConfirmClear("supabase")}
                  >
                    {t("syncClearConfig")}
                  </Button>
                )}
              </div>
            </div>
          )}

          {activeProvider === "firebase" && (
            <div className="space-y-3">
              <div className="grid gap-2 sm:grid-cols-2">
                <div>
                  <label htmlFor="sync-firebase-bucket" className="label-mono">
                    {t("syncFirebaseBucket")}
                  </label>
                  <Input
                    id="sync-firebase-bucket"
                    className="mt-1 font-mono text-xs"
                    value={firebaseBucket}
                    placeholder={t("syncFirebaseBucketPlaceholder")}
                    autoComplete="off"
                    disabled={!supported || busy}
                    onChange={(event) => setFirebaseBucket(event.target.value)}
                  />
                </div>
                <div>
                  <label htmlFor="sync-firebase-prefix" className="label-mono">
                    {t("syncFirebasePrefix")}
                  </label>
                  <Input
                    id="sync-firebase-prefix"
                    className="mt-1 font-mono text-xs"
                    value={firebasePrefix}
                    placeholder={t("syncFirebasePrefixPlaceholder")}
                    autoComplete="off"
                    disabled={!supported || busy}
                    onChange={(event) => setFirebasePrefix(event.target.value)}
                  />
                </div>
                <div>
                  <div className="flex items-center justify-between gap-2">
                    <label htmlFor="sync-firebase-key" className="label-mono">
                      {t("syncFirebaseWebApiKey")}
                    </label>
                    {status?.firebase.hasWebApiKey && (
                      <StatusPill active>{t("syncSavedOnDevice")}</StatusPill>
                    )}
                  </div>
                  <Input
                    id="sync-firebase-key"
                    type="password"
                    className="mt-1 font-mono text-xs"
                    value={firebaseWebApiKey}
                    placeholder={
                      status?.firebase.hasWebApiKey
                        ? t("syncSupabaseApiKeyKeepHint")
                        : t("syncFirebaseWebApiKeyPlaceholder")
                    }
                    autoComplete="off"
                    disabled={!supported || busy}
                    onChange={(event) => setFirebaseWebApiKey(event.target.value)}
                  />
                </div>
                <div>
                  <label htmlFor="sync-firebase-email" className="label-mono">
                    {t("syncFirebaseEmail")}
                  </label>
                  <Input
                    id="sync-firebase-email"
                    type="email"
                    className="mt-1 text-xs"
                    value={firebaseEmail}
                    placeholder={t("syncFirebaseEmailPlaceholder")}
                    autoComplete="off"
                    disabled={!supported || busy}
                    onChange={(event) => setFirebaseEmail(event.target.value)}
                  />
                </div>
              </div>
              <div>
                <div className="flex items-center justify-between gap-2">
                  <label htmlFor="sync-firebase-password" className="label-mono">
                    {t("syncFirebasePassword")}
                  </label>
                  {status?.firebase.hasSession && (
                    <StatusPill active>{t("syncFirebaseSessionSaved")}</StatusPill>
                  )}
                </div>
                <Input
                  id="sync-firebase-password"
                  type="password"
                  className="mt-1 text-xs"
                  value={firebasePassword}
                  placeholder={t("syncFirebasePasswordPlaceholder")}
                  autoComplete="off"
                  disabled={!supported || busy}
                  onChange={(event) => setFirebasePassword(event.target.value)}
                />
                <div className="mt-1 text-[11px] text-muted-foreground">
                  {t("syncFirebasePasswordHint")}
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  size="sm"
                  disabled={
                    !supported ||
                    busy ||
                    !firebaseBucket.trim() ||
                    !firebaseEmail.trim() ||
                    (!firebaseWebApiKey.trim() && !status?.firebase.hasWebApiKey) ||
                    (!firebasePassword.trim() && !status?.firebase.hasSession)
                  }
                  onClick={() => void handleSaveFirebase()}
                >
                  {t("syncFirebaseSignInSave")}
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={!supported || busy || !status?.firebase.configured}
                  onClick={() => void testSyncProviderConnection("firebase")}
                >
                  {t("syncTestConnection")}
                </Button>
                {(status?.firebase.configured || status?.firebase.hasSession) && (
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={!supported || busy}
                    onClick={() => setConfirmClear("firebase")}
                  >
                    {t("syncFirebaseSignOutClear")}
                  </Button>
                )}
              </div>
            </div>
          )}

          {activeProvider === "google_drive" && (
            <div className="space-y-3">
              {isMobileSync && (
                <div
                  className="flex items-start gap-2 rounded-md border border-border bg-muted/30 px-3 py-2 text-xs text-muted-foreground"
                  role="note"
                  data-testid="drive-mobile-notice"
                >
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-foreground" aria-hidden="true" />
                  <span>{t("syncDriveMobileNotice")}</span>
                </div>
              )}
              {(!supported || !status?.googleDrive.connected) && (
                <>
                  <div className="grid gap-2 sm:grid-cols-2">
                    <div>
                      <label htmlFor="cloud-client-id" className="label-mono">
                        {t("syncCloudClientId")}
                      </label>
                      <Input
                        id="cloud-client-id"
                        className="mt-1 font-mono text-xs"
                        value={clientId}
                        placeholder={t("syncCloudClientIdPlaceholder")}
                        autoComplete="off"
                        disabled={!supported || busy}
                        onChange={(event) => setClientId(event.target.value)}
                      />
                    </div>
                    <div>
                      <label htmlFor="cloud-client-secret" className="label-mono">
                        {t("syncCloudClientSecret")}
                      </label>
                      <Input
                        id="cloud-client-secret"
                        type="password"
                        className="mt-1 font-mono text-xs"
                        value={clientSecret}
                        placeholder={t("syncCloudClientSecretPlaceholder")}
                        autoComplete="off"
                        disabled={!supported || busy}
                        onChange={(event) => setClientSecret(event.target.value)}
                      />
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-[11px] text-muted-foreground">{t("syncCloudOAuthHint")}</span>
                    <Button
                      size="sm"
                      disabled={!supported || busy || !clientId.trim()}
                      onClick={() => void handleConnectDrive()}
                    >
                      <Cloud className="h-3.5 w-3.5" />
                      {busy ? t("syncCloudBusy") : t("syncCloudConnect")}
                    </Button>
                  </div>
                </>
              )}
              {supported && status?.googleDrive.connected && (
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="label-mono">{t("syncCloudClientId")}</div>
                    <div className="mt-0.5 truncate font-mono text-xs">
                      {status.googleDrive.clientId ?? "-"}
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={busy}
                      onClick={() => void testSyncProviderConnection("google_drive")}
                    >
                      {t("syncTestConnection")}
                    </Button>
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={busy}
                      onClick={() => setConfirmClear("google_drive")}
                    >
                      {t("syncCloudDisconnect")}
                    </Button>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Collapsible Setup Guide */}
          <div className="mt-3 border-t border-border pt-2.5">
            <button
              type="button"
              aria-expanded={guideOpen[activeProvider]}
              onClick={() => toggleGuide(activeProvider)}
              className="flex w-full cursor-pointer items-center justify-between gap-2 py-1 text-left text-xs font-medium text-foreground hover:opacity-80"
            >
              <span>{t(activeMeta.guideToggleKey)}</span>
              {guideOpen[activeProvider] ? (
                <ChevronDown className="h-3.5 w-3.5 shrink-0" />
              ) : (
                <ChevronRight className="h-3.5 w-3.5 shrink-0" />
              )}
            </button>
            {guideOpen[activeProvider] && (
              <ol className="mt-2 list-decimal space-y-1.5 pl-4 text-xs text-muted-foreground">
                {activeMeta.guideStepKeys.map((stepKey) => (
                  <li key={stepKey}>{t(stepKey)}</li>
                ))}
              </ol>
            )}
          </div>
        </div>
      </Card>

      {/* Shared Sync Actions & Compaction Card */}
      {supported && status && activeReady && (
        <Card className="px-5 py-4">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <div className="text-sm font-semibold">{t("syncActionsTitle")}</div>
              <div className="mt-0.5 text-xs text-muted-foreground">
                {tf("syncActionsHint", { provider: activeProviderName })}
              </div>
            </div>
          </div>

          <div className="mt-3 grid gap-2 sm:grid-cols-3">
            <div className="rounded-md border border-border bg-muted/30 px-3 py-2.5">
              <div className="label-mono">{t("syncCloudLastSync")}</div>
              <div className="num mt-1 text-xs">
                {status.lastSyncAt
                  ? formatCloudTimestamp(status.lastSyncAt, locale)
                  : t("syncCloudNeverSynced")}
              </div>
            </div>
            <div className="rounded-md border border-border bg-muted/30 px-3 py-2.5">
              <div className="label-mono">{t("syncCloudRemoteDeltas")}</div>
              <div className="num mt-1 text-sm font-medium leading-none">
                {tf("syncCompactProgress", { count: status.remoteDeltaCount })}
              </div>
            </div>
            <div className="rounded-md border border-border bg-muted/30 px-3 py-2.5">
              <div className="label-mono">{t("syncCloudAutoSync")}</div>
              <div className="mt-1 flex items-center gap-2">
                <Switch
                  id="cloud-auto-sync"
                  checked={status.autoSyncEnabled}
                  disabled={busy}
                  onCheckedChange={(checked) => void setAutoSyncEnabled(checked)}
                />
                <label htmlFor="cloud-auto-sync" className="text-[11px] text-muted-foreground">
                  {t("syncCloudAutoSyncHint")}
                </label>
              </div>
            </div>
          </div>

          <div className="mt-3 flex flex-wrap items-center gap-2">
            <Button size="sm" disabled={busy} onClick={() => void handleSyncNow(false)}>
              <RefreshCw className={cn("h-3.5 w-3.5", busy && "animate-spin")} />
              {busy
                ? t("syncCloudSyncing")
                : tf("syncSyncNowProvider", { provider: activeProviderName })}
            </Button>
            <Button
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={() => void inspectRemoteVault(activeProvider)}
            >
              <ShieldCheck className="h-3.5 w-3.5" />
              {t("syncCloudInspect")}
            </Button>
            <Button
              variant="outline"
              size="sm"
              disabled={busy || status.remoteDeltaCount === 0}
              onClick={() => void handleSyncNow(true)}
            >
              <Archive className="h-3.5 w-3.5" />
              {t("syncCompactButton")}
            </Button>
          </div>

          {cloudSync.inspection && (
            <div
              className="mt-3 rounded-md border border-border bg-muted/30 px-3 py-2 text-xs"
              role="status"
            >
              <div className="num">
                {tf("syncCloudInspectionSummary", {
                  snapshots: cloudSync.inspection.snapshotCount,
                  deltas: cloudSync.inspection.deltaCount,
                })}
              </div>
              {cloudSync.inspection.latestSnapshotName && (
                <div className="mt-0.5 truncate font-mono text-[11px] text-muted-foreground">
                  {cloudSync.inspection.latestSnapshotName}
                </div>
              )}
              {!hasLocalVault && remoteHeader && (
                <div className="mt-1 text-muted-foreground">{t("syncVaultRemoteDetected")}</div>
              )}
            </div>
          )}

          {report && (
            <div
              className="mt-3 rounded-md border border-border bg-muted/30 px-3 py-2 text-xs"
              role="status"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-semibold">{t("syncCloudReportTitle")}</span>
                <StatusPill active={report.status === "SYNCED"}>
                  {t(cloudStatusKey(report.status))}
                </StatusPill>
              </div>
              <div className="num mt-1.5 text-[11px]">
                {tf("syncCloudReportCounts", {
                  downloadedSnapshots: report.downloadedSnapshots,
                  downloadedDeltas: report.downloadedDeltas,
                  uploadedSnapshots: report.uploadedSnapshots,
                  uploadedDeltas: report.uploadedDeltas,
                })}
              </div>
              <div className="num mt-0.5 text-[11px] text-muted-foreground">
                {tf("syncCloudReportOps", {
                  applied: report.appliedOps,
                  skipped: report.skippedOps,
                  conflicts: report.conflictsOpened,
                  open: report.openConflictCount,
                })}
              </div>
              <div className="num mt-0.5 text-[11px] text-muted-foreground">
                {tf("syncCloudReportCompaction", {
                  deleted: report.deletedFiles,
                  remote: report.remoteDeltaCount,
                  compacted: String(report.compacted),
                })}
              </div>
              <div className="num mt-0.5 text-[10px] text-muted-foreground">
                {formatCloudTimestamp(report.completedAt, locale)}
              </div>
              {report.warnings.length > 0 && (
                <div className="mt-1.5 flex items-start gap-1.5 text-[11px] text-muted-foreground">
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  <span>{tf("syncCloudWarnings", { warnings: report.warnings.join(" · ") })}</span>
                </div>
              )}
            </div>
          )}
        </Card>
      )}

      {/* Shared E2EE Vault Card */}
      {supported && status && (
        <Card className="px-5 py-4">
          <div className="flex items-start gap-2">
            <KeyRound className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />
            <div>
              <div className="text-sm font-semibold">{t("syncVaultTitle")}</div>
              <div className="mt-0.5 text-xs text-muted-foreground">{t("syncVaultHint")}</div>
            </div>
          </div>

          {status.usingKeyringFallback && (
            <div
              className="mt-3 flex items-start gap-1.5 rounded-md border border-border bg-muted/40 px-3 py-2 text-xs"
              role="status"
            >
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span>{t("syncCloudKeyringFallback")}</span>
            </div>
          )}

          {cloudSync.recoveryKey && (
            <div className="mt-3 rounded-md border border-foreground bg-muted/50 px-3 py-3" role="status">
              <div className="flex items-start gap-2">
                <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0" />
                <div className="min-w-0 flex-1">
                  <div className="text-xs font-semibold">{t("syncVaultRecoveryTitle")}</div>
                  <div className="mt-0.5 text-[11px] text-muted-foreground">
                    {t("syncVaultRecoveryDesc")}
                  </div>
                  <div className="num mt-2 break-all rounded-sm border border-border bg-background px-2 py-1.5 font-mono text-[11px]">
                    {cloudSync.recoveryKey}
                  </div>
                  <label className="mt-2.5 flex cursor-pointer items-center gap-2 text-xs">
                    <input
                      type="checkbox"
                      checked={recoveryConfirmed}
                      onChange={(event) => setRecoveryConfirmed(event.target.checked)}
                      className="h-3.5 w-3.5 cursor-pointer accent-foreground"
                    />
                    <span>{t("syncVaultRecoveryConfirmCheck")}</span>
                  </label>
                  <div className="mt-2.5 flex flex-wrap items-center gap-2">
                    <Button variant="outline" size="sm" onClick={() => void handleCopyRecovery()}>
                      {recoveryCopied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                      {t("syncVaultRecoveryCopy")}
                    </Button>
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => {
                        const fileName = `herta-recovery-key${status.vaultId ? `-${status.vaultId.slice(0, 8)}` : ""}.txt`;
                        downloadRecoveryKeyFile(cloudSync.recoveryKey ?? "", status.vaultId, {
                          loading: tf("activitySavingFile", { file: fileName }),
                          success: tf("activitySavedFile", { file: fileName }),
                          error: tf("activitySaveFailed", { file: fileName }),
                        });
                      }}
                    >
                      <Download className="h-3.5 w-3.5" />
                      {t("syncVaultRecoveryDownload")}
                    </Button>
                    {recoveryCopied && (
                      <span className="text-[11px] text-muted-foreground">
                        {t("syncVaultRecoveryCopied")}
                      </span>
                    )}
                    <Button
                      size="sm"
                      disabled={!recoveryConfirmed}
                      onClick={() => {
                        setRecoveryCopied(false);
                        setRecoveryConfirmed(false);
                        dismissVaultRecoveryKey();
                      }}
                    >
                      {t("syncVaultRecoveryDismiss")}
                    </Button>
                  </div>
                </div>
              </div>
            </div>
          )}

          {vaultError && (
            <div
              className="mt-3 flex items-start gap-1.5 rounded-md border border-border bg-muted/40 px-3 py-2 text-xs"
              role="alert"
            >
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span>{vaultError}</span>
            </div>
          )}

          {!activeReady && !status.vaultInitialized && !unlocked ? (
            <div className="mt-3 rounded-md border border-border bg-muted/30 px-3 py-2 text-xs text-muted-foreground">
              {tf("syncVaultConfigureFirst", { provider: activeProviderName })}
            </div>
          ) : unlocked ? (
            <div className="mt-3 space-y-2">
              <div className="rounded-md border border-border bg-muted/30 px-3 py-2">
                <div className="label-mono">{t("syncCloudVaultId")}</div>
                <div className="num mt-1 truncate font-mono text-xs" title={status.vaultId ?? ""}>
                  {status.vaultId ?? "-"}
                </div>
              </div>
              <div className="flex flex-wrap gap-2">
                <Button variant="outline" size="sm" disabled={busy} onClick={() => void lockVault()}>
                  <Lock className="h-3.5 w-3.5" />
                  {t("syncVaultLock")}
                </Button>
              </div>
            </div>
          ) : hasLocalVault || canUnlockRemote ? (
            <div className="mt-3 space-y-2">
              {canUnlockRemote && (
                <div
                  className="flex items-start gap-1.5 rounded-md border border-border bg-muted/40 px-3 py-2 text-xs"
                  role="status"
                >
                  <Unlock className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  <span>{t("syncVaultRemoteDetected")}</span>
                </div>
              )}
              <div className="inline-flex gap-1 rounded-md bg-muted p-0.5">
                <button
                  type="button"
                  aria-pressed={unlockMode === "passphrase"}
                  onClick={() => setUnlockMode("passphrase")}
                  className={cn(
                    "cursor-pointer rounded-sm px-2.5 py-1 text-xs font-medium",
                    unlockMode === "passphrase"
                      ? "bg-primary text-primary-foreground"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  {t("syncVaultUsePassphrase")}
                </button>
                <button
                  type="button"
                  aria-pressed={unlockMode === "recovery"}
                  onClick={() => setUnlockMode("recovery")}
                  className={cn(
                    "cursor-pointer rounded-sm px-2.5 py-1 text-xs font-medium",
                    unlockMode === "recovery"
                      ? "bg-primary text-primary-foreground"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  {t("syncVaultUseRecovery")}
                </button>
              </div>
              {unlockMode === "passphrase" ? (
                <div>
                  <label htmlFor="vault-unlock-passphrase" className="label-mono">
                    {t("syncVaultPassphrase")}
                  </label>
                  <Input
                    id="vault-unlock-passphrase"
                    type="password"
                    className="mt-1"
                    value={passphrase}
                    placeholder={t("syncVaultPassphrasePlaceholder")}
                    autoComplete="off"
                    disabled={busy}
                    onChange={(event) => setPassphrase(event.target.value)}
                  />
                </div>
              ) : (
                <div>
                  <label htmlFor="vault-unlock-recovery" className="label-mono">
                    {t("syncVaultRecoveryKey")}
                  </label>
                  <Input
                    id="vault-unlock-recovery"
                    className="mt-1 font-mono"
                    value={recoveryKeyInput}
                    placeholder={t("syncVaultRecoveryKeyPlaceholder")}
                    autoComplete="off"
                    disabled={busy}
                    onChange={(event) => setRecoveryKeyInput(event.target.value)}
                  />
                </div>
              )}
              <Button size="sm" disabled={busy} onClick={() => void handleUnlockVault()}>
                <Unlock className="h-3.5 w-3.5" />
                {busy ? t("syncCloudBusy") : t("syncVaultUnlock")}
              </Button>
            </div>
          ) : (
            <div className="mt-3 space-y-2">
              <div className="grid gap-2 sm:grid-cols-2">
                <div>
                  <label htmlFor="vault-create-passphrase" className="label-mono">
                    {t("syncVaultPassphrase")}
                  </label>
                  <Input
                    id="vault-create-passphrase"
                    type="password"
                    className="mt-1"
                    value={passphrase}
                    placeholder={t("syncVaultPassphrasePlaceholder")}
                    autoComplete="new-password"
                    disabled={busy}
                    onChange={(event) => setPassphrase(event.target.value)}
                  />
                </div>
                <div>
                  <label htmlFor="vault-confirm-passphrase" className="label-mono">
                    {t("syncVaultConfirmPassphrase")}
                  </label>
                  <Input
                    id="vault-confirm-passphrase"
                    type="password"
                    className="mt-1"
                    value={confirmPassphrase}
                    placeholder={t("syncVaultPassphrasePlaceholder")}
                    autoComplete="new-password"
                    disabled={busy}
                    onChange={(event) => setConfirmPassphrase(event.target.value)}
                  />
                </div>
              </div>
              <Button size="sm" disabled={busy} onClick={() => void handleCreateVault()}>
                <KeyRound className="h-3.5 w-3.5" />
                {busy ? t("syncCloudBusy") : t("syncVaultCreate")}
              </Button>
            </div>
          )}
        </Card>
      )}

      {/* Confirmation Dialog for Clearing / Disconnecting a Provider */}
      <Dialog
        open={confirmClear !== null}
        onOpenChange={(open) => {
          if (!open && !busy) setConfirmClear(null);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {confirmClear === "google_drive"
                ? t("syncCloudDisconnectTitle")
                : tf("syncClearConfigTitle", {
                    provider: confirmClear
                      ? t(PROVIDERS.find((p) => p.id === confirmClear)?.nameKey ?? "syncProviderSyncthingName")
                      : "",
                  })}
            </DialogTitle>
            <DialogDescription>
              {confirmClear === "google_drive"
                ? t("syncCloudDisconnectDesc")
                : tf("syncClearConfigDesc", {
                    provider: confirmClear
                      ? t(PROVIDERS.find((p) => p.id === confirmClear)?.nameKey ?? "syncProviderSyncthingName")
                      : "",
                  })}
            </DialogDescription>
          </DialogHeader>
          <div className="flex justify-end gap-2">
            <Button variant="outline" size="sm" disabled={busy} onClick={() => setConfirmClear(null)}>
              {t("syncResolveCancel")}
            </Button>
            <Button size="sm" disabled={busy} onClick={() => void handleConfirmClear()}>
              {confirmClear === "google_drive" ? t("syncCloudDisconnect") : t("syncClearConfig")}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
