import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { AlertTriangle, Check, FileCode2, FileText, FileUp, RefreshCw } from "lucide-react";
import { useCurrencyFormat } from "@/lib/currency-format";
import { useHerTa } from "@/lib/store";
import {
  useCommitIbkrImport,
  useCommitImport,
  useFetchIbkrFlex,
  useImportIbkrFlexXml,
  useImportStatementFile,
  useSaveImportRule,
} from "@/lib/queries";
import { useT, useTf } from "@/lib/i18n";
import { getCategoryIcon } from "@/lib/category-icons";
import { isTauriRuntime } from "@/lib/market-transport";
import { AddAccountDialog } from "@/components/accounts/add-account-dialog";
import { OnChainWalletsPanel } from "@/components/investments/onchain-wallets-panel";
import type { ColumnMapping, DateFormat, IbkrCommitCandidate } from "@herta/importers-feeds";
import type { ImportedRow } from "@herta/core-engine";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { cn } from "@/lib/utils";

const DATE_FORMATS: DateFormat[] = ["AUTO", "DD/MM/YYYY", "YYYY-MM-DD", "DD-MMM-YYYY", "EXCEL_SERIAL"];

type ImportMode = "statement" | "ibkr" | "onchain";

function Pill({ children, tone = "muted" }: { children: ReactNode; tone?: "muted" | "good" | "bad" }) {
  return (
    <span className={cn(
      "rounded-full px-2 py-0.5 font-mono text-[10px] uppercase",
      tone === "good" && "bg-foreground text-background",
      tone === "bad" && "border border-border text-muted-foreground",
      tone === "muted" && "bg-muted text-muted-foreground",
    )}>
      {children}
    </span>
  );
}

function ibkrKindBadge(kind: IbkrCommitCandidate["kind"]): string {
  switch (kind) {
    case "TRADE_BUY":
      return "BUY";
    case "TRADE_SELL":
      return "SELL";
    case "DIVIDEND_UNIT":
      return "DRIP";
    case "DIVIDEND_CASH":
      return "DIV";
    case "WITHHOLDING_TAX":
      return "TAX";
    case "BROKER_INTEREST":
      return "INT";
    case "DEPOSIT_WITHDRAWAL":
      return "CASH";
    case "BROKER_FEE":
      return "FEE";
  }
}

export function SmartImportPage() {
  const t = useT();
  const tf = useTf();
  const [searchParams, setSearchParams] = useSearchParams();
  const { formatCurrency } = useCurrencyFormat();
  const locale = useHerTa((s) => s.locale);
  const {
    importRows,
    importMeta,
    importError,
    categories,
    transactionTypes,
    rules,
    wallets,
    ibkrConfig,
    ibkrPreview,
    ibkrSync,
    installedPlugins,
    pluginsSafeMode,
  } = useHerTa();
  const accept = useHerTa((s) => s.acceptImportRow);
  const setCategory = useHerTa((s) => s.setImportCategory);
  const setImportType = useHerTa((s) => s.setImportType);
  const setTransferWallet = useHerTa((s) => s.setImportTransferWallet);
  const toggleIbkrCandidate = useHerTa((s) => s.toggleIbkrCandidate);
  const runPluginImporter = useHerTa((s) => s.runPluginImporter);

  const importFile = useImportStatementFile();
  const commitImport = useCommitImport();
  const saveRule = useSaveImportRule();
  const fetchIbkr = useFetchIbkrFlex();
  const importIbkrXml = useImportIbkrFlexXml();
  const commitIbkr = useCommitIbkrImport();

  const rawMode = searchParams.get("mode");
  const initialMode: ImportMode = rawMode === "ibkr" ? "ibkr" : rawMode === "onchain" ? "onchain" : "statement";
  const [mode, setMode] = useState<ImportMode>(initialMode);
  const [accountId, setAccountId] = useState(() => useHerTa.getState().wallets.find((w) => !w.isArchived)?.id ?? "");
  const [ibkrWalletId, setIbkrWalletId] = useState(() => {
    const state = useHerTa.getState();
    return (
      state.ibkrConfig.defaultWalletId
      || state.wallets.find((w) => !w.isArchived && w.typeId === "wt-broker")?.id
      || state.wallets.find((w) => !w.isArchived)?.id
      || ""
    );
  });
  const [dragOver, setDragOver] = useState(false);
  const [ibkrDragOver, setIbkrDragOver] = useState(false);
  const [mappingOpen, setMappingOpen] = useState(false);
  const [addAccountOpen, setAddAccountOpen] = useState(false);
  const [mapping, setMapping] = useState<Partial<ColumnMapping>>({});
  const [selectedParser, setSelectedParser] = useState<string>("builtin");
  const fileRef = useRef<HTMLInputElement>(null);
  const ibkrFileRef = useRef<HTMLInputElement>(null);

  const enabledImporterPlugins = useMemo(
    () =>
      pluginsSafeMode
        ? []
        : installedPlugins.filter(
            (p) => p.enabled && p.bundle.manifest.capabilities.includes("importer"),
          ),
    [installedPlugins, pluginsSafeMode],
  );

  useEffect(() => {
    if (
      selectedParser !== "builtin" &&
      !enabledImporterPlugins.some((p) => p.id === selectedParser)
    ) {
      setSelectedParser("builtin");
    }
  }, [selectedParser, enabledImporterPlugins]);

  useEffect(() => {
    const param = searchParams.get("mode");
    const requested: ImportMode = param === "ibkr" ? "ibkr" : param === "onchain" ? "onchain" : "statement";
    setMode(requested);
  }, [searchParams]);

  useEffect(() => {
    if (!accountId && wallets.length > 0) setAccountId(wallets[0].id);
  }, [accountId, wallets.length]);

  useEffect(() => {
    if (!ibkrWalletId && wallets.length > 0) {
      const preferred =
        ibkrConfig.defaultWalletId
        || wallets.find((w) => !w.isArchived && w.typeId === "wt-broker")?.id
        || wallets[0].id;
      setIbkrWalletId(preferred);
    }
  }, [ibkrWalletId, ibkrConfig.defaultWalletId, wallets]);

  const switchMode = (next: ImportMode) => {
    setMode(next);
    if (next === "statement") setSearchParams({}, { replace: true });
    else setSearchParams({ mode: next }, { replace: true });
  };

  const summary = useMemo(() => {
    const ready = importRows.filter((r) => r.accepted && r.suggestedCategoryId);
    const duplicates = importRows.filter((r) => r.status !== "NEW").length;
    const auto = importRows.filter((r) => r.matchedRuleId).length;
    const needsReview = importRows.filter((r) => r.accepted && !r.suggestedCategoryId).length;
    const net = importRows
      .filter((r) => r.accepted)
      .reduce((sum, r) => sum + (r.inflow ? r.amount : -r.amount), 0);
    return { ready: ready.length, duplicates, auto, needsReview, net };
  }, [importRows]);

  const ibkrAcceptedCount = useMemo(
    () => (ibkrPreview ? ibkrPreview.candidates.filter((c) => c.accepted).length : 0),
    [ibkrPreview],
  );

  const upload = (file?: File) => {
    if (!file || !accountId) return;
    if (selectedParser !== "builtin") {
      void runPluginImporter(selectedParser, file, accountId);
      return;
    }
    importFile.mutate({ file, walletId: accountId, options: mapping });
  };

  const uploadIbkrXml = (file?: File) => {
    if (!file || !ibkrWalletId) return;
    importIbkrXml.mutate({ xmlOrFile: file, walletId: ibkrWalletId });
  };

  const numberField = (key: "headerRow" | "dateColumn" | "descriptionColumn" | "amountColumn" | "debitColumn" | "creditColumn", label: string) => (
    <label className="flex flex-col gap-1 text-[11px] text-muted-foreground">
      {label}
      <Input
        type="number"
        min={0}
        className="num h-8"
        value={mapping[key] === undefined ? "" : String(mapping[key])}
        onChange={(event) => setMapping((prev) => ({
          ...prev,
          [key]: event.target.value === "" ? undefined : Number(event.target.value),
        }))}
      />
    </label>
  );

  const statusOf = (status?: "NEW" | "DUPLICATE_IN_LEDGER" | "DUPLICATE_IN_FILE") => {
    if (status === "DUPLICATE_IN_LEDGER") return t("siDuplicateLedger");
    if (status === "DUPLICATE_IN_FILE") return t("siDuplicateFile");
    return t("siReady");
  };

  const activeWallets = wallets.filter((w) => !w.isArchived);
  const inBrowser = !isTauriRuntime();

  return (
    <div className="flex flex-col gap-5 p-4 lg:p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <Pill tone="good">{t("siStepUpload")}</Pill>
          <span className="text-muted-foreground">›</span>
          <Pill>{t("siStepReview")}</Pill>
          <span className="text-muted-foreground">›</span>
          <Pill>{t("siStepConfirm")}</Pill>
        </div>

        <div role="tablist" aria-label="Import source" className="inline-flex rounded-md border border-border bg-muted p-0.5">
          <button
            type="button"
            role="tab"
            aria-selected={mode === "statement"}
            onClick={() => switchMode("statement")}
            className={cn(
              "cursor-pointer rounded-sm px-3 py-1.5 text-xs font-medium transition-colors",
              mode === "statement" ? "bg-background text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground",
            )}
          >
            {t("ibkrModeStatement")}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === "ibkr"}
            onClick={() => switchMode("ibkr")}
            className={cn(
              "cursor-pointer rounded-sm px-3 py-1.5 text-xs font-medium transition-colors",
              mode === "ibkr" ? "bg-background text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground",
            )}
          >
            {t("ibkrModeFlex")}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === "onchain"}
            onClick={() => switchMode("onchain")}
            className={cn(
              "cursor-pointer rounded-sm px-3 py-1.5 text-xs font-medium transition-colors",
              mode === "onchain" ? "bg-background text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground",
            )}
          >
            {t("onchainModeTab")}
          </button>
        </div>
      </div>

      <AddAccountDialog open={addAccountOpen} onOpenChange={setAddAccountOpen} />

      {mode === "statement" ? (
        <>
          <input
            ref={fileRef}
            id="smart-import-file"
            type="file"
            accept={selectedParser === "builtin" ? ".csv,.xlsx,.xls" : ".csv,.txt,.pipe,.json,.xlsx,.xls"}
            className="sr-only"
            aria-label={t("siDrop")}
            onChange={(event) => upload(event.target.files?.[0])}
          />

          <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_300px]">
            <div
              onDragOver={(event) => { event.preventDefault(); setDragOver(true); }}
              onDragLeave={() => setDragOver(false)}
              onDrop={(event) => {
                event.preventDefault();
                setDragOver(false);
                upload(event.dataTransfer.files?.[0]);
              }}
              onClick={() => fileRef.current?.click()}
              className={cn(
                "flex cursor-pointer flex-col items-center justify-center rounded-xl border-2 border-dashed px-6 py-10 text-center transition-colors lg:py-14",
                dragOver ? "border-foreground bg-muted" : "border-border",
              )}
            >
              <span className="flex h-12 w-12 items-center justify-center rounded-lg bg-muted">
                <FileText className="h-6 w-6" strokeWidth={1.5} />
              </span>
              <span className="mt-3 text-sm font-medium">{t("siDrop")}</span>
              <span className="mt-1 text-xs text-muted-foreground">{t("siDropHint")}</span>
              {importMeta && (
                <span className="mt-3 flex flex-wrap items-center justify-center gap-2">
                  <Pill tone="good">{tf("siDetected", { name: importMeta.presetLabel })}</Pill>
                  <Pill>{importMeta.format.toUpperCase()}</Pill>
                  {importMeta.sheetNames.length > 0 && <Pill>{importMeta.sheetNames[0]}</Pill>}
                </span>
              )}
            </div>

            <div className="flex flex-col gap-3">
              <Card className="flex items-start gap-3 px-4 py-3.5">
                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md bg-muted">
                  <FileUp className="h-4 w-4" />
                </span>
                <div className="min-w-0 flex-1">
                  <div className="text-sm font-semibold">{t("siTargetAccount")}</div>
                  <Select value={accountId} onValueChange={setAccountId}>
                    <SelectTrigger className="mt-2 h-8 w-full text-xs">
                      <SelectValue placeholder={t("siTargetAccount")} />
                    </SelectTrigger>
                    <SelectContent>
                      {activeWallets.map((w) => (
                        <SelectItem key={w.id} value={w.id}>{w.name}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  {wallets.length === 0 && (
                    <Button variant="outline" size="sm" className="mt-2" onClick={() => setAddAccountOpen(true)} aria-label="Add Account">
                      Add Account
                    </Button>
                  )}
                </div>
              </Card>
              {enabledImporterPlugins.length > 0 && (
                <Card className="px-4 py-3.5">
                  <div className="text-sm font-semibold">{t("siParserLabel")}</div>
                  <Select value={selectedParser} onValueChange={setSelectedParser}>
                    <SelectTrigger aria-label={t("siParserLabel")} className="mt-2 h-8 w-full text-xs">
                      <SelectValue placeholder={t("siParserBuiltin")} />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="builtin">{t("siParserBuiltin")}</SelectItem>
                      {enabledImporterPlugins.map((plugin) => (
                        <SelectItem key={plugin.id} value={plugin.id}>
                          {plugin.bundle.manifest.name} ({t("siParserPluginTag")})
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </Card>
              )}
              <Button variant="outline" size="sm" onClick={() => setMappingOpen((open) => !open)}>
                {mappingOpen ? t("siCloseMapper") : t("siOpenMapper")}
              </Button>
              {importMeta && importMeta.skipped > 0 && (
                <p className="text-xs text-muted-foreground">{tf("siSkipped", { n: importMeta.skipped })}</p>
              )}
            </div>
          </div>

          {mappingOpen && (
            <Card className="grid grid-cols-2 gap-3 px-5 py-4 lg:grid-cols-4">
              {numberField("headerRow", t("siHeaderRow"))}
              {numberField("dateColumn", t("siDateColumn"))}
              {numberField("descriptionColumn", t("siDescriptionColumn"))}
              {numberField("amountColumn", t("siAmountColumn"))}
              {numberField("debitColumn", "Debit")}
              {numberField("creditColumn", "Credit")}
              <label className="flex flex-col gap-1 text-[11px] text-muted-foreground">
                {t("siDateFormat")}
                <Select
                  value={mapping.dateFormat ?? "AUTO"}
                  onValueChange={(value) => setMapping((prev) => ({ ...prev, dateFormat: value as DateFormat }))}
                >
                  <SelectTrigger className="h-8 text-xs"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {DATE_FORMATS.map((format) => <SelectItem key={format} value={format}>{format}</SelectItem>)}
                  </SelectContent>
                </Select>
              </label>
              {importMeta && importMeta.sheetNames.length > 0 && (
                <label className="flex flex-col gap-1 text-[11px] text-muted-foreground">
                  {t("siSheet")}
                  <Select value={mapping.sheetName ?? importMeta.sheetNames[0]} onValueChange={(value) => setMapping((prev) => ({ ...prev, sheetName: value }))}>
                    <SelectTrigger className="h-8 text-xs"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      {importMeta.sheetNames.map((name) => <SelectItem key={name} value={name}>{name}</SelectItem>)}
                    </SelectContent>
                  </Select>
                </label>
              )}
            </Card>
          )}

          {importError && <p className="text-xs text-muted-foreground">{tf("siImportError", { message: importError })}</p>}

          <div className="@container">
            <Card className="grid grid-cols-2 gap-px overflow-hidden bg-border @md:grid-cols-3 @2xl:grid-cols-6">
              {[
                [t("siTotalRows"), String(importRows.length)],
                [t("siNewRows"), String(summary.ready)],
                [t("siDuplicates"), String(summary.duplicates)],
                [t("siAutoCategorized"), String(summary.auto)],
                [t("siNeedsReview"), String(summary.needsReview)],
                [t("siNetAmount"), formatCurrency(summary.net, { locale })],
              ].map(([label, value]) => (
                <div key={label} className="min-w-0 bg-background px-4 py-3">
                  <div className="label-mono truncate text-[10px] text-muted-foreground">{label}</div>
                  <div className="num mt-1 truncate text-base font-medium">{value}</div>
                </div>
              ))}
            </Card>
          </div>

          <Card className="overflow-hidden">
            <div className="flex items-center justify-between border-b border-border bg-muted/50 px-5 py-2.5">
              <span className="text-sm font-semibold">{importRows.length} {t("siTotalRows").toLowerCase()}</span>
              <span className="num text-xs text-muted-foreground">
                {summary.ready} {t("siReady").toLowerCase()} · {summary.duplicates} {t("siDuplicates").toLowerCase()}
              </span>
            </div>
            {importRows.length === 0 ? (
              <p className="px-5 py-10 text-center text-sm text-muted-foreground">{t("siNoRows")}</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[960px] text-sm">
                  <thead>
                    <tr className="border-b border-border text-left">
                      <th className="label-mono px-5 py-2.5 font-medium">{t("siRow")}</th>
                      <th className="label-mono py-2.5 font-medium">{t("siDate")}</th>
                      <th className="label-mono py-2.5 font-medium">{t("siDescription")}</th>
                      <th className="label-mono py-2.5 font-medium">{t("siEnvelope")}</th>
                      <th className="label-mono py-2.5 font-medium">{t("siType")}</th>
                      <th className="label-mono py-2.5 font-medium">{t("siBankRef")}</th>
                      <th className="label-mono py-2.5 text-right font-medium">{t("siAmount")}</th>
                      <th className="label-mono px-5 py-2.5 font-medium">{t("siStatus")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {importRows.map((row: ImportedRow, index) => {
                      const Icon = getCategoryIcon(categories.find((c) => c.id === row.suggestedCategoryId) ?? categories[0]);
                      return (
                        <tr key={row.id} className={cn("border-b border-border/60 last:border-0", !row.accepted && "bg-muted/40")}>
                          <td className="num px-5 py-2.5 text-xs text-muted-foreground">{String(index + 1).padStart(2, "0")}</td>
                          <td className="num py-2.5 text-xs">{row.date}</td>
                          <td className="max-w-[240px] truncate py-2.5 text-xs">
                            {row.payee}
                            {row.matchedPattern && (
                              <div className="text-[10px] text-muted-foreground">{tf("siAutoTagged", { pattern: row.matchedPattern })}</div>
                            )}
                          </td>
                          <td className="py-2.5">
                            <Select value={row.suggestedCategoryId ?? ""} onValueChange={(value) => setCategory(row.id, value)}>
                              <SelectTrigger className="h-7 w-40 text-xs">
                                <SelectValue placeholder={t("siNoCategory")} />
                              </SelectTrigger>
                              <SelectContent>
                                {categories.filter((c) => !c.isArchived).map((category) => {
                                  const CategoryIcon = getCategoryIcon(category);
                                  return (
                                    <SelectItem key={category.id} value={category.id}>
                                      <span className="flex items-center gap-2">
                                        <CategoryIcon size={16} strokeWidth={1.75} />
                                        {category.label ?? category.name}
                                      </span>
                                    </SelectItem>
                                  );
                                })}
                              </SelectContent>
                            </Select>
                            <button
                              type="button"
                              className="mt-1 text-[10px] text-muted-foreground underline underline-offset-2 disabled:opacity-40"
                              disabled={!row.suggestedCategoryId || saveRule.isPending}
                              onClick={() => saveRule.mutate(row.id)}
                            >
                              {t("siSaveRule")}
                            </button>
                          </td>
                          <td className="py-2.5">
                            <Select value={row.transactionTypeId ?? "EXPENSE"} onValueChange={(value) => setImportType(row.id, value)}>
                              <SelectTrigger className="h-7 w-32 text-xs"><SelectValue /></SelectTrigger>
                              <SelectContent>
                                {transactionTypes.filter((type) => !type.isArchived).map((type) => (
                                  <SelectItem key={type.id} value={type.id}>{type.name}</SelectItem>
                                ))}
                              </SelectContent>
                            </Select>
                            {row.transactionTypeId === "TRANSFER" && (
                              <Select value={row.toWalletId ?? ""} onValueChange={(value) => setTransferWallet(row.id, value)}>
                                <SelectTrigger className="mt-1 h-7 w-32 text-xs"><SelectValue placeholder="→" /></SelectTrigger>
                                <SelectContent>
                                  {activeWallets.filter((w) => w.id !== accountId).map((w) => (
                                    <SelectItem key={w.id} value={w.id}>{w.name}</SelectItem>
                                  ))}
                                </SelectContent>
                              </Select>
                            )}
                          </td>
                          <td className="num py-2.5 text-[11px] text-muted-foreground">{row.reference ?? "-"}</td>
                          <td className={cn("num whitespace-nowrap py-2.5 text-right font-medium", row.inflow && "text-foreground")}>
                            {row.inflow ? "+" : "-"}{formatCurrency(row.amount, { locale })}
                          </td>
                          <td className="px-5 py-2.5">
                            <div className="flex items-center gap-2">
                              <button
                                type="button"
                                onClick={() => accept(row.id, !row.accepted)}
                                className="flex cursor-pointer items-center gap-1.5 text-xs hover:text-foreground"
                              >
                                {row.accepted ? <Check className="h-3.5 w-3.5" /> : <AlertTriangle className="h-3.5 w-3.5" />}
                                {statusOf(row.status)}
                              </button>
                              <Icon size={14} className="shrink-0 text-muted-foreground" strokeWidth={1.5} />
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
            <div className="flex flex-wrap items-center justify-end gap-3 border-t border-border px-5 py-3">
              {summary.needsReview > 0 && (
                <span className="text-xs text-muted-foreground">
                  {summary.needsReview} {t("siNeedsReview").toLowerCase()}
                </span>
              )}
              <Button
                disabled={summary.ready === 0 || summary.needsReview > 0 || !accountId || commitImport.isPending}
                onClick={() => commitImport.mutate(accountId)}
              >
                {commitImport.isPending ? t("siImporting") : tf("siCommit", { n: summary.ready })}
              </Button>
            </div>
          </Card>

          {rules.length > 0 && (
            <Card className="px-5 py-4">
              <div className="text-sm font-semibold">{t("siRulesTitle")}</div>
              <div className="text-xs text-muted-foreground">{t("siRulesHint")}</div>
              <div className="mt-3 space-y-1.5">
                {rules.map((rule) => (
                  <div key={rule.id} className="flex items-center gap-2 text-xs">
                    <span className="num w-6 text-muted-foreground">{rule.priority}.</span>
                    <span className="num rounded bg-muted px-2 py-1">{rule.pattern}</span>
                    <span className="text-muted-foreground">→</span>
                    <span>{categories.find((c) => c.id === rule.categoryId)?.label}</span>
                  </div>
                ))}
              </div>
            </Card>
          )}
        </>
      ) : mode === "onchain" ? (
        <OnChainWalletsPanel />
      ) : (
        <>
          <input
            ref={ibkrFileRef}
            id="ibkr-flex-xml-file"
            type="file"
            accept=".xml,application/xml,text/xml"
            className="sr-only"
            aria-label={t("ibkrUploadDrop")}
            onChange={(event) => uploadIbkrXml(event.target.files?.[0])}
          />

          <div className="grid gap-5 lg:grid-cols-[1fr_320px]">
            <div
              onDragOver={(event) => { event.preventDefault(); setIbkrDragOver(true); }}
              onDragLeave={() => setIbkrDragOver(false)}
              onDrop={(event) => {
                event.preventDefault();
                setIbkrDragOver(false);
                uploadIbkrXml(event.dataTransfer.files?.[0]);
              }}
              onClick={() => ibkrFileRef.current?.click()}
              className={cn(
                "flex cursor-pointer flex-col items-center justify-center rounded-xl border-2 border-dashed px-6 py-10 text-center transition-colors lg:py-12",
                ibkrDragOver ? "border-foreground bg-muted" : "border-border",
              )}
            >
              <span className="flex h-12 w-12 items-center justify-center rounded-lg bg-muted">
                <FileCode2 className="h-6 w-6" strokeWidth={1.5} />
              </span>
              <span className="mt-3 text-sm font-medium">{t("ibkrUploadDrop")}</span>
              <span className="mt-1 text-xs text-muted-foreground">{t("ibkrUploadHint")}</span>
              {ibkrPreview && (
                <span className="mt-3 flex flex-wrap items-center justify-center gap-2">
                  <Pill tone="good">{ibkrPreview.queryName}</Pill>
                  {ibkrPreview.accountIds.map((id) => <Pill key={id}>{id}</Pill>)}
                </span>
              )}
            </div>

            <div className="flex flex-col gap-3">
              <Card className="flex items-start gap-3 px-4 py-3.5">
                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md bg-muted">
                  <FileUp className="h-4 w-4" />
                </span>
                <div className="min-w-0 flex-1">
                  <div className="text-sm font-semibold">{t("ibkrDefaultWallet")}</div>
                  <Select value={ibkrWalletId} onValueChange={setIbkrWalletId}>
                    <SelectTrigger className="mt-2 h-8 w-full text-xs">
                      <SelectValue placeholder={t("ibkrSelectWallet")} />
                    </SelectTrigger>
                    <SelectContent>
                      {activeWallets.map((w) => (
                        <SelectItem key={w.id} value={w.id}>{w.name} ({w.currency})</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  {wallets.length === 0 && (
                    <Button variant="outline" size="sm" className="mt-2" onClick={() => setAddAccountOpen(true)} aria-label="Add Account">
                      Add Account
                    </Button>
                  )}
                </div>
              </Card>
              {enabledImporterPlugins.length > 0 && (
                <Card className="px-4 py-3.5">
                  <div className="text-sm font-semibold">{t("siParserLabel")}</div>
                  <Select value={selectedParser} onValueChange={setSelectedParser}>
                    <SelectTrigger aria-label={t("siParserLabel")} className="mt-2 h-8 w-full text-xs">
                      <SelectValue placeholder={t("siParserBuiltin")} />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="builtin">{t("siParserBuiltin")}</SelectItem>
                      {enabledImporterPlugins.map((plugin) => (
                        <SelectItem key={plugin.id} value={plugin.id}>
                          {plugin.bundle.manifest.name} ({t("siParserPluginTag")})
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </Card>
              )}

              <Button
                type="button"
                variant="outline"
                disabled={!ibkrWalletId || ibkrSync.syncing || fetchIbkr.isPending}
                onClick={() => fetchIbkr.mutate(ibkrWalletId)}
              >
                <RefreshCw className={`h-4 w-4 ${ibkrSync.syncing ? "animate-spin" : ""}`} aria-hidden="true" />
                {ibkrSync.syncing ? t("ibkrFetching") : t("ibkrFetchButton")}
              </Button>

              {(!ibkrConfig.token || !ibkrConfig.queryId) && (
                <p className="text-xs text-muted-foreground">
                  {t("ibkrConfigureHint")}{" "}
                  <Link to="/settings" className="underline underline-offset-2 text-foreground">
                    {t("settings")}
                  </Link>
                </p>
              )}
            </div>
          </div>

          {(inBrowser || ibkrSync.browserFallback) && (
            <Card className="border-border bg-muted/40 px-4 py-3 text-xs text-muted-foreground">
              {t("ibkrBrowserFallback")}
            </Card>
          )}

          {ibkrSync.error && (
            <Card className="border-border bg-muted/40 px-4 py-3 text-xs text-foreground">
              {tf("siImportError", { message: ibkrSync.error })}
            </Card>
          )}

          {ibkrSync.lastResult && !ibkrPreview && (
            <Card className="border-border bg-muted/40 px-4 py-3 text-xs text-foreground">
              {tf("ibkrCommitDone", {
                tx: ibkrSync.lastResult.committedTransactions,
                trades: ibkrSync.lastResult.committedTrades,
                assets: ibkrSync.lastResult.registeredAssets,
                skipped: ibkrSync.lastResult.skippedDuplicates,
              })}
            </Card>
          )}

          <Card className="grid grid-cols-2 gap-px overflow-hidden bg-border lg:grid-cols-5">
            {[
              [t("ibkrTotalEvents"), String(ibkrPreview?.summary.totalEvents ?? 0)],
              [t("ibkrNewTrades"), String(ibkrPreview?.summary.newTrades ?? 0)],
              [t("ibkrCashDividends"), String(ibkrPreview?.summary.cashAndDividends ?? 0)],
              [t("ibkrDuplicatesSkipped"), String(ibkrPreview?.summary.duplicatesSkipped ?? 0)],
              [t("ibkrAssetsToRegister"), String(ibkrPreview?.summary.assetsToRegister ?? 0)],
            ].map(([label, value]) => (
              <div key={label} className="bg-background px-4 py-3">
                <div className="label-mono text-[10px] text-muted-foreground">{label}</div>
                <div className="num mt-1 text-base font-medium">{value}</div>
              </div>
            ))}
          </Card>

          <Card className="overflow-hidden">
            <div className="flex items-center justify-between border-b border-border bg-muted/50 px-5 py-2.5">
              <span className="text-sm font-semibold">
                {ibkrPreview?.candidates.length ?? 0} {t("ibkrTotalEvents").toLowerCase()}
              </span>
              <span className="num text-xs text-muted-foreground">
                {ibkrAcceptedCount} {t("siReady").toLowerCase()} · {ibkrPreview?.summary.duplicatesSkipped ?? 0} {t("siDuplicates").toLowerCase()}
              </span>
            </div>

            {!ibkrPreview || ibkrPreview.candidates.length === 0 ? (
              <p className="px-5 py-10 text-center text-sm text-muted-foreground">{t("ibkrNoEvents")}</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[920px] text-sm">
                  <thead>
                    <tr className="border-b border-border text-left">
                      <th className="label-mono px-5 py-2.5 font-medium">{t("siDate")}</th>
                      <th className="label-mono py-2.5 font-medium">{t("siType")}</th>
                      <th className="label-mono py-2.5 font-medium">Symbol</th>
                      <th className="label-mono py-2.5 font-medium">{t("siDescription")}</th>
                      <th className="label-mono py-2.5 text-right font-medium">Qty</th>
                      <th className="label-mono py-2.5 text-right font-medium">{t("siAmount")}</th>
                      <th className="label-mono px-5 py-2.5 font-medium">{t("siStatus")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {ibkrPreview.candidates.map((row) => (
                      <tr key={row.id} className={cn("border-b border-border/60 last:border-0", !row.accepted && "bg-muted/40")}>
                        <td className="num px-5 py-2.5 text-xs">{row.date}</td>
                        <td className="py-2.5">
                          <Pill tone={row.status === "NEW" ? "good" : "muted"}>{ibkrKindBadge(row.kind)}</Pill>
                        </td>
                        <td className="py-2.5 text-xs font-medium">
                          <span>{row.symbol ?? "-"}</span>
                          {row.needsAssetRegistration && (
                            <span className="ml-1.5 rounded border border-border px-1.5 py-0.5 font-mono text-[9px] uppercase text-muted-foreground">
                              {t("ibkrNewAssetTag")}
                            </span>
                          )}
                        </td>
                        <td className="max-w-[260px] truncate py-2.5 text-xs text-muted-foreground">{row.description}</td>
                        <td className="num py-2.5 text-right text-xs">
                          {row.quantity !== undefined ? row.quantity.toLocaleString("en-US", { maximumFractionDigits: 6 }) : "-"}
                        </td>
                        <td className="num whitespace-nowrap py-2.5 text-right text-xs font-medium">
                          {row.inflow ? "+" : "-"}{formatCurrency(row.baseAmount, { locale })}
                          {row.currency !== ibkrPreview.baseCurrency && (
                            <div className="text-[10px] text-muted-foreground">
                              {row.currency} {(row.nativeAmount / (row.currency === "IDR" ? 1 : 100)).toLocaleString("en-US", { minimumFractionDigits: row.currency === "IDR" ? 0 : 2, maximumFractionDigits: 2 })}
                            </div>
                          )}
                        </td>
                        <td className="px-5 py-2.5">
                          <button
                            type="button"
                            onClick={() => toggleIbkrCandidate(row.id, !row.accepted)}
                            className="flex cursor-pointer items-center gap-1.5 text-xs hover:text-foreground"
                          >
                            {row.accepted ? <Check className="h-3.5 w-3.5" /> : <AlertTriangle className="h-3.5 w-3.5" />}
                            {statusOf(row.status)}
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            <div className="flex flex-wrap items-center justify-end gap-3 border-t border-border px-5 py-3">
              <Button
                type="button"
                disabled={ibkrAcceptedCount === 0 || !ibkrWalletId || commitIbkr.isPending}
                onClick={() => commitIbkr.mutate(ibkrWalletId)}
              >
                {commitIbkr.isPending ? t("siImporting") : tf("ibkrCommitEvents", { n: ibkrAcceptedCount })}
              </Button>
            </div>
          </Card>

          {ibkrPreview && ibkrPreview.openPositions.length > 0 && (
            <Card className="overflow-hidden">
              <div className="border-b border-border bg-muted/40 px-5 py-3">
                <div className="text-sm font-semibold">{t("ibkrOpenPositionsTitle")}</div>
                <div className="mt-0.5 text-xs text-muted-foreground">{t("ibkrOpenPositionsHint")}</div>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full min-w-[680px] text-xs">
                  <thead>
                    <tr className="border-b border-border text-left">
                      <th className="label-mono px-5 py-2 font-medium">Symbol</th>
                      <th className="label-mono py-2 font-medium">{t("siDescription")}</th>
                      <th className="label-mono py-2 text-right font-medium">Position</th>
                      <th className="label-mono py-2 text-right font-medium">Mark Price</th>
                      <th className="label-mono py-2 text-right font-medium">Cost Basis</th>
                      <th className="label-mono px-5 py-2 text-right font-medium">Unrealized P&L</th>
                    </tr>
                  </thead>
                  <tbody>
                    {ibkrPreview.openPositions.map((pos, idx) => (
                      <tr key={`${pos.symbol}-${idx}`} className="border-b border-border/60 last:border-0">
                        <td className="px-5 py-2 font-medium">{pos.symbol}</td>
                        <td className="py-2 text-muted-foreground">{pos.description}</td>
                        <td className="num py-2 text-right">{pos.position.toLocaleString("en-US", { maximumFractionDigits: 6 })}</td>
                        <td className="num py-2 text-right">{pos.currency} {pos.markPrice.toFixed(2)}</td>
                        <td className="num py-2 text-right">{pos.currency} {pos.costBasisMoney.toFixed(2)}</td>
                        <td className="num px-5 py-2 text-right">{pos.currency} {pos.fifoPnlUnrealized.toFixed(2)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Card>
          )}
        </>
      )}
    </div>
  );
}
