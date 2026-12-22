// GET /unsubscribe?e=<email>&t=<signature>  The link at the bottom of every mailing-list email.

import type { Env } from "../src/env.ts";
import { unsubToken } from "../src/email.ts";
import { escapeHtml } from "../src/util.ts";

const page = (title: string, body: string, status = 200) =>
  new Response(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>${title}</title>
<style>body{font:16px/1.55 system-ui,sans-serif;color:#2a2426;max-width:460px;margin:12vh auto;padding:0 20px}h1{font-size:1.5rem;color:#6b1234}a{color:#6b1234}</style></head>
<body><h1>${title}</h1><p>${body}</p><p><a href="/">Back to the shop</a></p></body></html>`, { status, headers: { "Content-Type": "text/html; charset=utf-8" } });

export const onRequestGet: PagesFunction<Env> = async ({ request, env }) => {
  const u = new URL(request.url);
  const email = (u.searchParams.get("e") ?? "").trim().toLowerCase(), t = u.searchParams.get("t") ?? "";
  if (!email || t !== (await unsubToken(env, email))) return page("That link didn't work", "Reply to any of my emails and I'll take you off the list myself.", 400);
  await env.DB.prepare(`UPDATE waitlist SET unsubscribed_at = ? WHERE email = ? AND unsubscribed_at IS NULL`).bind(new Date().toISOString(), email).run();
  return page("You're off the list", `${escapeHtml(email)} won't get any more emails from me. Thanks for reading.`);
};
