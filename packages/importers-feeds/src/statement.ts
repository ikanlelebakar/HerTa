import type { CurrencyCode } from "@herta/core-engine";
import { normalizeDescription } from "@herta/core-engine";
import { detectDelimiter, parseCsv } from "./csv";
import { parseDate, type DateFormat } from "./dates";
import { parseMinorAmount } from "./numbers";
import { detectPreset, type ColumnMapping } from "./presets";

export interface StatementRow {
  rowIndex: number;
  /** ISO YYYY-MM-DD. */
  date: string;
  description: string;
  normalizedDescription: string;
  /** Signed amount in the currency's minor unit. */
  signedMinorAmount: number;
  reference?: string;
  balanceMinorAmount?: number;
}

export interface ParseStatementInput {
  content: string | ArrayBuffer;
  filename?: string;
  walletId?: string;
  currency?: CurrencyCode;
  /** Explicit overrides from the UI column-mapping drawer. */
  mapping?: Partial<ColumnMapping>;
  sheetName?: string;
  dateFormat?: DateFormat;
}

export interface ParseStatementResult {
  format: "csv" | "xlsx" | "xls";
  presetId: string;
  presetLabel: string;
  sheetNames: string[];
  headers: string[];
  mapping: ColumnMapping;
  rows: StatementRow[];
  skipped: number;
  warnings: string[];
}

const SUMMARY_ROW = /^(?:saldo\s*(?:awal|akhir|debet|kredit)|total\s|sub\s*total|grand\s*total|ringkasan|summary|keterangan\s*:|no\.?\s*\d|halaman|page\s*\d)/i;

function cellText(value: unknown): string {
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return "";
    return `${String(value.getDate()).padStart(2, "0")}/${String(value.getMonth() + 1).padStart(2, "0")}/${value.getFullYear()}`;
  }
  if (value === null || value === undefined) return "";
  return String(value).replace(/\u00a0/g, " ").trim();
}

function detectFormat(filename: string, content: string | ArrayBuffer): "csv" | "xlsx" | "xls" {
  const lower = filename.toLowerCase();
  if (lower.endsWith(".csv") || lower.endsWith(".txt")) return "csv";
  if (lower.endsWith(".xls")) return "xls";
  if (lower.endsWith(".xlsx")) return "xlsx";
  if (typeof content === "string") return "csv";
  const bytes = new Uint8Array(content.slice(0, 8));
  if (bytes[0] === 0x50 && bytes[1] === 0x4b) return "xlsx";
  if (bytes[0] === 0xd0 && bytes[1] === 0xcf && bytes[2] === 0x11 && bytes[3] === 0xe0) return "xls";
  return "csv";
}

async function toMatrix(input: ParseStatementInput, format: "csv" | "xlsx" | "xls") {
  const warnings: string[] = [];
  if (format === "csv") {
    const text = typeof input.content === "string" ? input.content : new TextDecoder().decode(input.content);
    const delimiter = input.mapping?.delimiter ?? detectDelimiter(text);
    return { matrix: parseCsv(text, delimiter), sheetNames: [], warnings, delimiter };
  }

  if (format === "xlsx") {
    // Actively maintained reader; it rejects legacy binary .xls on purpose.
    const { default: readXlsxFile } = await import("read-excel-file/universal");
    const sheets = await readXlsxFile(input.content as ArrayBuffer);
    const sheetNames = sheets.map((sheet) => sheet.sheet);
    const selected = sheets.find((sheet) => sheet.sheet === (input.sheetName ?? sheetNames[0])) ?? sheets[0];
    if (!selected) return { matrix: [] as unknown[][], sheetNames, warnings: ["Workbook has no sheets."], delimiter: undefined };
    return { matrix: selected.data.map((row) => row.map(cellText)), sheetNames, warnings, delimiter: undefined };
  }

  // Legacy OLE2 .xls still has no maintained non-SheetJS reader; use the patched fork.
  const XLSX = await import("@e965/xlsx");
  const workbook = XLSX.read(input.content as ArrayBuffer, { type: "array", cellDates: true });
  const sheetNames = workbook.SheetNames ?? [];
  if (sheetNames.length === 0) return { matrix: [] as unknown[][], sheetNames, warnings: ["Workbook has no sheets."], delimiter: undefined };
  const name = input.sheetName && workbook.Sheets[input.sheetName] ? input.sheetName : sheetNames[0];
  const rows = XLSX.utils.sheet_to_json(workbook.Sheets[name], { header: 1, raw: true, defval: "" }) as unknown[][];
  return { matrix: rows.map((row) => row.map(cellText)), sheetNames, warnings, delimiter: undefined };
}

function valueAt(row: unknown[], index: number | undefined): string {
  return index === undefined || index < 0 ? "" : cellText(row[index]);
}

/** Parse a statement file into normalized, deterministic rows. No IO side effects. */
export async function parseStatement(input: ParseStatementInput): Promise<ParseStatementResult> {
  const filename = input.filename ?? "";
  const currency = input.currency ?? "IDR";
  const format = detectFormat(filename, input.content);
  const { matrix, sheetNames, warnings, delimiter } = await toMatrix(input, format);
  const hintText = matrix.slice(0, 5).flat().slice(0, 60).map(cellText).join(" ");
  const detected = detectPreset(matrix, filename, hintText);

  const mapping: ColumnMapping = {
    headerRow: 0,
    dateColumn: -1,
    descriptionColumn: -1,
    dateFormat: input.dateFormat ?? "AUTO",
    delimiter,
    sheetName: input.sheetName ?? sheetNames[0],
    ...(detected?.mapping ?? {}),
    ...input.mapping,
  };
  if (!detected) warnings.push("No bank preset matched; use the column mapper to set columns.");

  const headers = (matrix[mapping.headerRow] ?? []).map(cellText);
  const rows: StatementRow[] = [];
  let skipped = 0;

  for (let rowIndex = mapping.headerRow + 1; rowIndex < matrix.length; rowIndex += 1) {
    const row = matrix[rowIndex] ?? [];
    if (row.every((cell) => cellText(cell) === "")) {
      skipped += 1;
      continue;
    }
    const first = valueAt(row, 0);
    const description = valueAt(row, mapping.descriptionColumn);
    if (SUMMARY_ROW.test(first) || SUMMARY_ROW.test(description)) {
      skipped += 1;
      continue;
    }

    const date = parseDate(valueAt(row, mapping.dateColumn), mapping.dateFormat);
    if (!date || !description) {
      skipped += 1;
      continue;
    }

    const hasDebitCredit = (mapping.debitColumn ?? -1) >= 0 || (mapping.creditColumn ?? -1) >= 0;
    let signedMinorAmount: number | null = null;
    if (hasDebitCredit) {
      const debit = parseMinorAmount(valueAt(row, mapping.debitColumn), currency);
      const credit = parseMinorAmount(valueAt(row, mapping.creditColumn), currency);
      if (debit !== null && debit > 0) signedMinorAmount = -Math.abs(debit);
      else if (credit !== null && credit > 0) signedMinorAmount = Math.abs(credit);
    } else if ((mapping.amountColumn ?? -1) >= 0) {
      const amount = parseMinorAmount(valueAt(row, mapping.amountColumn), currency);
      if (amount !== null && amount !== 0) {
        signedMinorAmount = amount;
        const indicator = valueAt(row, mapping.indicatorColumn).toUpperCase();
        if (/\bDB\b|DEBET|DEBIT|WITHDRAW|KELUAR|OUT/.test(indicator)) signedMinorAmount = -Math.abs(amount);
        else if (/\bCR\b|KREDIT|CREDIT|MASUK|IN\b/.test(indicator)) signedMinorAmount = Math.abs(amount);
      }
    }

    if (signedMinorAmount === null || signedMinorAmount === 0) {
      skipped += 1;
      continue;
    }

    rows.push({
      rowIndex,
      date,
      description,
      normalizedDescription: normalizeDescription(description),
      signedMinorAmount,
      reference: valueAt(row, mapping.referenceColumn) || undefined,
      balanceMinorAmount: mapping.balanceColumn !== undefined && mapping.balanceColumn >= 0
        ? parseMinorAmount(valueAt(row, mapping.balanceColumn), currency) ?? undefined
        : undefined,
    });
  }

  return {
    format,
    presetId: detected?.preset.id ?? "generic",
    presetLabel: detected?.preset.label ?? "Generic CSV / Excel",
    sheetNames,
    headers,
    mapping,
    rows,
    skipped,
    warnings,
  };
}
