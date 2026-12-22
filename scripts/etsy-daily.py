#!/usr/bin/env python3
"""Turn Etsy's "Sold orders" CSV export into per-day totals for the shop database (table etsy_daily).

  python3 scripts/etsy-daily.py EtsySoldOrders2026.csv > etsy-daily.sql
  npx wrangler d1 execute ijij-shop --remote --file etsy-daily.sql     (or paste the statements into the D1 console)

Only day totals leave this script: orders, items and net amount. No buyer details.
"""
import csv, sys, collections, datetime

days = collections.defaultdict(lambda: [0, 0, 0, ""])
for row in csv.DictReader(open(sys.argv[1], encoding="utf-8-sig")):
    day = datetime.datetime.strptime(row["Sale Date"], "%m/%d/%y").date().isoformat()
    d = days[day]
    d[0] += 1
    d[1] += int(row.get("Number of Items") or 1)
    d[2] += round(float(row.get("Order Net") or 0) * 100)
    d[3] = (row.get("Currency") or "AUD").upper()
rows = sorted(days.items())
for i in range(0, len(rows), 80):
    vals = ", ".join(f"('{day}', {o}, {n}, {c}, '{cur}')" for day, (o, n, c, cur) in rows[i:i + 80])
    print(f"INSERT OR REPLACE INTO etsy_daily (day, orders, items, net_cents, currency) VALUES {vals};")
