import { test } from "node:test";
import assert from "node:assert/strict";
import { chargeCurrencyFor, localCents, toLocal } from "../src/localprice.ts";

test("local charging: which countries are charged in their own currency", () => {
  assert.equal(chargeCurrencyFor("AU"), "AUD");
  assert.equal(chargeCurrencyFor("NL"), "EUR");
  assert.equal(chargeCurrencyFor("GB"), "GBP");
  assert.equal(chargeCurrencyFor("US"), null);
  assert.equal(chargeCurrencyFor("IN"), null); // shown in rupees, charged in US dollars
  assert.equal(chargeCurrencyFor("JP"), null);
  assert.equal(chargeCurrencyFor(undefined), null);
});

test("local charging: round local prices, discounts keep their proportion", () => {
  assert.equal(localCents(2900, 1.5399), 4500);
  assert.equal(localCents(2900, 0.86), 2500);
  const full = toLocal({ currency: "usd", bundle: 2900, upgrade: 0, subtotal: 2900, discount: 0, total: 2900 }, "AUD", 1.5399);
  assert.deepEqual(full, { currency: "aud", bundle: 4500, upgrade: 0, subtotal: 4500, discount: 0, total: 4500 });
  const tenOff = toLocal({ currency: "usd", bundle: 2900, upgrade: 0, subtotal: 2900, discount: 290, total: 2610 }, "AUD", 1.5399);
  assert.deepEqual(tenOff, { currency: "aud", bundle: 4500, upgrade: 0, subtotal: 4500, discount: 450, total: 4050 });
  const withUpgrade = toLocal({ currency: "usd", bundle: 2900, upgrade: 1000, subtotal: 3900, discount: 0, total: 3900 }, "EUR", 0.86);
  assert.deepEqual(withUpgrade, { currency: "eur", bundle: 2500, upgrade: 900, subtotal: 3400, discount: 0, total: 3400 });
});

// The full path: Stripe prices (mocked) + exchange rates (mocked) + the visitor's country.
import { quoteFor } from "../src/pricing.ts";

test("local charging: quote for an Australian visitor, and the shown total is honoured within 3%", async () => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (input: any) => {
    const url = String(typeof input === "string" ? input : input.url);
    if (url.includes("open.er-api.com")) return new Response(JSON.stringify({ result: "success", rates: { AUD: 1.5399, EUR: 0.86, INR: 83.5 } }));
    if (url.includes("/v1/prices/price_bundle")) return new Response(JSON.stringify({ id: "price_bundle", currency: "usd", unit_amount: 2900 }));
    if (url.includes("/v1/prices/price_upgrade")) return new Response(JSON.stringify({ id: "price_upgrade", currency: "usd", unit_amount: 1000 }));
    if (url.includes("/v1/promotion_codes")) return new Response(JSON.stringify({ data: [{ id: "promo_1", code: "JAPLAN10", active: true, coupon: { valid: true, percent_off: 10 }, times_redeemed: 0 }] }));
    return new Response("{}", { status: 404 });
  }) as typeof fetch;
  try {
    const env = { STRIPE_SECRET_KEY: "sk_test_x", STRIPE_PRICE_BUNDLE: "price_bundle", STRIPE_PRICE_UPGRADE: "price_upgrade" } as never;
    const from = (country: string | null) => Object.assign(new Request("https://shop.example/api/quote"), country ? { cf: { country } } : {}) as Request;

    const au = await quoteFor(env, from("AU"), { upgrade: false });
    assert.deepEqual([au.currency, au.total, au.usdTotal], ["aud", 4500, 2900]);

    const auCode = await quoteFor(env, from("AU"), { upgrade: false, code: "JAPLAN10" });
    assert.deepEqual([auCode.currency, auCode.total, auCode.discount, auCode.usdTotal], ["aud", 4050, 450, 2610]);

    // The page was showing A$44 (an older rate): close enough, so that's what is charged.
    const shown = await quoteFor(env, from("AU"), { upgrade: false, want: { currency: "AUD", total: 4400 } });
    assert.equal(shown.total, 4400);
    // A total that's nowhere near is ignored.
    const cheeky = await quoteFor(env, from("AU"), { upgrade: false, want: { currency: "AUD", total: 1000 } });
    assert.equal(cheeky.total, 4500);

    // The page was showing US dollars: stay in US dollars even from Australia.
    const usdWanted = await quoteFor(env, from("AU"), { upgrade: false, want: { currency: "usd" } });
    assert.deepEqual([usdWanted.currency, usdWanted.total], ["usd", 2900]);

    // US, unknown, and countries whose currency isn't charged directly all pay US dollars.
    for (const c of ["US", null, "IN", "JP"]) { const q = await quoteFor(env, from(c), { upgrade: false }); assert.deepEqual([c, q.currency, q.total], [c, "usd", 2900]); }
  } finally { globalThis.fetch = realFetch; }
});
