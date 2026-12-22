// POST /api/discount {email, source?}
// Email in exchange for the 10% code (23 Dec). Saves the address to the mailing list (table waitlist, source "discount")
// and hands back the code, which the page shows and applies straight away. No email is sent.

import type { Env } from "../../src/env.ts";
import { allowed } from "../../src/analytics.ts";
import { json } from "../../src/util.ts";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export const onRequestPost: PagesFunction<Env> = async ({ request, env }) => {
  if (!(await allowed(env.CHECKOUT_LIMITER, request, "discount"))) return json({ error: "Too many tries. Please wait a minute and try again." }, 429);
  const b = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  const email = typeof b?.email === "string" ? b.email.trim().toLowerCase() : "";
  if (!email || email.length > 254 || !EMAIL_RE.test(email)) return json({ error: "Please enter a valid email address." }, 400);
  const source = typeof b?.source === "string" ? b.source.replace(/[^\w-]/g, "").slice(0, 30) : "";
  await env.DB.prepare(
    `INSERT INTO waitlist (created_at, email, source, consent) VALUES (?, ?, ?, 1)
     ON CONFLICT(email) DO UPDATE SET consent = 1, unsubscribed_at = NULL`,
  ).bind(new Date().toISOString(), email, source ? `discount-${source}` : "discount").run();
  return json({ ok: true, code: env.DISCOUNT_CODE || "JAPLAN10" });
};
