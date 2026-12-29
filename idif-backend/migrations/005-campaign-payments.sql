-- Campaign payment methods: ETH receive address and Stripe card pledges.
--
-- 001 is already applied on existing deployments, so schema changes that must
-- reach those databases live here as well. 001 keeps the same definitions for
-- fresh installs.

ALTER TABLE campaigns ADD COLUMN IF NOT EXISTS receive_eth_address TEXT;

CREATE TABLE IF NOT EXISTS stripe_pledge_intents (
  id                  TEXT PRIMARY KEY,
  campaign_id         TEXT NOT NULL,
  backer_hash         CHAR(64) NOT NULL,
  backer_did          TEXT NOT NULL,
  amount              NUMERIC(20,2) NOT NULL,
  currency            TEXT NOT NULL DEFAULT 'BIG',
  fiat_currency       TEXT NOT NULL DEFAULT 'usd',
  amount_cents        INTEGER NOT NULL,
  fee_cents           INTEGER NOT NULL DEFAULT 0,
  total_cents         INTEGER NOT NULL,
  anon                BOOLEAN NOT NULL DEFAULT false,
  units               BIGINT,
  status              TEXT NOT NULL DEFAULT 'pending',
  checkout_session_id TEXT,
  checkout_url        TEXT,
  payment_intent_id   TEXT,
  tx_ref              TEXT NOT NULL UNIQUE,
  paid_at             TIMESTAMPTZ,
  expires_at          TIMESTAMPTZ NOT NULL,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS stripe_pledge_intents_backer_idx
  ON stripe_pledge_intents (campaign_id, backer_hash, status, created_at DESC);
CREATE INDEX IF NOT EXISTS stripe_pledge_intents_payment_idx
  ON stripe_pledge_intents (payment_intent_id);
