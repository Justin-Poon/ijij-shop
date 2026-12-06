// GET  /download/refresh[?t=<old token>]  -> a small form asking for the email used at checkout
// POST /download/refresh                   -> if the email matches a paid (not refunded) order, email a fresh download link
//
// Download links expire after DOWNLOAD_DAYS (so a shared link doesn't work forever). This lets a buyer get a new one
// themselves. The fresh link only ever goes to the email on the order, and the reply is the same whether or not the
// email matched, so the form can't be used to find out who bought the guide.

import type { Env } from "../../src/env.ts";
import { downloadUrl, issueDownloadToken, plannersFor, type OrderRow } from "../../src/fulfil.ts";
import { sendDeliveryEmail } from "../../src/email.ts";
import { allowed } from "../../src/analytics.ts";

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

function page(status: number, title: string, inner: string) {
  return new Response(
    `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title><link rel="stylesheet" href="/styles.css"><main class="wrap narrow"><h1>${esc(title)}</h1>${inner}<p><a href="/">Back to the shop</a></p></main>`,
    { status, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } },
  );
}

export function refreshForm(token = "", note = "") {
  const t = /^[a-f0-9]{48}$/.test(token) ? token : "";
  return `${note ? `<p>${note}</p>` : ""}<p>Enter the email address you used when you bought the guide, and I'll email you a fresh download link.</p>
<form method="post" action="/download/refresh" style="display:flex;flex-direction:column;gap:10px;max-width:420px">
  <input type="hidden" name="t" value="${t}">
  <label for="email">Email address</label>
  <input id="email" name="email" type="email" required autocomplete="email" style="padding:10px;font-size:16px">
  <button type="submit" class="btn">Send me a fresh link</button>
</form>`;
}

export const onRequestGet: PagesFunction<Env> = async ({ request }) => {
  const t = new URL(request.url).searchParams.get("t") ?? "";
  return page(200, "Get a fresh download link", refreshForm(t));
};

export const onRequestPost: PagesFunction<Env> = async ({ request, env }) => {
  if (!(await allowed(env.CHECKOUT_LIMITER, request, "refresh"))) {
    return page(429, "Too many tries", `<p>Please wait a minute and try again.</p>`);
  }
  const form = await request.formData().catch(() => null);
  const email = String(form?.get("email") ?? "").trim().toLowerCase();
  const token = String(form?.get("t") ?? "");
  if (!email || !email.includes("@")) return page(400, "Get a fresh download link", refreshForm(token, "Please enter a valid email address."));

  // With the old link's token, only that order counts; without it, the customer's latest paid order.
  let order: OrderRow | null = null;
  if (/^[a-f0-9]{48}$/.test(token)) {
    order = await env.DB.prepare(
      `SELECT o.* FROM orders o JOIN download_tokens d ON d.order_id = o.id
       WHERE d.token = ? AND lower(o.email) = ? AND o.refunded_at IS NULL LIMIT 1`,
    ).bind(token, email).first<OrderRow>();
  }
  if (!order) {
    order = await env.DB.prepare(
      `SELECT * FROM orders WHERE lower(email) = ? AND refunded_at IS NULL ORDER BY created_at DESC LIMIT 1`,
    ).bind(email).first<OrderRow>();
  }

  if (order) {
    const fresh = await issueDownloadToken(env, order.id);
    const delivery = { order, downloadUrl: downloadUrl(env, fresh), planners: plannersFor(env, order.has_21 === 1) };
    const sent = await sendDeliveryEmail(env, delivery);
    if (sent) await env.DB.prepare(`UPDATE orders SET emailed_at = ? WHERE id = ?`).bind(new Date().toISOString(), order.id).run();
    else console.error(`refresh: email failed for order ${order.id}`);
  }
  return page(200, "Check your inbox", `<p>If <b>${esc(email)}</b> is the address you used to buy the guide, a fresh download link is on its way. It can take a few minutes, so check your spam folder too.</p><p>Nothing arrived? Reply to your original order email, or write to <a href="mailto:hello@itsjustinjapan.com">hello@itsjustinjapan.com</a>, and I'll sort it out.</p>`);
};
