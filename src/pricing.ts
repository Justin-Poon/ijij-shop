// Works out what a buyer pays. Always computed on the server from Stripe's own prices,
// so nothing the browser sends can change the amount charged.

import type { Env } from "./env.ts";
import { findPromotionCode, getPrice, type PromotionCode } from "./stripe.ts";
import { CHARGE_CURRENCIES, chargeCurrencyFor, toLocal, usdRates } from "./localprice.ts";

// Stripe's minimum card charge is about 50c; below that we can't take a payment.
export const MIN_CHARGE = 50;

export interface Quote {
  currency: string;
  bundle: number;
  upgrade: number; // price of the 21-day add-on (0 if not chosen)
  eat: number; // price of Eat, shop, do (0 if not chosen)
  subtotal: number;
  discount: number;
  total: number;
  code: string | null; // the code that was applied, as Stripe has it
  codeError: string | null; // why a typed code wasn't applied
}

/** Pure discount maths, split out so it can be unit tested. */
export function applyPromotion(subtotal: number, currency: string, promo: PromotionCode | null, now = Date.now() / 1000): { discount: number; error: string | null } {
  if (!promo) return { discount: 0, error: "That code isn't valid." };
  const c = promo.coupon;
  if (!promo.active || !c.valid) return { discount: 0, error: "That code isn't active." };
  if (promo.expires_at && promo.expires_at < now) return { discount: 0, error: "That code has expired." };
  if (promo.max_redemptions && promo.times_redeemed >= promo.max_redemptions) return { discount: 0, error: "That code has been used up." };
  const min = promo.restrictions?.minimum_amount;
  if (min && subtotal < min) return { discount: 0, error: "Your order is below this code's minimum." };

  let discount = 0;
  if (c.percent_off) discount = Math.round((subtotal * c.percent_off) / 100);
  else if (c.amount_off) {
    if (c.currency && c.currency.toLowerCase() !== currency.toLowerCase()) return { discount: 0, error: "That code isn't valid for this currency." };
    discount = c.amount_off;
  }
  discount = Math.min(discount, subtotal);
  if (subtotal - discount < MIN_CHARGE) return { discount: 0, error: "That code can't be used on this order." };
  return { discount, error: null };
}

/** The 21-day upgrade is only sold once its planner link is configured. */
export function upgradeAvailable(env: Env): boolean {
  return typeof env.PLANNER_21_URL === "string" && /^https:\/\//.test(env.PLANNER_21_URL);
}

/** Eat, shop, do in US cents: cheaper when it's bought with the main guide. */
export function eatPrices(env: Env): { addOn: number; alone: number } {
  const cents = (v: string | undefined) => { const n = Number(v); return Number.isInteger(n) && n >= MIN_CHARGE ? n : 0; };
  return { addOn: cents(env.EAT_PRICE_ADDON), alone: cents(env.EAT_PRICE_ALONE) };
}

export const eatLive = (env: Env): boolean => env.EAT_LIVE === "1" && !!env.EAT_KEY && eatPrices(env).addOn > 0 && eatPrices(env).alone > 0;

export interface Items {
  upgrade: boolean;
  /** Eat, shop, do. */
  eat?: boolean;
  /** The main guide + 14-day planner. Only false for Eat, shop, do on its own. */
  guide?: boolean;
  code?: string | null;
}

/** What the browser asked for, tidied: an order always has at least one guide, and the 21-day planner only comes with the main one. */
export function cleanItems(b: { upgrade?: unknown; eat?: unknown; guide?: unknown }): { upgrade: boolean; eat: boolean; guide: boolean } {
  const eat = b.eat === true, guide = !(eat && b.guide === false);
  return { eat, guide, upgrade: guide && !!b.upgrade };
}

export async function quote(env: Env, opts: Items): Promise<Quote> {
  const [bundlePrice, upgradePrice] = await Promise.all([getPrice(env, env.STRIPE_PRICE_BUNDLE), getPrice(env, env.STRIPE_PRICE_UPGRADE)]);
  const currency = bundlePrice.currency;
  const withGuide = opts.guide !== false;
  const bundle = withGuide ? (bundlePrice.unit_amount ?? 0) : 0;
  const eat = opts.eat ? eatPrices(env)[withGuide ? "addOn" : "alone"] : 0;
  const upgrade = withGuide && opts.upgrade && upgradeAvailable(env) ? (upgradePrice.unit_amount ?? 0) : 0;
  const subtotal = bundle + upgrade + eat;

  const typed = opts.code?.trim();
  if (!typed) return { currency, bundle, upgrade, eat, subtotal, discount: 0, total: subtotal, code: null, codeError: null };

  const promo = /^[A-Za-z0-9_-]{2,40}$/.test(typed) ? await findPromotionCode(env, typed) : null;
  const { discount, error } = applyPromotion(subtotal, currency, promo);
  return {
    currency,
    bundle,
    upgrade,
    eat,
    subtotal,
    discount,
    total: subtotal - discount,
    code: error ? null : promo!.code,
    codeError: error,
  };
}

export interface LocalQuote extends Quote {
  /** The same total in US cents (what the stats add up). */
  usdTotal: number;
}

/**
 * The quote in the currency this visitor is charged in (23 Dec): their own for the supported ones, US dollars otherwise.
 * `want` is what the page was showing (currency + total). If it's a supported currency and the freshly worked-out total is
 * within 3% of it, the shown total is charged, so an exchange-rate refresh between loading the page and paying can't
 * change the price under the buyer (or make Stripe refuse a total that doesn't match the form).
 */
export async function quoteFor(env: Env, request: Request, opts: Items & { want?: { currency?: unknown; total?: unknown } }, waitUntil?: (p: Promise<unknown>) => void): Promise<LocalQuote> {
  const q = await quote(env, opts);
  const usd: LocalQuote = { ...q, usdTotal: q.total };
  if (q.currency.toLowerCase() !== "usd") return usd;
  const wanted = typeof opts.want?.currency === "string" ? opts.want.currency.toUpperCase() : null;
  if (wanted === "USD") return usd;
  const country = (request as Request & { cf?: { country?: string } }).cf?.country ?? null;
  const cur = wanted && CHARGE_CURRENCIES.has(wanted) ? wanted : chargeCurrencyFor(country);
  if (!cur) return usd;
  const rate = (await usdRates(waitUntil))?.[cur];
  if (!rate || !(rate > 0)) return usd;
  const l = toLocal(q, cur, rate);
  const shown = Number(opts.want?.total);
  if (wanted === cur && Number.isInteger(shown) && shown > 0 && Math.abs(shown - l.total) <= l.total * 0.03) {
    l.total = shown; l.discount = Math.max(0, l.subtotal - shown);
  }
  return { ...q, ...l, usdTotal: q.total };
}

