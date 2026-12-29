-- Stripe Checkout payment method for campaign pledges: card (default),
-- alipay (CNY) or wechat_pay (CNY). Existing pending card intents keep the
-- default.

ALTER TABLE stripe_pledge_intents
  ADD COLUMN IF NOT EXISTS method TEXT NOT NULL DEFAULT 'card';
