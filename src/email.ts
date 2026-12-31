// Delivery email, sent through Resend (resend.com). Swap this file to change provider.

import type { Env } from "./env.ts";
import type { Delivery } from "./fulfil.ts";
import { escapeHtml } from "./util.ts";

export function deliveryEmail(env: Env, d: Delivery) {
  const first = d.order.name?.split(" ")[0];
  const hello = first ? `Hi ${first},` : "Hi,";
  const days = Number(env.DOWNLOAD_DAYS ?? "0");
  const linkNote = days > 0 ? `The download link works for ${days} days, so save the PDF somewhere you'll find it in Japan. If it expires, you can get a fresh one any time at ${env.SITE_URL}/download/refresh.` : "Your download link doesn't expire, so you can come back for the PDF any time (and it always gives you the latest version of the guide).";

  const hasEat = d.files.some((f) => f.kind === "eat"), both = d.files.length > 1;
  const thanks = both ? "Thanks so much for buying both guides!" : "Thanks so much for buying the guide!";
  const plannerNote = d.planners.length ? "The planner links open a copy of the Canva template in your own Canva account to edit." : "";
  const subject = both ? "Your Japan guides and planner" : hasEat ? "Your Eat, shop, do guide" : "Your Japan guide and planner";

  const text = [
    hello,
    "",
    `${thanks} Here's everything:`,
    "",
    ...d.files.map((f) => `${f.label}: ${f.url}`),
    ...d.planners.map((p) => `${p.label}: ${p.url}`),
    "",
    linkNote,
    ...(plannerNote ? [plannerNote] : []),
    "",
    "Any problems, just reply to this email.",
    "",
    `Once you've had a chance to use it, I'd love to hear what you think. It helps the next person planning their first trip: ${env.SITE_URL}/review`,
    "",
    "Justin",
    "@itsjustinjapan",
  ].join("\n");

  const link = (href: string, label: string) =>
    `<p style="margin:0 0 12px"><a href="${escapeHtml(href)}" style="display:inline-block;background:#7a1f2b;color:#fff;text-decoration:none;padding:12px 18px;border-radius:8px;font-weight:600">${escapeHtml(label)}</a></p>`;

  const html = `<!doctype html><html><body style="margin:0;background:#faf6f2;font-family:Inter,Arial,sans-serif;color:#2a2224">
<div style="max-width:520px;margin:0 auto;padding:32px 20px">
<p style="font-size:16px">${escapeHtml(hello)}</p>
<p style="font-size:16px;line-height:1.5">${thanks} Here's everything:</p>
${d.files.map((f) => link(f.url, f.kind === "eat" ? "Download Eat, shop, do (PDF)" : d.files.length > 1 ? "Download the Japan guide (PDF)" : "Download the guide (PDF)")).join("\n")}
${d.planners.map((p) => link(p.url, `Open the ${p.label.replace(" (Canva template)", "")}`)).join("\n")}
<p style="font-size:14px;line-height:1.5;color:#6b5d60">${escapeHtml(linkNote)} ${plannerNote}</p>
<p style="font-size:14px;line-height:1.5;color:#6b5d60">Any problems, just reply to this email.</p>
<p style="font-size:14px;line-height:1.5;color:#6b5d60">Once you've had a chance to use it, I'd love to hear what you think. It helps the next person planning their first trip. <a href="${escapeHtml(env.SITE_URL)}/review" style="color:#7a1f2b">Leave a quick review</a></p>
<p style="font-size:16px">Justin<br><span style="color:#6b5d60">@itsjustinjapan</span></p>
</div></body></html>`;

  return { subject, text, html };
}

/** Returns false if email isn't configured, so the caller can try again later. */
export async function sendDeliveryEmail(env: Env, d: Delivery): Promise<boolean> {
  // Accept the key saved as RESEND_API_KEY or, as typed in the dashboard, RESEND-API-KEY.
  const resendKey = env.RESEND_API_KEY || (env as unknown as Record<string, string | undefined>)["RESEND-API-KEY"];
  if (!resendKey) {
    console.log(`[email skipped: no RESEND_API_KEY] order=${d.order.id}`);
    return false;
  }
  const { subject, text, html } = deliveryEmail(env, d);
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${resendKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({ from: env.EMAIL_FROM, to: [d.order.email], subject, text, html, ...(env.EMAIL_REPLY_TO ? { reply_to: env.EMAIL_REPLY_TO } : {}) }),
  });
  if (!res.ok) throw new Error(`Resend ${res.status}: ${await res.text()}`);
  return true;
}

// ---- Mailing list: the free "what to book" list (23 Dec) -------------------------------------------------------

/** Signature for the unsubscribe link, so only the person holding the email can use it. */
export async function unsubToken(env: Env, email: string): Promise<string> {
  const secret = env.ADMIN_TOKEN || "dev";
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`unsubscribe:${email.toLowerCase()}`)));
  return [...sig.slice(0, 16)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function checklistEmail(env: Env, email: string) {
  const pdf = `${env.SITE_URL}/free/what-to-book-before-japan.pdf`;
  const shop = `${env.SITE_URL}/?src=email&c=checklist`;
  const unsub = `${env.SITE_URL}/unsubscribe?e=${encodeURIComponent(email)}&t=${await unsubToken(env, email)}`;
  const subject = "What to book before Japan (your free list)";
  const text = [
    "Hi,",
    "",
    "Here's the list you asked for: the things in Japan that sell out, when each one opens for booking, and how hard I've found them to get.",
    "",
    pdf,
    "",
    "Release times are in Japan time, so set an alarm for the ones you care about.",
    "",
    "It's three pages from my 2027 Japan guide. If it's useful, the full guide has the other 89, plus my 14-day plan:",
    shop,
    "",
    "Any questions, just reply. It's me on the other end.",
    "",
    "Justin",
    "@itsjustinjapan",
    "",
    `Don't want emails from me? Unsubscribe: ${unsub}`,
  ].join("\n");
  const btn = (href: string, label: string) => `<p style="margin:0 0 14px"><a href="${escapeHtml(href)}" style="display:inline-block;background:#6b1234;color:#fff;text-decoration:none;padding:12px 18px;border-radius:8px;font-weight:600">${escapeHtml(label)}</a></p>`;
  const html = `<!doctype html><html><body style="margin:0;background:#faf6f2;font-family:Inter,Arial,sans-serif;color:#2a2224">
<div style="max-width:520px;margin:0 auto;padding:32px 20px">
<p style="font-size:16px">Hi,</p>
<p style="font-size:16px;line-height:1.5">Here's the list you asked for: the things in Japan that sell out, when each one opens for booking, and how hard I've found them to get.</p>
${btn(pdf, "Open the list (PDF)")}
<p style="font-size:15px;line-height:1.5">Release times are in Japan time, so set an alarm for the ones you care about.</p>
<p style="font-size:15px;line-height:1.5">It's three pages from my 2027 Japan guide. If it's useful, the full guide has the other 89, plus my 14-day plan.</p>
<p style="margin:0 0 14px"><a href="${escapeHtml(shop)}" style="color:#6b1234;font-weight:600">See the full guide</a></p>
<p style="font-size:14px;line-height:1.5;color:#6b5d60">Any questions, just reply. It's me on the other end.</p>
<p style="font-size:15px">Justin<br><span style="color:#6b5d60">@itsjustinjapan</span></p>
<p style="font-size:12px;color:#8a7d80;margin-top:28px">Don't want emails from me? <a href="${escapeHtml(unsub)}" style="color:#8a7d80">Unsubscribe</a>.</p>
</div></body></html>`;
  return { subject, text, html };
}

export async function sendChecklistEmail(env: Env, email: string): Promise<boolean> {
  const resendKey = env.RESEND_API_KEY || (env as unknown as Record<string, string | undefined>)["RESEND-API-KEY"];
  if (!resendKey) { console.log(`[email skipped: no RESEND_API_KEY] checklist to ${email}`); return false; }
  const { subject, text, html } = await checklistEmail(env, email);
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${resendKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({ from: env.EMAIL_FROM, to: [email], subject, text, html, ...(env.EMAIL_REPLY_TO ? { reply_to: env.EMAIL_REPLY_TO } : {}) }),
  });
  if (!res.ok) throw new Error(`Resend ${res.status}: ${await res.text()}`);
  return true;
}

