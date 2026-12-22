import { test } from "node:test";
import assert from "node:assert/strict";
import { onRequestGet } from "../functions/api/admin/bio.ts";
import { melbourneDay } from "../src/analytics.ts";

// Finished days come from bio_daily (one row a day); only today, and finished days with no row yet, are counted from the visits.
test("bio stats: finished days are summarised once, today is counted live", async () => {
  const today = melbourneDay(new Date());
  const back = (n: number) => melbourneDay(new Date(Date.now() - n * 86400_000));
  const ev = (id: number, day: string, kind: string, target: string | null, visitor: string | null, o: Record<string, unknown> = {}) =>
    ({ id, day, kind, target, source: "instagram", campaign: null, visitor, country: "AU", ...o });
  const events = [
    // two days ago: already summarised in bio_daily (below), so these rows must not be needed
    // yesterday: not summarised yet
    ev(1, back(1), "view", null, "a"), ev(2, back(1), "click", "shop", "a"),
    // today
    ev(3, today, "view", null, "a"), ev(4, today, "view", null, "a"), ev(5, today, "view", null, "b", { source: "tiktok", country: null }), ev(6, today, "view", null, null),
    ev(7, today, "click", "shop", "a"), ev(8, today, "click", "shop", "a"), ev(9, today, "click", "etsy-14", "b"), ev(10, today, "click", "instagram", "b"),
    ev(11, today, "view", null, "c", { campaign: "story" }), ev(12, today, "click", "shop", "c", { campaign: "story" }),
  ];
  const stored = new Map<string, string>([[back(2), JSON.stringify({ views: 9, visitors: 7, clickers: 2, guide: 1, links: { shop: [1, 1], tiktok: [1, 1] }, sources: { instagram: 7 }, campaigns: {}, countries: { JP: 7 } })]]);
  const seen: { sql: string; args: unknown[] }[] = [];
  const DB = {
    prepare: (sql: string) => ({ bind: (...args: unknown[]) => ({ sql, args, all: async () => {
      seen.push({ sql, args });
      if (/MIN\(day\)/.test(sql)) return { results: [{ day: back(2) }] };
      if (/FROM bio_posts/.test(sql)) return { results: [{ id: 1, day: today, title: "A post", platform: "instagram", views: 1000, studio_id: null }] };
      if (/MAX\(day\) AS day FROM etsy_daily/.test(sql)) return { results: [{ day: back(1) }] };
      if (/FROM etsy_daily/.test(sql)) return { results: [{ day: back(2), orders: 3 }, { day: back(1), orders: 1 }] };
      if (/FROM orders/.test(sql)) return { results: [{ created_at: new Date().toISOString() }] };
      if (/FROM bio_daily/.test(sql)) return { results: [...stored].map(([day, summary]) => ({ day, summary })) };
      return { results: events.filter((e) => e.day >= (args[0] as string)) };
    } }) }),
    batch: async (stmts: { sql: string; args: unknown[] }[]) => { for (const s of stmts) stored.set(s.args[0] as string, s.args[1] as string); return []; },
  };
  const env = { DB, ADMIN_TOKEN: "t" } as never;
  const res = await onRequestGet({ request: new Request("https://x/api/admin/bio?days=30", { headers: { Authorization: "Bearer t" } }), env } as never);
  assert.equal(res.status, 200);
  const d = (await res.json()) as any;
  const rawReads = seen.filter((s) => /FROM bio_events WHERE/.test(s.sql));
  assert.equal(rawReads.length, 1);
  assert.equal(rawReads[0].args[0], back(1)); // from the first finished day without a summary, not from the start
  assert.ok(stored.has(back(1)) && !stored.has(today)); // yesterday saved, today never saved
  assert.deepEqual(JSON.parse(stored.get(back(1))!), { views: 1, visitors: 1, clickers: 1, guide: 1, links: { shop: [1, 1] }, sources: { instagram: 1 }, campaigns: {}, countries: { AU: 1 } });
  // totals are the days added up: 7 (stored) + 1 (yesterday) + 4 (today)
  assert.deepEqual({ visitors: d.total.visitors, views: d.total.views, etsyClickers: d.total.etsyClickers, etsyRate: d.total.etsyRate }, { visitors: 12, views: 15, etsyClickers: 5, etsyRate: 5 / 12 });
  assert.deepEqual(d.links, [{ target: "shop", clicks: 5, people: 4 }, { target: "tiktok", clicks: 1, people: 1 }, { target: "etsy-14", clicks: 1, people: 1 }, { target: "instagram", clicks: 1, people: 1 }]);
  assert.deepEqual(d.daily, [{ day: back(2), visitors: 7, etsy: 1, clickers: 2, sales: 3, salesEtsy: 3, salesShop: 0 }, { day: back(1), visitors: 1, etsy: 1, clickers: 1, sales: 1, salesEtsy: 1, salesShop: 0 }, { day: today, visitors: 4, etsy: 3, clickers: 3, sales: 1, salesEtsy: 0, salesShop: 1 }]);
  assert.deepEqual(d.sources, [{ source: "instagram", visitors: 11 }, { source: "tiktok", visitors: 1 }]);
  assert.deepEqual(d.campaigns, [{ campaign: "story", visitors: 1, etsy: 1 }]);
  assert.deepEqual(d.countries, [{ country: "JP", visitors: 7 }, { country: "AU", visitors: 4 }, { country: "?", visitors: 1 }]);
  assert.equal(d.posts[0].visitors, 4); assert.equal(d.posts[0].etsy, 3); assert.equal(d.posts[0].etsyPer1k, 3);

  // Sales: Etsy day totals plus this shop's orders, by day, in the range and in each post's window.
  assert.deepEqual(d.total.sales, { etsy: 4, shop: 1, all: 5 });
  assert.equal(d.total.salesPerTap, 1);
  assert.deepEqual(d.daily.map((x: any) => x.sales), [3, 1, 1]);
  assert.equal(d.posts[0].sales, 1);
  assert.equal(d.etsyThrough, back(1));

  // A second load the same day: yesterday is now stored, so only today's visits are read.
  seen.length = 0;
  await onRequestGet({ request: new Request("https://x/api/admin/bio?days=30&fresh=1", { headers: { Authorization: "Bearer t" } }), env } as never);
  assert.equal(seen.filter((s) => /FROM bio_events WHERE/.test(s.sql))[0].args[0], today);
});
