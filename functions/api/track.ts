// POST /api/track {source, visitor, campaign, event?}
// Records a product-page view, attributed to where the visitor came from. `event` can also be one of the checkout steps
// (23 Dec, to see where people stop): "start" = began filling in the form, "submit" = pressed Purchase,
// "blocked" = the bot check stopped the payment from starting.

import type { Env } from "../../src/env.ts";
import { allowed, cleanCampaign, cleanVariant, cleanVisitor, detectSource, isBot, normaliseSource, recordEvent } from "../../src/analytics.ts";
import { json } from "../../src/util.ts";

// eat-info = opened the Eat, shop, do pop-up, eat-add = added it at checkout, eat-page = opened its own page.
const STEPS = ["start", "submit", "blocked", "lead", "eat-info", "eat-add", "eat-page"] as const;

export const onRequestPost: PagesFunction<Env> = async ({ request, env }) => {
  const ua = request.headers.get("User-Agent");
  if (isBot(ua)) return new Response(null, { status: 204 });
  if (!(await allowed(env.TRACK_LIMITER, request, "track"))) return new Response(null, { status: 204 });

  const b = (await request.json().catch(() => ({}))) as { source?: string; visitor?: string; campaign?: string; referrer?: string; variant?: string; event?: string };
  const event = (STEPS as readonly string[]).includes(b.event ?? "") ? (b.event as (typeof STEPS)[number]) : "view";
  const source = normaliseSource(b.source) ?? detectSource({ userAgent: ua, referrer: b.referrer ?? request.headers.get("Referer") });
  try {
    await recordEvent(env, { event, source, visitor: cleanVisitor(b.visitor), campaign: cleanCampaign(b.campaign), variant: cleanVariant(b.variant) });
  } catch (err) {
    console.error("track failed", err);
  }
  return json({ ok: true, source });
};
