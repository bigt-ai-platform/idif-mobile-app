-- Campaign settlement recipient (wallet address the creator wants pledges sent to).
--
-- 001 is already applied on existing deployments, so schema changes that must
-- reach those databases live here as well. 001 keeps the same definitions for
-- fresh installs.

ALTER TABLE campaigns ADD COLUMN IF NOT EXISTS receive_address TEXT;
