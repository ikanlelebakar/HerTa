import test from "node:test";
import assert from "node:assert/strict";
import { formatCurrency } from "../packages/core-engine/src/money.ts";

const compact = (amount: number, showSign = false) => formatCurrency(amount, { notation: "compact", showSign });

test("standard notation shows the full amount with id-ID grouping", () => {
  assert.equal(formatCurrency(49_853_500), "Rp 49.853.500");
  assert.equal(formatCurrency(21_320_115), "Rp 21.320.115");
  assert.equal(formatCurrency(-480_000), "-Rp 480.000");
  assert.equal(formatCurrency(0), "Rp 0");
});

test("compact notation uses 3 decimals and M/B/T suffixes", () => {
  assert.equal(compact(850_000), "Rp 850.000");
  assert.equal(compact(49_853_500), "Rp 49,854M");
  assert.equal(compact(1_480_000_000), "Rp 1,480B");
  assert.equal(compact(1_250_000_000_000), "Rp 1,250T");
});

test("sign is applied once", () => {
  assert.equal(formatCurrency(57_137_385, { notation: "compact", showSign: true }), "+Rp 57,137M");
  assert.equal(formatCurrency(-57_137_385, { notation: "compact", showSign: true }), "-Rp 57,137M");
  assert.equal(formatCurrency(57_137_385, { notation: "standard", showSign: true }), "+Rp 57.137.385");
});

test("tier boundaries round up, never down", () => {
  assert.equal(compact(999_999), "Rp 999.999");
  assert.equal(compact(1_000_000), "Rp 1,000M");
  assert.equal(compact(999_999_999), "Rp 1.000,000M");
  assert.equal(compact(1_000_000_000), "Rp 1,000B");
  assert.equal(compact(999_999_999_999), "Rp 1.000,000B");
  assert.equal(compact(1_000_000_000_000), "Rp 1,000T");
});

test("non-finite amounts render as zero", () => {
  assert.equal(compact(Number.NaN), "Rp 0");
  assert.equal(formatCurrency(Number.POSITIVE_INFINITY), "Rp 0");
});
