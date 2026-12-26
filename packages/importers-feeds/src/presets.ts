import type { DateFormat } from "./dates";

export interface ColumnMapping {
  headerRow: number;
  dateColumn: number;
  descriptionColumn: number;
  amountColumn?: number;
  debitColumn?: number;
  creditColumn?: number;
  indicatorColumn?: number;
  referenceColumn?: number;
  balanceColumn?: number;
  dateFormat: DateFormat;
  delimiter?: string;
  sheetName?: string;
}

type Aliases = Partial<Record<"date" | "description" | "amount" | "debit" | "credit" | "indicator" | "reference" | "balance", RegExp[]>>;

export interface StatementPreset {
  id: string;
  label: string;
  /** Tokens in the filename or metadata block that disambiguate similar headers. */
  hints: RegExp[];
  fields: Aliases;
}

const date = [/^tanggal/, /^tgl/, /^date/, /^waktu/];
const description = [/^keterangan/, /^deskripsi/, /^uraian/, /^aktivitas/, /^transaksi/, /^description/, /^memo/, /^note/];
const amount = [/^jumlah/, /^nominal/, /^amount/, /^mutasi(?!\s*(debit|kredit))/];
const debit = [/^debit/, /^mutasi\s*debit/, /^withdrawal/, /^pengeluaran/];
const credit = [/^kredit/, /^mutasi\s*kredit/, /^deposit/, /^pemasukan/];
const indicator = [/^cr\/?db$/, /^crdb$/, /^tipe\s*transaksi/, /^jenis\s*transaksi/, /^(cr|db)$/];
const reference = [/^no\.?\s*ref/, /^referensi/, /^ref\b/, /^no\.?\s*transaksi/, /^trx\s*id/];
const balance = [/^saldo/, /^balance/];

export const PRESETS: StatementPreset[] = [
  {
    id: "bca",
    label: "BCA e-Banking / myBCA",
    hints: [/bca/i],
    fields: { date: [/^tanggal/, /^tgl/], description: [/^keterangan/, /^transaksi/], amount, indicator, balance, reference, debit, credit },
  },
  {
    id: "mandiri",
    label: "Bank Mandiri Livin' / Kopra",
    hints: [/mandiri/i, /livin/i],
    fields: { date: [/^tanggal transaksi/, ...date], description, debit, credit, balance, reference },
  },
  {
    id: "bni",
    label: "BNI Mobile / Internet Banking",
    hints: [/bni/i],
    fields: { date, description: [...description, /^uraian/], debit, credit, balance, reference },
  },
  {
    id: "bri",
    label: "BRI Mobile / Internet Banking",
    hints: [/bri/i],
    fields: { date, description, debit, credit, amount, balance, reference },
  },
  {
    id: "jago",
    label: "Bank Jago",
    hints: [/jago/i],
    fields: { date, description, amount, balance, reference, debit, credit },
  },
  {
    id: "seabank",
    label: "SeaBank",
    hints: [/sea\s*bank/i, /seabank/i],
    fields: { date, description, amount, balance, reference, debit, credit },
  },
  {
    id: "blu",
    label: "Blu by BCA Digital",
    hints: [/blu\b/i, /bca digital/i],
    fields: { date, description, amount, balance, reference, debit, credit },
  },
  {
    id: "jenius",
    label: "Jenius",
    hints: [/jenius/i],
    fields: { date, description, amount, balance, reference, debit, credit },
  },
  {
    id: "gopay",
    label: "GoPay",
    hints: [/gopay/i, /go\s*pay/i],
    fields: { date, description, amount, balance, reference, debit, credit },
  },
  {
    id: "ovo",
    label: "OVO",
    hints: [/\bovo\b/i],
    fields: { date, description, amount, balance, reference, debit, credit },
  },
  {
    id: "dana",
    label: "DANA",
    hints: [/\bdana\b/i],
    fields: { date, description, amount, balance, reference, debit, credit },
  },
  {
    id: "generic",
    label: "Generic CSV / Excel",
    hints: [],
    fields: { date, description, amount, debit, credit, indicator, reference, balance },
  },
];

export function normalizeHeader(value: unknown): string {
  return String(value ?? "").replace(/\u00a0/g, " ").trim().toLowerCase().replace(/\s+/g, " ");
}

function findColumn(headers: string[], aliases: RegExp[] | undefined): number {
  if (!aliases) return -1;
  return headers.findIndex((header) => aliases.some((alias) => alias.test(header)));
}

export interface PresetDetection {
  preset: StatementPreset;
  mapping: ColumnMapping;
}

/** Score every header row against every preset; highest score wins. */
export function detectPreset(matrix: unknown[][], filename = "", hintText = ""): PresetDetection | null {
  const context = `${filename}\n${hintText}`;
  let best: PresetDetection | null = null;
  let bestScore = 0;

  for (let headerRow = 0; headerRow < Math.min(matrix.length, 25); headerRow += 1) {
    const headers = (matrix[headerRow] ?? []).map(normalizeHeader);
    for (const preset of PRESETS) {
      const fields = preset.fields;
      const mapping: ColumnMapping = {
        headerRow,
        dateColumn: findColumn(headers, fields.date),
        descriptionColumn: findColumn(headers, fields.description),
        amountColumn: findColumn(headers, fields.amount),
        debitColumn: findColumn(headers, fields.debit),
        creditColumn: findColumn(headers, fields.credit),
        indicatorColumn: findColumn(headers, fields.indicator),
        referenceColumn: findColumn(headers, fields.reference),
        balanceColumn: findColumn(headers, fields.balance),
        dateFormat: "AUTO",
      };
      if (mapping.dateColumn < 0 || mapping.descriptionColumn < 0) continue;
      if ((mapping.amountColumn ?? -1) < 0 && (mapping.debitColumn ?? -1) < 0 && (mapping.creditColumn ?? -1) < 0) continue;
      let score = 2 + [mapping.amountColumn, mapping.debitColumn, mapping.creditColumn, mapping.indicatorColumn, mapping.referenceColumn, mapping.balanceColumn]
        .filter((index) => index !== undefined && index >= 0).length;
      if (preset.hints.some((hint) => hint.test(context))) score += 1;
      if (score > bestScore) {
        bestScore = score;
        best = { preset, mapping };
      }
    }
  }
  return best;
}
