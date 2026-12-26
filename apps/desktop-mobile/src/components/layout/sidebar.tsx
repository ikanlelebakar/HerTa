import { useEffect, useState } from "react";
import { NavLink } from "react-router-dom";
import {
  LayoutGrid,
  Wallet,
  ReceiptText,
  Landmark,
  Repeat,
  TrendingUp,
  Scale,
  Target,
  BarChart3,
  HeartPulse,
  ScanLine,
  Settings,
  RefreshCw,
  PanelLeftClose,
  PanelLeftOpen,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { useT, useTf } from "@/lib/i18n";
import { useHerTa } from "@/lib/store";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";

const sections = [
  {
    label: "OVERVIEW",
    items: [{ to: "/", icon: LayoutGrid, key: "dashboard" as const }],
  },
  {
    label: "BUDGET & CASH",
    items: [
      { to: "/budget", icon: Wallet, key: "budget" as const },
      { to: "/transactions", icon: ReceiptText, key: "transactions" as const },
      { to: "/accounts", icon: Landmark, key: "accounts" as const },
      { to: "/recurring", icon: Repeat, key: "recurring" as const },
    ],
  },
  {
    label: "WEALTH & DEBT",
    items: [
      { to: "/investments", icon: TrendingUp, key: "investments" as const },
      { to: "/net-worth", icon: Scale, key: "netWorth" as const },
      { to: "/debt-planner", icon: Target, key: "debtPlanner" as const },
    ],
  },
  {
    label: "ANALYTICS",
    items: [
      { to: "/statistics", icon: BarChart3, key: "statistics" as const },
      { to: "/health", icon: HeartPulse, key: "health" as const },
    ],
  },
  {
    label: "SYSTEM & TOOLS",
    items: [
      { to: "/smart-import", icon: ScanLine, key: "smartImport" as const },
      { to: "/settings", icon: Settings, key: "settings" as const },
    ],
  },
];

export function Sidebar() {
  const t = useT();
  const tf = useTf();
  const openConflictCount = useHerTa((s) => s.openConflictCount);
  const features = useHerTa((s) => s.features) ?? {
    strictZeroBudgeting: true,
    investments: true,
    debtPayoff: true,
    healthCheckup: true,
  };
  const [compactViewport, setCompactViewport] = useState(() =>
    typeof window !== "undefined" ? window.matchMedia("(max-width: 1179px)").matches : false,
  );
  const [manualCollapsed, setManualCollapsed] = useState<boolean | null>(null);

  useEffect(() => {
    const mq = window.matchMedia("(max-width: 1179px)");
    const onChange = (e: MediaQueryListEvent) => {
      setCompactViewport(e.matches);
      setManualCollapsed(null);
    };
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);

  const collapsed = manualCollapsed ?? compactViewport;

  return (
    <aside
      data-collapsed={collapsed ? "true" : "false"}
      className={cn(
        "flex h-full shrink-0 flex-col overflow-hidden border-r border-border bg-background transition-[width] duration-150",
        collapsed ? "w-16 px-2 py-3" : "w-60 px-3.5 py-3.5",
      )}
    >
      <div className={cn("flex shrink-0 items-center py-1", collapsed ? "flex-col gap-2" : "justify-between px-2")}>
        <div className="flex items-center gap-2.5">
          <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-primary font-mono text-sm font-bold text-primary-foreground">
            H
          </div>
          {!collapsed && <span className="text-[15px] font-bold tracking-tight">HerTa</span>}
        </div>
        <button
          type="button"
          onClick={() => setManualCollapsed(!collapsed)}
          aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
          title={collapsed ? "Expand sidebar" : "Collapse sidebar"}
          className="flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
        >
          {collapsed ? <PanelLeftOpen className="h-4 w-4" strokeWidth={1.75} /> : <PanelLeftClose className="h-4 w-4" strokeWidth={1.75} />}
        </button>
      </div>

      <nav className="mt-3 flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto">
        {sections
          .map((s) => ({
            ...s,
            items: s.items.filter((item) => {
              if (item.key === "investments" && !features.investments) return false;
              if (item.key === "debtPlanner" && !features.debtPayoff) return false;
              if (item.key === "health" && !features.healthCheckup) return false;
              return true;
            }),
          }))
          .filter((s) => s.items.length > 0)
          .map((s, idx) => (
          <div key={s.label} className="shrink-0">
            {collapsed ? (
              idx > 0 ? <div className="my-2 border-t border-border/60" /> : null
            ) : (
              <div className={cn("label-mono px-2.5 pb-1", idx === 0 ? "pt-1" : "pt-3")}>{s.label}</div>
            )}
            <div className={cn("flex flex-col", collapsed ? "items-center gap-1" : "gap-0.5")}>
              {s.items.map((item) => {
                const label = t(item.key);
                const conflictTitle =
                  item.key === "settings" && openConflictCount > 0
                    ? tf("syncConflictBanner", { count: openConflictCount })
                    : undefined;
                const link = (
                  <NavLink
                    key={item.to}
                    to={item.to}
                    title={conflictTitle ?? (collapsed ? label : undefined)}
                    className={({ isActive }) =>
                      cn(
                        "relative flex shrink-0 items-center rounded-md text-sm transition-colors",
                        collapsed ? "mx-auto h-9 w-9 justify-center" : "gap-2.5 px-2.5 py-1.5",
                        isActive ? "bg-secondary font-medium text-foreground" : "text-muted-foreground hover:bg-muted hover:text-foreground",
                      )
                    }
                    end={item.to === "/"}
                  >
                    <item.icon className="h-4 w-4 shrink-0" strokeWidth={1.75} />
                    <span className={collapsed ? "sr-only" : "min-w-0 flex-1 truncate"}>{label}</span>
                    {item.key === "settings" && openConflictCount > 0 && (
                      <span
                        aria-hidden="true"
                        className={cn(
                          "flex h-4 min-w-4 shrink-0 items-center justify-center rounded-full bg-foreground px-1 font-mono text-[10px] font-semibold text-background",
                          collapsed && "absolute right-0.5 top-0.5",
                        )}
                      >
                        {openConflictCount}
                      </span>
                    )}
                  </NavLink>
                );

                if (!collapsed) return link;
                return (
                  <Tooltip key={item.to} delayDuration={150}>
                    <TooltipTrigger asChild>{link}</TooltipTrigger>
                    <TooltipContent side="right">{conflictTitle ? `${label} — ${conflictTitle}` : label}</TooltipContent>
                  </Tooltip>
                );
              })}
            </div>
          </div>
        ))}
      </nav>

      <div
        title={collapsed ? t("syncLocalMode") : undefined}
        className={cn(
          "flex shrink-0 items-center pb-0.5 pt-2.5 text-xs text-muted-foreground",
          collapsed ? "justify-center px-0" : "gap-2 px-2.5",
        )}
      >
        <RefreshCw className="h-3.5 w-3.5 shrink-0" />
        {!collapsed && <span className="leading-tight">{t("syncLocalMode")}</span>}
      </div>
    </aside>
  );
}
