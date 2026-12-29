/**
 * EUR pricing helpers for campaign payments.
 *
 * Campaigns are denominated in BIG; card (Stripe), Alipay/WeChat (CNY) and ETH
 * payments are quoted from the same EUR value so the campaign's raised total
 * stays in one unit. 1 BIG = €0.01.
 */
import { EUR_PER_BIG } from './pricing.ts';

export { EUR_PER_BIG };

const DEFAULT_EUR_PER_ETH = 3000;
const DEFAULT_CNY_PER_EUR = 7.8;
const RATE_TTL_MS = 60_000;

interface CachedRate {
  value: number;
  expiresAt: number;
}

let cachedEthUsd: CachedRate | null = null;
let cachedCnyPerUsd: CachedRate | null = null;

/** Pure parser for the Coinbase ETH-EUR spot-price payload. */
export function parseEthEurSpot(body: unknown): number | null {
  const amount = (body as { data?: { amount?: unknown } } | null)?.data?.amount;
  const value = typeof amount === 'string' ? Number(amount) : typeof amount === 'number' ? amount : NaN;
  return Number.isFinite(value) && value > 0 ? value : null;
}

/** Pure parser for the Frankfurter EUR→CNY payload. */
export function parseCnyPerEurSpot(body: unknown): number | null {
  const rate = (body as { rates?: { CNY?: unknown } } | null)?.rates?.CNY;
  const value = typeof rate === 'string' ? Number(rate) : typeof rate === 'number' ? rate : NaN;
  return Number.isFinite(value) && value > 0 ? value : null;
}

export interface RateOptions {
  env?: NodeJS.ProcessEnv;
  fetchImpl?: typeof fetch;
  now?: () => number;
}

/**
 * EUR value of 1 ETH. A configured `EUR_PER_ETH` wins (operators who want a
 * fixed quote); otherwise the Coinbase spot price is cached for a minute and
 * falls back to the last known / default rate when offline.
 */
export async function eurPerEth(options: RateOptions = {}): Promise<number> {
  const env = options.env ?? process.env;
  const fixed = Number(env.EUR_PER_ETH ?? env.USD_PER_ETH ?? '');
  if (Number.isFinite(fixed) && fixed > 0) return fixed;
  const now = (options.now ?? Date.now)();
  if (cachedEthUsd && cachedEthUsd.expiresAt > now) return cachedEthUsd.value;
  const fetchImpl = options.fetchImpl ?? fetch;
  try {
    const res = await fetchImpl('https://api.coinbase.com/v2/prices/ETH-EUR/spot', {
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(5_000),
    });
    if (res.ok) {
      const value = parseEthEurSpot(await res.json());
      if (value) {
        cachedEthUsd = { value, expiresAt: now + RATE_TTL_MS };
        return value;
      }
    }
  } catch {
    // Offline: keep the last cached rate or fall back below.
  }
  return cachedEthUsd?.value ?? (Number(env.EUR_PER_ETH_FALLBACK ?? '') || DEFAULT_EUR_PER_ETH);
}

export interface CnyRateOptions extends RateOptions {}

/**
 * CNY per EUR for Stripe Alipay / WeChat Pay Checkout. A fixed `CNY_PER_EUR`
 * override wins; otherwise a cached spot rate is used with the
 * `CNY_PER_EUR_FALLBACK` / default fallback when offline.
 */
export async function cnyPerEur(options: CnyRateOptions = {}): Promise<number> {
  const env = options.env ?? process.env;
  const fixed = Number(env.CNY_PER_EUR ?? '');
  if (Number.isFinite(fixed) && fixed > 0) return fixed;
  const now = (options.now ?? Date.now)();
  if (cachedCnyPerUsd && cachedCnyPerUsd.expiresAt > now) return cachedCnyPerUsd.value;
  const fetchImpl = options.fetchImpl ?? fetch;
  try {
    const res = await fetchImpl('https://api.frankfurter.app/latest?from=EUR&to=CNY', {
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(5_000),
    });
    if (res.ok) {
      const value = parseCnyPerEurSpot(await res.json());
      if (value) {
        cachedCnyPerUsd = { value, expiresAt: now + RATE_TTL_MS };
        return value;
      }
    }
  } catch {
    // Offline: keep the last cached rate or fall back below.
  }
  return cachedCnyPerUsd?.value ?? (Number(env.CNY_PER_EUR_FALLBACK ?? '') || DEFAULT_CNY_PER_EUR);
}

/** Reset the in-module rate cache (tests). */
export function resetEthRateCache(): void {
  cachedEthUsd = null;
  cachedCnyPerUsd = null;
}

/** EUR value of a BIG amount (campaign currency → fiat). */
export function eurForBig(amountBig: number, eurPerBig = EUR_PER_BIG): number {
  if (!Number.isFinite(amountBig) || !Number.isFinite(eurPerBig) || amountBig <= 0 || eurPerBig <= 0) {
    return 0;
  }
  return amountBig * eurPerBig;
}

/** Fiat cents for a BIG amount, rounded to the nearest cent. */
export function centsForBig(amountBig: number, eurPerBig = EUR_PER_BIG): number {
  return Math.round(eurForBig(amountBig, eurPerBig) * 100);
}

/** Convert EUR cents to CNY cents at the supplied FX rate. */
export function cnyCentsForEurCents(eurCents: number, cnyPerEurRate: number): number {
  if (
    !Number.isFinite(eurCents) ||
    !Number.isFinite(cnyPerEurRate) ||
    eurCents <= 0 ||
    cnyPerEurRate <= 0
  ) {
    return 0;
  }
  return Math.round(eurCents * cnyPerEurRate);
}

/** ETH amount for a EUR value, rounded up to 6 decimals (what the payer sends). */
export function ethAmountForEur(eur: number, eurPerEth: number): string {
  if (!Number.isFinite(eur) || !Number.isFinite(eurPerEth) || eur <= 0 || eurPerEth <= 0) return '0';
  const eth = eur / eurPerEth;
  const micro = Math.ceil(eth * 1e6 - 1e-9);
  return (micro / 1e6).toFixed(6).replace(/\.?0+$/, '');
}

/** ETH amount for a BIG pledge at the current rates. */
export function ethAmountForBig(
  amountBig: number,
  eurPerEthRate: number,
  eurPerBig = EUR_PER_BIG,
): string {
  return ethAmountForEur(eurForBig(amountBig, eurPerBig), eurPerEthRate);
}
