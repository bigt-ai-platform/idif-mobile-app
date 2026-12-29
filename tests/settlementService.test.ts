import { settlementService } from '@/services/settlementService';
import { useSettingsStore } from '@/store/settingsStore';
describe('settlementService fixtures', () => {
  it('verifies an exact fixture transaction', async () => {
    await expect(settlementService.verify({ txRef: 'TALIA-BIG-5000-VERIFIED', toAddress: 'did:idif:ada-okoye', token: 'BIG', amount: 5000, memo: 'AquaLoop campaign pledge' })).resolves.toMatchObject({ settled: true });
  });
  it('returns unsettled when simulator failure is enabled', async () => {
    useSettingsStore.setState({ simulateFailure: true });
    await expect(settlementService.verify({ txRef: 'TALIA-BIG-5000-VERIFIED', toAddress: 'did:idif:ada-okoye', token: 'BIG', amount: 5000, memo: 'AquaLoop campaign pledge' })).resolves.toMatchObject({ settled: false });
    useSettingsStore.setState({ simulateFailure: false });
  });
  it('does not verify an unknown transaction reference', async () => {
    await expect(settlementService.verify({ txRef: 'not-found', toAddress: 'did:idif:ada-okoye', token: 'BIG', amount: 5000, memo: 'AquaLoop campaign pledge' })).resolves.toMatchObject({ settled: false });
  });
});

describe('settlementService Ethereum verification', () => {
  const hash = `0x${'a'.repeat(64)}`;
  const address = '0x7A3f9b2D1e4C8f6a0B5d7E9c1F3a5B7d9C1e3F5a';

  afterEach(() => {
    useSettingsStore.setState({ simulateFailure: false, settlementFailureReason: 'none' });
  });

  it('accepts a well-formed hash in mock mode', async () => {
    await expect(
      settlementService.verifyEth({ txRef: hash, toAddress: address, amountEth: '0.01' }),
    ).resolves.toMatchObject({ settled: true });
  });

  it('rejects a malformed hash or missing ETH address', async () => {
    await expect(
      settlementService.verifyEth({ txRef: 'nope', toAddress: address, amountEth: '0.01' }),
    ).resolves.toMatchObject({ settled: false });
    await expect(
      settlementService.verifyEth({ txRef: hash, toAddress: 'did:key:big', amountEth: '0.01' }),
    ).resolves.toMatchObject({ settled: false });
  });

  it('honors the settlement failure simulator', async () => {
    useSettingsStore.setState({ settlementFailureReason: 'wrong_amount' });
    const res = await settlementService.verifyEth({
      txRef: hash,
      toAddress: address,
      amountEth: '0.01',
    });
    expect(res.settled).toBe(false);
  });
});
