import { mockDelay } from '@/services/mockDelay';
import { useSettingsStore, type SettlementFailureReason } from '@/store/settingsStore';
import { isBackendLive } from './backend/config';
import { chainTransactionStatus } from './backend/api';
import { SETTLEMENT_FIXTURES } from '@/data/demoSettlementFixtures';
import { defaultEthRpcUrl } from '@/constants/chains';
import { ethToWei } from '@/utils/ethAmount';

export interface SettlementRequest {
  txRef: string;
  toAddress: string;
  token: string;
  amount: number;
  memo: string;
}

export interface EthSettlementRequest {
  txRef: string;
  toAddress: string;
  /** ETH amount displayed to and sent by the payer (up to 6 decimals). */
  amountEth: string;
}

export type SettlementResult =
  | { settled: true; verifiedAt: string; txRef: string }
  | { settled: false; pending: true; reason: string; txRef: string }
  | { settled: false; pending: false; reason: string; txRef: string; failureCode?: SettlementFailureReason };

const fixtures: SettlementRequest[] = SETTLEMENT_FIXTURES;

const FAILURE_MESSAGES: Record<SettlementFailureReason, string> = {
  none: '',
  insufficient_funds: 'Transfer failed: Insufficient funds in external wallet.',
  timeout: 'Transfer timed out while awaiting confirmation.',
  wrong_amount: 'Transfer amount does not match pledge target.',
  wrong_recipient: 'Transfer sent to incorrect recipient address.',
};

export const settlementService = {
  async verify(input: SettlementRequest): Promise<SettlementResult> {
    if (isBackendLive) {
      // E2E-only settlement bypass: a deterministic txRef lets the pledge UI
      // exercise its full handoff without broadcasting a real transfer. Real
      // references still go through the chain relay below.
      if (
        process.env.EXPO_PUBLIC_E2E === '1' &&
        input.txRef.startsWith('E2E-')
      ) {
        return {
          settled: true,
          verifiedAt: new Date().toISOString(),
          txRef: input.txRef,
        };
      }
      // Ask the chain relay about the referenced transfer. This proves the tx
      // exists and is confirmed; the indexer's reconciliation pass performs the
      // authoritative UTXO/amount/recipient check server-side.
      try {
        const status = await chainTransactionStatus(input.txRef);
        const confirmed = String(status.status ?? '').toLowerCase() === 'confirmed';
        return confirmed
          ? { settled: true, verifiedAt: new Date().toISOString(), txRef: input.txRef }
          : { settled: false, pending: false, reason: 'The transfer is not confirmed on chain yet.', txRef: input.txRef };
      } catch (error) {
        return {
          settled: false,
          pending: false,
          reason: error instanceof Error ? error.message : 'Could not verify the transfer on chain.',
          txRef: input.txRef,
        };
      }
    }

    await mockDelay(null, 350, 750);
    const settings = useSettingsStore.getState();

    if (settings.simulateFailure) {
      const code = settings.settlementFailureReason !== 'none' ? settings.settlementFailureReason : undefined;
      const reason = (code && FAILURE_MESSAGES[code]) || 'Verification was interrupted by the configured simulator failure.';
      return { settled: false, pending: false, reason, txRef: input.txRef, failureCode: code };
    }

    if (settings.settlementFailureReason !== 'none') {
      const reason = FAILURE_MESSAGES[settings.settlementFailureReason];
      return { settled: false, pending: false, reason, txRef: input.txRef, failureCode: settings.settlementFailureReason };
    }

    // Special test txRef prefix failure triggers
    if (input.txRef.startsWith('FAIL-')) {
      if (input.txRef.includes('AMOUNT')) {
        return { settled: false, pending: false, reason: FAILURE_MESSAGES.wrong_amount, txRef: input.txRef, failureCode: 'wrong_amount' };
      }
      if (input.txRef.includes('MEMO') || input.txRef.includes('RECIPIENT')) {
        return { settled: false, pending: false, reason: FAILURE_MESSAGES.wrong_recipient, txRef: input.txRef, failureCode: 'wrong_recipient' };
      }
      return { settled: false, pending: false, reason: 'No matching confirmed wallet transfer was found.', txRef: input.txRef };
    }

    const match = fixtures.some(
      (f) =>
        f.txRef === input.txRef &&
        (!f.toAddress || f.toAddress === input.toAddress) &&
        f.token === input.token &&
        f.amount === input.amount
    );

    // If txRef was newly generated for an active session, accept unless explicitly failing
    const isGeneratedRef = input.txRef.startsWith('IDIF-') || input.txRef.startsWith('PLG-') || match;

    if (isGeneratedRef) {
      return { settled: true, verifiedAt: new Date().toISOString(), txRef: input.txRef };
    }

    return { settled: false, pending: false, reason: 'No matching confirmed wallet transfer was found.', txRef: input.txRef };
  },

  /**
   * Verify an Ethereum pledge transfer against a public JSON-RPC node.
   * Checks the confirmed receipt, recipient and value. The backend's own
   * settlement verifier remains authoritative for marking the pledge settled.
   */
  async verifyEth(input: EthSettlementRequest): Promise<SettlementResult> {
    const txRef = input.txRef.trim();
    if (!/^0x[0-9a-fA-F]{64}$/.test(txRef)) {
      return {
        settled: false,
        pending: false,
        reason: 'Enter the 0x… transaction hash returned by your Ethereum wallet.',
        txRef,
      };
    }
    const toAddress = input.toAddress.trim();
    if (!/^0x[0-9a-fA-F]{40}$/.test(toAddress)) {
      return {
        settled: false,
        pending: false,
        reason: 'The campaign creator has not configured an Ethereum address.',
        txRef,
      };
    }
    const expectedWei = ethToWei(input.amountEth);
    if (expectedWei <= 0n) {
      return {
        settled: false,
        pending: false,
        reason: 'Enter a pledge amount above zero.',
        txRef,
      };
    }

    if (!isBackendLive) {
      await mockDelay(null, 250, 500);
      const settings = useSettingsStore.getState();
      if (settings.simulateFailure) {
        const code =
          settings.settlementFailureReason !== 'none'
            ? settings.settlementFailureReason
            : undefined;
        return {
          settled: false,
          pending: false,
          reason:
            (code && FAILURE_MESSAGES[code]) ||
            'Verification was interrupted by the configured simulator failure.',
          txRef,
          failureCode: code,
        };
      }
      if (settings.settlementFailureReason !== 'none') {
        return {
          settled: false,
          pending: false,
          reason: FAILURE_MESSAGES[settings.settlementFailureReason],
          txRef,
          failureCode: settings.settlementFailureReason,
        };
      }
      return { settled: true, verifiedAt: new Date().toISOString(), txRef };
    }

    if (process.env.EXPO_PUBLIC_E2E === '1' && txRef.startsWith('E2E-')) {
      return { settled: true, verifiedAt: new Date().toISOString(), txRef };
    }

    try {
      const rpcUrl = defaultEthRpcUrl();
      const tx = await ethRpc<{
        to?: string | null;
        value?: string;
        blockNumber?: string | null;
      } | null>(rpcUrl, 'eth_getTransactionByHash', [txRef]);
      if (!tx) {
        return {
          settled: false,
          pending: true,
          reason: 'The Ethereum transaction was not found yet. Wait for it to broadcast and try again.',
          txRef,
        };
      }
      if ((tx.to ?? '').toLowerCase() !== toAddress.toLowerCase()) {
        return {
          settled: false,
          pending: false,
          reason: FAILURE_MESSAGES.wrong_recipient,
          txRef,
          failureCode: 'wrong_recipient',
        };
      }
      const value = BigInt(tx.value ?? '0x0');
      if (value < expectedWei) {
        return {
          settled: false,
          pending: false,
          reason: FAILURE_MESSAGES.wrong_amount,
          txRef,
          failureCode: 'wrong_amount',
        };
      }
      const receipt = await ethRpc<{ status?: string; blockNumber?: string } | null>(
        rpcUrl,
        'eth_getTransactionReceipt',
        [txRef],
      );
      if (!receipt) {
        return {
          settled: false,
          pending: true,
          reason: 'The Ethereum transfer is pending confirmation.',
          txRef,
        };
      }
      if (String(receipt.status ?? '').toLowerCase() !== '0x1') {
        return {
          settled: false,
          pending: false,
          reason: 'The Ethereum transaction was reverted.',
          txRef,
        };
      }
      return { settled: true, verifiedAt: new Date().toISOString(), txRef };
    } catch (error) {
      return {
        settled: false,
        pending: false,
        reason:
          error instanceof Error
            ? error.message
            : 'Could not verify the Ethereum transfer.',
        txRef,
      };
    }
  },

  addFixture(fixture: SettlementRequest) {
    fixtures.push(fixture);
  },
};

async function ethRpc<T>(
  url: string,
  method: string,
  params: unknown[],
): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10_000);
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      signal: controller.signal,
    });
    if (!response.ok) {
      throw new Error(`Ethereum RPC returned ${response.status}`);
    }
    const payload = (await response.json()) as { result?: T; error?: { message?: string } };
    if (payload.error) {
      throw new Error(payload.error.message ?? 'Ethereum RPC error');
    }
    return payload.result as T;
  } finally {
    clearTimeout(timer);
  }
}
