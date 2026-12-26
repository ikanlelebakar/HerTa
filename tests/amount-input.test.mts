import test from "node:test";
import assert from "node:assert/strict";
import {
  MAX_AMOUNT,
  sanitizeAmount,
  formatAmountInput,
  heroFontClass,
  sliderToAmount,
  amountToSlider,
} from "../apps/desktop-mobile/src/lib/amount-input.ts";

test("sanitizeAmount strips non-digits and clamps at one trillion", () => {
  assert.equal(MAX_AMOUNT, 1_000_000_000_000);
  assert.equal(sanitizeAmount("1.000.000.000.001"), MAX_AMOUNT);
  assert.equal(sanitizeAmount("999999999999999999"), MAX_AMOUNT);
  assert.equal(sanitizeAmount("Rp 57.137.385"), 57_137_385);
  assert.equal(sanitizeAmount("abc12x3"), 123);
  assert.equal(sanitizeAmount(""), 0);
});

test("formatAmountInput uses id-ID grouping", () => {
  assert.equal(formatAmountInput(0), "0");
  assert.equal(formatAmountInput(850_000), "850.000");
  assert.equal(formatAmountInput(MAX_AMOUNT), "1.000.000.000.000");
});

test("hero font scales with formatted length", () => {
  assert.equal(heroFontClass(12_345_678), "text-4xl");
  assert.equal(heroFontClass(123_456_789), "text-3xl");
  assert.equal(heroFontClass(12_345_678_900), "text-3xl");
  assert.equal(heroFontClass(123_456_789_000), "text-2xl");
  assert.equal(heroFontClass(-MAX_AMOUNT), "text-2xl");
});

test("slider maps log positions to capped, clean amounts", () => {
  assert.equal(sliderToAmount(0), 0);
  assert.equal(sliderToAmount(1000), MAX_AMOUNT);
  assert.equal(sliderToAmount(500), 1_000_000);
  assert.equal(sliderToAmount(750), 1_000_000_000);
  assert.equal(sliderToAmount(2000), MAX_AMOUNT);
  assert.equal(sliderToAmount(10) % 1_000, 0);
  assert.equal(amountToSlider(0), 0);
  assert.equal(amountToSlider(MAX_AMOUNT), 1000);
  assert.equal(amountToSlider(1_000_000), 500);
  assert.equal(amountToSlider(1_000_000_000), 750);
});
