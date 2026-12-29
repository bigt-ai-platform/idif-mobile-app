import {
  centsForBig,
  cnyCentsForUsdCents,
  ethAmountForBig,
  ethAmountForUsd,
  ethereumPaymentUri,
  ethToWei,
  grossUpChargeCents,
  usdForBig,
} from '@/utils/ethAmount';

describe('ETH and card amount helpers', () => {
  it('converts a BIG pledge to USD and cents', () => {
    expect(usdForBig(100)).toBe(1);
    expect(centsForBig(100)).toBe(100);
    expect(cnyCentsForUsdCents(100, 7.2)).toBe(720);
    expect(cnyCentsForUsdCents(0, 7.2)).toBe(0);
    expect(usdForBig(0)).toBe(0);
  });

  it('grosses up the Stripe fee like the backend', () => {
    expect(grossUpChargeCents(5000, 300, 25)).toBe(5181);
    expect(grossUpChargeCents(5000, 0, 0)).toBe(5000);
    expect(grossUpChargeCents(0, 300, 25)).toBe(0);
  });

  it('quotes ETH rounded up to 6 decimals', () => {
    expect(ethAmountForUsd(50, 3000)).toBe('0.016667');
    expect(ethAmountForBig(100, 3000)).toBe('0.000334');
    expect(ethAmountForUsd(3000, 3000)).toBe('1');
    expect(ethAmountForUsd(0, 3000)).toBe('0');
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
