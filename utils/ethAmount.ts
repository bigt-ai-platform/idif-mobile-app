/**
 * Pure BIG → EUR → ETH conversion helpers used by the pledge sheet and the
 * Ethereum transfer verifier. Mirrors idif-backend/src/rates.ts.
 */
import { EUR_PER_BIG } from '@/constants/config';

export function eurForBig(amountBig: number, eurPerBig = EUR_PER_BIG): number {
  if (
    !Number.isFinite(amountBig) ||
    !Number.isFinite(eurPerBig) ||
    amountBig <= 0 ||
    eurPerBig <= 0
  ) {
    return 0;
  }
  return amountBig * eurPerBig;
}

export function centsForBig(amountBig: number, eurPerBig = EUR_PER_BIG): number {
  return Math.round(eurForBig(amountBig, eurPerBig) * 100);
}

/** Convert EUR cents to CNY cents at the supplied EUR→CNY rate. */
export function cnyCentsForEurCents(eurCents: number, cnyPerEur: number): number {
  if (
    !Number.isFinite(eurCents) ||
    !Number.isFinite(cnyPerEur) ||
    eurCents <= 0 ||
    cnyPerEur <= 0
  ) {
    return 0;
  }
  return Math.round(eurCents * cnyPerEur);
}

/** IDIF platform fee in minor units (paid by the campaign receiver). */
export function platformFeeCents(amountCents: number, feeBps: number): number {
  if (!Number.isFinite(amountCents) || amountCents <= 0) return 0;
  if (!Number.isFinite(feeBps) || feeBps <= 0) return 0;
  return Math.round((amountCents * feeBps) / 10_000);
}

/** Stripe processing fee estimate paid by the campaign receiver. */
export function stripeFeeCents(
  amountCents: number,
  feeBps: number,
  fixedCents: number,
): number {
  if (!Number.isFinite(amountCents) || amountCents <= 0) return 0;
  const bps = Number.isFinite(feeBps) && feeBps > 0 ? feeBps : 0;
  const fixed = Number.isFinite(fixedCents) && fixedCents > 0 ? fixedCents : 0;
  return Math.min(amountCents, Math.max(0, Math.ceil((amountCents * bps) / 10_000) + fixed));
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

/** ETH amount for a EUR value, rounded up to 6 decimals (what the payer sends). */
export function ethAmountForEur(eur: number, eurPerEth: number): string {
  if (!Number.isFinite(eur) || !Number.isFinite(eurPerEth) || eur <= 0 || eurPerEth <= 0) {
    return '0';
  }
  const eth = eur / eurPerEth;
  const micro = Math.ceil(eth * 1e6 - 1e-9);
  return (micro / 1e6).toFixed(6).replace(/\.?0+$/, '');
}

export function ethAmountForBig(
  amountBig: number,
  eurPerEth: number,
  eurPerBig = EUR_PER_BIG,
): string {
  return ethAmountForEur(eurForBig(amountBig, eurPerBig), eurPerEth);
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
