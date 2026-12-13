-- 202612111300_Tax_Inclusive_Prices.sql - the owner chooses whether service prices already INCLUDE the tax (the
-- customer pays the shelf price; the tax is the part inside it) or the tax is ADDED on top (old behaviour, default).
-- Versioned with the rate: each tax_rates row says how its rate is applied. Each order line keeps a snapshot, so a
-- later change never touches open or paid orders. line_total_fils stays the NET amount (before tax) in both cases:
--   added:    tax = round(gross x rate / 100),          net = gross,       customer pays net + tax
--   included: tax = round(gross x rate / (100 + rate)), net = gross - tax, customer pays gross
ALTER TABLE app.tax_rates ADD COLUMN IF NOT EXISTS prices_include_tax boolean NOT NULL DEFAULT false;
ALTER TABLE app.order_items ADD COLUMN IF NOT EXISTS tax_included boolean NOT NULL DEFAULT false;
