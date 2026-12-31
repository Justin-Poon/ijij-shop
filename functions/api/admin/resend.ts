// POST /api/admin/resend   Authorization: Bearer <ADMIN_TOKEN>
// Body: {"email": "customer@example.com"}
// Issues a fresh download link for each guide the customer has bought and emails them again.

import type { Env } from "../../../src/env.ts";
import { deliveryFor, ordersToResend } from "../../../src/fulfil.ts";
import { sendDeliveryEmail } from "../../../src/email.ts";
import { isAdmin, json } from "../../../src/util.ts";

export const onRequestPost: PagesFunction<Env> = async ({ request, env }) => {
  if (!isAdmin(request, env)) return json({ error: "unauthorised" }, 401);

  const body = (await request.json().catch(() => ({}))) as { email?: string };
  const email = body.email?.trim().toLowerCase();
  if (!email) return json({ error: "email required" }, 400);

  const orders = await ordersToResend(env, email);
  if (!orders.length) return json({ error: "no paid order for that email" }, 404);

  let sent = true, link = "";
  for (const order of orders) {
    const delivery = await deliveryFor(env, order, true);
    link ||= delivery.downloadUrl;
    const ok = await sendDeliveryEmail(env, delivery);
    if (ok) await env.DB.prepare(`UPDATE orders SET emailed_at = ? WHERE id = ?`).bind(new Date().toISOString(), order.id).run();
    else sent = false;
  }
  return json({ sent, order: orders[0].id, orders: orders.length, downloadUrl: link });
};
