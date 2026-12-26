export type DateFormat = "AUTO" | "DD/MM/YYYY" | "YYYY-MM-DD" | "DD-MMM-YYYY" | "EXCEL_SERIAL";

const MONTHS: Record<string, number> = {
  jan: 1, january: 1, feb: 2, february: 2, mar: 3, march: 3, apr: 4, april: 4,
  mei: 5, may: 5, jun: 6, june: 6, jul: 7, july: 7, agu: 8, ags: 8, aug: 8,
  august: 8, sep: 9, sept: 9, september: 9, okt: 10, oct: 10, october: 10,
  nov: 11, november: 11, des: 12, dec: 12, december: 12,
};

function iso(y: number, m: number, d: number): string | null {
  if (!Number.isInteger(y) || !Number.isInteger(m) || !Number.isInteger(d)) return null;
  if (y < 1900 || y > 2200 || m < 1 || m > 12 || d < 1 || d > 31) return null;
  const probe = new Date(Date.UTC(y, m - 1, d));
  if (probe.getUTCFullYear() !== y || probe.getUTCMonth() !== m - 1 || probe.getUTCDate() !== d) return null;
  return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

function fromExcel(value: number): string | null {
  if (!Number.isFinite(value) || value < 1 || value > 100000) return null;
  const date = new Date(Date.UTC(1899, 11, 30) + Math.floor(value) * 86_400_000);
  return iso(date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate());
}

/** Convert a bank/excel date cell to a deterministic ISO calendar date. */
export function parseDate(raw: string | number | Date | null | undefined, format: DateFormat = "AUTO"): string | null {
  if (raw === null || raw === undefined) return null;
  if (raw instanceof Date) return Number.isNaN(raw.getTime()) ? null : iso(raw.getFullYear(), raw.getMonth() + 1, raw.getDate());
  if (typeof raw === "number") return format === "DD/MM/YYYY" || format === "YYYY-MM-DD" || format === "DD-MMM-YYYY" ? null : fromExcel(raw);

  const text = String(raw).replace(/\u00a0/g, " ").trim().replace(/\s+\d{1,2}:\d{2}(?::\d{2})?.*$/, "");
  if (!text) return null;

  const tryOrder: DateFormat[] = format === "AUTO"
    ? ["YYYY-MM-DD", "DD/MM/YYYY", "DD-MMM-YYYY", "EXCEL_SERIAL"]
    : [format];

  for (const candidate of tryOrder) {
    if (candidate === "EXCEL_SERIAL") {
      const serial = Number(text);
      const result = fromExcel(serial);
      if (result) return result;
      continue;
    }
    if (candidate === "YYYY-MM-DD") {
      const match = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[T\s].*)?$/.exec(text);
      if (match) {
        const result = iso(Number(match[1]), Number(match[2]), Number(match[3]));
        if (result) return result;
      }
      continue;
    }
    if (candidate === "DD/MM/YYYY") {
      const match = /^(\d{1,2})[./-](\d{1,2})[./-](\d{4})$/.exec(text);
      if (match) {
        const result = iso(Number(match[3]), Number(match[2]), Number(match[1]));
        if (result) return result;
      }
      continue;
    }
    const match = /^(\d{1,2})[-/\s]+([a-z]+)[-/\s]+(\d{4})$/i.exec(text);
    if (match) {
      const month = MONTHS[match[2].toLowerCase()];
      if (month) {
        const result = iso(Number(match[3]), month, Number(match[1]));
        if (result) return result;
      }
    }
  }
  return null;
}
