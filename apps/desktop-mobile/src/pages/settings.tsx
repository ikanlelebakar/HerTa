import { useState } from "react";
import {
  Settings as SettingsIcon,
  Sun,
  Moon,
  Monitor,
  LayoutGrid,
  RefreshCw,
  Puzzle,
  GripVertical,
  ChevronUp,
  ChevronDown,
  ReceiptText,
  BarChart3,
  Plus,
  TrendingUp,
  Wallet,
  Landmark,
  AlertTriangle,
} from "lucide-react";
import { isDockItemLocked, useHerTa, type SettingsAssetClass } from "@/lib/store";
import { useT, useTf, type TranslationKey } from "@/lib/i18n";
import {
  DndContext,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
} from "@dnd-kit/core";
import {
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { cn } from "@/lib/utils";
import { useCurrencyFormat, type DisplayCurrency, type NumberTemplate } from "@/lib/currency-format";
import { ASSET_CLASS_ICON_KEYS, assetClassIcon, assetClassIconLabels, assetClassIcons, type AssetClassIconKey } from "@/lib/asset-class-icons";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { ManageCategoriesDialog } from "@/components/master-data/manage-categories-dialog";
import { ManageRulesDialog } from "@/components/master-data/manage-rules-dialog";
import { Input } from "@/components/ui/input";
import { MarketProviderSettings } from "@/components/market/provider-settings";
import { IbkrFlexSettings } from "@/components/market/ibkr-flex-settings";
import { OnChainWatchSettings } from "@/components/market/onchain-watch-settings";
import { SyncSettings } from "@/components/sync/sync-settings";
import { PluginsSettings } from "@/components/plugins/plugins-settings";

const tabs = [
  { key: "general", label: "General", icon: SettingsIcon },
  { key: "appearance", label: "Appearance & Navigation", icon: Sun },
  { key: "modules", label: "Modules", icon: LayoutGrid },
  { key: "sync", label: "Sync & Backup", icon: RefreshCw },
  { key: "plugins", label: "Plugins & Importers", icon: Puzzle },
];

const dockMeta: Record<string, { icon: typeof ReceiptText; titleKey: TranslationKey }> = {
  history: { icon: ReceiptText, titleKey: "history" },
  stats: { icon: BarChart3, titleKey: "stats" },
  "quick-add": { icon: Plus, titleKey: "quickAdd" },
  invest: { icon: TrendingUp, titleKey: "invest" },
  settings: { icon: SettingsIcon, titleKey: "settings" },
  budget: { icon: Wallet, titleKey: "budget" },
  accounts: { icon: Landmark, titleKey: "accounts" },
} as const;

const numberTemplates = [
  { value: "id-dot-comma", label: "Dot & Comma — 1.250.000,00" },
  { value: "us-comma-dot", label: "Comma & Dot — 1,250,000.00" },
  { value: "space-comma", label: "Space & Comma — 1 250 000,00" },
  { value: "space-dot", label: "Space & Dot — 1 250 000.00" },
] as const;

export function SettingsPage() {
  const locale = useHerTa((s) => s.locale);
  const { themeMode, features, dock, assetClasses, categories, categoryGroups, rules, isMultiCurrencyEnabled, enabledCurrencies } = useHerTa();
  const toggleMultiCurrency = useHerTa((s) => s.toggleMultiCurrency);
  const toggleEnabledCurrency = useHerTa((s) => s.toggleEnabledCurrency);
  const setDockPinned = useHerTa((s) => s.setDockPinned);
  const reorderDock = useHerTa((s) => s.reorderDock);
  const toggleAssetClass = useHerTa((s) => s.toggleAssetClass);
  const reorderAssetClass = useHerTa((s) => s.reorderAssetClass);
  const addAssetClass = useHerTa((s) => s.addAssetClass);
  const setLocale = useHerTa((s) => s.setLocale);
  const setThemeMode = useHerTa((s) => s.setThemeMode);
  const toggleFeature = useHerTa((s) => s.toggleFeature);
  const openConflictCount = useHerTa((s) => s.openConflictCount);
  const t = useT();
  const tf = useTf();
  const { displayCurrency, setDisplayCurrency, exchangeRates, numberTemplate, setNumberTemplate, formatCurrency } = useCurrencyFormat();
  const [tab, setTab] = useState("general");
  const [assetDialogOpen, setAssetDialogOpen] = useState(false);
  const [categoriesDialogOpen, setCategoriesDialogOpen] = useState(false);
  const [rulesDialogOpen, setRulesDialogOpen] = useState(false);
  const [resetDialogOpen, setResetDialogOpen] = useState(false);
  const [newAssetName, setNewAssetName] = useState("");
  const [newAssetIcon, setNewAssetIcon] = useState<AssetClassIconKey>("commodities");
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  const pinnedDockItems = dock.filter((d) => d.pinned);
  const availableDockItems = dock.filter((d) => !d.pinned);

  const movePinnedDockItem = (id: string, toIndex: number) => {
    const target = pinnedDockItems[toIndex];
    if (target) reorderDock(id, target.id);
  };
  const handleDockDragEnd = ({ active, over }: DragEndEvent) => {
    if (over && active.id !== over.id) reorderDock(String(active.id), String(over.id));
  };
  const handleAssetClassDragEnd = ({ active, over }: DragEndEvent) => {
    if (over && active.id !== over.id) reorderAssetClass(String(active.id), String(over.id));
  };

  return (
    <div className="flex w-full min-w-0 flex-col gap-5 p-6 xl:flex-row xl:gap-6">
      <div
        data-settings-subnav
        className="flex w-full flex-wrap gap-1 rounded-lg border border-border p-1.5 xl:w-60 xl:shrink-0 xl:flex-col xl:gap-0.5 xl:self-start xl:p-2"
      >
        {tabs.map((t) => (
          <button
            key={t.key}
            onClick={() => setTab(t.key)}
            className={cn(
              "flex min-w-0 cursor-pointer items-center justify-start gap-2 whitespace-nowrap rounded-md px-3 py-2 text-left text-sm xl:w-full",
              tab === t.key ? "bg-muted font-medium" : "text-muted-foreground hover:bg-muted/60",
            )}
          >
            <t.icon className="h-4 w-4 shrink-0" strokeWidth={1.75} />
            <span className="truncate">{t.label}</span>
          </button>
        ))}
      </div>

      <div className="flex min-w-0 flex-1 flex-col gap-5">
        {openConflictCount > 0 && (
          <div className="flex items-center justify-between gap-3 rounded-lg border border-border bg-muted/50 px-4 py-3 text-sm" role="status">
            <span className="flex items-center gap-2">
              <AlertTriangle className="h-4 w-4 shrink-0" />
              {tf("syncConflictBanner", { count: openConflictCount })}
            </span>
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                setTab("sync");
                requestAnimationFrame(() => {
                  document.getElementById("sync-conflict-inbox")?.scrollIntoView({ behavior: "smooth", block: "start" });
                });
              }}
            >
              {t("syncConflictBannerAction")}
            </Button>
          </div>
        )}
        {tab === "general" && (
          <>
            <Section title="General">
              <Row label="Language" hint="Interface language. Changes apply instantly without restart.">
                <Select value={locale} onValueChange={(v) => void setLocale(v as "en" | "id")}>
                  <SelectTrigger className="w-40">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="en">English (en-US)</SelectItem>
                    <SelectItem value="id">Bahasa Indonesia (id-ID)</SelectItem>
                  </SelectContent>
                </Select>
              </Row>
              <div className="py-3">
                <div className="text-sm font-medium">Display Currency</div>
                <div className="mt-0.5 text-xs text-muted-foreground">Converts the IDR ledger for on-screen display only.</div>
                <div className="mt-2 max-w-sm">
                  <Select value={displayCurrency} onValueChange={(v) => setDisplayCurrency(v as DisplayCurrency)}>
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="IDR">IDR (Rp) — Indonesian Rupiah</SelectItem>
                      <SelectItem value="USD">USD ($) — US Dollar</SelectItem>
                      <SelectItem value="EUR">EUR (€) — Euro</SelectItem>
                      <SelectItem value="SGD">SGD (S$) — Singapore Dollar</SelectItem>
                      <SelectItem value="JPY">JPY (¥) — Japanese Yen</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div className="mt-1.5 text-[11px] text-muted-foreground">
                  {displayCurrency === "IDR"
                    ? "Base currency · 1 IDR = 1 IDR · Session RAM only"
                    : `Active rate: 1 ${displayCurrency} = ${Math.round(1 / exchangeRates[displayCurrency]).toLocaleString("en-US")} IDR · Session RAM only`}
                </div>
              </div>
              <div className="py-3">
                <div className="text-sm font-medium">Number Format</div>
                <div className="mt-0.5 text-xs text-muted-foreground">Decimal and thousand separator style.</div>
                <div className="mt-2 max-w-sm">
                  <Select value={numberTemplate} onValueChange={(v) => setNumberTemplate(v as NumberTemplate)}>
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {numberTemplates.map((template) => (
                        <SelectItem key={template.value} value={template.value}>{template.label}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="num mt-2 rounded-md border border-border bg-muted/40 p-3">
                  {[
                    ["Standard Balance", formatCurrency(16_200_000)],
                    ["Decimal Amount", formatCurrency(1_250_500.75)],
                    ["Compact / KPI Card", formatCurrency(245_000_000, { compact: true })],
                  ].map(([label, preview]) => (
                    <div key={label} className="flex items-center justify-between py-1 text-xs">
                      <span className="font-sans text-muted-foreground">{label}</span>
                      <span className="text-foreground">{preview}</span>
                    </div>
                  ))}
                </div>
              </div>
            </Section>

            <Section title="Master Data">
              <Row label="Categories" hint={`${categories.length} envelopes across ${categoryGroups.length} groups.`}>
                <Button variant="outline" size="sm" onClick={() => setCategoriesDialogOpen(true)}>Manage</Button>
              </Row>
              <Row label="Auto-Categorization Rules" hint={`${rules.length} keyword rules.`}>
                <Button variant="outline" size="sm" onClick={() => setRulesDialogOpen(true)}>Manage</Button>
              </Row>
              <Row label={t("resetAllData")} hint={t("resetAllDataDesc")}>
                <Button variant="outline" size="sm" onClick={() => setResetDialogOpen(true)}>
                  {t("resetAllData")}
                </Button>
              </Row>
            </Section>
          </>
        )}

        {tab === "appearance" && (
          <>
            <Section title="Appearance & Navigation">
              <Row label="Theme Mode" hint="HerTa Monochrome themes. Custom themes can be loaded from plugins.">
                <div className="flex gap-1 rounded-md bg-muted p-1">
                  {([
                    { v: "light", l: "Light", Icon: Sun },
                    { v: "dark", l: "Dark", Icon: Moon },
                    { v: "system", l: "System", Icon: Monitor },
                  ] as const).map(({ v, l, Icon }) => (
                    <button
                      key={v}
                      onClick={() => void setThemeMode(v as "light" | "dark" | "system")}
                      className={cn(
                        "flex cursor-pointer items-center gap-1.5 rounded-sm px-3 py-1.5 text-xs font-medium",
                        themeMode === v ? "bg-primary text-primary-foreground" : "text-muted-foreground",
                      )}
                    >
                      <Icon className="h-3.5 w-3.5" /> {l}
                    </button>
                  ))}
                </div>
              </Row>
              <Row label="Mobile Floating Navbar" hint="Pin, unpin and reorder dock items (max 6).">
                <div className="flex items-center gap-1.5 rounded-full border border-border bg-muted px-2 py-1.5">
                  {pinnedDockItems.map((d) => (
                    <span key={d.id} className="flex h-7 w-7 items-center justify-center rounded-full bg-card text-[10px] font-semibold uppercase">
                      {d.id.charAt(0).toUpperCase()}
                    </span>
                  ))}
                </div>
              </Row>

              <div className="space-y-2 pt-3">
                <div className="flex items-center justify-between">
                  <div className="label-mono">Pinned dock items</div>
                  <span className="rounded-full border border-neutral-200 bg-neutral-100 px-2 py-0.5 text-[10px] font-medium text-neutral-900">
                    Pinned ({pinnedDockItems.length}/6)
                  </span>
                </div>
                <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={handleDockDragEnd}>
                  <SortableContext items={pinnedDockItems.map((d) => d.id)} strategy={verticalListSortingStrategy}>
                    <div className="space-y-2">
                      {pinnedDockItems.map((d, i) => (
                        <SortableDockItem
                          key={d.id}
                          id={d.id}
                          index={i}
                          total={pinnedDockItems.length}
                          title={t(dockMeta[d.id]?.titleKey ?? "settings")}
                          locked={isDockItemLocked(d.id)}
                          onMoveUp={() => movePinnedDockItem(d.id, i - 1)}
                          onMoveDown={() => movePinnedDockItem(d.id, i + 1)}
                          onUnpin={() => setDockPinned(d.id, false)}
                        />
                      ))}
                    </div>
                  </SortableContext>
                </DndContext>

                <div className="label-mono pt-2">Available Pages (More Menu)</div>
                {availableDockItems.map((d) => {
                  const Icon = dockMeta[d.id]?.icon ?? ReceiptText;
                  const title = t(dockMeta[d.id]?.titleKey ?? "settings");
                  return (
                    <div key={d.id} className="flex items-center gap-2 rounded-md border border-neutral-200 bg-neutral-50 px-2 py-2 text-neutral-900">
                      <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-neutral-100">
                        <Icon className="h-4 w-4" strokeWidth={1.75} />
                      </span>
                      <span className="min-w-0 flex-1 truncate text-sm">{title}</span>
                      <button
                        type="button"
                        disabled={pinnedDockItems.length >= 6}
                        onClick={() => setDockPinned(d.id, true)}
                        className="cursor-pointer rounded border border-neutral-200 bg-neutral-100 px-2 py-1 text-xs text-neutral-900 disabled:cursor-not-allowed disabled:opacity-40"
                      >
                        Pin
                      </button>
                    </div>
                  );
                })}
              </div>

              <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
                <GripVertical className="h-3 w-3" /> Drag to reorder · Hold an icon to access the More menu
              </div>
            </Section>
          </>
        )}

        {tab === "modules" && (
          <div className="space-y-6">
            <Section title="Modules — Feature Toggles">
              <Row label="Strict Zero-Based Budgeting" hint="Envelope rollover rules and zero-base assignment enforcement.">
                <Switch checked={features.strictZeroBudgeting} onCheckedChange={() => void toggleFeature("strictZeroBudgeting")} />
              </Row>
              <Row label="Investments" hint="Multi-asset portfolio with IBKR Flex Query sync.">
                <Switch aria-label="Investments" checked={features.investments} onCheckedChange={() => void toggleFeature("investments")} />
              </Row>
              <Row label="Multi-Currency" hint="Foreign currency accounts with live conversion rates.">
                <Switch checked={isMultiCurrencyEnabled} onCheckedChange={toggleMultiCurrency} aria-label="Multi-Currency" />
              </Row>
              {isMultiCurrencyEnabled && (
                <div className="flex flex-wrap items-center gap-1.5 px-5 pb-3">
                  <span className="label-mono mr-1">Active currencies</span>
                  {(["IDR", "USD", "EUR", "SGD", "JPY"] as const).map((code) => {
                    const locked = code === "IDR";
                    const active = enabledCurrencies.includes(code);
                    return (
                      <button
                        key={code}
                        type="button"
                        disabled={locked}
                        aria-pressed={active}
                        title={locked ? "Base currency — always active" : `Toggle ${code}`}
                        onClick={() => toggleEnabledCurrency(code)}
                        className={cn(
                          "cursor-pointer rounded-md border border-border px-2 py-1 font-mono text-[10px] text-foreground",
                          active ? "bg-foreground text-background" : "bg-muted/40 text-muted-foreground",
                          locked && "cursor-not-allowed opacity-70",
                        )}
                      >
                        {code}
                      </button>
                    );
                  })}
                </div>
              )}
              <Row label="Debt Planner" hint="Snowball vs Avalanche payoff simulation.">
                <Switch checked={features.debtPayoff} onCheckedChange={() => void toggleFeature("debtPayoff")} />
              </Row>
              <Row label="Financial Health Check-up" hint="Personal financial ratio scoring (0–100).">
                <Switch checked={features.healthCheckup} onCheckedChange={() => void toggleFeature("healthCheckup")} />
              </Row>
            </Section>

            <div className="space-y-2">
              <div className={cn(!features.investments && "pointer-events-none opacity-50")}>
                <Section title="Asset Classes">
                  <div className="mb-2 flex justify-end gap-2">
                    <Button variant="outline" size="sm">Import Preset</Button>
                    <Button size="sm" onClick={() => setAssetDialogOpen(true)}>+ Add Asset Class</Button>
                  </div>
                  <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={handleAssetClassDragEnd}>
                    <SortableContext items={assetClasses.map((a) => a.id)} strategy={verticalListSortingStrategy}>
                      <div className="divide-y divide-border">
                        {assetClasses.map((a) => (
                          <SortableAssetClassRow key={a.id} item={a} onToggle={() => toggleAssetClass(a.id)} />
                        ))}
                      </div>
                    </SortableContext>
                  </DndContext>
                  <div className="flex items-center gap-1.5 pt-3 text-[11px] text-muted-foreground">
                    <GripVertical className="h-3 w-3" /> Drag to reorder tabs · Disabled classes are hidden from Investments but keep their data
                  </div>
                </Section>
              </div>
              {!features.investments && (
                <div className="text-[11px] text-muted-foreground">Investments module is disabled — asset classes and their order are preserved.</div>
              )}
            </div>
          </div>
        )}

        {tab === "sync" && <SyncSettings />}

        {tab === "plugins" && (
          <Section title="Plugins & Importers">
            <div className="mb-2 flex justify-end gap-2">
              <Button variant="outline" size="sm">Import Preset</Button>
              <Button size="sm">+ Browse Plugins</Button>
            </div>
            <Row label="Indonesian Bank CSV/PDF Parser" hint="BCA · Mandiri · BRI statement import (CSV, PDF, MT940)">
              <Switch checked />
            </Row>
            <div className="py-3.5">
              <PluginsSettings />
            </div>
            <div className="py-3.5">
              <IbkrFlexSettings />
            </div>
            <div className="py-3.5">
              <OnChainWatchSettings />
            </div>
            <div className="py-3.5">
              <MarketProviderSettings />
            </div>
          </Section>
        )}
      </div>

      <Dialog open={assetDialogOpen} onOpenChange={setAssetDialogOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Add Asset Class</DialogTitle>
            <DialogDescription>Name the class and pick a monochrome icon.</DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            <div className="space-y-1.5">
              <div className="label-mono">Name</div>
              <Input
                value={newAssetName}
                onChange={(e) => setNewAssetName(e.target.value)}
                placeholder="e.g. Art & Collectibles"
              />
            </div>
            <div className="space-y-1.5">
              <div className="label-mono">Icon</div>
              <div className="grid grid-cols-6 gap-2">
                {ASSET_CLASS_ICON_KEYS.map((key) => {
                  const Icon = assetClassIcons[key];
                  return (
                    <button
                      key={key}
                      type="button"
                      title={assetClassIconLabels[key]}
                      aria-label={assetClassIconLabels[key]}
                      aria-pressed={newAssetIcon === key}
                      onClick={() => setNewAssetIcon(key)}
                      className={cn(
                        "flex size-10 cursor-pointer items-center justify-center rounded-md border border-border bg-muted/40",
                        newAssetIcon === key && "border-foreground bg-muted ring-2 ring-foreground",
                      )}
                    >
                      <Icon size={16} className="text-foreground" strokeWidth={1.75} />
                    </button>
                  );
                })}
              </div>
            </div>
            <div className="flex justify-end gap-2">
              <Button variant="outline" size="sm" onClick={() => setAssetDialogOpen(false)}>Cancel</Button>
              <Button
                size="sm"
                disabled={!newAssetName.trim()}
                onClick={() => {
                  addAssetClass(newAssetName, newAssetIcon);
                  setNewAssetName("");
                  setAssetDialogOpen(false);
                }}
              >
                Add Asset Class
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      <ManageCategoriesDialog open={categoriesDialogOpen} onOpenChange={setCategoriesDialogOpen} />
      <ManageRulesDialog open={rulesDialogOpen} onOpenChange={setRulesDialogOpen} />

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

function SortableAssetClassRow({ item, onToggle }: { item: SettingsAssetClass; onToggle: () => void }) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: item.id });
  const Icon = assetClassIcon(item.icon);
  return (
    <div
      ref={setNodeRef}
      style={{ transform: CSS.Transform.toString(transform), transition }}
      className={cn(
        "relative flex items-center gap-3 py-3",
        isDragging && "z-10 rounded-md bg-neutral-50 px-2 shadow-md ring-1 ring-neutral-900",
      )}
    >
      <button
        type="button"
        aria-label={`Drag ${item.name}`}
        className="touch-none cursor-grab text-muted-foreground active:cursor-grabbing"
        {...attributes}
        {...listeners}
      >
        <GripVertical className="h-3.5 w-3.5" />
      </button>
      <span className="size-8 rounded-md border border-border bg-muted/40 flex items-center justify-center shrink-0">
        <Icon size={16} className="text-foreground" strokeWidth={1.75} />
      </span>
      <div className="min-w-0 flex-1">
        <div className="text-sm font-medium">{item.name}</div>
        <div className="mt-0.5 text-xs text-muted-foreground">{item.desc}</div>
      </div>
      <Switch checked={item.enabled} onCheckedChange={onToggle} aria-label={`${item.name} enabled`} />
    </div>
  );
}

function SortableDockItem({
  id,
  index,
  total,
  title,
  locked,
  onMoveUp,
  onMoveDown,
  onUnpin,
}: {
  id: string;
  index: number;
  total: number;
  title: string;
  locked: boolean;
  onMoveUp: () => void;
  onMoveDown: () => void;
  onUnpin: () => void;
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id });
  const Icon = dockMeta[id]?.icon ?? ReceiptText;
  return (
    <div
      ref={setNodeRef}
      style={{ transform: CSS.Transform.toString(transform), transition }}
      className={cn(
        "relative flex items-center gap-2 rounded-md border border-neutral-200 bg-neutral-50 px-2 py-2 text-neutral-900",
        isDragging && "z-10 opacity-80 shadow-lg ring-1 ring-neutral-900",
      )}
    >
      <button
        type="button"
        aria-label={`Drag ${title}`}
        className="touch-none cursor-grab text-neutral-400 active:cursor-grabbing"
        {...attributes}
        {...listeners}
      >
        <GripVertical className="h-4 w-4" />
      </button>
      <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-neutral-100">
        <Icon className="h-4 w-4" strokeWidth={1.75} />
      </span>
      <span className="min-w-0 flex-1 truncate text-sm">{title}</span>
      <span className="num w-4 shrink-0 text-center text-xs text-neutral-500">{index + 1}</span>
      <button
        type="button"
        aria-label={`Move ${title} up`}
        disabled={index === 0}
        onClick={onMoveUp}
        className="flex h-6 w-6 cursor-pointer items-center justify-center rounded border border-neutral-200 text-neutral-900 disabled:cursor-not-allowed disabled:opacity-30"
      >
        <ChevronUp className="h-3.5 w-3.5" />
      </button>
      <button
        type="button"
        aria-label={`Move ${title} down`}
        disabled={index === total - 1}
        onClick={onMoveDown}
        className="flex h-6 w-6 cursor-pointer items-center justify-center rounded border border-neutral-200 text-neutral-900 disabled:cursor-not-allowed disabled:opacity-30"
      >
        <ChevronDown className="h-3.5 w-3.5" />
      </button>
      <button
        type="button"
        disabled={locked}
        title={locked ? "Core navigation anchor — cannot unpin" : undefined}
        onClick={onUnpin}
        className="cursor-pointer rounded border border-neutral-200 px-2 py-1 text-xs text-neutral-900 disabled:cursor-not-allowed disabled:opacity-40"
      >
        Unpin
      </button>
    </div>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <Card className="px-5 py-4">
      <div className="text-sm font-semibold">{title}</div>
      <div className="mt-2 divide-y divide-border">{children}</div>
    </Card>
  );
}

function Row({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-4 py-3.5">
      <div className="min-w-0 flex-1">
        <div className="text-sm font-medium">{label}</div>
        {hint && <div className="mt-0.5 text-xs text-muted-foreground">{hint}</div>}
      </div>
      <div className="shrink-0">{children}</div>
    </div>
  );
}
