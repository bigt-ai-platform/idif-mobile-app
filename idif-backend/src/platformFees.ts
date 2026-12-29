/**
 * IDIF platform fee configuration.
 *
 * The fee is a percentage of each pledge paid by the campaign receiver (not
 * added on top of the backer's charge). The default comes from the server
 * environment and can be overridden at runtime by an admin through
 * `/admin/platform-fee`; the override is stored in `platform_settings`.
 *
 * `IDIF_PLATFORM_FEE_BPS` (or the legacy `PLATFORM_FEE_BPS`) is basis points:
 * 300 = 3%.
 */

export const DEFAULT_PLATFORM_FEE_BPS = 300;
export const PLATFORM_FEE_SETTING_KEY = 'platform_fee_bps';

export interface PlatformFeeSettingsReader {
  platformSetting(key: string): Promise<string | null>;
}

export function parsePlatformFeeBps(value: unknown): number | null {
  const parsed = typeof value === 'number' ? value : Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 0 || parsed >= 10_000) return null;
  return parsed;
}

/** Environment default (basis points) when no admin override exists. */
export function platformFeeBpsFromEnv(env: NodeJS.ProcessEnv = process.env): number {
  const raw =
    env.IDIF_PLATFORM_FEE_BPS ??
    env.PLATFORM_FEE_BPS ??
    String(DEFAULT_PLATFORM_FEE_BPS);
  return parsePlatformFeeBps(raw) ?? DEFAULT_PLATFORM_FEE_BPS;
}

export interface ResolvedPlatformFee {
  bps: number;
  percent: number;
  source: 'database' | 'environment';
}

/** Admin database override wins; otherwise the environment default applies. */
export async function resolvePlatformFee(
  store: PlatformFeeSettingsReader,
  env: NodeJS.ProcessEnv = process.env,
): Promise<ResolvedPlatformFee> {
  let stored: string | null = null;
  try {
    stored = await store.platformSetting(PLATFORM_FEE_SETTING_KEY);
  } catch {
    stored = null;
  }
  const fromDb = stored === null ? null : parsePlatformFeeBps(stored);
  if (fromDb !== null) {
    return { bps: fromDb, percent: fromDb / 100, source: 'database' };
  }
  const bps = platformFeeBpsFromEnv(env);
  return { bps, percent: bps / 100, source: 'environment' };
}

/** Percentage fee in minor units, rounded to the nearest cent. */
export function platformFeeCents(amountCents: number, feeBps: number): number {
  if (!Number.isFinite(amountCents) || amountCents <= 0) return 0;
  if (!Number.isFinite(feeBps) || feeBps <= 0) return 0;
  return Math.round((amountCents * feeBps) / 10_000);
}

/**
 * Conservative Stripe processing fee estimate paid by the receiver (percent
 * plus fixed amount in the charge currency, capped at the charge).
 */
export function stripeProcessingFeeCents(
  amountCents: number,
  feeBps: number,
  fixedCents: number,
): number {
  if (!Number.isFinite(amountCents) || amountCents <= 0) return 0;
  const bps = Number.isFinite(feeBps) && feeBps > 0 ? feeBps : 0;
  const fixed = Number.isFinite(fixedCents) && fixedCents > 0 ? fixedCents : 0;
  const fee = Math.ceil((amountCents * bps) / 10_000) + fixed;
  return Math.min(amountCents, Math.max(0, fee));
}
