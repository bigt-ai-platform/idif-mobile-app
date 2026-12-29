import { useLedgerStore } from '@/store/ledgerStore';
import { chainService } from './chainService';
import { settlementService, type SettlementRequest, type SettlementResult } from './settlementService';
import { isPastDeadline } from '@/utils/clock';
import type { SignedRecord, CampaignModel } from '@/types/records';
import { isBackendLive } from './backend/config';
import {
  createCampaign as createLiveCampaign,
  createStripePledgeIntent as createStripeIntentApi,
  getFundingPaymentConfig,
  getStripePledgeIntent as getStripeIntentApi,
  setCampaignPaymentAddresses as setCampaignPaymentAddressesApi,
  pledgeCampaign as pledgeLiveCampaign,
  postCampaignUpdate as postLiveCampaignUpdate,
  submitCampaignMilestone as submitLiveMilestone,
  getCampaign as getLiveCampaign,
  type FundingPaymentConfigDto,
  type StripePledgeIntentDto,
} from './backend/api';
import { syncBackendState } from './backend/sync';
import { randomHex, uploadBlob } from './backend/records';
import { ensureIdentity } from './backend/identity';
import { utf8 } from './backend/did';
import { signAndIssueEquity } from './equityClient';
import { useWalletStore } from '@/store/walletStore';
import { EUR_PER_BIG } from '@/constants/config';
import { centsForBig } from '@/utils/ethAmount';

export type PledgeSubmission =
  | { status: 'settled'; txid: string; txRef: string; verifiedAt: string }
  | { status: 'pending'; txid: string; txRef: string; reason: string }
  | { status: 'failed'; txRef: string; reason: string };

export const campaignService = {
  /**
   * Closes all campaigns whose deadline has passed according to the clock service.
   * In live mode the backend derives closure from the chain; nothing to write.
   */
  async closeExpired(): Promise<string[]> {
    if (isBackendLive) return [];

    const records = useLedgerStore.getState().records;
    const closedIds: string[] = [];

    const openCampaigns = records
      .filter((r): r is SignedRecord<'campaign'> => r.type === 'campaign')
      .filter(
        (camp) =>
          camp.status === 'confirmed' &&
          camp.payload.status === 'open' &&
          isPastDeadline(camp.payload.deadline)
      );

    for (const camp of openCampaigns) {
      useLedgerStore.getState().update(camp.txid, {
        payload: { ...camp.payload, status: 'closed' },
      });
      closedIds.push(camp.to);
    }

    return closedIds;
  },

  /**
   * Anchors a new campaign record.
   */
  async createCampaign(data: {
    projectId: string;
    title: string;
    model: CampaignModel;
    goal: number;
    currency: string;
    valueUsd: number;
    deadline: string;
    termsCid: string;
    story?: string;
    coverUrl?: string;
    receiveAddress?: string;
    receiveEthAddress?: string;
    tokenId?: string;
    milestones: { title: string; amount: number }[];
  }, fromDid: string): Promise<string> {
    if (isBackendLive) {
      const did = (await ensureIdentity()).did;
      // The campaign record carries one content CID. Persist the story, goal
      // and milestone plan together so the plan survives even though the
      // chain only records milestones once they are reached.
      const termsCid = (
        await uploadBlob(
          did,
          utf8(
            JSON.stringify({
              story: data.story ?? '',
              goal: data.goal,
              currency: data.currency,
              deadline: data.deadline,
              milestones: data.milestones,
              receiveAddress: data.receiveAddress ?? '',
              receiveEthAddress: data.receiveEthAddress ?? '',
              terms: data.termsCid,
            }),
          ),
          'application/json',
        )
      ).cid;
      const isEquity =
        data.model === 'public-equity' || data.model === 'private-equity';
      const wallet = isEquity ? useWalletStore.getState().wallet : null;
      if (isEquity && !wallet) {
        throw new Error('Unlock your wallet to issue the equity token');
      }
      // Create the campaign first so a retry can resume the same issuance row.
      const campaignId = isEquity ? randomHex(16) : undefined;
      const res = await createLiveCampaign({
        campaignId,
        title: data.title,
        campaignModel: data.model,
        goal: data.goal,
        currency: data.currency,
        deadlineMs: Date.parse(data.deadline),
        valueUsd: data.valueUsd,
        tokenId: isEquity ? undefined : data.tokenId,
        receiveAddress: data.receiveAddress,
        receiveEthAddress: data.receiveEthAddress,
        // An app project id that is a real group id links the campaign to it.
        groupId: /^[0-9a-f]{64}$/.test(data.projectId) ? data.projectId : undefined,
        summaryCid: termsCid,
      });
      if (isEquity && wallet) {
        try {
          await signAndIssueEquity({
            campaignId: res.campaignId,
            title: data.title,
            model: data.model as 'public-equity' | 'private-equity',
            goal: data.goal,
            termsCid,
            ownerDid: did,
          });
        } catch (error) {
          // The campaign is created and funding stays gated until the order
          // chain approves the issuance; retry uses the same campaign id.
          console.warn(
            'equity issuance pending:',
            error instanceof Error ? error.message : error,
          );
        }
      }
      // Milestone "plans" are not chain records until they are reached.
      await syncBackendState(fromDid).catch((error) => console.warn('backend sync failed', error));
      return res.txid;
    }

    const campaignId = `camp-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    const mockEquity =
      data.model === 'public-equity' || data.model === 'private-equity';

    // Anchor the campaign
    const res = await chainService.anchor(
      'campaign',
      {
        projectId: data.projectId,
        title: data.title,
        model: data.model,
        goal: data.goal,
        currency: data.currency,
        valueUsd: data.valueUsd,
        deadline: data.deadline,
        termsCid: data.termsCid,
        status: 'open',
        story: data.story,
        coverUrl: data.coverUrl,
        receiveAddress: data.receiveAddress,
        receiveEthAddress: data.receiveEthAddress,
        tokenId: data.tokenId,
        equityStatus: mockEquity ? 'approved' : undefined,
        tokenApproved: mockEquity ? true : undefined,
      },
      { from: fromDid, to: campaignId }
    );

    // Anchor the milestones
    for (let i = 0; i < data.milestones.length; i++) {
      const m = data.milestones[i];
      await chainService.anchor(
        'campaign-milestone',
        {
          campaignId,
          index: i,
          title: m.title,
          amount: m.amount,
          status: 'open',
        },
        { from: fromDid, to: campaignId }
      );
    }

    return res.txid;
  },

  /**
   * Posts a creator update to a campaign.
   */
  async postUpdate(data: {
    campaignId: string;
    title: string;
    body: string;
  }, fromDid: string): Promise<string> {
    if (isBackendLive) {
      await postLiveCampaignUpdate({
        campaignId: data.campaignId,
        title: data.title,
        body: data.body,
      });
      await syncBackendState(fromDid).catch((error) => console.warn('backend sync failed', error));
      return data.campaignId;
    }

    const updateId = `upd-${Date.now().toString(36)}`;
    const res = await chainService.anchor(
      'campaign-update',
      {
        campaignId: data.campaignId,
        updateId,
        title: data.title,
        body: data.body,
        ts: new Date().toISOString(),
      },
      { from: fromDid, to: data.campaignId }
    );
    return res.txid;
  },

  /**
   * Submits evidence to mark a milestone as reached.
   */
  async submitMilestone(data: {
    campaignId: string;
    index: number;
    title: string;
    amount: number;
    evidenceCid: string;
  }, fromDid: string): Promise<string> {
    if (isBackendLive) {
      await submitLiveMilestone({ ...data, status: 'reached' });
      await syncBackendState(fromDid).catch((error) => console.warn('backend sync failed', error));
      return data.campaignId;
    }

    const res = await chainService.anchor(
      'campaign-milestone',
      {
        campaignId: data.campaignId,
        index: data.index,
        title: data.title,
        amount: data.amount,
        status: 'reached',
        evidenceCid: data.evidenceCid,
      },
      { from: fromDid, to: data.campaignId }
    );
    return res.txid;
  },

  /**
   * Creates a pledge record. Live pledges stay pending until the indexer's
   * settlement pass verifies the backer's on-chain transfer (`txRef`).
   */
  async createPledge(data: {
    campaignId: string;
    amount: number;
    currency: string;
    txRef: string;
    anon: boolean;
    units?: number;
  }, fromDid: string): Promise<{ txid: string; pledgeRecord: SignedRecord<'pledge'> }> {
    if (isBackendLive) {
      await pledgeLiveCampaign({
        campaignId: data.campaignId,
        amount: data.amount,
        currency: data.currency,
        txRef: data.txRef,
        anon: data.anon,
        units: data.units,
      });
      await syncBackendState(fromDid).catch((error) => console.warn('backend sync failed', error));
      // Refresh from the campaign detail so the caller gets the projected row.
      const synced = useLedgerStore
        .getState()
        .records.filter((r): r is SignedRecord<'pledge'> => r.type === 'pledge' && r.to === data.campaignId)
        .filter((r) => r.from === fromDid && r.payload.amount === data.amount)
        .filter((r) => r.payload.txRef === data.txRef)
        .sort((a, b) => Date.parse(b.ts) - Date.parse(a.ts))[0];
      if (synced) return { txid: synced.txid, pledgeRecord: synced };
      // The projection may lag a moment; return a local pending row so the UI
      // can show the transfer reference while the indexer catches up.
      const txid = `${data.campaignId}-${fromDid}-${Date.now()}`;
      const pending: SignedRecord<'pledge'> = {
        type: 'pledge',
        from: fromDid,
        to: data.campaignId,
        ts: new Date().toISOString(),
        payload: {
          campaignId: data.campaignId,
          amount: data.amount,
          currency: data.currency,
          txRef: data.txRef,
          anon: data.anon,
          settlementVerified: false,
        },
        sig: 'pending',
        sigScheme: 'mldsa-mock',
        txid,
        status: 'pending',
        final: false,
      };
      return { txid, pledgeRecord: pending };
    }

    const res = await chainService.anchor(
      'pledge',
      {
        campaignId: data.campaignId,
        amount: data.amount,
        currency: data.currency,
        txRef: data.txRef,
        anon: data.anon,
        settlementVerified: false,
        units: data.units,
      },
      { from: fromDid, to: data.campaignId }
    );

    const record = useLedgerStore.getState().records.find((r) => r.txid === res.txid) as SignedRecord<'pledge'>;
    return { txid: res.txid, pledgeRecord: record };
  },

  /**
   * Verify a transfer and only then anchor the pledge.
   *
   * `memo` is the reconciliation reference shown to the backer; `transactionId`
   * is the wallet's actual transfer id and the only value committed to the
   * signed pledge record.
   */
  async submitPledgeAfterPayment(
    data: {
      campaignId: string;
      amount: number;
      currency: string;
      anon: boolean;
      units?: number;
      transactionId: string;
      memo: string;
      recipientAddress: string;
      method?: 'BIG' | 'ETH';
      ethAmount?: string;
    },
    fromDid: string,
  ): Promise<PledgeSubmission> {
    const verification =
      data.method === 'ETH'
        ? await settlementService.verifyEth({
            txRef: data.transactionId,
            toAddress: data.recipientAddress,
            amountEth: data.ethAmount ?? '0',
          })
        : await settlementService.verify({
            txRef: data.transactionId,
            toAddress: data.recipientAddress,
            token: data.currency,
            amount: data.amount,
            memo: data.memo,
          });

    if (!verification.settled) {
      return {
        status: 'failed',
        txRef: data.transactionId,
        reason: verification.reason,
      };
    }

    const pledge = await this.createPledge(
      {
        campaignId: data.campaignId,
        amount: data.amount,
        currency: data.currency,
        txRef: data.transactionId,
        anon: data.anon,
        units: data.units,
      },
      fromDid,
    );

    if (isBackendLive) {
      return {
        status: 'pending',
        txid: pledge.txid,
        txRef: data.transactionId,
        reason:
          'Transfer confirmed on chain. The indexer will reconcile this pledge shortly.',
      };
    }

    return {
      status: 'settled',
      txid: pledge.txid,
      txRef: data.transactionId,
      verifiedAt: verification.verifiedAt,
    };
  },

  /**
   * Verifies settlement for a pledge and updates on-chain state immediately if verified.
   */
  async verifyAndConfirmPledge(
    txid: string,
    req: SettlementRequest
  ): Promise<SettlementResult> {
    const result = await settlementService.verify(req);
    if (result.settled) {
      if (isBackendLive) {
        // The indexer's reconciliation is authoritative; never mark a live
        // pledge settled purely from the client's chain-status lookup.
        await syncBackendState().catch((error) => console.warn('backend sync failed', error));
      } else {
        useLedgerStore.getState().update(txid, {
          status: 'confirmed',
          final: true,
          payload: {
            ...(useLedgerStore.getState().records.find((r) => r.txid === txid)?.payload as any),
            settlementVerified: true,
          },
        });
      }
    }
    return result;
  },

  /** Live: read the campaign's projected backers/milestones for a detail view. */
  async getLiveDetail(campaignId: string) {
    return getLiveCampaign(campaignId);
  },

  /**
   * Save the campaign owner's BIG/ETH payout addresses. New campaigns record
   * these on-chain; this repairs campaigns created before they were persisted.
   */
  async setPaymentAddresses(
    data: {
      campaignId: string;
      receiveAddress?: string;
      receiveEthAddress?: string;
    },
    fromDid: string,
  ): Promise<{ ok: boolean; receiveAddress: string | null; receiveEthAddress: string | null }> {
    if (isBackendLive) {
      const result = await setCampaignPaymentAddressesApi(data.campaignId, {
        ...(data.receiveAddress ? { receiveAddress: data.receiveAddress } : {}),
        ...(data.receiveEthAddress ? { receiveEthAddress: data.receiveEthAddress } : {}),
      });
      await syncBackendState(fromDid).catch((error) =>
        console.warn('backend sync failed', error),
      );
      return result;
    }
    const record = useLedgerStore
      .getState()
      .records.find(
        (r): r is SignedRecord<'campaign'> =>
          r.type === 'campaign' && r.to === data.campaignId,
      );
    if (record) {
      const receiveAddress = data.receiveAddress ?? record.payload.receiveAddress ?? null;
      const receiveEthAddress =
        data.receiveEthAddress ?? record.payload.receiveEthAddress ?? null;
      useLedgerStore.getState().update(record.txid, {
        payload: {
          ...record.payload,
          ...(receiveAddress ? { receiveAddress } : {}),
          ...(receiveEthAddress ? { receiveEthAddress } : {}),
        },
      });
      return { ok: true, receiveAddress, receiveEthAddress };
    }
    return { ok: false, receiveAddress: null, receiveEthAddress: null };
  },

  /** Payment methods and EUR/ETH pricing for the pledge sheet. */
  async getPaymentConfig(): Promise<FundingPaymentConfigDto> {
    const fallback: FundingPaymentConfigDto = {
      // Demo/mock builds show the card method so the flow can be exercised
      // without a live Stripe account. Production live builds require keys.
      stripeEnabled: !isBackendLive,
      stripeMethods: ['card', 'alipay', 'wechat_pay'],
      stripeCurrency: 'eur',
      stripeCnyPerEur: 7.8,
      stripeFeeBps: 300,
      stripeFeeFixedCents: 25,
      stripeMinEur: 1,
      stripeMaxEur: 10000,
      eurPerBig: EUR_PER_BIG,
      eurPerEth: 3000,
      platformFeeBps: 300,
      platformFeePercent: 3,
      platformFeeSource: 'environment',
      platformFeePaidBy: 'receiver',
      stripeFeePaidBy: 'receiver',
    };
    if (!isBackendLive) return fallback;
    try {
      return await getFundingPaymentConfig();
    } catch {
      return fallback;
    }
  },

  /**
   * Start a Stripe card pledge. Live mode returns the hosted Checkout URL and
   * the pledge is written only after Stripe's verified webhook; mock mode
   * returns a local placeholder intent.
   */
  async createStripePledgeIntent(
    data: {
      campaignId: string;
      amount: number;
      method?: string;
      anon: boolean;
      units?: number;
    },
    _fromDid: string,
  ): Promise<StripePledgeIntentDto> {
    if (isBackendLive) {
      const res = await createStripeIntentApi({
        campaignId: data.campaignId,
        amount: data.amount,
        method: data.method,
        anon: data.anon,
        units: data.units ?? null,
      });
      return res.intent;
    }
    const method = data.method === 'alipay' || data.method === 'wechat_pay'
      ? data.method
      : 'card';
    const eurCents = centsForBig(data.amount);
    const cnyRate = 7.8;
    const amountCents = method === 'card' ? eurCents : Math.round(eurCents * cnyRate);
    const fixedCents = method === 'card' ? 25 : Math.round(25 * cnyRate);
    const platformFee = Math.round((amountCents * 300) / 10_000);
    const stripeFee = Math.min(amountCents, Math.ceil((amountCents * 300) / 10_000) + fixedCents);
    const totalCents = amountCents;
    const id = `sim-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    const now = new Date();
    return {
      id,
      status: 'pending',
      amount: data.amount,
      currency: 'BIG',
      fiatCurrency: method === 'card' ? 'eur' : 'cny',
      method,
      amountCents,
      feeCents: platformFee + stripeFee,
      platformFeeCents: platformFee,
      platformFeeBps: 300,
      stripeFeeCents: stripeFee,
      receiverNetCents: Math.max(0, amountCents - platformFee - stripeFee),
      totalCents,
      checkoutUrl: null,
      checkoutSessionId: null,
      txRef: `stripe-intent:${id}`,
      expiresAt: new Date(now.getTime() + 60 * 60_000).toISOString(),
      paidAt: null,
      createdAt: now.toISOString(),
    };
  },

  /**
   * Poll a Stripe pledge request. Once the webhook has verified the payment,
   * refresh the campaign projection so the settled pledge appears.
   */
  async pollStripePledge(
    intentId: string,
    fromDid: string,
  ): Promise<{ intent: StripePledgeIntentDto; submission: PledgeSubmission | null }> {
    const res = await getStripeIntentApi(intentId);
    const intent = res.intent;
    if (intent.status === 'paid') {
      await syncBackendState(fromDid).catch((error) =>
        console.warn('backend sync failed', error),
      );
      return {
        intent,
        submission: {
          status: 'settled',
          txid: `stripe:${intent.id}`,
          txRef: intent.txRef,
          verifiedAt: intent.paidAt ?? new Date().toISOString(),
        },
      };
    }
    if (intent.status === 'expired') {
      return {
        intent,
        submission: {
          status: 'failed',
          txRef: intent.txRef,
          reason: 'The card payment session expired. Start a new card pledge.',
        },
      };
    }
    if (intent.status === 'refunded' || intent.status === 'disputed') {
      return {
        intent,
        submission: {
          status: 'failed',
          txRef: intent.txRef,
          reason: `The online payment was ${intent.status}.`,
        },
      };
    }
    return { intent, submission: null };
  },
};
