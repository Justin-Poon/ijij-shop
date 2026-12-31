import { test } from "node:test";
import assert from "node:assert/strict";
import { cleanItems, eatLive } from "../src/pricing.ts";
import { purchaseFromIntent } from "../src/fulfil.ts";
import { deliveryEmail } from "../src/email.ts";
import { toLocal } from "../src/localprice.ts";

test("eat: an order always has a guide, and the 21-day planner needs the main one", () => {
  assert.deepEqual(cleanItems({}), { eat: false, guide: true, upgrade: false });
  assert.deepEqual(cleanItems({ guide: false }), { eat: false, guide: true, upgrade: false });
  assert.deepEqual(cleanItems({ eat: true, guide: false, upgrade: true }), { eat: true, guide: false, upgrade: false });
});

test("eat: only on sale when switched on, with a file and both prices", () => {
  const env = { EAT_LIVE: "1", EAT_KEY: "x.pdf", EAT_PRICE_ADDON: "900", EAT_PRICE_ALONE: "1500" };
  assert.equal(eatLive(env as never), true);
  assert.equal(eatLive({ ...env, EAT_LIVE: "0" } as never), false);
  assert.equal(eatLive({ ...env, EAT_PRICE_ALONE: "" } as never), false);
});

test("eat: payments from before the second guide are still the main guide", () => {
  const p = purchaseFromIntent({ id: "pi_1", status: "succeeded", amount: 1000, currency: "usd", metadata: { product: "guide-bundle", email: "a@b.co" } } as never)!;
  assert.deepEqual([p.hasGuide, p.hasEat], [true, false]);
});

test("eat: on its own in Australian dollars has no guide price", () => {
  const q = toLocal({ currency: "usd", bundle: 0, upgrade: 0, eat: 1500, subtotal: 1500, discount: 0, total: 1500 }, "AUD", 1.54);
  assert.deepEqual([q.bundle, q.eat, q.total], [0, 2300, 2300]);
});

test("eat: the email matches what was bought", () => {
  const env = { SITE_URL: "https://s.test", DOWNLOAD_DAYS: "60" } as never;
  const g = { kind: "guide", label: "Japan: the complete guide (PDF)", url: "https://s.test/g" }, e = { kind: "eat", label: "Eat, shop, do (PDF)", url: "https://s.test/e" };
  const planners = [{ label: "14-day Japan planner (Canva template)", url: "https://c.test" }];
  const mail = (files: unknown[], pl: unknown[]) => deliveryEmail(env, { order: { name: "Sam B" }, files, planners: pl, downloadUrl: "" } as never);
  assert.equal(mail([g], planners).subject, "Your Japan guide and planner");
  assert.equal(mail([g, e], planners).subject, "Your Japan guides and planner");
  const alone = mail([e], []);
  assert.equal(alone.subject, "Your Eat, shop, do guide");
  assert.doesNotMatch(alone.html + alone.text, /planner/i);
  assert.match(alone.html, /https:\/\/s\.test\/e/);
});
