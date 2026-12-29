-- Runtime platform fee configuration editable by admins. The environment
-- (`IDIF_PLATFORM_FEE_BPS`) supplies the default; a row here overrides it.

CREATE TABLE IF NOT EXISTS platform_settings (
  key        TEXT PRIMARY KEY,
  value      TEXT NOT NULL,
  updated_by TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE stripe_pledge_intents
  ADD COLUMN IF NOT EXISTS platform_fee_cents INTEGER NOT NULL DEFAULT 0;
ALTER TABLE stripe_pledge_intents
  ADD COLUMN IF NOT EXISTS platform_fee_bps INTEGER NOT NULL DEFAULT 0;
ALTER TABLE stripe_pledge_intents
  ADD COLUMN IF NOT EXISTS stripe_fee_cents INTEGER NOT NULL DEFAULT 0;
ALTER TABLE stripe_pledge_intents
  ALTER COLUMN fiat_currency SET DEFAULT 'eur';
