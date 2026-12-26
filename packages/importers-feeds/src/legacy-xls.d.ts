/** Minimal typings for the patched SheetJS fork used only for legacy .xls files. */
declare module "@e965/xlsx" {
  export interface Workbook {
    SheetNames: string[];
    Sheets: Record<string, unknown>;
  }

  export function read(data: ArrayBuffer, options?: { type?: "array"; cellDates?: boolean }): Workbook;
  export function write(workbook: Workbook, options: { type: "array"; bookType: "xlsx" | "xls" }): ArrayBuffer;

  export namespace utils {
    function aoa_to_sheet(rows: unknown[][]): unknown;
    function book_new(): Workbook;
    function book_append_sheet(workbook: Workbook, sheet: unknown, name: string): void;
    function sheet_to_json(sheet: unknown, options?: Record<string, unknown>): unknown[][];
  }
}
