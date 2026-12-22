-- Bio link stats, one row per finished day (22 Dec): the day's counts as JSON, so the stats page reads a row a day
-- instead of every visit. Made by functions/api/admin/bio.ts the first time a finished day is asked for.
-- Unique visitors are per day; a total over several days is the days added up (someone who visits on two days counts twice).
CREATE TABLE IF NOT EXISTS bio_daily (
  day     TEXT PRIMARY KEY,   -- YYYY-MM-DD, Melbourne time
  summary TEXT NOT NULL,      -- {views, visitors, clickers, guide, links:{target:[taps,people]}, sources:{}, campaigns:{c:[visitors,guide]}, countries:{}}
  made_at TEXT NOT NULL
);
