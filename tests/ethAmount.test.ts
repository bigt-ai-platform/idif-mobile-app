import {
  centsForBig,
  cnyCentsForEurCents,
  ethAmountForBig,
  ethAmountForEur,
  ethereumPaymentUri,
  ethToWei,
  grossUpChargeCents,
  platformFeeCents,
  stripeFeeCents,
  eurForBig,
} from '@/utils/ethAmount';

describe('ETH and card amount helpers', () => {
  it('converts a BIG pledge to EUR and cents', () => {
    expect(eurForBig(100)).toBe(1);
    expect(centsForBig(100)).toBe(100);
    expect(cnyCentsForEurCents(100, 7.8)).toBe(780);
    expect(cnyCentsForEurCents(0, 7.8)).toBe(0);
    expect(eurForBig(0)).toBe(0);
  });

  it('computes receiver-paid platform and Stripe fees like the backend', () => {
    expect(platformFeeCents(5000, 300)).toBe(150);
    expect(platformFeeCents(5000, 0)).toBe(0);
    expect(stripeFeeCents(5000, 300, 25)).toBe(175);
    expect(stripeFeeCents(0, 300, 25)).toBe(0);
  });

  it('keeps the legacy Stripe gross-up helper available', () => {
    expect(grossUpChargeCents(5000, 300, 25)).toBe(5181);
    expect(grossUpChargeCents(5000, 0, 0)).toBe(5000);
    expect(grossUpChargeCents(0, 300, 25)).toBe(0);
  });

  it('quotes ETH rounded up to 6 decimals', () => {
    expect(ethAmountForEur(50, 3000)).toBe('0.016667');
    expect(ethAmountForBig(100, 3000)).toBe('0.000334');
    expect(ethAmountForEur(3000, 3000)).toBe('1');
    expect(ethAmountForEur(0, 3000)).toBe('0');
  });

  it('converts decimal ETH strings to wei without float drift', () => {
    expect(ethToWei('1')).toBe(10n ** 18n);
    expect(ethToWei('0.016667')).toBe(16667000000000000n);
    expect(ethToWei('0.000000000000000001')).toBe(1n);
    expect(ethToWei('nope')).toBe(0n);
  });

  it('builds an EIP-681 payment URI', () => {
    expect(ethereumPaymentUri('0xabc', '1')).toBe(
      'ethereum:0xabc?value=1000000000000000000',
    );
    expect(ethereumPaymentUri('0xabc', '0')).toBe('ethereum:0xabc');
  });
});
