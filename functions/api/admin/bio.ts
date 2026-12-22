// GET  /api/admin/bio?days=30   Authorization: Bearer <ADMIN_TOKEN>
//   Bio link (itsjustinjapan.com) traffic: visitors, clicks per link, daily chart, and the traffic each post drove.
// POST /api/admin/bio  { action: "add", day, title, platform?, views? } | { action: "views", id, views } | { action: "delete", id }
//   Posts marked as posted in IJIJ Studio are written to bio_posts by the studio itself (studio_id set).
//   Record when a post went out, so its effect shows up on the dashboard.

import type { Env } from "../../../src/env.ts";
import { melbourneDay } from "../../../src/analytics.ts";
import { isAdmin, json } from "../../../src/util.ts";

const authed = (request: Request, env: Env) => isAdmin(request, env);
const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T12:00:00Z`) + n * 86400_000).toISOString().slice(0, 10);

type Ev = { id: number; day: string; kind: string; target: string | null; source: string; campaign: string | null; visitor: string | null; country: string | null };
/** One day's counts. Unique visitors are per day (the visitor hash changes daily anyway). */
export type DaySum = {
  views: number; visitors: number; clickers: number; guide: number;
  links: Record<string, [number, number]>;      // target -> [taps, people]
  sources: Record<string, number>;              // source -> visitors
  campaigns: Record<string, [number, number]>;  // campaign -> [visitors, guide clickers]
  countries: Record<string, number>;            // country -> visitors
};
const GUIDE = new Set(["gumroad-14", "gumroad-21", "shop"]);
const isGuide = (t: string | null) => !!t && (t.toLowerCase().startsWith("etsy") || GUIDE.has(t));
const who = (e: Ev) => e.visitor ?? String(e.id);
const CACHE_SECONDS = 300;

export function summariseDay(list: Ev[]): DaySum {
  const sets = (key: (e: Ev) => string | null, of: Ev[]) => { const m = new Map<string, Set<string>>(); for (const e of of) { const k = key(e); if (k == null) continue; (m.get(k) ?? m.set(k, new Set()).get(k)!).add(who(e)); } return m; };
  const size = (m: Map<string, Set<string>>) => Object.fromEntries([...m].map(([k, s]) => [k, s.size]));
  const views = list.filter((e) => e.kind === "view"), clicks = list.filter((e) => e.kind === "click"), guide = clicks.filter((e) => isGuide(e.target));
  const linkPeople = sets((e) => e.target ?? "", clicks);
  const campV = sets((e) => e.campaign, views), campG = sets((e) => e.campaign, guide);
  return {
    views: views.length, visitors: new Set(views.map(who)).size, clickers: new Set(clicks.map(who)).size, guide: new Set(guide.map(who)).size,
    links: Object.fromEntries([...linkPeople].map(([k, s]) => [k, [clicks.filter((e) => (e.target ?? "") === k).length, s.size]])),
    sources: size(sets((e) => e.source, views)),
    campaigns: Object.fromEntries([...new Set([...campV.keys(), ...campG.keys()])].map((c) => [c, [campV.get(c)?.size ?? 0, campG.get(c)?.size ?? 0]])),
    countries: size(sets((e) => e.country ?? "?", views)),
  };
}

const cacheFor = (request: Request, days: number) => {
  const c = typeof caches === "undefined" ? null : (caches as unknown as { default: Cache }).default;
  return c ? { c, key: new Request(new URL(`/api/admin/bio-saved?days=${days}`, request.url).toString()) } : null;
};

export const onRequestGet: PagesFunction<Env> = async ({ request, env, waitUntil }) => {
  if (!authed(request, env)) return json({ error: "unauthorised" }, 401);
  const url = new URL(request.url);
  const days = Math.min(Math.max(Number(url.searchParams.get("days")) || 30, 1), 365);
  // The counts are kept for 5 minutes, so opening the page again doesn't read the database again. ?fresh=1 (the
  // "Refresh now" button, and after adding or removing a post) counts again.
  const saved = cacheFor(request, days);
  if (saved && !url.searchParams.has("fresh")) {
    const hit = await saved.c.match(saved.key).catch(() => undefined);
    if (hit) return new Response(hit.body, { status: 200, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });
  }
  const since = melbourneDay(new Date(Date.now() - (days - 1) * 86400_000));
  const q = <T>(sql: string, ...b: unknown[]) => env.DB.prepare(sql).bind(...b).all<T>().then((r) => r.results);

  const today = melbourneDay(new Date());
  const prevSince = addDays(since, -days), prevUntil = addDays(since, -1);
  const [first] = await q<{ day: string | null }>(`SELECT COALESCE((SELECT MIN(day) FROM bio_daily), (SELECT MIN(day) FROM bio_events)) AS day`);
  const firstDay = first?.day ?? today;
  const posts = await q<{ id: number; day: string; title: string; platform: string | null; views: number | null; studio_id: number | null }>(
    `SELECT id, day, title, platform, views, studio_id FROM bio_posts ORDER BY day DESC, id DESC LIMIT 50`);

  // Finished days come from bio_daily (one row a day). Only today is counted from the visits themselves, plus any
  // finished day that has no row yet (normally just yesterday, the first time the page is opened), which is then saved.
  let earliest = [prevSince, ...posts.map((p) => addDays(p.day, -7))].reduce((a, b) => (b < a ? b : a), since);
  if (earliest < firstDay) earliest = firstDay;
  const sums = new Map<string, DaySum>();
  for (const r of await q<{ day: string; summary: string }>(`SELECT day, summary FROM bio_daily WHERE day >= ? AND day < ?`, earliest, today)) {
    try { sums.set(r.day, JSON.parse(r.summary) as DaySum); } catch { /* a broken row is counted again below */ }
  }
  let from = today;
  for (let d = earliest; d < today; d = addDays(d, 1)) if (!sums.has(d)) { from = d; break; }
  const raw = await q<Ev>(`SELECT id, day, kind, target, source, campaign, visitor, country FROM bio_events WHERE day >= ?`, from);
  const byDay = new Map<string, Ev[]>();
  for (const e of raw) (byDay.get(e.day) ?? byDay.set(e.day, []).get(e.day)!).push(e);
  const fresh: [string, DaySum][] = [];
  for (let d = from; d <= today; d = addDays(d, 1)) {
    if (d < today && sums.has(d)) continue;
    const s = summariseDay(byDay.get(d) ?? []);
    sums.set(d, s);
    if (d < today) fresh.push([d, s]);
  }
  if (fresh.length) {
    const now = new Date().toISOString();
    const save = env.DB.batch(fresh.map(([d, s]) => env.DB.prepare(`INSERT OR REPLACE INTO bio_daily (day, summary, made_at) VALUES (?, ?, ?)`).bind(d, JSON.stringify(s), now)));
    await save.catch((err) => console.error("bio_daily save failed", err));
  }

  // Sales per day, next to the visits (22 Dec): Etsy day totals (table etsy_daily, from Justin's CSV export) plus this
  // shop's own orders, by Melbourne day. Two small reads.
  const sales = new Map<string, { etsy: number; shop: number }>();
  const sale = (d: string) => sales.get(d) ?? sales.set(d, { etsy: 0, shop: 0 }).get(d)!;
  const etsyRows = await q<{ day: string; orders: number }>(`SELECT day, orders FROM etsy_daily WHERE day >= ?`, earliest).catch(() => []);
  for (const r of etsyRows) sale(r.day).etsy += r.orders;
  const shopRows = await q<{ created_at: string }>(
    `SELECT created_at FROM orders WHERE refunded_at IS NULL AND substr(id, 1, 5) != 'test_' AND created_at >= ?`, `${addDays(earliest, -1)}T00:00:00.000Z`).catch(() => []);
  for (const r of shopRows) { const d = melbourneDay(new Date(r.created_at)); if (d >= earliest) sale(d).shop += 1; }
  const [etsyLast] = await q<{ day: string | null }>(`SELECT MAX(day) AS day FROM etsy_daily`).catch(() => [{ day: null }]);
  const sold = (a: string, b: string) => { let etsy = 0, shop = 0; for (const [d, s] of sales) if (d >= a && d <= b) { etsy += s.etsy; shop += s.shop; } return { etsy, shop, all: etsy + shop }; };

  const EMPTY: DaySum = { views: 0, visitors: 0, clickers: 0, guide: 0, links: {}, sources: {}, campaigns: {}, countries: {} };
  const span = (a: string, b: string) => { const out: DaySum[] = []; for (let d = a < firstDay ? firstDay : a; d <= b && d <= today; d = addDays(d, 1)) out.push(sums.get(d) ?? EMPTY); return out; };
  const add = (list: DaySum[], pick: (s: DaySum) => number) => list.reduce((n, s) => n + pick(s), 0);
  const merge = (list: DaySum[], pick: (s: DaySum) => Record<string, number>) => { const m = new Map<string, number>(); for (const s of list) for (const [k, v] of Object.entries(pick(s))) m.set(k, (m.get(k) ?? 0) + v); return m; };

  const range = span(since, today);
  const tot = { visitors: add(range, (s) => s.visitors), views: add(range, (s) => s.views) };
  // The same-length period just before, for the ▲/▼ comparison on the tiles.
  const before = span(prevSince, prevUntil);
  const prev = { visitors: add(before, (s) => s.visitors), etsy: add(before, (s) => s.guide) };

  const taps = merge(range, (s) => Object.fromEntries(Object.entries(s.links).map(([k, v]) => [k, v[0]]))), people = merge(range, (s) => Object.fromEntries(Object.entries(s.links).map(([k, v]) => [k, v[1]])));
  const links = [...people].map(([target, n]) => ({ target, clicks: taps.get(target) ?? 0, people: n })).sort((a, b) => b.people - a.people);

  // One bar per day from when tracking started (or the range start), zeros included, so gaps show as gaps.
  const daily = [];
  for (let d = since < firstDay ? firstDay : since; d <= today; d = addDays(d, 1)) { const s = sums.get(d) ?? EMPTY; const so = sales.get(d); daily.push({ day: d, visitors: s.visitors, etsy: s.guide, clickers: s.clickers, sales: (so?.etsy ?? 0) + (so?.shop ?? 0), salesEtsy: so?.etsy ?? 0, salesShop: so?.shop ?? 0 }); }

  const sources = [...merge(range, (s) => s.sources)].map(([source, visitors]) => ({ source, visitors })).sort((a, b) => b.visitors - a.visitors);
  const campV = merge(range, (s) => Object.fromEntries(Object.entries(s.campaigns).map(([k, v]) => [k, v[0]]))), campG = merge(range, (s) => Object.fromEntries(Object.entries(s.campaigns).map(([k, v]) => [k, v[1]])));
  const campaigns = [...campV].map(([campaign, visitors]) => ({ campaign, visitors, etsy: campG.get(campaign) ?? 0 })).sort((a, b) => b.visitors - a.visitors);
  const countries = [...merge(range, (s) => s.countries)].map(([country, visitors]) => ({ country, visitors })).sort((a, b) => b.visitors - a.visitors).slice(0, 8);

  // Each post: visitors and Etsy clickers on the day it went out + the 2 days after, against the days before
  // (up to 7). "Usual" needs at least 3 days of tracking before the post, otherwise it isn't shown.
  const window = (a: string, b: string) => { const w = span(a, b); return { visitors: add(w, (s) => s.visitors), etsy: add(w, (s) => s.guide) }; };
  const daysBetween = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / 86400_000);
  const postStats = [];
  for (const p of posts) {
    const end = addDays(p.day, 2) < today ? addDays(p.day, 2) : today;
    const after = window(p.day, end);
    const len = daysBetween(p.day, end) + 1; // 1–3 days so far
    const start = addDays(p.day, -7) < firstDay ? firstDay : addDays(p.day, -7);
    const history = Math.max(0, daysBetween(start, p.day));
    let baseline: number | null = null, extra: number | null = null;
    if (history >= 3) {
      const usual = window(start, addDays(p.day, -1));
      baseline = Math.round((usual.visitors / history) * len);
      extra = Math.max(0, after.visitors - baseline);
    }
    postStats.push({ ...p, visitors: after.visitors, etsy: after.etsy, sales: sold(p.day, end).all, days: len, baseline, extra,
      etsyPer1k: p.views ? Math.round((after.etsy / p.views) * 10000) / 10 : null });
  }

  const etsy = links.filter((l) => isGuide(l.target)).reduce((n, l) => n + l.people, 0);
  const out = {
    total: { visitors: tot.visitors, views: tot.views, etsyClickers: etsy, etsyRate: tot.visitors ? etsy / tot.visitors : null,
      sales: sold(since < firstDay ? firstDay : since, today), salesPerTap: etsy ? sold(since < firstDay ? firstDay : since, today).all / etsy : null },
    previous: { visitors: prev.visitors, etsyClickers: prev.etsy, sales: sold(prevSince, prevUntil).all, hasData: prevUntil >= firstDay },
    etsyThrough: etsyLast?.day ?? null,
    trackingSince: firstDay,
    countedAt: new Date().toISOString(),
    links, daily, sources, campaigns, countries, posts: postStats,
  };
  if (saved) {
    const keep = saved.c.put(saved.key, new Response(JSON.stringify(out), { headers: { "Content-Type": "application/json", "Cache-Control": `public, max-age=${CACHE_SECONDS}` } })).catch(() => {});
    if (waitUntil) waitUntil(keep);
  }
  return json(out);
};

export const onRequestPost: PagesFunction<Env> = async ({ request, env }) => {
  if (!authed(request, env)) return json({ error: "unauthorised" }, 401);
  const b = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  if (b?.action === "delete" && Number.isInteger(b.id)) {
    await env.DB.prepare(`DELETE FROM bio_posts WHERE id = ?`).bind(b.id).run();
    return json({ ok: true });
  }
  if (b?.action === "views" && Number.isInteger(b.id)) {
    const views = Number.isFinite(Number(b.views)) && Number(b.views) > 0 ? Math.round(Number(b.views)) : null;
    await env.DB.prepare(`UPDATE bio_posts SET views = ? WHERE id = ?`).bind(views, b.id).run();
    return json({ ok: true });
  }
  if (b?.action === "add") {
    const day = String(b.day ?? "");
    const title = String(b.title ?? "").trim().slice(0, 120);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !title) return json({ error: "Give a date and a title." }, 400);
    const platform = b.platform === "tiktok" ? "tiktok" : "instagram";
    const views = Number.isFinite(Number(b.views)) && Number(b.views) > 0 ? Math.round(Number(b.views)) : null;
    const r = await env.DB.prepare(`INSERT INTO bio_posts (day, title, platform, views, created_at) VALUES (?, ?, ?, ?, ?)`)
      .bind(day, title, platform, views, new Date().toISOString()).run();
    return json({ id: r.meta.last_row_id }, 201);
  }
  return json({ error: "Unknown action." }, 400);
};
