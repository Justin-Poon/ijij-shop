// Turns a successful payment into an order, a download link and a delivery email.
// Safe to call more than once for the same payment: the webhook and the thank-you page
// both call it, whichever arrives first does the work.

import type { Env } from "./env.ts";
import type { PaymentIntent } from "./stripe.ts";
import { sendDeliveryEmail } from "./email.ts";
import { randomToken } from "./util.ts";

export interface OrderRow {
  id: string;
  email: string;
  name: string | null;
  has_21: number;
  has_guide: number;
  has_eat: number;
  amount_total: number;
  currency: string;
  discount: number;
  promo_code: string | null;
  marketing: number;
  source: string | null;
  visitor: string | null;
  campaign: string | null;
  payment_intent: string | null;
  created_at: string;
  emailed_at: string | null;
  refunded_at: string | null;
}

export interface GuideFile { kind: "guide" | "eat"; label: string; url: string }

export interface Delivery {
  order: OrderRow;
  /** The main guide's link, or the only guide's. */
  downloadUrl: string;
  files: GuideFile[];
  planners: { label: string; url: string }[];
}

/** What we need to record about a purchase. All of it is set by our server in metadata. */
export interface Purchase {
  id: string;
  email: string;
  name: string | null;
  has21: boolean;
  hasGuide: boolean;
  hasEat: boolean;
  amount: number;
  currency: string;
  /** The order in US cents, for adding up in the stats. Null on orders from before local-currency charging. */
  amountUsd: number | null;
  discount: number;
  promoCode: string | null;
  marketing: boolean;
  source: string | null;
  visitor: string | null;
  campaign: string | null;
  variant: string | null;
}

/** Null if the payment hasn't succeeded (yet) or isn't one of ours. */
export function purchaseFromIntent(pi: PaymentIntent): Purchase | null {
  if (pi.status !== "succeeded") return null;
  const m = pi.metadata ?? {};
  if (m.product !== "guide-bundle") return null;
  const email = m.email || pi.receipt_email;
  if (!email) throw new Error(`PaymentIntent ${pi.id} has no email`);
  return {
    id: pi.id,
    email: email.toLowerCase(),
    name: m.name || null,
    has21: m.upgrade === "1",
    hasGuide: m.guide !== "0", // payments from before the second guide have neither flag: they are the main guide
    hasEat: m.eat === "1",
    amount: pi.amount,
    currency: pi.currency,
    amountUsd: m.usd_total && Number.isFinite(Number(m.usd_total)) ? Number(m.usd_total) : pi.currency.toLowerCase() === "usd" ? pi.amount : null,
    discount: Number(m.discount || 0),
    promoCode: m.promo_code || null,
    marketing: m.marketing === "1",
    source: m.source || null,
    visitor: m.visitor || null,
    campaign: m.campaign || null,
    variant: m.variant || null,
  };
}

export function plannersFor(env: Env, has21: boolean, hasGuide = true) {
  if (!hasGuide) return [];
  const list = [{ label: "14-day Japan planner (Canva template)", url: env.PLANNER_14_URL }];
  if (has21) list.push({ label: "21-day Japan planner (Canva template)", url: env.PLANNER_21_URL });
  // Never send a broken link: skip any planner whose URL isn't configured yet.
  return list.filter((p) => typeof p.url === "string" && /^https:\/\//.test(p.url));
}

export async function issueDownloadToken(env: Env, orderId: string, fileKey: string = env.GUIDE_KEY): Promise<string> {
  const token = randomToken();
  // DOWNLOAD_DAYS / DOWNLOAD_MAX of "0" mean the link never expires / has no download limit
  // (Justin, 6 Dec: "the download link should work forever"). A refund still switches the link off.
  const days = Number(env.DOWNLOAD_DAYS ?? "0");
  const now = new Date();
  const expires = days > 0 ? new Date(now.getTime() + days * 86400_000) : new Date("9999-12-31T00:00:00.000Z");
  await env.DB.prepare(
    `INSERT INTO download_tokens (token, order_id, file_key, expires_at, max_downloads, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  )
    .bind(token, orderId, fileKey, expires.toISOString(), Number(env.DOWNLOAD_MAX ?? "0"), now.toISOString())
    .run();
  return token;
}

async function latestToken(env: Env, orderId: string, kind: GuideFile["kind"]): Promise<string | null> {
  const row = await env.DB.prepare(
    `SELECT token FROM download_tokens WHERE order_id = ? AND file_key ${kind === "eat" ? "=" : "!="} ? ORDER BY created_at DESC LIMIT 1`,
  )
    .bind(orderId, env.EAT_KEY ?? "")
    .first<{ token: string }>();
  return row?.token ?? null;
}

export function downloadUrl(env: Env, token: string) {
  return `${env.SITE_URL}/download/${token}`;
}

/** A download link for each guide in the order. `fresh` makes new links (a resend); otherwise the existing ones are reused. */
export async function filesFor(env: Env, order: Pick<OrderRow, "id" | "has_guide" | "has_eat">, fresh: boolean): Promise<GuideFile[]> {
  const want: { kind: GuideFile["kind"]; label: string; key: string }[] = [];
  if (order.has_guide) want.push({ kind: "guide", label: "Japan: the complete guide (PDF)", key: env.GUIDE_KEY });
  if (order.has_eat && env.EAT_KEY) want.push({ kind: "eat", label: "Eat, shop, do (PDF)", key: env.EAT_KEY });
  const files: GuideFile[] = [];
  for (const w of want) {
    const token = (fresh ? null : await latestToken(env, order.id, w.kind)) ?? (await issueDownloadToken(env, order.id, w.key));
    files.push({ kind: w.kind, label: w.label, url: downloadUrl(env, token) });
  }
  return files;
}

/** Everything in an order, with links that work. */
export async function deliveryFor(env: Env, order: OrderRow, fresh: boolean): Promise<Delivery> {
  const files = await filesFor(env, order, fresh);
  return { order, downloadUrl: files[0]?.url ?? "", files, planners: plannersFor(env, order.has_21 === 1, order.has_guide === 1) };
}

/**
 * The orders to resend for an email address: the newest one with each guide in it. Someone who bought the two guides
 * separately gets both, not only whichever they bought last.
 */
export async function ordersToResend(env: Env, email: string): Promise<OrderRow[]> {
  const { results } = await env.DB.prepare(
    `SELECT * FROM orders WHERE lower(email) = ? AND refunded_at IS NULL ORDER BY created_at DESC`,
  ).bind(email.toLowerCase()).all<OrderRow>();
  const guide = results.find((o) => o.has_guide), eat = results.find((o) => o.has_eat);
  return results.filter((o) => o === guide || o === eat);
}

/**
 * Record the order (once), make sure it has a download link, and send the email (once).
 */
export async function fulfil(env: Env, p: Purchase): Promise<Delivery> {
  const inserted = await env.DB.prepare(
    `INSERT OR IGNORE INTO orders (id, email, name, has_21, amount_total, currency, discount, promo_code, marketing, source, visitor, campaign, variant, payment_intent, created_at, amount_usd, has_guide, has_eat)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(p.id, p.email, p.name, p.has21 ? 1 : 0, p.amount, p.currency, p.discount, p.promoCode, p.marketing ? 1 : 0, p.source, p.visitor, p.campaign, p.variant, p.id, new Date().toISOString(), p.amountUsd, p.hasGuide ? 1 : 0, p.hasEat ? 1 : 0)
    .run();

  const order = (await env.DB.prepare(`SELECT * FROM orders WHERE id = ?`).bind(p.id).first<OrderRow>())!;
  // Only the call that created the order makes its first links; later calls reuse them.
  const delivery = await deliveryFor(env, order, inserted.meta.changes === 1);

  if (!order.emailed_at && !order.refunded_at) {
    // Claim the send so a concurrent call doesn't send a second copy.
    const claimed = await env.DB.prepare(`UPDATE orders SET emailed_at = ? WHERE id = ? AND emailed_at IS NULL`)
      .bind(new Date().toISOString(), order.id)
      .run();
    if (claimed.meta.changes === 1) {
      try {
        const sent = await sendDeliveryEmail(env, delivery);
        // Email not set up yet: leave the order unsent so it can be emailed later.
        if (!sent) await env.DB.prepare(`UPDATE orders SET emailed_at = NULL WHERE id = ?`).bind(order.id).run();
      } catch (err) {
        // Release the claim so Stripe's webhook retry (or a resend) can try again.
        await env.DB.prepare(`UPDATE orders SET emailed_at = NULL WHERE id = ?`).bind(order.id).run();
        throw err;
      }
    }
  }
  return delivery;
}
