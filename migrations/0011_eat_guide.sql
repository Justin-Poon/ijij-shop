-- Eat, shop, do (the second guide, 31 Dec): what each order includes. Every older order is the main guide without it.
ALTER TABLE orders ADD COLUMN has_guide INTEGER NOT NULL DEFAULT 1;
ALTER TABLE orders ADD COLUMN has_eat INTEGER NOT NULL DEFAULT 0;
