import type { Asset, AssetClass, MarketPrice } from "../types";
import { roundHalfEven } from "../money";
import { normalizeSymbol } from "../market/normalize";
import type { FinanceSnapshotIndex } from "./snapshot";

/** Shares per IDX lot (Indonesian board lot standard). */
export const IDX_LOT_SIZE = 100;

/** Floating-point tolerance when comparing fractional SELL quantities to held units. */
export const QUANTITY_EPSILON = 1e-8;

export type FractionalTradeMode = "AMOUNT" | "UNITS";

export type TradeValidationErrorCode =
  | "INVALID_LOTS"
  | "INVALID_AMOUNT"
  | "INVALID_UNITS"
  | "INVALID_PRICE"
  | "INVALID_FEE"
  | "INSUFFICIENT_HOLDING"
  | "NEGATIVE_PROCEEDS";

export interface TradeCalculationInput {
  assetClass: AssetClass;
  side: "BUY" | "SELL";
  lots?: number;
  mode?: FractionalTradeMode;
  amount?: number;
  units?: number;
  pricePerUnit: number;
  fee?: number;
  heldQuantity?: number;
}

export type TradeCalculationResult =
  | {
      ok: true;
      /** Canonical persisted quantity: shares for IDX_STOCK, units for fractional assets. */
      quantity: number;
      lots?: number;
      pricePerUnit: number;
      subtotal: number;
      fee: number;
      /** Cash impact: subtotal + fee on BUY, subtotal - fee on SELL. */
      totalCashImpact: number;
    }
  | {
      ok: false;
      code: TradeValidationErrorCode;
      reason: string;
    };

export function isLotBasedAssetClass(assetClass: AssetClass): boolean {
  return assetClass === "IDX_STOCK";
}

export function validateSellQuantity(heldQuantity: number, sellQuantity: number, epsilon = QUANTITY_EPSILON): boolean {
  return Number.isFinite(sellQuantity) && sellQuantity > 0 && sellQuantity <= heldQuantity + epsilon;
}

/** Deterministic trade calculator for integer IDX lots and fractional asset orders. */
export function calculateTradeOrder(input: TradeCalculationInput): TradeCalculationResult {
  const { assetClass, side, pricePerUnit, heldQuantity } = input;
  const rawFee = input.fee ?? 0;

  if (!Number.isFinite(pricePerUnit) || pricePerUnit <= 0) {
    return { ok: false, code: "INVALID_PRICE", reason: "Price per unit must be greater than zero." };
  }
  if (!Number.isFinite(rawFee) || rawFee < 0) {
    return { ok: false, code: "INVALID_FEE", reason: "Fee cannot be negative." };
  }

  const fee = roundHalfEven(rawFee);
  let quantity: number;
  let subtotal: number;
  let lots: number | undefined;

  if (isLotBasedAssetClass(assetClass)) {
    const rawLots = input.lots;
    if (typeof rawLots !== "number" || !Number.isFinite(rawLots) || !Number.isInteger(rawLots) || rawLots < 1) {
      return {
        ok: false,
        code: "INVALID_LOTS",
        reason: "IDX stocks trade in whole lots (positive integer, 1 lot = 100 shares).",
      };
    }
    lots = rawLots;
    quantity = rawLots * IDX_LOT_SIZE;
    subtotal = roundHalfEven(quantity * pricePerUnit);
  } else {
    const mode = input.mode ?? "AMOUNT";
    if (mode === "AMOUNT") {
      const rawAmount = input.amount;
      if (typeof rawAmount !== "number" || !Number.isFinite(rawAmount) || rawAmount <= 0) {
        return { ok: false, code: "INVALID_AMOUNT", reason: "Amount must be greater than zero." };
      }
      quantity = rawAmount / pricePerUnit;
      subtotal = roundHalfEven(rawAmount);
    } else {
      const rawUnits = input.units;
      if (typeof rawUnits !== "number" || !Number.isFinite(rawUnits) || rawUnits <= 0) {
        return { ok: false, code: "INVALID_UNITS", reason: "Quantity must be greater than zero." };
      }
      quantity = rawUnits;
      subtotal = roundHalfEven(rawUnits * pricePerUnit);
    }
  }

  if (side === "SELL" && heldQuantity !== undefined && !validateSellQuantity(heldQuantity, quantity)) {
    return { ok: false, code: "INSUFFICIENT_HOLDING", reason: "Sell quantity exceeds held position." };
  }

  const totalCashImpact = side === "BUY" ? subtotal + fee : subtotal - fee;
  if (side === "SELL" && totalCashImpact < 0) {
    return { ok: false, code: "NEGATIVE_PROCEEDS", reason: "Fee cannot exceed gross proceeds." };
  }

  return {
    ok: true,
    quantity,
    ...(lots !== undefined ? { lots } : {}),
    pricePerUnit,
    subtotal,
    fee,
    totalCashImpact,
  };
}

/** Format persisted asset quantity without scientific notation (IDX shown in lots). */
export function formatTradeQuantity(quantity: number, assetClass: AssetClass): string {
  const display = isLotBasedAssetClass(assetClass) ? quantity / IDX_LOT_SIZE : quantity;
  if (!Number.isFinite(display)) return "0";
  const rounded = Math.abs(display) < QUANTITY_EPSILON ? 0 : display;
  if (Number.isInteger(rounded)) return rounded.toLocaleString("en-US");
  const maxFractionDigits = isLotBasedAssetClass(assetClass) ? 4 : 8;
  return new Intl.NumberFormat("en-US", {
    minimumFractionDigits: 0,
    maximumFractionDigits: maxFractionDigits,
  }).format(rounded);
}

export interface Holding {
  asset: Asset;
  quantity: number;
  avgCost: number;
  costBasis: number;
  price: number;
  marketValue: number;
  unrealizedPnL: number;
  realizedPnL: number;
}

export interface PortfolioSummary {
  holdings: Holding[];
  costBasis: number;
  marketValue: number;
  unrealizedPnL: number;
  realizedPnL: number;
}

/** Active valuation price: manual override, then fresh cache, then stale cache. */
export function priceOf(asset: Asset, prices: MarketPrice[]): number {
  const target = normalizeSymbol(asset.symbol, asset.assetClass);
  const rows = prices.filter((p) => p.symbol === asset.symbol || normalizeSymbol(p.symbol, asset.assetClass) === target);
  const override = rows.find((p) => typeof p.manualOverridePrice === "number" && Number.isFinite(p.manualOverridePrice));
  if (override?.manualOverridePrice !== undefined) return override.manualOverridePrice;
  const row = rows.find((p) => !p.isStale) ?? rows[0];
  return row?.priceInBase ?? row?.price ?? 0;
}

function positionOf(index: FinanceSnapshotIndex, assetId: string) {
  const trades = index.tradesByAsset.get(assetId) ?? [];
  if (trades.length === 0) {
    const lots = index.snapshot.assetLots.filter((l) => l.assetId === assetId);
    const asset = index.assetsById.get(assetId);
    const factor = asset?.assetClass === "IDX_STOCK" ? IDX_LOT_SIZE : 1;
    const quantity = lots.reduce((s, l) => s + l.quantity * factor, 0);
    const costBasis = lots.reduce((s, l) => s + roundHalfEven(l.quantity * factor * l.costBasisPerUnit), 0);
    return { quantity, costBasis, realized: 0 };
  }
  let quantity = 0;
  let costBasis = 0;
  let realized = 0;
  for (const t of trades) {
    if (t.tradeSide === "SELL") quantity -= t.quantity;
    else quantity += t.quantity;
    costBasis += t.costBasisDelta;
    realized += t.realizedPnl;
  }
  return { quantity, costBasis, realized };
}

/** Moving-average buy price from executed trades only. */
export function averageCost(index: FinanceSnapshotIndex, assetId: string): number {
  const { quantity, costBasis } = positionOf(index, assetId);
  return quantity > 0 ? costBasis / quantity : 0;
}

export function computePortfolio(index: FinanceSnapshotIndex): PortfolioSummary {
  const holdings: Holding[] = [];
  for (const asset of index.assetsById.values()) {
    if (asset.deletedAt) continue;
    const { quantity, costBasis, realized } = positionOf(index, asset.id);
    const price = priceOf(asset, index.snapshot.marketPrices);
    const marketValue = roundHalfEven(quantity * price);
    holdings.push({
      asset,
      quantity,
      avgCost: quantity > 0 ? costBasis / quantity : 0,
      costBasis,
      price,
      marketValue,
      unrealizedPnL: marketValue - costBasis,
      realizedPnL: realized,
    });
  }
  return {
    holdings,
    costBasis: holdings.reduce((s, h) => s + h.costBasis, 0),
    marketValue: holdings.reduce((s, h) => s + h.marketValue, 0),
    unrealizedPnL: holdings.reduce((s, h) => s + h.unrealizedPnL, 0),
    realizedPnL: holdings.reduce((s, h) => s + h.realizedPnL, 0),
  };
}

/** Cost-basis delta and realized PnL for a new SELL, given the current position. */
export function sellAccounting(index: FinanceSnapshotIndex, assetId: string, quantity: number, netProceeds: number) {
  const { quantity: held, costBasis, realized } = positionOf(index, assetId);
  const avg = held > 0 ? costBasis / held : 0;
  const costOfSold = roundHalfEven(quantity * avg);
  return {
    avgCost: avg,
    costBasisDelta: -costOfSold,
    realizedPnl: netProceeds - costOfSold,
    priorRealized: realized,
  };
}

export function buyCostBasis(quantity: number, price: number, fee: number): number {
  return roundHalfEven(quantity * price + fee);
}

