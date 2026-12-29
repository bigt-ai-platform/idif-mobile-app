/**
 * USD pricing helpers for campaign payments.
 *
 * Campaigns are denominated in BIG; card (Stripe) and ETH payments are quoted
 * from the same USD value so the campaign's raised total stays in one unit.
 */
import { USD_PER_BIG } from './pricing.ts';

export { USD_PER_BIG };

const DEFAULT_USD_PER_ETH = 3000;
const DEFAULT_CNY_PER_USD = 7.2;
const RATE_TTL_MS = 60_000;

interface CachedRate {
  value: number;
  expiresAt: number;
}

let cachedEthUsd: CachedRate | null = null;
let cachedCnyPerUsd: CachedRate | null = null;

/** Pure parser for the Coinbase spot-price payload. */
export function parseEthUsdSpot(body: unknown): number | null {
  const amount = (body as { data?: { amount?: unknown } } | null)?.data?.amount;
  const value = typeof amount === 'string' ? Number(amount) : typeof amount === 'number' ? amount : NaN;
  return Number.isFinite(value) && value > 0 ? value : null;
}

/** Pure parser for the Frankfurter USD→CNY payload. */
export function parseCnyPerUsdSpot(body: unknown): number | null {
  const rate = (body as { rates?: { CNY?: unknown } } | null)?.rates?.CNY;
  const value = typeof rate === 'string' ? Number(rate) : typeof rate === 'number' ? rate : NaN;
  return Number.isFinite(value) && value > 0 ? value : null;
}

export interface EthRateOptions {
  env?: NodeJS.ProcessEnv;
  fetchImpl?: typeof fetch;
  now?: () => number;
}

/**
 * USD value of 1 ETH. A configured `USD_PER_ETH` wins (operators who want a
 * fixed quote); otherwise the Coinbase spot price is cached for a minute and
 * falls back to the last known / default rate when offline.
 */
export async function usdPerEth(options: EthRateOptions = {}): Promise<number> {
  const env = options.env ?? process.env;
  const fixed = Number(env.USD_PER_ETH ?? '');
  if (Number.isFinite(fixed) && fixed > 0) return fixed;
  const now = (options.now ?? Date.now)();
  if (cachedEthUsd && cachedEthUsd.expiresAt > now) return cachedEthUsd.value;
  const fetchImpl = options.fetchImpl ?? fetch;
  try {
    const res = await fetchImpl('https://api.coinbase.com/v2/prices/ETH-USD/spot', {
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(5_000),
    });
    if (res.ok) {
      const value = parseEthUsdSpot(await res.json());
      if (value) {
        cachedEthUsd = { value, expiresAt: now + RATE_TTL_MS };
        return value;
      }
    }
  } catch {
    // Offline: keep the last cached rate or fall back below.
  }
  return cachedEthUsd?.value ?? (Number(env.USD_PER_ETH_FALLBACK ?? '') || DEFAULT_USD_PER_ETH);
}

export interface CnyRateOptions extends EthRateOptions {}

/**
 * CNY per USD for Stripe Alipay / WeChat Pay Checkout. A fixed
 * `CNY_PER_USD` override wins; otherwise a cached spot rate is used with the
 * `CNY_PER_USD_FALLBACK` / default fallback when offline.
 */
export async function cnyPerUsd(options: CnyRateOptions = {}): Promise<number> {
  const env = options.env ?? process.env;
  const fixed = Number(env.CNY_PER_USD ?? '');
  if (Number.isFinite(fixed) && fixed > 0) return fixed;
  const now = (options.now ?? Date.now)();
  if (cachedCnyPerUsd && cachedCnyPerUsd.expiresAt > now) return cachedCnyPerUsd.value;
  const fetchImpl = options.fetchImpl ?? fetch;
  try {
    const res = await fetchImpl('https://api.frankfurter.app/latest?from=USD&to=CNY', {
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(5_000),
    });
    if (res.ok) {
      const value = parseCnyPerUsdSpot(await res.json());
      if (value) {
        cachedCnyPerUsd = { value, expiresAt: now + RATE_TTL_MS };
        return value;
      }
    }
  } catch {
    // Offline: keep the last cached rate or fall back below.
  }
  return cachedCnyPerUsd?.value ?? (Number(env.CNY_PER_USD_FALLBACK ?? '') || DEFAULT_CNY_PER_USD);
}

/** Reset the in-module rate cache (tests). */
export function resetEthRateCache(): void {
  cachedEthUsd = null;
  cachedCnyPerUsd = null;
}

/** USD value of a BIG amount (campaign currency → fiat). */
export function usdForBig(amountBig: number, usdPerBig = USD_PER_BIG): number {
  if (!Number.isFinite(amountBig) || !Number.isFinite(usdPerBig) || amountBig <= 0 || usdPerBig <= 0) {
    return 0;
  }
  return amountBig * usdPerBig;
}

/** Fiat cents for a BIG amount, rounded to the nearest cent. */
export function centsForBig(amountBig: number, usdPerBig = USD_PER_BIG): number {
  return Math.round(usdForBig(amountBig, usdPerBig) * 100);
}

/** Convert USD cents to CNY cents at the supplied FX rate. */
export function cnyCentsForUsdCents(usdCents: number, cnyPerUsdRate: number): number {
  if (
    !Number.isFinite(usdCents) ||
    !Number.isFinite(cnyPerUsdRate) ||
    usdCents <= 0 ||
    cnyPerUsdRate <= 0
  ) {
    return 0;
  }
  return Math.round(usdCents * cnyPerUsdRate);
}

/** ETH amount for a USD value, rounded up to 6 decimals (what the payer sends). */
export function ethAmountForUsd(usd: number, ethUsd: number): string {
  if (!Number.isFinite(usd) || !Number.isFinite(ethUsd) || usd <= 0 || ethUsd <= 0) return '0';
  const eth = usd / ethUsd;
  const micro = Math.ceil(eth * 1e6 - 1e-9);
  return (micro / 1e6).toFixed(6).replace(/\.?0+$/, '');
}

/** ETH amount for a BIG pledge at the current rates. */
export function ethAmountForBig(
  amountBig: number,
  ethUsd: number,
  usdPerBig = USD_PER_BIG,
): string {
  return ethAmountForUsd(usdForBig(amountBig, usdPerBig), ethUsd);
}
