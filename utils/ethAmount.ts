/**
 * Pure BIG → USD → ETH conversion helpers used by the pledge sheet and the
 * Ethereum transfer verifier. Mirrors idif-backend/src/rates.ts.
 */
import { USD_PER_BIG } from '@/constants/config';

export function usdForBig(amountBig: number, usdPerBig = USD_PER_BIG): number {
  if (
    !Number.isFinite(amountBig) ||
    !Number.isFinite(usdPerBig) ||
    amountBig <= 0 ||
    usdPerBig <= 0
  ) {
    return 0;
  }
  return amountBig * usdPerBig;
}

export function centsForBig(amountBig: number, usdPerBig = USD_PER_BIG): number {
  return Math.round(usdForBig(amountBig, usdPerBig) * 100);
}

/** Convert USD cents to CNY cents at the supplied USD→CNY rate. */
export function cnyCentsForUsdCents(usdCents: number, cnyPerUsd: number): number {
  if (
    !Number.isFinite(usdCents) ||
    !Number.isFinite(cnyPerUsd) ||
    usdCents <= 0 ||
    cnyPerUsd <= 0
  ) {
    return 0;
  }
  return Math.round(usdCents * cnyPerUsd);
}

/** Total card charge in cents after grossing up Stripe's percentage + fixed fee. */
export function grossUpChargeCents(
  amountCents: number,
  feeBps: number,
  feeFixedCents: number,
): number {
  if (!Number.isSafeInteger(amountCents) || amountCents <= 0) return 0;
  const bps = Math.min(9999, Math.max(0, Math.round(feeBps)));
  const fixed = Math.max(0, Math.round(feeFixedCents));
  if (bps === 0 && fixed === 0) return amountCents;
  return Math.ceil(((amountCents + fixed) * 10_000) / (10_000 - bps));
}

/** ETH amount for a USD value, rounded up to 6 decimals (what the payer sends). */
export function ethAmountForUsd(usd: number, ethUsd: number): string {
  if (!Number.isFinite(usd) || !Number.isFinite(ethUsd) || usd <= 0 || ethUsd <= 0) {
    return '0';
  }
  const eth = usd / ethUsd;
  const micro = Math.ceil(eth * 1e6 - 1e-9);
  return (micro / 1e6).toFixed(6).replace(/\.?0+$/, '');
}

export function ethAmountForBig(
  amountBig: number,
  ethUsd: number,
  usdPerBig = USD_PER_BIG,
): string {
  return ethAmountForUsd(usdForBig(amountBig, usdPerBig), ethUsd);
}

/** Convert a decimal ETH string to wei without floating-point rounding. */
export function ethToWei(ethAmount: string | number): bigint {
  const text = String(ethAmount).trim();
  if (!/^\d+(\.\d+)?$/.test(text)) return 0n;
  const [whole, fraction = ''] = text.split('.');
  const padded = (fraction + '0'.repeat(18)).slice(0, 18);
  return BigInt(whole) * 10n ** 18n + BigInt(padded);
}

/** EIP-681 QR/URI for an ETH payment. */
export function ethereumPaymentUri(address: string, ethAmount: string): string {
  const wei = ethToWei(ethAmount);
  return `ethereum:${address}${wei > 0n ? `?value=${wei.toString()}` : ''}`;
}
