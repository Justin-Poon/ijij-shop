// GET /api/admin/stats?range=30d   Authorization: Bearer <ADMIN_TOKEN>
//   range: today | yesterday | 7d | 30d | month | year | all   (or ?days=N, or ?from=YYYY-MM-DD&to=YYYY-MM-DD)
// Funnel by traffic source: unique visitors, checkouts started, purchases, conversion and revenue,
// plus a daily series (hourly for a single day) and the same-length period before, for the Etsy-style overview.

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

  const url = new URL(request.url), q = url.searchParams;
  const today = melbourneDay(new Date());
  const addDay = (d: string, n: number) => new Date(Date.parse(`${d}T12:00:00Z`) + n * 86400_000).toISOString().slice(0, 10);
  const span = (a: string, b: string) => Math.round((Date.parse(`${b}T12:00:00Z`) - Date.parse(`${a}T12:00:00Z`)) / 86400_000) + 1;
  const isDay = (v: string | null): v is string => !!v && /^\d{4}-\d{2}-\d{2}$/.test(v);
  const range = q.get("range") ?? "";
  let sinceDay: string, untilDay = today;
  if (range === "today") sinceDay = today;
  else if (range === "yesterday") sinceDay = untilDay = addDay(today, -1);
  else if (range === "7d") sinceDay = addDay(today, -6);
  else if (range === "30d") sinceDay = addDay(today, -29);
  else if (range === "month") sinceDay = today.slice(0, 8) + "01";
  else if (range === "year") sinceDay = today.slice(0, 5) + "01-01";
  else if (range === "all") {
    const [f] = (await env.DB.prepare(
      `SELECT MIN(d) AS day FROM (SELECT MIN(day) AS d FROM events UNION ALL SELECT MIN(date(datetime(created_at, '+11 hours'))) FROM orders)`,
    ).all<{ day: string | null }>()).results;
    sinceDay = f?.day ?? today;
  } else if (isDay(q.get("from"))) {
    sinceDay = q.get("from")!;
    if (isDay(q.get("to")) && q.get("to")! < today) untilDay = q.get("to")!;
  } else sinceDay = addDay(today, -(Math.min(Math.max(Number(q.get("days")) || 30, 1), 365) - 1));
  if (sinceDay > untilDay) sinceDay = untilDay;
  if (span(sinceDay, untilDay) > 1000) sinceDay = addDay(untilDay, -999);
  const days = span(sinceDay, untilDay);
  // Melbourne midnight as UTC (AEDT, +11h; close enough for a daily dashboard)
  const sinceIso = new Date(`${sinceDay}T00:00:00+11:00`).toISOString();
  const untilIso = new Date(`${addDay(untilDay, 1)}T00:00:00+11:00`).toISOString();

  const ev = await env.DB.prepare(
    `SELECT source,
            COUNT(DISTINCT CASE WHEN event='view' THEN COALESCE(visitor, CAST(id AS TEXT)) END) AS visitors,
            SUM(event='view') AS views,
            COUNT(DISTINCT CASE WHEN event='checkout' THEN COALESCE(visitor, CAST(id AS TEXT)) END) AS checkouts
       FROM events WHERE day >= ? AND day <= ? GROUP BY source`,
  )
    .bind(sinceDay, untilDay)
    .all<{ source: string; visitors: number; views: number; checkouts: number }>();

  const ord = await env.DB.prepare(
    `SELECT COALESCE(source,'unknown') AS source, COUNT(*) AS orders, SUM(COALESCE(amount_usd, amount_total)) AS revenue, SUM(has_21) AS upgrades
       FROM orders WHERE refunded_at IS NULL AND substr(id, 1, 5) != 'test_' AND created_at >= ? AND created_at < ? GROUP BY COALESCE(source,'unknown')`,
  )
    .bind(sinceIso, untilIso)
    .all<{ source: string; orders: number; revenue: number; upgrades: number }>();

  const dailyVisits = await env.DB.prepare(
    `SELECT day, COUNT(DISTINCT CASE WHEN event='view' THEN COALESCE(visitor, CAST(id AS TEXT)) END) AS visitors,
            SUM(event='view') AS views
       FROM events WHERE day >= ? AND day <= ? GROUP BY day ORDER BY day`,
  )
    .bind(sinceDay, untilDay)
    .all<{ day: string; visitors: number; views: number }>();
  // Orders per Melbourne day (AEDT, +11h; close enough for a daily dashboard).
  const dailyOrders = await env.DB.prepare(
    `SELECT date(datetime(created_at, '+11 hours')) AS day, COUNT(*) AS orders, SUM(COALESCE(amount_usd, amount_total)) AS revenue
       FROM orders WHERE refunded_at IS NULL AND substr(id, 1, 5) != 'test_' AND created_at >= ? AND created_at < ? GROUP BY day`,
  )
    .bind(sinceIso, untilIso)
    .all<{ day: string; orders: number; revenue: number }>();
  // Every day in the range (zeros included) so the charts and the daily goal line up.
  const daily: { day: string; visitors: number; views: number; orders: number; revenue: number }[] = [];
  for (let d = sinceDay; d <= untilDay; d = addDay(d, 1)) {
    const v = dailyVisits.results.find((r) => r.day === d), o = dailyOrders.results.find((r) => r.day === d);
    daily.push({ day: d, visitors: v?.visitors ?? 0, views: v?.views ?? 0, orders: o?.orders ?? 0, revenue: o?.revenue ?? 0 });
  }
  // A single day: an hour-by-hour series too (Melbourne hours).
  let hourly: { hour: number; visitors: number; views: number; orders: number; revenue: number }[] | null = null;
  if (days === 1) {
    const hv = await env.DB.prepare(
      `SELECT CAST(strftime('%H', datetime(ts, '+11 hours')) AS INTEGER) AS hour,
              COUNT(DISTINCT CASE WHEN event='view' THEN COALESCE(visitor, CAST(id AS TEXT)) END) AS visitors, SUM(event='view') AS views
         FROM events WHERE day = ? GROUP BY hour`,
    ).bind(sinceDay).all<{ hour: number; visitors: number; views: number }>();
    const ho = await env.DB.prepare(
      `SELECT CAST(strftime('%H', datetime(created_at, '+11 hours')) AS INTEGER) AS hour, COUNT(*) AS orders, SUM(COALESCE(amount_usd, amount_total)) AS revenue
         FROM orders WHERE refunded_at IS NULL AND substr(id, 1, 5) != 'test_' AND created_at >= ? AND created_at < ? GROUP BY hour`,
    ).bind(sinceIso, untilIso).all<{ hour: number; orders: number; revenue: number }>();
    const nowHour = sinceDay === today ? Number(new Date().toLocaleString("en-AU", { hour: "numeric", hour12: false, timeZone: "Australia/Melbourne" })) % 24 : 23;
    hourly = [];
    for (let h = 0; h <= nowHour; h++) {
      const v = hv.results.find((r) => r.hour === h), o = ho.results.find((r) => r.hour === h);
      hourly.push({ hour: h, visitors: v?.visitors ?? 0, views: v?.views ?? 0, orders: o?.orders ?? 0, revenue: o?.revenue ?? 0 });
    }
  }

  // Checkout steps (tracked from 23 Dec): began the form, pressed Purchase, stopped by the bot check.
  const [st] = (await env.DB.prepare(
    `SELECT COUNT(DISTINCT CASE WHEN event='start' THEN COALESCE(visitor, CAST(id AS TEXT)) END) AS started,
            COUNT(DISTINCT CASE WHEN event='submit' THEN COALESCE(visitor, CAST(id AS TEXT)) END) AS pressed,
            COUNT(DISTINCT CASE WHEN event='blocked' THEN COALESCE(visitor, CAST(id AS TEXT)) END) AS blocked
       FROM events WHERE day >= ? AND day <= ?`,
  ).bind(sinceDay, untilDay).all<{ started: number; pressed: number; blocked: number }>()).results;
  const steps = { started: st?.started ?? 0, pressed: st?.pressed ?? 0, blocked: st?.blocked ?? 0 };

  // Eat, shop, do: who looked, who added it, and how it was bought (with the main guide or on its own).
  const [ee] = (await env.DB.prepare(
    `SELECT COUNT(DISTINCT CASE WHEN event='eat-info' THEN COALESCE(visitor, CAST(id AS TEXT)) END) AS info,
            COUNT(DISTINCT CASE WHEN event='eat-add' THEN COALESCE(visitor, CAST(id AS TEXT)) END) AS added,
            COUNT(DISTINCT CASE WHEN event='eat-page' THEN COALESCE(visitor, CAST(id AS TEXT)) END) AS page
       FROM events WHERE day >= ? AND day <= ? AND event LIKE 'eat-%'`,
  ).bind(sinceDay, untilDay).all<{ info: number; added: number; page: number }>()).results;
  const [eo] = (await env.DB.prepare(
    `SELECT COALESCE(SUM(has_eat=1 AND has_guide=1), 0) AS together, COALESCE(SUM(has_eat=1 AND has_guide=0), 0) AS alone, COALESCE(SUM(has_guide=1), 0) AS guides
       FROM orders WHERE refunded_at IS NULL AND substr(id, 1, 5) != 'test_' AND created_at >= ? AND created_at < ?`,
  ).bind(sinceIso, untilIso).all<{ together: number; alone: number; guides: number }>()).results;
  const eat = { live: env.EAT_LIVE === "1", info: ee?.info ?? 0, added: ee?.added ?? 0, page: ee?.page ?? 0, together: eo?.together ?? 0, alone: eo?.alone ?? 0, guides: eo?.guides ?? 0 };

  // The same-length period just before, for the ▲/▼ comparisons.
  const prevSinceDay = addDay(sinceDay, -days), prevUntilDay = addDay(sinceDay, -1);
  const prevSinceIso = new Date(`${prevSinceDay}T00:00:00+11:00`).toISOString();
  const [pe] = (await env.DB.prepare(
    `SELECT COUNT(DISTINCT CASE WHEN event='view' THEN COALESCE(visitor, CAST(id AS TEXT)) END) AS visitors,
            COUNT(DISTINCT CASE WHEN event='checkout' THEN COALESCE(visitor, CAST(id AS TEXT)) END) AS checkouts,
            SUM(event='view') AS views
       FROM events WHERE day >= ? AND day <= ?`,
  ).bind(prevSinceDay, prevUntilDay).all<{ visitors: number; checkouts: number; views: number | null }>()).results;
  // Visits = unique visitors per day, added up (what the daily chart shows)
  const [pvis] = (await env.DB.prepare(
    `SELECT COALESCE(SUM(v), 0) AS visits FROM (SELECT day, COUNT(DISTINCT CASE WHEN event='view' THEN COALESCE(visitor, CAST(id AS TEXT)) END) AS v
       FROM events WHERE day >= ? AND day <= ? GROUP BY day)`,
  ).bind(prevSinceDay, prevUntilDay).all<{ visits: number }>()).results;
  const [po] = (await env.DB.prepare(
    `SELECT COUNT(*) AS orders, COALESCE(SUM(COALESCE(amount_usd, amount_total)), 0) AS revenue FROM orders WHERE refunded_at IS NULL AND substr(id, 1, 5) != 'test_' AND created_at >= ? AND created_at < ?`,
  ).bind(prevSinceIso, sinceIso).all<{ orders: number; revenue: number }>()).results;
  const [firstEv] = (await env.DB.prepare(`SELECT MIN(day) AS day FROM events`).all<{ day: string | null }>()).results;
  const previous = { visitors: pe?.visitors ?? 0, checkouts: pe?.checkouts ?? 0, views: pe?.views ?? 0, visits: pvis?.visits ?? 0,
    orders: po?.orders ?? 0, revenue: po?.revenue ?? 0, from: prevSinceDay, to: prevUntilDay,
    hasData: range !== "all" && !!firstEv?.day && firstEv.day <= prevUntilDay };

  // Listing-image A/B test: same funnel split by page version (a = cover only, b = image gallery).
  const abEv = await env.DB.prepare(
    `SELECT variant,
            COUNT(DISTINCT CASE WHEN event='view' THEN COALESCE(visitor, CAST(id AS TEXT)) END) AS visitors,
            COUNT(DISTINCT CASE WHEN event='checkout' THEN COALESCE(visitor, CAST(id AS TEXT)) END) AS checkouts
       FROM events WHERE day >= ? AND day <= ? AND variant IS NOT NULL GROUP BY variant`,
  ).bind(sinceDay, untilDay).all<{ variant: string; visitors: number; checkouts: number }>();
  const abOrd = await env.DB.prepare(
    `SELECT variant, COUNT(*) AS orders, SUM(COALESCE(amount_usd, amount_total)) AS revenue
       FROM orders WHERE refunded_at IS NULL AND substr(id, 1, 5) != 'test_' AND created_at >= ? AND created_at < ? AND variant IS NOT NULL GROUP BY variant`,
  ).bind(sinceIso, untilIso).all<{ variant: string; orders: number; revenue: number }>();
  const ab = ["a", "b", "c"].map((v) => {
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

  const visits = daily.reduce((n, d) => n + d.visitors, 0);
  return json({ days, range: range || null, since: sinceDay, until: untilDay, today, currency: "usd", sources: rows.map(rate),
    total: { ...rate(total), visits }, daily, hourly, previous, ab, steps, eat });
};
