import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DEFAULT_PLATFORM_FEE_BPS,
  PLATFORM_FEE_SETTING_KEY,
  parsePlatformFeeBps,
  platformFeeBpsFromEnv,
  platformFeeCents,
  resolvePlatformFee,
  stripeProcessingFeeCents,
} from './platformFees.ts';

function storeWith(value: string | null): { platformSetting(key: string): Promise<string | null> } {
  return {
    platformSetting: async (key) => (key === PLATFORM_FEE_SETTING_KEY ? value : null),
  };
}

test('parses and bounds platform fee basis points', () => {
  assert.equal(parsePlatformFeeBps('300'), 300);
  assert.equal(parsePlatformFeeBps(0), 0);
  assert.equal(parsePlatformFeeBps(9999), 9999);
  assert.equal(parsePlatformFeeBps(10000), null);
  assert.equal(parsePlatformFeeBps(-1), null);
  assert.equal(parsePlatformFeeBps('nope'), null);
});

test('environment default falls back to 300 bps and supports the legacy name', () => {
  assert.equal(platformFeeBpsFromEnv({} as NodeJS.ProcessEnv), DEFAULT_PLATFORM_FEE_BPS);
  assert.equal(
    platformFeeBpsFromEnv({ IDIF_PLATFORM_FEE_BPS: '250' } as NodeJS.ProcessEnv),
    250,
  );
  assert.equal(platformFeeBpsFromEnv({ PLATFORM_FEE_BPS: '400' } as NodeJS.ProcessEnv), 400);
  assert.equal(
    platformFeeBpsFromEnv({ IDIF_PLATFORM_FEE_BPS: 'bad' } as NodeJS.ProcessEnv),
    DEFAULT_PLATFORM_FEE_BPS,
  );
});

test('admin database override wins over the environment default', async () => {
  const db = await resolvePlatformFee(storeWith('450'), {
    IDIF_PLATFORM_FEE_BPS: '300',
  } as NodeJS.ProcessEnv);
  assert.deepEqual(db, { bps: 450, percent: 4.5, source: 'database' });

  const env = await resolvePlatformFee(storeWith(null), {
    IDIF_PLATFORM_FEE_BPS: '250',
  } as NodeJS.ProcessEnv);
  assert.deepEqual(env, { bps: 250, percent: 2.5, source: 'environment' });

  const broken = await resolvePlatformFee(storeWith('bad'), {
    IDIF_PLATFORM_FEE_BPS: '250',
  } as NodeJS.ProcessEnv);
  assert.deepEqual(broken, { bps: 250, percent: 2.5, source: 'environment' });
});

test('computes receiver-paid platform and Stripe fees in minor units', () => {
  assert.equal(platformFeeCents(5000, 300), 150);
  assert.equal(platformFeeCents(5000, 0), 0);
  assert.equal(platformFeeCents(0, 300), 0);
  assert.equal(stripeProcessingFeeCents(5000, 300, 25), 175);
  assert.equal(stripeProcessingFeeCents(100, 300, 25), 28);
  assert.equal(stripeProcessingFeeCents(0, 300, 25), 0);
});
