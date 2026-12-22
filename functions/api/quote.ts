// POST /api/quote {upgrade, code} -> the total, with the discount code checked against Stripe.
// Powers the "Apply" button and the live total on the product page.

import type { Env } from "../../src/env.ts";
import { quoteFor } from "../../src/pricing.ts";
import { formatMoney, json } from "../../src/util.ts";
import { allowed } from "../../src/analytics.ts";

export const onRequestPost: PagesFunction<Env> = async ({ request, env, waitUntil }) => {
  if (!(await allowed(env.TRACK_LIMITER, request, "quote"))) return json({ error: "Too many requests" }, 429);
  const body = (await request.json().catch(() => ({}))) as { upgrade?: boolean; code?: string; currency?: string };
  try {
    const q = await quoteFor(env, request, { upgrade: !!body.upgrade, code: body.code, want: { currency: body.currency } }, waitUntil);
    return json({ ...q, totalDisplay: formatMoney(q.total, q.currency), discountDisplay: formatMoney(q.discount, q.currency) });
  } catch (err) {
    console.error("quote failed", err);
    return json({ error: "unavailable" }, 502);
  }
};
