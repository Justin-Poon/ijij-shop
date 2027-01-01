// GET /api/config -> prices and the Stripe publishable key for the product page.

import type { Env } from "../../src/env.ts";
import { eatLive, eatPrices, quote, upgradeAvailable } from "../../src/pricing.ts";
import { formatMoney, json } from "../../src/util.ts";
import { StripeError } from "../../src/stripe.ts";
import { chargeCurrencyFor, currencyFor, formatLocal, localCents, usdRates } from "../../src/localprice.ts";

export const onRequestGet: PagesFunction<Env> = async ({ request, env, waitUntil }) => {
  // The prices are the same for everyone and are kept for 5 minutes; the approximate local price is added per visitor.
  const cache = (caches as unknown as { default: Cache }).default;
  const cacheKey = new Request(new URL("/api/config-base", request.url).toString());
  try {
    type Base = { publishableKey: string; turnstileSiteKey: string | null; currency: string; bundle: { amount: number; display: string; was: string | null }; upgrade: { amount: number; display: string; available: boolean } };
    let base: Base | null = null;
    const hit = await cache.match(cacheKey).catch(() => undefined);
    if (hit) base = (await hit.json()) as Base;
    if (!base) {
      const q = await quote(env, { upgrade: true });
      base = {
        publishableKey: env.STRIPE_PUBLISHABLE_KEY,
        // Only show the bot check once the server can verify it (secret set).
        turnstileSiteKey: env.TURNSTILE_SECRET && env.TURNSTILE_SITE_KEY ? env.TURNSTILE_SITE_KEY : null,
        currency: q.currency,
        // "Was" price shown crossed out beside the real one (PRICE_WAS, in cents). Only shown when it's higher than what's charged.
        bundle: { amount: q.bundle, display: formatMoney(q.bundle, q.currency), was: Number(env.PRICE_WAS) > q.bundle ? formatMoney(Number(env.PRICE_WAS), q.currency) : null },
        upgrade: { amount: q.upgrade, display: formatMoney(q.upgrade, q.currency), available: upgradeAvailable(env) },
      };
      waitUntil(cache.put(cacheKey, new Response(JSON.stringify(base), { headers: { "Content-Type": "application/json", "Cache-Control": "public, max-age=300" } })).catch(() => {}));
    }
    // The visitor's own currency (23 Dec). Supported ones are really charged in it; for the rest the price is shown
    // converted, with "charged as US$…" beside it.
    const country = (request as Request & { cf?: { country?: string } }).cf?.country ?? null;
    let local: { currency: string; display: string; was: string | null } | null = null;
    const wasCents = Number(env.PRICE_WAS);
    // Eat, shop, do: with the main guide, on its own, and the two together. Null until it's on sale (?preview=eat shows it early).
    const live = eatLive(env), usdEat = live || new URL(request.url).searchParams.get("preview") === "eat" ? eatPrices(env) : null;
    let eatAmounts = usdEat;
    if (base.currency.toLowerCase() === "usd") {
      const charge = chargeCurrencyFor(country), cur = charge ?? currencyFor(country);
      const rate = cur ? (await usdRates(waitUntil))?.[cur] : undefined;
      if (cur && rate && rate > 0) {
        if (charge) {
          const amount = localCents(base.bundle.amount, rate);
          if (usdEat) eatAmounts = { addOn: localCents(usdEat.addOn, rate), alone: localCents(usdEat.alone, rate) };
          const upgrade = base.upgrade.amount > 0 ? localCents(base.upgrade.amount, rate) : 0;
          base = { ...base, currency: charge.toLowerCase(),
            bundle: { amount, display: formatMoney(amount, charge), was: wasCents > base.bundle.amount ? formatMoney(localCents(wasCents, rate), charge) : null },
            upgrade: { ...base.upgrade, amount: upgrade, display: formatMoney(upgrade, charge) } };
        } else {
          local = { currency: cur, display: formatLocal(base.bundle.amount, rate, cur), was: wasCents > base.bundle.amount ? formatLocal(wasCents, rate, cur) : null };
        }
      }
    }
    const cur = base.currency, price = (amount: number) => ({ amount, display: formatMoney(amount, cur) });
    const eat = eatAmounts && eatAmounts.addOn > 0 && eatAmounts.alone > 0 ? {
      live, addOn: price(eatAmounts.addOn), alone: price(eatAmounts.alone), both: price(base.bundle.amount + eatAmounts.addOn),
      apart: price(base.bundle.amount + eatAmounts.alone), // bought one at a time
      save: eatAmounts.alone > eatAmounts.addOn ? price(eatAmounts.alone - eatAmounts.addOn) : null,
    } : null;
    return json({ ...base, eat, country, local }, 200, { "Cache-Control": "private, max-age=300" });
  } catch (err) {
    console.error("config failed", err);
    // Stripe's own message (keys are masked by Stripe) helps diagnose setup problems.
    const detail = err instanceof StripeError ? err.message : undefined;
    return json({ error: "unavailable", detail }, 502);
  }
};
