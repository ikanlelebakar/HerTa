/**
 * Pure BigInt unit parsing and formatting helpers for EVM wei / uint256 and Solana lamports / SPL.
 * Avoids floating-point arithmetic until the final numeric portfolio boundary.
 */

export function parseUint256Hex(hex: string): bigint {
  const trimmed = hex.trim();
  if (trimmed === "" || trimmed === "0x" || trimmed === "0X") return 0n;
  if (!/^0[xX][0-9a-fA-F]+$/.test(trimmed)) {
    throw new Error(`Invalid uint256 hex value: ${trimmed}`);
  }
  return BigInt(trimmed);
}

export function parseLamports(value: number | string | bigint): bigint {
  if (typeof value === "bigint") {
    if (value < 0n) throw new Error("Lamports cannot be negative.");
    return value;
  }
  if (typeof value === "number") {
    if (!Number.isSafeInteger(value) || value < 0) {
      throw new Error(`Invalid lamports number: ${value}`);
    }
    return BigInt(value);
  }
  const trimmed = value.trim();
  if (!/^\d+$/.test(trimmed)) {
    throw new Error(`Invalid lamports string: ${trimmed}`);
  }
  return BigInt(trimmed);
}

export function parseRawTokenAmount(value: string | number | bigint): bigint {
  if (typeof value === "string" && /^0[xX]/.test(value.trim())) {
    return parseUint256Hex(value);
  }
  return parseLamports(value);
}

/**
 * Format an integer base-unit BigInt (wei, lamports, ERC-20/SPL raw amount) into a decimal string
 * with zero IEEE-754 precision loss. Optionally truncates to `maxFractionDigits` without float drift.
 */
export function formatUnitsBigInt(raw: bigint, decimals: number, maxFractionDigits?: number): string {
  if (!Number.isInteger(decimals) || decimals < 0) {
    throw new Error(`Invalid token decimals: ${decimals}`);
  }
  const negative = raw < 0n;
  const abs = negative ? -raw : raw;
  const sign = negative ? "-" : "";

  if (decimals === 0) return `${sign}${abs.toString()}`;

  const divisor = 10n ** BigInt(decimals);
  const whole = abs / divisor;
  const remainder = abs % divisor;

  if (remainder === 0n) return `${sign}${whole.toString()}`;

  let fraction = remainder.toString().padStart(decimals, "0");
  if (maxFractionDigits !== undefined) {
    const cap = Math.max(0, Math.min(decimals, Math.floor(maxFractionDigits)));
    fraction = fraction.slice(0, cap);
  }
  fraction = fraction.replace(/0+$/, "");

  if (!fraction) return `${sign}${whole.toString()}`;
  return `${sign}${whole.toString()}.${fraction}`;
}

/** Convert BigInt base units to a JS number at the portfolio/reconciliation boundary. */
export function unitsBigIntToNumber(raw: bigint, decimals: number): number {
  return Number(formatUnitsBigInt(raw, decimals));
}
