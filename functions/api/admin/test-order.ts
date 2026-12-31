// POST /api/admin/test-order   (admin only)   Body: {"email": "you@example.com", "eat": true, "guide": false}
// eat = include Eat, shop, do; guide false = Eat, shop, do on its own. Both optional: the default is the main guide.
// A free test of everything a buyer gets after paying, without a Stripe charge (Justin, 20 Dec: buying and refunding
// costs Stripe fees). Makes a US$0 order with an id starting "test_", which runs the real delivery: the order email,
// a real download link and the thank-you page. Test orders are left out of the stats. Stripe's card form is the one
// part this doesn't exercise.

import type { Env } from "../../../src/env.ts";
import { fulfil } from "../../../src/fulfil.ts";
import { cleanItems } from "../../../src/pricing.ts";
import { isAdmin, json, randomToken } from "../../../src/util.ts";

export const onRequestPost: PagesFunction<Env> = async ({ request, env }) => {
  if (!isAdmin(request, env)) return json({ error: "unauthorised" }, 401);
  const body = (await request.json().catch(() => ({}))) as { email?: string; eat?: boolean; guide?: boolean };
  const email = body.email?.trim().toLowerCase() ?? "";
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return json({ error: "email required" }, 400);

  const { eat, guide } = cleanItems(body);
  const id = `test_${randomToken().slice(0, 24)}`;
  const delivery = await fulfil(env, {
    id, email, name: "Test order", has21: false, hasGuide: guide, hasEat: eat, amount: 0, currency: "usd", amountUsd: 0, discount: 0, promoCode: null,
    marketing: false, source: "test", visitor: null, campaign: null, variant: null,
  });
  const token = delivery.downloadUrl.split("/").pop()!;
  const row = await env.DB.prepare(`SELECT emailed_at FROM orders WHERE id = ?`).bind(id).first<{ emailed_at: string | null }>();
  return json({
    order: id,
    emailed: !!row?.emailed_at,
    downloadUrl: delivery.downloadUrl,
    files: delivery.files,
    thanksUrl: `${env.SITE_URL}/thanks?test=${id}&t=${token}`,
  });
};
