import { useMemo, useRef, useState } from "react";
import { AlertTriangle, ArrowLeftRight, Check, ChevronDown, ChevronRight, Copy, Download, RefreshCw, Upload } from "lucide-react";
import type { Locale, SyncConflict, SyncConflictChoice, SyncDeltaPacket } from "@herta/core-engine";
import { useHerTa } from "@/lib/store";
import { useT, useTf, type TranslationKey } from "@/lib/i18n";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import {
  activeSyncProviderLabelKey,
  CloudSyncSettings,
  hasAnyConfiguredSyncProvider,
  shouldAutoCollapseSyncSection,
} from "@/components/sync/cloud-sync-settings";
import { downloadTextFile } from "@/lib/file-download";
import { activityStatus } from "@/lib/activity-status";

type DeltaValidationErrorKey = Extract<TranslationKey, "syncErrJson" | "syncErrVersion" | "syncErrOps" | "syncErrOp">;

type DeltaValidation =
  | { ok: true; packet: SyncDeltaPacket }
  | { ok: false; key: DeltaValidationErrorKey; index?: number };

function validateDeltaPacket(value: unknown): DeltaValidation {
  if (!value || typeof value !== "object" || Array.isArray(value)) return { ok: false, key: "syncErrOps" };
  const record = value as Record<string, unknown>;
  if (record.formatVersion !== undefined && record.formatVersion !== 1) {
    return { ok: false, key: "syncErrVersion" };
  }
  if (!Array.isArray(record.ops)) return { ok: false, key: "syncErrOps" };
  for (let i = 0; i < record.ops.length; i += 1) {
    const op = record.ops[i] as Record<string, unknown> | null;
    if (!op || typeof op !== "object" || Array.isArray(op)) return { ok: false, key: "syncErrOp", index: i + 1 };
    for (const field of ["opId", "tableName", "recordId", "operation", "payloadJson", "hlcTimestamp", "deviceId"]) {
      if (typeof op[field] !== "string" || !(op[field] as string)) {
        return { ok: false, key: "syncErrOp", index: i + 1 };
      }
    }
  }
  return { ok: true, packet: record as unknown as SyncDeltaPacket };
}

interface DiffRow {
  path: string;
  local: string;
  remote: string;
  changed: boolean;
}

const SYNC_META_KEYS = new Set(["hlc_timestamp", "hlcTimestamp", "device_id", "deviceId"]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function humanizeLabel(raw: string): string {
  return raw
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[_-]+/g, " ")
    .trim()
    .replace(/\b\w/g, (letter) => letter.toUpperCase())
    .replace(/\bId\b/g, "ID")
    .replace(/\bHlc\b/g, "HLC");
}

function formatLeaf(value: unknown): string {
  if (value === null || value === undefined) return "—";
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

function parseJsonSafe(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
}

function sortArrayForDiff(list: unknown[]): unknown[] {
  const idOf = (item: unknown) => (isRecord(item) && typeof item.id === "string" ? item.id : "");
  return [...list].sort((left, right) => idOf(left).localeCompare(idOf(right)));
}

function collectDiff(local: unknown, remote: unknown, path: string[], rows: DiffRow[]): void {
  if (isRecord(local) || isRecord(remote)) {
    const left = isRecord(local) ? local : {};
    const right = isRecord(remote) ? remote : {};
    const keys = [...new Set([...Object.keys(left), ...Object.keys(right)])]
      .filter((key) => !SYNC_META_KEYS.has(key))
      .sort((a, b) => a.localeCompare(b));
    for (const key of keys) collectDiff(left[key], right[key], [...path, humanizeLabel(key)], rows);
    return;
  }
  if (Array.isArray(local) || Array.isArray(remote)) {
    const left = sortArrayForDiff(Array.isArray(local) ? local : []);
    const right = sortArrayForDiff(Array.isArray(remote) ? remote : []);
    const length = Math.max(left.length, right.length);
    for (let i = 0; i < length; i += 1) {
      const itemLeft = left[i];
      const itemRight = right[i];
      const id = isRecord(itemLeft) && typeof itemLeft.id === "string"
        ? itemLeft.id
        : isRecord(itemRight) && typeof itemRight.id === "string"
          ? itemRight.id
          : "";
      collectDiff(itemLeft, itemRight, [...path, id ? `#${id}` : `#${i + 1}`], rows);
    }
    return;
  }
  const localText = formatLeaf(local);
  const remoteText = formatLeaf(remote);
  rows.push({
    path: path.length > 0 ? path.join(" › ") : "—",
    local: localText,
    remote: remoteText,
    changed: localText !== remoteText,
  });
}

function buildDiffRows(localJson: string, remoteJson: string): DiffRow[] {
  const rows: DiffRow[] = [];
  collectDiff(parseJsonSafe(localJson), parseJsonSafe(remoteJson), [], rows);
  return rows;
}

function formatTimestamp(iso: string, locale: Locale): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString(locale === "id" ? "id-ID" : "en-US", { dateStyle: "medium", timeStyle: "short" });
}

export function SyncSettings({ initialExpanded }: { initialExpanded?: boolean } = {}) {
  const t = useT();
  const tf = useTf();
  const locale = useHerTa((s) => s.locale);
  const deviceId = useHerTa((s) => s.deviceId);
  const unsyncedOpCount = useHerTa((s) => s.unsyncedOpCount);
  const openConflictCount = useHerTa((s) => s.openConflictCount);
  const syncConflicts = useHerTa((s) => s.syncConflicts);
  const lastDeltaReport = useHerTa((s) => s.lastDeltaReport);
  const cloudSync = useHerTa((s) => s.cloudSync);
  const syncCloudNow = useHerTa((s) => s.syncCloudNow);
  const exportLocalDelta = useHerTa((s) => s.exportLocalDelta);
  const importLocalDelta = useHerTa((s) => s.importLocalDelta);
  const resolveSyncConflict = useHerTa((s) => s.resolveSyncConflict);

  const autoCollapsed = shouldAutoCollapseSyncSection({
    supported: cloudSync.supported,
    status: cloudSync.status,
    error: cloudSync.error,
    openConflictCount,
  });
  const [manualExpanded, setManualExpanded] = useState<boolean | null>(initialExpanded ?? null);
  const isExpanded = manualExpanded !== null ? manualExpanded : !autoCollapsed;
  const anyConfigured = hasAnyConfiguredSyncProvider(cloudSync.status);
  const activeProviderName = cloudSync.status
    ? t(activeSyncProviderLabelKey(cloudSync.status.activeProvider))
    : null;
  const canQuickSync = Boolean(
    cloudSync.supported &&
      anyConfigured &&
      cloudSync.status?.vaultUnlocked &&
      !cloudSync.busy,
  );

  const handleQuickSyncNow = async () => {
    const providerLabel = activeProviderName ?? t("syncSectionTitle");
    activityStatus.start(tf("activitySyncRunning", { provider: providerLabel }));
    const res = await syncCloudNow(false);
    if (res && res.status === "SYNCED") {
      activityStatus.succeed(t("activitySyncDone"), providerLabel);
    } else if (res) {
      activityStatus.fail(t("activitySyncFailed"), res.status);
    } else {
      activityStatus.fail(t("activitySyncFailed"), useHerTa.getState().cloudSync.error ?? undefined);
    }
  };

  const fileInputRef = useRef<HTMLInputElement>(null);
  const [filter, setFilter] = useState<"OPEN" | "RESOLVED">("OPEN");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<{ conflict: SyncConflict; choice: SyncConflictChoice } | null>(null);
  const [resolving, setResolving] = useState(false);
  const [inboxError, setInboxError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [copiedKind, setCopiedKind] = useState<"device" | "json" | null>(null);
  const [exportedJson, setExportedJson] = useState<string | null>(null);
  const [deltaMessage, setDeltaMessage] = useState<string | null>(null);
  const [copyMessage, setCopyMessage] = useState<string | null>(null);
  const [importError, setImportError] = useState<string | null>(null);

  const openList = useMemo(() => syncConflicts.filter((c) => c.status === "OPEN"), [syncConflicts]);
  const resolvedList = useMemo(() => syncConflicts.filter((c) => c.status !== "OPEN"), [syncConflicts]);
  const visible = useMemo(() => {
    const list = filter === "OPEN" ? openList : resolvedList;
    return [...list].sort((a, b) => b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id));
  }, [filter, openList, resolvedList]);
  const active = visible.find((c) => c.id === selectedId) ?? visible[0] ?? null;
  const diffRows = useMemo(
    () => (active ? buildDiffRows(active.localPayloadJson, active.remotePayloadJson) : []),
    [active],
  );

  const statusLabel = (status: SyncConflict["status"]) => {
    if (status === "OPEN") return t("syncConflictStatusOpen");
    if (status === "RESOLVED_LOCAL") return t("syncConflictStatusLocal");
    return t("syncConflictStatusRemote");
  };
  const entityLabel = (entityType: SyncConflict["entityType"]) =>
    entityType === "TRANSACTION_BUNDLE" ? t("syncEntityBundle") : t("syncEntityRecord");

  const copyText = async (text: string, kind: "device" | "json"): Promise<boolean> => {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
      } else {
        const area = document.createElement("textarea");
        area.value = text;
        area.style.position = "fixed";
        area.style.opacity = "0";
        document.body.appendChild(area);
        area.select();
        const ok = document.execCommand("copy");
        area.remove();
        if (!ok) throw new Error("copy failed");
      }
      setCopiedKind(kind);
      return true;
    } catch {
      return false;
    }
  };

  const handleCopyJson = async () => {
    if (!exportedJson) return;
    setCopyMessage(null);
    const copied = await copyText(exportedJson, "json");
    setCopyMessage(copied ? t("syncCopyJsonDone") : t("syncCopyJsonFailed"));
  };

  const handleExport = async () => {
    setImportError(null);
    setCopyMessage(null);
    setDeltaMessage(null);
    try {
      const packet = await exportLocalDelta(true);
      if (!packet) {
        setExportedJson(null);
        setDeltaMessage(t("syncNoDelta"));
        return;
      }
      const json = JSON.stringify(packet, null, 2);
      setExportedJson(json);
      setDeltaMessage(tf("syncExportDone", { count: packet.ops.length }));
      const fileName = `herta-delta-${packet.sourceDeviceId}-${packet.createdAt.replace(/[:.]/g, "-")}.herta-delta.json`;
      downloadTextFile({
        fileName,
        content: json,
        mimeType: "application/json",
        loadingLabel: tf("activitySavingFile", { file: fileName }),
        successLabel: tf("activitySavedFile", { file: fileName }),
        errorLabel: tf("activitySaveFailed", { file: fileName }),
      });
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      setDeltaMessage(tf("syncExportFailed", { reason }));
      activityStatus.fail(t("activityImportFailed"), reason);
    }
  };

  const handleFile = async (file: File | undefined) => {
    if (!file) return;
    setImportError(null);
    setDeltaMessage(null);
    activityStatus.start(t("activityImportingDelta"), file.name);
    let text: string;
    try {
      text = await file.text();
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      setImportError(tf("syncImportFailed", { reason }));
      activityStatus.fail(t("activityImportFailed"), reason);
      return;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      const reason = tf("syncErrJson");
      setImportError(tf("syncImportFailed", { reason }));
      activityStatus.fail(t("activityImportFailed"), reason);
      return;
    }
    const check = validateDeltaPacket(parsed);
    if (!check.ok) {
      const reason = tf(check.key, check.index !== undefined ? { index: check.index } : {});
      setImportError(tf("syncImportFailed", { reason }));
      activityStatus.fail(t("activityImportFailed"), reason);
      return;
    }
    try {
      await importLocalDelta(check.packet);
      setSelectedId(null);
      setFilter("OPEN");
      activityStatus.succeed(t("activityImportedDelta"), file.name);
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      setImportError(tf("syncImportFailed", { reason }));
      activityStatus.fail(t("activityImportFailed"), reason);
    }
  };

  const confirmResolve = async () => {
    if (!confirm) return;
    setResolving(true);
    setInboxError(null);
    try {
      await resolveSyncConflict(confirm.conflict.id, confirm.choice);
      setNotice(
        confirm.choice === "KEEP_REMOTE" ? t("syncResolveRemoteNotice") : t("syncResolveLocalNotice"),
      );
      setSelectedId(null);
      setConfirm(null);
    } catch (err) {
      setInboxError(tf("syncInboxError", { reason: err instanceof Error ? err.message : String(err) }));
    } finally {
      setResolving(false);
    }
  };

  return (
    <div className="space-y-4">
      <div
        data-testid="sync-section-header"
        className="overflow-hidden rounded-lg border border-border bg-card"
      >
        <div className="flex flex-wrap items-center justify-between gap-2 bg-muted/50 px-4 py-3">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <span className="text-sm font-semibold">{t("syncSectionTitle")}</span>
            {anyConfigured && activeProviderName && (
              <span className="inline-flex items-center rounded-full border border-foreground px-2 py-0.5 font-mono text-[10px] font-medium uppercase text-foreground">
                {activeProviderName} · {t("syncProviderReady")}
              </span>
            )}
            {openConflictCount > 0 && (
              <span className="flex h-4 min-w-4 items-center justify-center rounded-full bg-foreground px-1 font-mono text-[10px] font-semibold text-background">
                {openConflictCount}
              </span>
            )}
          </div>
          <div className="flex items-center gap-2">
            {!isExpanded && canQuickSync && (
              <Button
                type="button"
                size="sm"
                disabled={cloudSync.busy}
                onClick={() => void handleQuickSyncNow()}
              >
                <RefreshCw className={cn("h-3.5 w-3.5", cloudSync.busy && "animate-spin")} />
                {t("syncCloudSyncNow")}
              </Button>
            )}
            <button
              type="button"
              data-testid="sync-section-toggle"
              aria-expanded={isExpanded}
              onClick={() => setManualExpanded(!isExpanded)}
              className="flex cursor-pointer items-center gap-1 rounded-md border border-border bg-background px-2.5 py-1.5 text-xs font-medium text-foreground hover:bg-muted/50"
            >
              <span>{isExpanded ? t("syncSectionHide") : t("syncSectionShow")}</span>
              {isExpanded ? (
                <ChevronDown className="h-3.5 w-3.5 text-muted-foreground" aria-hidden="true" />
              ) : (
                <ChevronRight className="h-3.5 w-3.5 text-muted-foreground" aria-hidden="true" />
              )}
            </button>
          </div>
        </div>
      </div>

      {isExpanded && (
        <>
          <CloudSyncSettings />

          <Card id="sync-conflict-inbox" className="px-5 py-4">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="flex items-center gap-2">
            <span className="text-sm font-semibold">{t("syncInboxTitle")}</span>
            {openConflictCount > 0 && (
              <span className="flex h-4 min-w-4 items-center justify-center rounded-full bg-foreground px-1 font-mono text-[10px] font-semibold text-background">
                {openConflictCount}
              </span>
            )}
          </div>
          <div className="flex gap-1 rounded-md bg-muted p-0.5">
            <button
              type="button"
              aria-pressed={filter === "OPEN"}
              onClick={() => { setFilter("OPEN"); setSelectedId(null); }}
              className={cn(
                "flex cursor-pointer items-center gap-1.5 rounded-sm px-2.5 py-1 text-xs font-medium",
                filter === "OPEN" ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground",
              )}
            >
              {t("syncFilterOpen")}
              <span className="num">{openList.length}</span>
            </button>
            <button
              type="button"
              aria-pressed={filter === "RESOLVED"}
              onClick={() => { setFilter("RESOLVED"); setSelectedId(null); }}
              className={cn(
                "flex cursor-pointer items-center gap-1.5 rounded-sm px-2.5 py-1 text-xs font-medium",
                filter === "RESOLVED" ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground",
              )}
            >
              {t("syncFilterResolved")}
              <span className="num">{resolvedList.length}</span>
            </button>
          </div>
        </div>

        {notice && (
          <div className="mt-3 flex items-center gap-1.5 rounded-md border border-border bg-muted/40 px-3 py-2 text-xs" role="status">
            <Check className="h-3.5 w-3.5 shrink-0" />
            <span>{notice}</span>
          </div>
        )}
        {inboxError && (
          <div className="mt-3 flex items-start gap-1.5 rounded-md border border-border bg-muted/40 px-3 py-2 text-xs" role="alert">
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span>{inboxError}</span>
          </div>
        )}

        <div className="mt-3 grid gap-3 md:grid-cols-[230px_minmax(0,1fr)]">
          <div className="flex max-h-80 flex-col gap-1.5 overflow-y-auto pr-1">
            {visible.length === 0 ? (
              <div className="rounded-md border border-dashed border-border px-3 py-4 text-center text-xs text-muted-foreground">
                {t("syncInboxEmpty")}
              </div>
            ) : (
              visible.map((conflict) => (
                <button
                  key={conflict.id}
                  type="button"
                  aria-pressed={active?.id === conflict.id}
                  onClick={() => { setSelectedId(conflict.id); setNotice(null); }}
                  className={cn(
                    "w-full cursor-pointer rounded-md border p-2.5 text-left transition-colors",
                    active?.id === conflict.id ? "border-foreground bg-muted/60" : "border-border hover:bg-muted/40",
                  )}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold">{entityLabel(conflict.entityType)}</span>
                    <span
                      className={cn(
                        "rounded-full border px-1.5 py-0.5 text-[10px] font-medium",
                        conflict.status === "OPEN" ? "border-foreground text-foreground" : "border-border text-muted-foreground",
                      )}
                    >
                      {statusLabel(conflict.status)}
                    </span>
                  </div>
                  <div className="mt-1 truncate font-mono text-[11px]">
                    {humanizeLabel(conflict.tableName)} · {conflict.recordId}
                  </div>
                  <div className="mt-0.5 truncate text-[11px] text-muted-foreground">
                    {tf("syncConflictFrom", { device: conflict.remoteDeviceId })}
                  </div>
                </button>
              ))
            )}
          </div>

          <div className="min-w-0 rounded-md border border-border p-3">
            {!active ? (
              <div className="text-xs text-muted-foreground">{t("syncSelectConflict")}</div>
            ) : (
              <>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="text-sm font-semibold">{entityLabel(active.entityType)}</div>
                  <span
                    className={cn(
                      "rounded-full border px-2 py-0.5 text-[10px] font-medium",
                      active.status === "OPEN" ? "border-foreground text-foreground" : "border-border text-muted-foreground",
                    )}
                  >
                    {statusLabel(active.status)}
                  </span>
                </div>
                <div className="mt-2 grid gap-x-4 gap-y-1.5 text-xs sm:grid-cols-2">
                  <div className="min-w-0">
                    <span className="label-mono">{t("syncConflictTable")}</span>
                    <div className="mt-0.5 truncate font-mono text-[11px]">{active.tableName}</div>
                  </div>
                  <div className="min-w-0">
                    <span className="label-mono">{t("syncConflictRecord")}</span>
                    <div className="mt-0.5 truncate font-mono text-[11px]" title={active.recordId}>{active.recordId}</div>
                  </div>
                  <div className="min-w-0">
                    <span className="label-mono">{t("syncConflictCreated")}</span>
                    <div className="num mt-0.5 text-[11px]">{formatTimestamp(active.createdAt, locale)}</div>
                  </div>
                  <div className="min-w-0">
                    <span className="label-mono">{t("syncConflictOtherDevice")}</span>
                    <div className="mt-0.5 truncate font-mono text-[11px]">{active.remoteDeviceId}</div>
                  </div>
                  <div className="min-w-0">
                    <span className="label-mono">{t("syncConflictLocalHlc")}</span>
                    <div className="num mt-0.5 truncate font-mono text-[10px]" title={active.localHlc}>{active.localHlc}</div>
                  </div>
                  <div className="min-w-0">
                    <span className="label-mono">{t("syncConflictRemoteHlc")}</span>
                    <div className="num mt-0.5 truncate font-mono text-[10px]" title={active.remoteHlc}>{active.remoteHlc}</div>
                  </div>
                </div>

                <div className="mt-3 overflow-hidden rounded-md border border-border">
                  <div className="grid grid-cols-[minmax(84px,0.9fr)_minmax(0,1.05fr)_minmax(0,1.05fr)] border-b border-border bg-muted/50 px-2.5 py-1.5 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                    <span>{t("syncDiffField")}</span>
                    <span>{t("syncDiffLocal")}</span>
                    <span>{t("syncDiffRemote")}</span>
                  </div>
                  <div className="max-h-64 divide-y divide-border overflow-y-auto">
                    {diffRows.length === 0 ? (
                      <div className="px-2.5 py-3 text-xs text-muted-foreground">{t("syncDiffNoChanges")}</div>
                    ) : (
                      diffRows.map((row) => (
                        <div
                          key={row.path}
                          className={cn(
                            "grid grid-cols-[minmax(84px,0.9fr)_minmax(0,1.05fr)_minmax(0,1.05fr)] gap-2 px-2.5 py-1.5 text-[11px]",
                            row.changed && "bg-muted/50",
                          )}
                        >
                          <span className={cn("break-words text-muted-foreground", row.changed && "font-medium text-foreground")}>
                            {row.path}
                          </span>
                          <span className={cn("break-all font-mono", row.changed && "font-semibold")}>{row.local}</span>
                          <span className={cn("break-all font-mono", row.changed && "font-semibold")}>{row.remote}</span>
                        </div>
                      ))
                    )}
                  </div>
                </div>

                {active.status === "OPEN" ? (
                  <div className="mt-3 flex flex-wrap gap-2">
                    <Button size="sm" onClick={() => setConfirm({ conflict: active, choice: "KEEP_LOCAL" })}>
                      <Check className="h-3.5 w-3.5" /> {t("syncKeepLocal")}
                    </Button>
                    <Button variant="outline" size="sm" onClick={() => setConfirm({ conflict: active, choice: "KEEP_REMOTE" })}>
                      <ArrowLeftRight className="h-3.5 w-3.5" /> {t("syncKeepRemote")}
                    </Button>
                  </div>
                ) : (
                  <div className="mt-3 flex items-center gap-1.5 rounded-md border border-border bg-muted/40 px-3 py-2 text-xs">
                    <Check className="h-3.5 w-3.5 shrink-0" />
                    <span>
                      {statusLabel(active.status)}
                      {active.resolvedAt ? ` · ${formatTimestamp(active.resolvedAt, locale)}` : ""}
                    </span>
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      </Card>

      <Card className="px-5 py-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <div className="text-sm font-semibold">{t("syncStatusTitle")}</div>
            <div className="mt-0.5 text-xs text-muted-foreground">{t("syncStatusHint")}</div>
          </div>
          <span className="flex items-center gap-1.5 rounded-full border border-border px-2 py-0.5 text-[10px] font-medium uppercase tracking-wide text-muted-foreground">
            <span className={cn("h-1.5 w-1.5 rounded-full", openConflictCount > 0 ? "bg-foreground" : "bg-muted-foreground/50")} />
            {t("syncLocalMode")}
          </span>
        </div>
        <div className="mt-3 grid gap-2 sm:grid-cols-3">
          <div className="rounded-md border border-border bg-muted/30 px-3 py-2.5">
            <div className="label-mono">{t("syncDeviceId")}</div>
            <div className="mt-1 flex items-center gap-1.5">
              <span className="min-w-0 flex-1 truncate font-mono text-xs" title={deviceId}>{deviceId}</span>
              <Button
                variant="ghost"
                size="sm"
                className="h-6 w-6 shrink-0 px-0"
                aria-label={t("syncCopyDeviceId")}
                title={t("syncCopyDeviceId")}
                onClick={() => void copyText(deviceId, "device")}
              >
                {copiedKind === "device" ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
              </Button>
            </div>
          </div>
          <div className="rounded-md border border-border bg-muted/30 px-3 py-2.5">
            <div className="label-mono">{t("syncUnsyncedOps")}</div>
            <div className="num mt-1 text-lg font-medium leading-none">{unsyncedOpCount}</div>
          </div>
          <div className="rounded-md border border-border bg-muted/30 px-3 py-2.5">
            <div className="label-mono">{t("syncOpenConflicts")}</div>
            <div className="num mt-1 flex items-center gap-1.5 text-lg font-medium leading-none">
              {openConflictCount}
              {openConflictCount > 0 && <AlertTriangle className="h-3.5 w-3.5" />}
            </div>
          </div>
        </div>
        <div className="mt-3 flex items-start gap-2 rounded-md border border-border bg-muted/30 px-3 py-2 text-xs text-muted-foreground">
          <RefreshCw className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span>{t("syncPhase3cNote")}</span>
        </div>
        <span className="sr-only" aria-live="polite">
          {copiedKind === "device" ? t("syncCopied") : copiedKind === "json" ? t("syncCopyJsonDone") : ""}
        </span>
      </Card>

      <Card className="px-5 py-4">
        <details open>
          <summary className="cursor-pointer list-none">
            <div className="flex items-center justify-between gap-2">
              <div>
                <div className="text-sm font-semibold">{t("syncDeltaTitle")}</div>
                <div className="mt-0.5 text-xs text-muted-foreground">{t("syncDeltaHint")}</div>
              </div>
              <span className="text-[11px] text-muted-foreground">{t("syncManualDeltaToggle")}</span>
            </div>
          </summary>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <Button size="sm" onClick={() => void handleExport()}>
              <Download className="h-3.5 w-3.5" /> {t("syncExportDelta")}
            </Button>
            <Button variant="outline" size="sm" disabled={!exportedJson} onClick={() => void handleCopyJson()}>
              {copiedKind === "json" ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
              {t("syncCopyJson")}
            </Button>
            <Button variant="outline" size="sm" onClick={() => fileInputRef.current?.click()}>
              <Upload className="h-3.5 w-3.5" /> {t("syncImportDelta")}
            </Button>
            <input
              ref={fileInputRef}
              type="file"
              accept=".json,.herta-delta.json,application/json"
              aria-label={t("syncImportInputLabel")}
              className="hidden"
              onChange={(event) => {
                const file = event.target.files?.[0];
                void handleFile(file);
                event.target.value = "";
              }}
            />
          </div>
          {deltaMessage && <div className="mt-2 text-xs text-muted-foreground" role="status">{deltaMessage}</div>}
          {copyMessage && <div className="mt-2 text-xs text-muted-foreground" role="status">{copyMessage}</div>}
          {importError && (
            <div className="mt-2 flex items-start gap-1.5 rounded-md border border-border bg-muted/40 px-3 py-2 text-xs" role="alert">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span>{importError}</span>
            </div>
          )}
          {lastDeltaReport && !importError && (
            <div className="mt-2 rounded-md border border-border bg-muted/30 px-3 py-2 text-xs" role="status">
              <div>
                {tf("syncImportDone", {
                  applied: lastDeltaReport.appliedCount,
                  skipped: lastDeltaReport.skippedCount,
                  merged: lastDeltaReport.autoMergedCount,
                })}
              </div>
              <div className="mt-0.5 text-muted-foreground">
                {tf("syncReportConflicts", {
                  opened: lastDeltaReport.conflictsOpened,
                  open: lastDeltaReport.openConflictCount,
                })}
              </div>
            </div>
          )}
        </details>
      </Card>

      <Dialog open={confirm !== null} onOpenChange={(open) => { if (!open && !resolving) setConfirm(null); }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {confirm?.choice === "KEEP_REMOTE" ? t("syncKeepRemoteTitle") : t("syncKeepLocalTitle")}
            </DialogTitle>
            <DialogDescription>
              {tf(confirm?.choice === "KEEP_REMOTE" ? "syncKeepRemoteDesc" : "syncKeepLocalDesc", {
                record: confirm
                  ? `${humanizeLabel(confirm.conflict.tableName)} · ${confirm.conflict.recordId}`
                  : "",
              })}
            </DialogDescription>
          </DialogHeader>
          <div className="flex justify-end gap-2">
            <Button variant="outline" size="sm" disabled={resolving} onClick={() => setConfirm(null)}>
              {t("syncResolveCancel")}
            </Button>
            <Button size="sm" disabled={resolving} onClick={() => void confirmResolve()}>
              {confirm?.choice === "KEEP_REMOTE" ? t("syncKeepRemote") : t("syncKeepLocal")}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
        </>
      )}
    </div>
  );
}
