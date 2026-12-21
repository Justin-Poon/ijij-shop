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
const GUIDE = new Set(["gumroad-14", "gumroad-21", "shop"]);
const isGuide = (t: string | null) => !!t && (t.toLowerCase().startsWith("etsy") || GUIDE.has(t));
const who = (e: Ev) => e.visitor ?? String(e.id);

export const onRequestGet: PagesFunction<Env> = async ({ request, env }) => {
  if (!authed(request, env)) return json({ error: "unauthorised" }, 401);
  const days = Math.min(Math.max(Number(new URL(request.url).searchParams.get("days")) || 30, 1), 365);
  const since = melbourneDay(new Date(Date.now() - (days - 1) * 86400_000));
  const q = <T>(sql: string, ...b: unknown[]) => env.DB.prepare(sql).bind(...b).all<T>().then((r) => r.results);

  const today = melbourneDay(new Date());
  const prevSince = addDays(since, -days), prevUntil = addDays(since, -1);
  const [first] = await q<{ day: string | null }>(`SELECT MIN(day) AS day FROM bio_events`);
  const firstDay = first?.day ?? today;
  const posts = await q<{ id: number; day: string; title: string; platform: string | null; views: number | null; studio_id: number | null }>(
    `SELECT id, day, title, platform, views, studio_id FROM bio_posts ORDER BY day DESC, id DESC LIMIT 50`);

  // ONE read of the events, then everything is counted here (21 Dec). Before, each tile, chart and post ran its own
  // query over the table (about 35 per page load), and a day of checking the stats used up D1's 5 million daily row reads.
  const earliest = [prevSince, ...posts.map((p) => addDays(p.day, -7))].reduce((a, b) => (b < a ? b : a), since);
  const rows = await q<Ev>(`SELECT id, day, kind, target, source, campaign, visitor, country FROM bio_events WHERE day >= ?`, earliest);

  const uniqBy = <K>(list: Ev[], key: (e: Ev) => K) => { const m = new Map<K, Set<string>>(); for (const e of list) { const k = key(e); (m.get(k) ?? m.set(k, new Set()).get(k)!).add(who(e)); } return m; };
  const count = (list: Ev[]) => new Set(list.map(who)).size;
  const range = rows.filter((e) => e.day >= since);
  const views = range.filter((e) => e.kind === "view"), clicks = range.filter((e) => e.kind === "click");
  const tot = { visitors: count(views), views: views.length };
  // The same-length period just before, for the ▲/▼ comparison on the tiles.
  const before = rows.filter((e) => e.day >= prevSince && e.day <= prevUntil);
  const prev = { visitors: count(before.filter((e) => e.kind === "view")), etsy: count(before.filter((e) => e.kind === "click" && isGuide(e.target))) };

  const linkPeople = uniqBy(clicks, (e) => e.target);
  const links = [...linkPeople].map(([target, set]) => ({ target, clicks: clicks.filter((e) => e.target === target).length, people: set.size }))
    .sort((a, b) => b.people - a.people) as { target: string; clicks: number; people: number }[];

  const dayViews = uniqBy(views, (e) => e.day), dayClicks = uniqBy(clicks, (e) => e.day), dayGuide = uniqBy(clicks.filter((e) => isGuide(e.target)), (e) => e.day);
  // One bar per day from when tracking started (or the range start), zeros included, so gaps show as gaps.
  const daily = [];
  for (let d = since < firstDay ? firstDay : since; d <= today; d = addDays(d, 1))
    daily.push({ day: d, visitors: dayViews.get(d)?.size ?? 0, etsy: dayGuide.get(d)?.size ?? 0, clickers: dayClicks.get(d)?.size ?? 0 });

  const sources = [...uniqBy(views, (e) => e.source)].map(([source, set]) => ({ source, visitors: set.size })).sort((a, b) => b.visitors - a.visitors);
  const withCampaign = range.filter((e) => e.campaign != null);
  const campViews = uniqBy(withCampaign.filter((e) => e.kind === "view"), (e) => e.campaign), campGuide = uniqBy(withCampaign.filter((e) => e.kind === "click" && isGuide(e.target)), (e) => e.campaign);
  const campaigns = [...new Set(withCampaign.map((e) => e.campaign as string))]
    .map((campaign) => ({ campaign, visitors: campViews.get(campaign)?.size ?? 0, etsy: campGuide.get(campaign)?.size ?? 0 })).sort((a, b) => b.visitors - a.visitors);
  const countries = [...uniqBy(views, (e) => e.country ?? "?")].map(([country, set]) => ({ country, visitors: set.size })).sort((a, b) => b.visitors - a.visitors).slice(0, 8);

  // Each post: visitors and Etsy clickers on the day it went out + the 2 days after, against the days before
  // (up to 7). "Usual" needs at least 3 days of tracking before the post, otherwise it isn't shown.
  const window = (from: string, to: string) => {
    const w = rows.filter((e) => e.day >= from && e.day <= to);
    return { visitors: count(w.filter((e) => e.kind === "view")), etsy: count(w.filter((e) => e.kind === "click" && isGuide(e.target))) };
  };
  const daysBetween = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / 86400_000);
  const postStats = [];
  for (const p of posts) {
    const end = addDays(p.day, 2) < today ? addDays(p.day, 2) : today;
    const after = window(p.day, end);
    const span = daysBetween(p.day, end) + 1; // 1–3 days so far
    const start = addDays(p.day, -7) < firstDay ? firstDay : addDays(p.day, -7);
    const history = Math.max(0, daysBetween(start, p.day));
    let baseline: number | null = null, extra: number | null = null;
    if (history >= 3) {
      const usual = window(start, addDays(p.day, -1));
      baseline = Math.round((usual.visitors / history) * span);
      extra = Math.max(0, after.visitors - baseline);
    }
    postStats.push({ ...p, visitors: after.visitors, etsy: after.etsy, days: span, baseline, extra,
      etsyPer1k: p.views ? Math.round((after.etsy / p.views) * 10000) / 10 : null });
  }

  const etsy = links.filter((l) => isGuide(l.target)).reduce((n, l) => n + l.people, 0);
  return json({
    total: { visitors: tot.visitors, views: tot.views, etsyClickers: etsy, etsyRate: tot.visitors ? etsy / tot.visitors : null },
    previous: { visitors: prev.visitors, etsyClickers: prev.etsy, hasData: prevUntil >= firstDay },
    trackingSince: firstDay,
    links, daily, sources, campaigns, countries, posts: postStats,
  });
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
