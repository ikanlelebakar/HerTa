import { AlertTriangle, Check, Loader2, X } from "lucide-react";
import { useActivityStatus } from "@/lib/activity-status";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";

export function ActivityStatusBar({ mobile = false }: { mobile?: boolean }) {
  const t = useT();
  const { status, message, detail, progress, dismiss } = useActivityStatus();

  if (status === "idle") return null;

  return (
    <div
      role={status === "error" ? "alert" : "status"}
      aria-live={status === "error" ? "assertive" : "polite"}
      data-testid="activity-status-bar"
      data-status={status}
      className={cn(
        "pointer-events-none fixed z-[45] flex justify-center",
        mobile
          ? "inset-x-0 bottom-[calc(5.25rem+var(--safe-area-bottom))] px-4"
          : "bottom-4 right-4 w-full max-w-sm",
      )}
    >
      <div className="pointer-events-auto w-full max-w-md overflow-hidden rounded-lg border border-border bg-card text-card-foreground shadow-lg">
        <div className="flex items-start gap-2.5 px-3.5 py-2.5">
          <span className="mt-0.5 shrink-0" aria-hidden="true">
            {status === "loading" && <Loader2 className="h-4 w-4 animate-spin text-foreground" />}
            {status === "success" && <Check className="h-4 w-4 text-foreground" />}
            {status === "error" && <AlertTriangle className="h-4 w-4 text-foreground" />}
          </span>
          <div className="min-w-0 flex-1">
            <div className="text-xs font-semibold leading-snug text-foreground">{message}</div>
            {detail && (
              <div className="mt-0.5 truncate font-mono text-[11px] text-muted-foreground" title={detail}>
                {detail}
              </div>
            )}
          </div>
          {status !== "loading" && (
            <button
              type="button"
              onClick={dismiss}
              aria-label={t("activityDismiss")}
              className="shrink-0 cursor-pointer rounded-sm p-0.5 text-muted-foreground hover:text-foreground"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
        {status === "loading" && (
          <div className="h-0.5 w-full overflow-hidden bg-muted">
            <div
              className={cn(
                "h-full bg-foreground transition-all duration-300",
                progress === null ? "w-1/2 animate-pulse" : "",
              )}
              style={progress !== null ? { width: `${Math.min(100, Math.max(5, progress))}%` } : undefined}
            />
          </div>
        )}
      </div>
    </div>
  );
}
