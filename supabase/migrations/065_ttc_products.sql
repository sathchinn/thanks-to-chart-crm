-- 065: product catalogue (currency preserved per product; historical payments keep their own amount/currency).
CREATE TABLE IF NOT EXISTS ttc_product (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  sku TEXT NOT NULL CHECK (sku ~ '^[A-Za-z0-9._-]{1,40}$'),
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  description TEXT CHECK (length(description) <= 500),
  kind TEXT NOT NULL DEFAULT 'subscription' CHECK (kind IN ('trial','subscription','training','other')),
  amount_minor BIGINT NOT NULL CHECK (amount_minor > 0),
  tax_minor BIGINT NOT NULL DEFAULT 0 CHECK (tax_minor >= 0),
  currency TEXT NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  duration_days INTEGER CHECK (duration_days IS NULL OR duration_days > 0),
  active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (account_id, sku)
);
ALTER TABLE ttc_product ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS ttc_product_select ON ttc_product;
CREATE POLICY ttc_product_select ON ttc_product FOR SELECT USING (is_account_member(account_id, 'agent'));
-- Products are never hard-deleted once referenced: deactivate instead (history stays intact).
ALTER TABLE ttc_payment ADD COLUMN IF NOT EXISTS product_id UUID REFERENCES ttc_product(id) ON DELETE RESTRICT;
CREATE INDEX IF NOT EXISTS idx_ttc_payment_product ON ttc_payment (product_id) WHERE product_id IS NOT NULL;

-- Action queue ordering: priority sorted alphabetically puts 'high' last; use a numeric rank instead.
ALTER TABLE ttc_action_item ADD COLUMN IF NOT EXISTS priority_rank SMALLINT
  GENERATED ALWAYS AS (CASE priority WHEN 'urgent' THEN 4 WHEN 'high' THEN 3 WHEN 'normal' THEN 2 ELSE 1 END) STORED;
