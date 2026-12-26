/**
 * Pure, deterministic import primitives. No file parsing, no IO, no UI.
 * importers-feeds builds canonical payloads with these helpers and the app
 * stores the resulting hash on transactions as `import_hash`.
 */

export interface ImportHashInput {
  walletId: string;
  /** ISO date (YYYY-MM-DD). */
  date: string;
  /** Signed amount in the currency's minor unit. */
  signedMinorAmount: number;
  normalizedDescription: string;
  /** Bank reference when present, otherwise a per-file occurrence tag (#1, #2…). */
  referenceOrOccurrence: string;
}

/** Collapse whitespace and case so the same statement text hashes identically. */
export function normalizeDescription(value: string): string {
  return value.trim().replace(/\s+/g, " ").toLowerCase();
}

/** Unit separator cannot appear in any of the inputs; it keeps fields unambiguous. */
export function canonicalImportPayload(input: ImportHashInput): string {
  return [
    input.walletId,
    input.date.slice(0, 10),
    String(input.signedMinorAmount),
    normalizeDescription(input.normalizedDescription),
    input.referenceOrOccurrence,
  ].join("\u001f");
}

/** SHA-256 hex via Web Crypto — available in browsers, Tauri WebViews and Node 20+. */
export async function sha256Hex(value: string): Promise<string> {
  const digest = await globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export async function computeImportHash(input: ImportHashInput): Promise<string> {
  return sha256Hex(canonicalImportPayload(input));
}
