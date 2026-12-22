-- Etsy sales per day (22 Dec), from Justin's "Sold orders" CSV export, so the bio-link stats can show sales next to visits.
-- Totals only: no buyer names, emails or addresses are stored. Re-import with scripts/etsy-daily.py (it replaces the days in the file).
CREATE TABLE IF NOT EXISTS etsy_daily (
  day       TEXT PRIMARY KEY,     -- YYYY-MM-DD, the sale date as Etsy exports it
  orders    INTEGER NOT NULL,
  items     INTEGER NOT NULL,
  net_cents INTEGER NOT NULL,     -- "Order Net" added up (after Etsy's card fees and discounts)
  currency  TEXT NOT NULL
);
