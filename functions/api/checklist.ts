// POST /api/checklist {email, source?, turnstile}
// Email capture (23 Dec): sends the free "What to book before Japan" list (three pages of the guide) and adds the
// address to the mailing list (table waitlist, source "checklist"). Same reply whether or not they were already on it.

import type { Env } from "../../src/env.ts";
import { allowed, turnstileOk } from "../../src/analytics.ts";
import { sendChecklistEmail } from "../../src/email.ts";
import { json } from "../../src/util.ts";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export const onRequestPost: PagesFunction<Env> = async ({ request, env }) => {
  if (!(await allowed(env.CHECKOUT_LIMITER, request, "checklist"))) return json({ error: "Too many tries. Please wait a minute and try again." }, 429);
  const b = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  const email = typeof b?.email === "string" ? b.email.trim().toLowerCase() : "";
  if (!email || email.length > 254 || !EMAIL_RE.test(email)) return json({ error: "Please enter a valid email address." }, 400);
  if (!(await turnstileOk(env, b?.turnstile, request, "waitlist"))) return json({ error: "Please complete the quick check, then try again.", turnstile: true }, 403);
  const source = typeof b?.source === "string" ? b.source.replace(/[^\w-]/g, "").slice(0, 40) : "";

  await env.DB.prepare(
    `INSERT INTO waitlist (created_at, email, source, consent) VALUES (?, ?, ?, 1)
     ON CONFLICT(email) DO UPDATE SET consent = 1, unsubscribed_at = NULL`,
  ).bind(new Date().toISOString(), email, source ? `checklist-${source}`.slice(0, 40) : "checklist").run();

  try {
    await sendChecklistEmail(env, email);
  } catch (err) {
    console.error("checklist email failed", err);
    return json({ error: "I couldn't send the email just now. Please try again in a minute." }, 502);
  }
  return json({ ok: true });
};
