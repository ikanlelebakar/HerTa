import { describe, expect, it } from "vitest";
import * as XLSX from "@e965/xlsx";
import { parseCsv } from "../src/csv";
import { parseMinorAmount } from "../src/numbers";
import { parseDate } from "../src/dates";
import { parseStatement } from "../src/statement";

describe("parseCsv", () => {
  it("handles quotes, escaped quotes and embedded newlines", () => {
    const rows = parseCsv('a,b\r\n"x, y","line ""one""\nline two"\r\n', ",");
    expect(rows).toEqual([
      ["a", "b"],
      ["x, y", 'line "one"\nline two'],
    ]);
  });
});

describe("parseMinorAmount", () => {
  it("parses Indonesian and international grouping without float drift", () => {
    expect(parseMinorAmount("1.250.000,00", "IDR")).toBe(1250000);
    expect(parseMinorAmount("Rp 1.250.000", "IDR")).toBe(1250000);
    expect(parseMinorAmount("-25.000", "IDR")).toBe(-25000);
    expect(parseMinorAmount("1,250,000.00", "IDR")).toBe(1250000);
    expect(parseMinorAmount("1,250,000.00", "USD")).toBe(125000000);
    expect(parseMinorAmount("(2.500)", "IDR")).toBe(-2500);
    expect(parseMinorAmount("abc", "IDR")).toBeNull();
  });
});

describe("parseDate", () => {
  it("normalizes all supported formats to ISO dates", () => {
    expect(parseDate("05/12/2026")).toBe("2026-12-05");
    expect(parseDate("2026-12-05T10:00:00Z")).toBe("2026-12-05");
    expect(parseDate("05-Dec-2026")).toBe("2026-12-05");
    expect(parseDate("05 Desember 2026")).toBeNull();
    expect(parseDate(46000)).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });
});

describe("parseStatement", () => {
  it("detects BCA metadata, CR/DB amounts and skips summary rows", async () => {
    const csv = [
      "Laporan Mutasi Rekening",
      "BCA - Periode Desember 2026",
      "Tanggal,Keterangan,Cabang,Jumlah,CR/DB,Saldo",
      "05/12/2026,QRIS KOPI KENANGAN,JKT,-25.000,DB,1.225.000",
      "05/12/2026,QRIS KOPI KENANGAN,JKT,-25.000,DB,1.200.000",
      "04/12/2026,GAJI BULANAN,JKT,Rp 5.000.000,CR,6.200.000",
      "Saldo Akhir,,,6.200.000,",
    ].join("\r\n");

    const result = await parseStatement({ content: csv, filename: "mutasi-bca.csv", walletId: "wal-bca" });
    expect(result.presetId).toBe("bca");
    expect(result.rows).toHaveLength(3);
    expect(result.rows.map((r) => r.signedMinorAmount)).toEqual([-25000, -25000, 5000000]);
    expect(result.rows[0].normalizedDescription).toBe("qris kopi kenangan");
    expect(result.rows[0].date).toBe("2026-12-05");
  });

  it("detects Mandiri debit/credit columns and semicolon delimiter", async () => {
    const csv = [
      "Tanggal Transaksi;Keterangan;Debit;Kredit;Saldo",
      "05/12/2026;BELI MANDIRI;50.000;;1.000.000",
      "04/12/2026;TRANSFER MASUK;;1.000.000;1.050.000",
    ].join("\r\n");
    const result = await parseStatement({ content: csv, filename: "mandiri.csv", walletId: "wal-mandiri" });
    expect(result.presetId).toBe("mandiri");
    expect(result.rows.map((r) => r.signedMinorAmount)).toEqual([-50000, 1000000]);
  });

  it("supports explicit mapping for generic international CSV", async () => {
    const csv = ["Date,Memo,Amount", "2026-12-05,STARBUCKS,\"-1,250.00\""].join("\n");
    const result = await parseStatement({
      content: csv,
      filename: "generic.csv",
      walletId: "wal-usd",
      currency: "USD",
      mapping: { dateColumn: 0, descriptionColumn: 1, amountColumn: 2, headerRow: 0 },
    });
    expect(result.rows[0].signedMinorAmount).toBe(-125000);
  });

  it("reads an xlsx workbook and honors a chosen sheet", async () => {
    const sheet = XLSX.utils.aoa_to_sheet([
      ["Tanggal", "Keterangan", "Jumlah"],
      [new Date(2026, 11, 5), "QRIS BCA", -25000],
    ]);
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, sheet, "Mutasi");
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([["Tanggal", "Keterangan", "Jumlah"]]), "Ringkasan");
    const bytes = XLSX.write(workbook, { type: "array", bookType: "xlsx" }) as ArrayBuffer;

    const result = await parseStatement({ content: bytes, filename: "bca.xlsx", walletId: "wal-bca", sheetName: "Mutasi" });
    expect(result.format).toBe("xlsx");
    expect(result.sheetNames).toEqual(["Mutasi", "Ringkasan"]);
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0]).toMatchObject({ date: "2026-12-05", signedMinorAmount: -25000 });
  });

  it("reads a legacy .xls workbook with the patched SheetJS fork", async () => {
    const sheet = XLSX.utils.aoa_to_sheet([
      ["Tanggal", "Keterangan", "Jumlah"],
      [new Date(2026, 11, 5), "QRIS BCA", -25000],
    ]);
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, sheet, "Mutasi");
    const bytes = XLSX.write(workbook, { type: "array", bookType: "xls" }) as ArrayBuffer;

    const result = await parseStatement({ content: bytes, filename: "bca.xls", walletId: "wal-bca" });
    expect(result.format).toBe("xls");
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0]).toMatchObject({ date: "2026-12-05", signedMinorAmount: -25000 });
  });
});
