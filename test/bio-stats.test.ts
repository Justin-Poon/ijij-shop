import { test } from "node:test";
import assert from "node:assert/strict";
import { onRequestGet } from "../functions/api/admin/bio.ts";
import { melbourneDay } from "../src/analytics.ts";

// The bio stats are counted in code from one read of the events (so a page load costs one pass over the table, not 35).
test("bio stats: one events query, and the counts add up", async () => {
  const today = melbourneDay(new Date());
  const ev = (id: number, kind: string, target: string | null, visitor: string | null, o: Record<string, unknown> = {}) =>
    ({ id, day: today, kind, target, source: "instagram", campaign: null, visitor, country: "AU", ...o });
  const events = [
    ev(1, "view", null, "a"), ev(2, "view", null, "a"), ev(3, "view", null, "b", { source: "tiktok", country: null }), ev(4, "view", null, null),
    ev(5, "click", "shop", "a"), ev(6, "click", "shop", "a"), ev(7, "click", "etsy-14", "b"), ev(8, "click", "instagram", "b"),
    ev(9, "view", null, "c", { campaign: "story" }), ev(10, "click", "shop", "c", { campaign: "story" }),
  ];
  const seen: string[] = [];
  const DB = { prepare: (sql: string) => ({ bind: () => ({ all: async () => {
    seen.push(sql);
    if (/MIN\(day\)/.test(sql)) return { results: [{ day: today }] };
    if (/FROM bio_posts/.test(sql)) return { results: [{ id: 1, day: today, title: "A post", platform: "instagram", views: 1000, studio_id: null }] };
    return { results: events };
  } }) }) };
  const env = { DB, ADMIN_TOKEN: "t" } as never;
  const res = await onRequestGet({ request: new Request("https://x/api/admin/bio?days=30", { headers: { Authorization: "Bearer t" } }), env } as never);
  assert.equal(res.status, 200);
  const d = (await res.json()) as any;
  assert.equal(seen.filter((s) => /FROM bio_events/.test(s)).length, 2); // the first-day lookup + the one read
  assert.deepEqual(d.total, { visitors: 4, views: 5, etsyClickers: 3, etsyRate: 0.75 });
  assert.deepEqual(d.links, [{ target: "shop", clicks: 3, people: 2 }, { target: "etsy-14", clicks: 1, people: 1 }, { target: "instagram", clicks: 1, people: 1 }]);
  assert.deepEqual(d.daily.at(-1), { day: today, visitors: 4, etsy: 3, clickers: 3 });
  assert.deepEqual(d.sources, [{ source: "instagram", visitors: 3 }, { source: "tiktok", visitors: 1 }]);
  assert.deepEqual(d.campaigns, [{ campaign: "story", visitors: 1, etsy: 1 }]);
  assert.deepEqual(d.countries, [{ country: "AU", visitors: 3 }, { country: "?", visitors: 1 }]);
  assert.equal(d.posts[0].visitors, 4); assert.equal(d.posts[0].etsy, 3); assert.equal(d.posts[0].etsyPer1k, 3);
});
