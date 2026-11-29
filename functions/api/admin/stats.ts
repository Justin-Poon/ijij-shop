// GET /api/admin/stats?days=30   Authorization: Bearer <ADMIN_TOKEN>
// Funnel by traffic source: unique visitors, checkouts started, purchases, conversion and revenue.

import type { Env } from "../../../src/env.ts";
import { melbourneDay } from "../../../src/analytics.ts";
import { isAdmin, json } from "../../../src/util.ts";

interface Row {
  source: string;
  visitors: number;
  views: number;
  checkouts: number;
  orders: number;
  revenue: number;
  upgrades: number;
}

export const onRequestGet: PagesFunction<Env> = async ({ request, env }) => {
  const auth = request.headers.get("Authorization") ?? "";
  if (!isAdmin(request, env)) return json({ error: "unauthorised" }, 401);

  const days = Math.min(Math.max(Number(new URL(request.url).searchParams.get("days")) || 30, 1), 365);
  const since = new Date(Date.now() - (days - 1) * 86400_000);
  const sinceDay = melbourneDay(since);
  const sinceIso = new Date(`${sinceDay}T00:00:00+11:00`).toISOString(); // close enough for a daily dashboard

  const ev = await env.DB.prepare(
    `SELECT source,
            COUNT(DISTINCT CASE WHEN event='view' THEN COALESCE(visitor, CAST(id AS TEXT)) END) AS visitors,
            SUM(event='view') AS views,
            COUNT(DISTINCT CASE WHEN event='checkout' THEN COALESCE(visitor, CAST(id AS TEXT)) END) AS checkouts
       FROM events WHERE day >= ? GROUP BY source`,
  )
    .bind(sinceDay)
    .all<{ source: string; visitors: number; views: number; checkouts: number }>();

  const ord = await env.DB.prepare(
    `SELECT COALESCE(source,'unknown') AS source, COUNT(*) AS orders, SUM(amount_total) AS revenue, SUM(has_21) AS upgrades
       FROM orders WHERE refunded_at IS NULL AND created_at >= ? GROUP BY COALESCE(source,'unknown')`,
  )
    .bind(sinceIso)
    .all<{ source: string; orders: number; revenue: number; upgrades: number }>();

  const dailyVisits = await env.DB.prepare(
    `SELECT day, COUNT(DISTINCT CASE WHEN event='view' THEN COALESCE(visitor, CAST(id AS TEXT)) END) AS visitors
       FROM events WHERE day >= ? GROUP BY day ORDER BY day`,
  )
    .bind(sinceDay)
    .all<{ day: string; visitors: number }>();
  // Orders per Melbourne day (AEDT, +11h; close enough for a daily dashboard).
  const dailyOrders = await env.DB.prepare(
    `SELECT date(datetime(created_at, '+11 hours')) AS day, COUNT(*) AS orders, SUM(amount_total) AS revenue
       FROM orders WHERE refunded_at IS NULL AND created_at >= ? GROUP BY day`,
  )
    .bind(sinceIso)
    .all<{ day: string; orders: number; revenue: number }>();
  // Every day in the range (zeros included) so the charts and the daily goal line up.
  const today = melbourneDay(new Date());
  const addDay = (d: string, n: number) => new Date(Date.parse(`${d}T12:00:00Z`) + n * 86400_000).toISOString().slice(0, 10);
  const daily: { day: string; visitors: number; orders: number; revenue: number }[] = [];
  for (let d = sinceDay; d <= today; d = addDay(d, 1)) {
    const v = dailyVisits.results.find((r) => r.day === d), o = dailyOrders.results.find((r) => r.day === d);
    daily.push({ day: d, visitors: v?.visitors ?? 0, orders: o?.orders ?? 0, revenue: o?.revenue ?? 0 });
  }

  // The same-length period just before, for the ▲/▼ comparisons.
  const prevSinceDay = addDay(sinceDay, -days), prevUntilDay = addDay(sinceDay, -1);
  const prevSinceIso = new Date(`${prevSinceDay}T00:00:00+11:00`).toISOString();
  const [pe] = (await env.DB.prepare(
    `SELECT COUNT(DISTINCT CASE WHEN event='view' THEN COALESCE(visitor, CAST(id AS TEXT)) END) AS visitors,
            COUNT(DISTINCT CASE WHEN event='checkout' THEN COALESCE(visitor, CAST(id AS TEXT)) END) AS checkouts
       FROM events WHERE day >= ? AND day <= ?`,
  ).bind(prevSinceDay, prevUntilDay).all<{ visitors: number; checkouts: number }>()).results;
  const [po] = (await env.DB.prepare(
    `SELECT COUNT(*) AS orders, COALESCE(SUM(amount_total), 0) AS revenue FROM orders WHERE refunded_at IS NULL AND created_at >= ? AND created_at < ?`,
  ).bind(prevSinceIso, sinceIso).all<{ orders: number; revenue: number }>()).results;
  const [firstEv] = (await env.DB.prepare(`SELECT MIN(day) AS day FROM events`).all<{ day: string | null }>()).results;
  const previous = { visitors: pe?.visitors ?? 0, checkouts: pe?.checkouts ?? 0, orders: po?.orders ?? 0, revenue: po?.revenue ?? 0,
    hasData: !!firstEv?.day && firstEv.day <= prevUntilDay };

  // Listing-image A/B test: same funnel split by page version (a = cover only, b = image gallery).
  const abEv = await env.DB.prepare(
    `SELECT variant,
            COUNT(DISTINCT CASE WHEN event='view' THEN COALESCE(visitor, CAST(id AS TEXT)) END) AS visitors,
            COUNT(DISTINCT CASE WHEN event='checkout' THEN COALESCE(visitor, CAST(id AS TEXT)) END) AS checkouts
       FROM events WHERE day >= ? AND variant IS NOT NULL GROUP BY variant`,
  ).bind(sinceDay).all<{ variant: string; visitors: number; checkouts: number }>();
  const abOrd = await env.DB.prepare(
    `SELECT variant, COUNT(*) AS orders, SUM(amount_total) AS revenue
       FROM orders WHERE refunded_at IS NULL AND created_at >= ? AND variant IS NOT NULL GROUP BY variant`,
  ).bind(sinceIso).all<{ variant: string; orders: number; revenue: number }>();
  const ab = ["a", "b"].map((v) => {
    const e = abEv.results.find((r) => r.variant === v), o = abOrd.results.find((r) => r.variant === v);
    const visitors = e?.visitors ?? 0, orders = o?.orders ?? 0;
    return { variant: v, visitors, checkouts: e?.checkouts ?? 0, orders, revenue: o?.revenue ?? 0, conversion: visitors ? orders / visitors : null };
  });

  const by = new Map<string, Row>();
  const get = (s: string) => {
    if (!by.has(s)) by.set(s, { source: s, visitors: 0, views: 0, checkouts: 0, orders: 0, revenue: 0, upgrades: 0 });
    return by.get(s)!;
  };
  for (const r of ev.results) Object.assign(get(r.source), { visitors: r.visitors, views: r.views, checkouts: r.checkouts });
  for (const r of ord.results) Object.assign(get(r.source), { orders: r.orders, revenue: r.revenue ?? 0, upgrades: r.upgrades ?? 0 });

  const rows = [...by.values()].sort((a, b) => b.revenue - a.revenue || b.visitors - a.visitors);
  const total = rows.reduce(
    (t, r) => ({ ...t, visitors: t.visitors + r.visitors, views: t.views + r.views, checkouts: t.checkouts + r.checkouts, orders: t.orders + r.orders, revenue: t.revenue + r.revenue, upgrades: t.upgrades + r.upgrades }),
    { source: "total", visitors: 0, views: 0, checkouts: 0, orders: 0, revenue: 0, upgrades: 0 },
  );
  const rate = (r: Row) => ({ ...r, conversion: r.visitors ? r.orders / r.visitors : null, upgradeRate: r.orders ? r.upgrades / r.orders : null });

  return json({ days, since: sinceDay, today, currency: "usd", sources: rows.map(rate), total: rate(total), daily, previous, ab });
};
