import { test } from "node:test";
import assert from "node:assert/strict";
import { currencyFor, formatLocal } from "../src/localprice.ts";

test("local price: country to currency", () => {
  assert.equal(currencyFor("AU"), "AUD");
  assert.equal(currencyFor("de"), "EUR");
  assert.equal(currencyFor("US"), null);
  assert.equal(currencyFor(null), null);
});

test("local price: whole numbers, bigger steps for big currencies", () => {
  assert.equal(formatLocal(2900, 1.5399, "AUD"), "A$45");
  assert.equal(formatLocal(2900, 0.86, "EUR"), "€25");
  assert.equal(formatLocal(2900, 156.2, "JPY"), "¥4,530");
  assert.equal(formatLocal(2900, 16250, "IDR").replace(/\s/g, " "), "IDR 471,000");
});
