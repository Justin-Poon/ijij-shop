-- Orders can now be charged in the buyer's own currency (23 Dec). amount_total / currency are what they paid;
-- amount_usd is the same order in US cents (the list price after any discount), so the stats can still add orders up.
-- NULL on older orders, which were all charged in US dollars.
ALTER TABLE orders ADD COLUMN amount_usd INTEGER;
