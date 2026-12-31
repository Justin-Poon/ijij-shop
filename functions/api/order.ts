// GET /api/order?payment_intent=pi_...&payment_intent_client_secret=...
// Used by the thank-you page (Stripe adds both params to the return URL).
// The client secret proves the caller is the buyer. Fulfils here too, in case the webhook is slow.

import type { Env } from "../../src/env.ts";
import { getPaymentIntent, StripeError } from "../../src/stripe.ts";
import { deliveryFor, fulfil, purchaseFromIntent, type OrderRow } from "../../src/fulfil.ts";
import { json } from "../../src/util.ts";

export const onRequestGet: PagesFunction<Env> = async ({ request, env }) => {
  const q = new URL(request.url).searchParams;
  const id = q.get("payment_intent") ?? "";
  const secret = q.get("payment_intent_client_secret") ?? "";
  // Free test orders from the admin (functions/api/admin/test-order.ts): the download token proves the caller has the link.
  const testId = q.get("test") ?? "", testToken = q.get("t") ?? "";
  if (/^test_[A-Za-z0-9_-]+$/.test(testId) && testToken) {
    const row = await env.DB.prepare(
      `SELECT o.* FROM orders o JOIN download_tokens d ON d.order_id = o.id WHERE o.id = ? AND d.token = ?`,
    ).bind(testId, testToken).first<OrderRow>();
    if (!row) return json({ error: "not found" }, 404);
    const d = await deliveryFor(env, row, false);
    return json({ status: "paid", email: row.email, downloadUrl: d.downloadUrl, files: d.files, planners: d.planners });
  }
  if (!/^pi_[A-Za-z0-9_]+$/.test(id) || !secret) return json({ error: "bad request" }, 400);

  try {
    const pi = await getPaymentIntent(env, id);
    if (pi.client_secret !== secret) return json({ error: "not found" }, 404);

    if (pi.status === "processing") return json({ status: "pending" }, 202);
    const purchase = purchaseFromIntent(pi);
    if (!purchase) return json({ status: "failed" }, 402);

    const delivery = await fulfil(env, purchase);
    if (delivery.order.refunded_at) return json({ status: "refunded" }, 410);
    return json({
      status: "paid",
      email: delivery.order.email,
      downloadUrl: delivery.downloadUrl,
      files: delivery.files,
      planners: delivery.planners,
    });
  } catch (err) {
    if (err instanceof StripeError && err.status === 404) return json({ error: "not found" }, 404);
    console.error("order lookup failed", err);
    return json({ error: "server error" }, 500);
  }
};
