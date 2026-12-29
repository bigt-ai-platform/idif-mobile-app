/**
 * Stripe card pledges for campaigns.
 *
 * Mirrors ../router's `stripeCredits` service with campaign semantics:
 *  - the app creates a fixed-amount Checkout Session for a BIG pledge;
 *  - the fiat amount is the pledge's EUR value (BIG × EUR_PER_BIG), charged to
 *    the backer without a Stripe surcharge; the IDIF platform fee and Stripe
 *    processing fee are paid by the campaign receiver;
 *  - the signed pledge is NOT written from the browser redirect. A
 *    signature-verified webhook re-reads the Checkout Session from Stripe and
 *    verifies the captured charge before IDIF records a settled pledge.
 */
import { randomBytes } from 'node:crypto';
import { centsForBig, cnyCentsForEurCents, cnyPerEur, EUR_PER_BIG } from './rates.ts';
import {
  platformFeeBpsFromEnv,
  platformFeeCents,
  stripeProcessingFeeCents,
} from './platformFees.ts';
import {
  StripeClient,
  StripeSignatureError,
  StripeError,
  normalizeStripeFiatMethod,
  stripeApiConfigured,
  stripeId,
  stripeProviderState,
  stripeRuntimeConfig,
  verifyStripeCapture,
  verifyStripeWebhookEvent,
  type FetchLike,
  type StripeCheckoutSession,
  type StripeEventObject,
  type StripeFiatMethod,
} from './stripe.ts';

export type StripePledgeStatus = 'pending' | 'paid' | 'expired' | 'refunded' | 'disputed';

export interface StripePledgeIntentRecord {
  id: string;
  campaignId: string;
  backerHash: string;
  backerDid: string;
  /** Pledge amount in the campaign currency (BIG). */
  amount: number;
  currency: string;
  fiatCurrency: string;
  method: StripeFiatMethod;
  amountCents: number;
  /** Total fees paid by the campaign receiver (platform + Stripe). */
  feeCents: number;
  platformFeeCents: number;
  platformFeeBps: number;
  stripeFeeCents: number;
  /** Amount charged to the backer (pledge value; fees are receiver-paid). */
  totalCents: number;
  anon: boolean;
  units: number | null;
  status: StripePledgeStatus;
  checkoutSessionId: string | null;
  checkoutUrl: string | null;
  paymentIntentId: string | null;
  txRef: string;
  paidAt: string | null;
  expiresAt: string;
  createdAt: string;
}

export interface StripePledgeIntentView {
  id: string;
  status: StripePledgeStatus;
  /** Pledge value in BIG (what the campaign's raised total counts). */
  amount: number;
  currency: string;
  fiatCurrency: string;
  method: StripeFiatMethod;
  amountCents: number;
  feeCents: number;
  platformFeeCents: number;
  platformFeeBps: number;
  stripeFeeCents: number;
  /** Net amount the campaign receiver keeps after receiver-paid fees. */
  receiverNetCents: number;
  totalCents: number;
  checkoutUrl: string | null;
  checkoutSessionId: string | null;
  txRef: string;
  expiresAt: string;
  paidAt: string | null;
  createdAt: string;
}

export interface StripePledgeStore {
  campaignDetail(
    campaignId: string,
    viewerDid?: string,
  ): Promise<{
    campaign: { owner: string; status: string; currency: string; title: string };
  } | null>;
  findReusableStripePledgeIntent(input: {
    campaignId: string;
    backerDid: string;
    amount: number;
    method: StripeFiatMethod;
    anon: boolean;
    units: number | null;
    now: Date;
  }): Promise<StripePledgeIntentRecord | null>;
  createStripePledgeIntent(input: {
    id: string;
    campaignId: string;
    backerDid: string;
    amount: number;
    currency: string;
    fiatCurrency: string;
    method: StripeFiatMethod;
    amountCents: number;
    feeCents: number;
    platformFeeCents: number;
    platformFeeBps: number;
    stripeFeeCents: number;
    totalCents: number;
    anon: boolean;
    units: number | null;
    txRef: string;
    expiresAt: Date;
  }): Promise<StripePledgeIntentRecord>;
  updateStripePledgeIntentCheckout(
    id: string,
    patch: {
      checkoutSessionId: string;
      checkoutUrl: string;
      paymentIntentId: string | null;
      expiresAt: Date;
    },
  ): Promise<StripePledgeIntentRecord>;
  stripePledgeIntent(id: string): Promise<StripePledgeIntentRecord | null>;
  stripePledgeIntentByPaymentIntent(paymentIntentId: string): Promise<StripePledgeIntentRecord | null>;
  expireStripePledgeIntent(id: string, sessionId: string): Promise<StripePledgeIntentRecord | null>;
  completeStripePledge(
    intentId: string,
    input: { checkoutSessionId: string; paymentIntentId: string | null },
  ): Promise<{ settled: boolean; duplicate: boolean; reason?: string }>;
  reverseStripePledge(
    intentId: string,
    status: 'refunded' | 'disputed',
  ): Promise<{ reversed: boolean }>;
}

export class StripePledgeError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'StripePledgeError';
    this.status = status;
    this.code = code;
  }
}

export interface StripeWebhookHttpResponse {
  received: true;
  settled?: boolean;
  duplicate?: boolean;
  ignored?: string;
}

export function stripePledgeConfig(): ReturnType<typeof stripeRuntimeConfig> {
  return stripeRuntimeConfig();
}

export function stripePledgesEnabled(): boolean {
  return stripeApiConfigured();
}

function requireStripeConfigured(): ReturnType<typeof stripeRuntimeConfig> {
  if (!stripeApiConfigured()) {
    throw new StripePledgeError(
      503,
      'stripe_not_configured',
      'Online payments are not enabled. Configure STRIPE_SECRET_KEY and STRIPE_WEBHOOK_SECRET.',
    );
  }
  return stripeRuntimeConfig();
}

export function serializeStripePledgeIntent(
  row: StripePledgeIntentRecord,
): StripePledgeIntentView {
  return {
    id: row.id,
    status: row.status,
    amount: row.amount,
    currency: row.currency,
    fiatCurrency: row.fiatCurrency,
    method: row.method,
    amountCents: row.amountCents,
    feeCents: row.feeCents,
    platformFeeCents: row.platformFeeCents,
    platformFeeBps: row.platformFeeBps,
    stripeFeeCents: row.stripeFeeCents,
    receiverNetCents: Math.max(0, row.amountCents - row.feeCents),
    totalCents: row.totalCents,
    checkoutUrl: row.checkoutUrl,
    checkoutSessionId: row.checkoutSessionId,
    txRef: row.txRef,
    expiresAt: row.expiresAt,
    paidAt: row.paidAt,
    createdAt: row.createdAt,
  };
}

function webBaseUrl(): string {
  const explicit = (process.env.IDIF_WEB_URL ?? '').trim();
  if (explicit) return explicit.replace(/\/+$/, '');
  const publicBase = (process.env.PUBLIC_BASE_URL ?? '').trim().replace(/\/+$/, '');
  if (publicBase) return publicBase.replace(/\/api$/i, '');
  return 'https://idif.bigt.ai';
}

function hasUsableCheckout(intent: StripePledgeIntentRecord, now: Date): boolean {
  return Boolean(
    intent.status === 'pending' &&
      intent.checkoutUrl &&
      intent.checkoutSessionId &&
      Date.parse(intent.expiresAt) > now.getTime(),
  );
}

function metadataOfSession(session: StripeEventObject): {
  kind?: string;
  intentId?: string;
  campaignId?: string;
} {
  const metadata =
    session.metadata && typeof session.metadata === 'object'
      ? (session.metadata as Record<string, unknown>)
      : {};
  const intentId =
    typeof metadata.intentId === 'string' && metadata.intentId
      ? metadata.intentId
      : typeof session.client_reference_id === 'string'
        ? session.client_reference_id
        : undefined;
  return {
    kind: typeof metadata.kind === 'string' ? metadata.kind : undefined,
    intentId,
    campaignId: typeof metadata.campaignId === 'string' ? metadata.campaignId : undefined,
  };
}

export async function createStripePledgeIntent(
  params: {
    store: StripePledgeStore;
    backerDid: string;
    campaignId: string;
    amount: number;
    /** Stripe Checkout method: card (first), alipay (CNY) or wechat_pay (CNY). */
    method?: string;
    /** Test override for EUR→CNY; production reads the cached spot rate. */
    cnyPerEur?: number;
    /** Platform fee override (basis points); defaults to env/admin config. */
    platformFeeBps?: number;
    anon?: boolean;
    units?: number | null;
    fetchImpl?: FetchLike;
    now?: Date;
  },
): Promise<{ intent: StripePledgeIntentView }> {
  const config = requireStripeConfigured();
  const now = params.now ?? new Date();
  const campaignId = String(params.campaignId ?? '').trim();
  if (!/^[0-9a-zA-Z_-]{1,128}$/.test(campaignId)) {
    throw new StripePledgeError(400, 'invalid_campaign', 'A valid campaign id is required.');
  }
  const amount = Number(params.amount);
  if (!Number.isFinite(amount) || amount <= 0) {
    throw new StripePledgeError(400, 'invalid_amount', 'Enter a pledge amount above zero.');
  }
  const detail = await params.store.campaignDetail(campaignId, params.backerDid);
  if (!detail) {
    throw new StripePledgeError(404, 'campaign_not_found', 'Campaign not found.');
  }
  const campaign = detail.campaign;
  if (campaign.owner === params.backerDid) {
    throw new StripePledgeError(403, 'own_campaign', 'Creators cannot pledge their own campaign.');
  }
  if (campaign.status !== 'open') {
    throw new StripePledgeError(409, 'campaign_closed', 'This campaign is no longer accepting pledges.');
  }

  const method = normalizeStripeFiatMethod(params.method);
  if (!method) {
    throw new StripePledgeError(
      400,
      'invalid_method',
      'Choose card, Alipay or WeChat Pay for this payment.',
    );
  }

  const eurCents = centsForBig(amount, EUR_PER_BIG);
  if (!Number.isSafeInteger(eurCents) || eurCents <= 0) {
    throw new StripePledgeError(400, 'invalid_amount', 'The pledge amount is too small for an online payment.');
  }
  const minCents = Math.round(config.minEur * 100);
  const maxCents = Math.round(config.maxEur * 100);
  if (eurCents < minCents) {
    throw new StripePledgeError(
      400,
      'invalid_amount',
      `The minimum online pledge is €${config.minEur.toFixed(2)}.`,
    );
  }
  if (eurCents > maxCents) {
    throw new StripePledgeError(
      400,
      'invalid_amount',
      `The maximum online pledge is €${config.maxEur.toFixed(2)}.`,
    );
  }

  const fiatCurrency = method === 'card' ? config.currency : 'cny';
  let amountCents = eurCents;
  let feeFixedCents = config.feeFixedCents;
  if (fiatCurrency === 'cny') {
    const cnyRate =
      params.cnyPerEur && params.cnyPerEur > 0 ? params.cnyPerEur : await cnyPerEur();
    amountCents = cnyCentsForEurCents(eurCents, cnyRate);
    feeFixedCents = Math.round(config.feeFixedCents * cnyRate);
    if (!Number.isSafeInteger(amountCents) || amountCents <= 0) {
      throw new StripePledgeError(400, 'invalid_amount', 'The pledge amount is too small for Alipay or WeChat Pay.');
    }
  }
  // The backer pays the pledge value only. The platform fee and Stripe's
  // processing fee are deducted from the campaign receiver's proceeds.
  const platformFeeBps = params.platformFeeBps ?? platformFeeBpsFromEnv();
  const platformFee = platformFeeCents(amountCents, platformFeeBps);
  const stripeFee = stripeProcessingFeeCents(amountCents, config.feeBps, feeFixedCents);
  const feeCents = platformFee + stripeFee;
  const totalCents = amountCents;
  const anon = params.anon === true;
  const units =
    params.units === undefined || params.units === null || !Number.isFinite(Number(params.units))
      ? null
      : Number(params.units);

  // Reuse an unexpired pending Checkout Session for the same pledge so a
  // double tap or a re-opened sheet never creates several open sessions.
  const reusable = await params.store.findReusableStripePledgeIntent({
    campaignId,
    backerDid: params.backerDid,
    amount,
    method,
    anon,
    units,
    now,
  });
  if (reusable && hasUsableCheckout(reusable, now)) {
    return { intent: serializeStripePledgeIntent(reusable) };
  }

  const id = randomBytes(12).toString('hex');
  const txRef = `stripe-intent:${id}`;
  const expiresAt = new Date(now.getTime() + config.ttlMinutes * 60_000);
  await params.store.createStripePledgeIntent({
    id,
    campaignId,
    backerDid: params.backerDid,
    amount,
    currency: campaign.currency || 'BIG',
    fiatCurrency,
    method,
    amountCents,
    feeCents,
    platformFeeCents: platformFee,
    platformFeeBps,
    stripeFeeCents: stripeFee,
    totalCents,
    anon,
    units,
    txRef,
    expiresAt,
  });

  const base = webBaseUrl();
  const successUrl = `${base}/funding/campaign/${encodeURIComponent(campaignId)}?stripe=success&session_id={CHECKOUT_SESSION_ID}`;
  const cancelUrl = `${base}/funding/campaign/${encodeURIComponent(campaignId)}?stripe=cancel`;
  const client = new StripeClient(
    { secretKey: config.secretKey, apiBase: config.apiBase },
    params.fetchImpl,
  );

  try {
    const session = await client.createPledgeCheckout({
      intentId: id,
      campaignId,
      amountCents,
      feeCents: 0,
      currency: fiatCurrency,
      method,
      expiresAt,
      successUrl,
      cancelUrl,
      productName: `IDIF pledge — ${campaign.title}`.slice(0, 120),
    });
    const sessionExpiry =
      typeof session.expires_at === 'number' && Number.isSafeInteger(session.expires_at)
        ? new Date(session.expires_at * 1000)
        : expiresAt;
    const updated = await params.store.updateStripePledgeIntentCheckout(id, {
      checkoutSessionId: session.id,
      checkoutUrl: String(session.url),
      paymentIntentId: stripeId(session.payment_intent) ?? null,
      expiresAt: sessionExpiry,
    });
    return { intent: serializeStripePledgeIntent(updated) };
  } catch (error) {
    // A timed-out create may still have created a session; keep the pending
    // row so a signed webhook can settle it if the payer completes it.
    const detailMessage = error instanceof Error ? error.message : String(error);
    if (error instanceof StripePledgeError) throw error;
    throw new StripePledgeError(
      502,
      'stripe_checkout_unavailable',
      `Could not start Stripe checkout. ${detailMessage}`.trim(),
    );
  }
}

export async function getStripePledgeIntent(params: {
  store: StripePledgeStore;
  backerDid: string;
  intentId: string;
  now?: Date;
}): Promise<StripePledgeIntentView> {
  const id = String(params.intentId ?? '').trim();
  if (!id) {
    throw new StripePledgeError(400, 'invalid_intent', 'A payment request id is required.');
  }
  const intent = await params.store.stripePledgeIntent(id);
  if (!intent || intent.backerDid !== params.backerDid) {
    throw new StripePledgeError(404, 'stripe_intent_not_found', 'Online payment request not found.');
  }
  const now = params.now ?? new Date();
  if (intent.status === 'pending' && Date.parse(intent.expiresAt) <= now.getTime()) {
    const expired = await params.store.expireStripePledgeIntent(intent.id, intent.checkoutSessionId ?? '');
    if (expired) return serializeStripePledgeIntent(expired);
  }
  return serializeStripePledgeIntent(intent);
}

function isCheckoutObject(
  object: StripeEventObject,
): object is StripeCheckoutSession & StripeEventObject {
  return Boolean(object && typeof object.id === 'string');
}

/**
 * Process one signature-verified Stripe event. The raw body is verified before
 * JSON parsing. The session is re-read from Stripe before a pledge is written.
 */
export async function handleStripePledgeWebhook(params: {
  store: StripePledgeStore;
  rawBody: Uint8Array;
  signature: string | undefined;
  fetchImpl?: FetchLike;
}): Promise<StripeWebhookHttpResponse> {
  const config = requireStripeConfigured();
  let event;
  try {
    event = verifyStripeWebhookEvent(
      params.rawBody,
      params.signature,
      config.webhookSecret,
      config.toleranceSec,
    );
  } catch (error) {
    if (error instanceof StripeSignatureError) {
      throw new StripePledgeError(400, 'invalid_signature', error.message);
    }
    throw new StripePledgeError(400, 'invalid_webhook', 'Could not verify the Stripe webhook.');
  }

  if (event.type.startsWith('checkout.session.')) {
    if (!isCheckoutObject(event.object)) {
      return { received: true, ignored: 'malformed_session' };
    }
    const session = event.object;
    const metadata = metadataOfSession(session);
    // Other products on the same Stripe account carry a different kind.
    if (metadata.kind !== 'idif_pledge' || !metadata.intentId) {
      return { received: true, ignored: 'not_idif_pledge' };
    }
    if (event.type === 'checkout.session.expired') {
      const expired = await params.store.expireStripePledgeIntent(
        metadata.intentId,
        session.id,
      );
      return { received: true, ignored: expired ? 'expired' : 'not_pending' };
    }
    if (
      event.type === 'checkout.session.completed' ||
      event.type === 'checkout.session.async_payment_succeeded'
    ) {
      return settleStripeSession({
        store: params.store,
        session,
        intentId: metadata.intentId,
        config,
        fetchImpl: params.fetchImpl,
      });
    }
    return { received: true, ignored: 'unsupported_checkout_event' };
  }

  if (event.type === 'charge.refunded') {
    return reverseStripePayment(params.store, event.object, 'refunded');
  }
  if (event.type === 'charge.dispute.created') {
    return reverseStripePayment(params.store, event.object, 'disputed');
  }
  return { received: true, ignored: 'unsupported_event' };
}

async function settleStripeSession(params: {
  store: StripePledgeStore;
  session: StripeCheckoutSession;
  intentId: string;
  config: ReturnType<typeof stripeRuntimeConfig>;
  fetchImpl?: FetchLike;
}): Promise<StripeWebhookHttpResponse> {
  const { store, session, intentId, config } = params;
  if (session.payment_status !== 'paid') {
    return { received: true, ignored: 'unpaid' };
  }
  if (
    typeof session.amount_total !== 'number' ||
    !Number.isSafeInteger(session.amount_total) ||
    typeof session.currency !== 'string' ||
    !session.currency
  ) {
    return { received: true, ignored: 'malformed_session' };
  }
  const initial = await store.stripePledgeIntent(intentId);
  if (!initial) return { received: true, ignored: 'unknown_intent' };
  if (initial.checkoutSessionId && initial.checkoutSessionId !== session.id) {
    return { received: true, ignored: 'session_mismatch' };
  }
  if (
    session.amount_total !== initial.totalCents ||
    session.currency.toLowerCase() !== initial.fiatCurrency.toLowerCase()
  ) {
    return { received: true, ignored: 'amount_mismatch' };
  }
  if (initial.status === 'refunded' || initial.status === 'disputed') {
    return { received: true, ignored: initial.status };
  }
  if (initial.status === 'paid') {
    return { received: true, settled: false, duplicate: true };
  }

  // Never trust only the signed event body: re-read the session and expanded
  // PaymentIntent/charge, then verify amount, currency, intent and capture.
  const client = new StripeClient(
    { secretKey: config.secretKey, apiBase: config.apiBase },
    params.fetchImpl,
  );
  let authoritative: StripeCheckoutSession;
  try {
    authoritative = await client.getCheckoutSession(session.id);
  } catch (error) {
    const detailMessage = error instanceof Error ? error.message : String(error);
    throw new StripePledgeError(
      503,
      'stripe_verification_unavailable',
      `Could not verify the Stripe payment with Stripe. ${detailMessage}`.trim(),
    );
  }
  if (authoritative.id !== session.id) {
    return { received: true, ignored: 'session_mismatch' };
  }
  const state = stripeProviderState(authoritative);
  const verdict = verifyStripeCapture(state, {
    intentId: initial.id,
    amountCents: initial.totalCents,
    currency: initial.fiatCurrency,
    kind: 'idif_pledge',
  });
  if (!verdict.ok) {
    if (verdict.retryable) {
      throw new StripePledgeError(
        503,
        'stripe_payment_pending',
        `The Stripe payment is not finalized yet: ${verdict.reason}.`,
      );
    }
    return { received: true, ignored: verdict.code };
  }

  const result = await store.completeStripePledge(initial.id, {
    checkoutSessionId: session.id,
    paymentIntentId: verdict.chargeId,
  });
  if (!result.settled && !result.duplicate) {
    throw new StripePledgeError(
      409,
      'stripe_pledge_conflict',
      result.reason ?? 'Could not record the card pledge.',
    );
  }
  return {
    received: true,
    settled: result.settled,
    duplicate: result.duplicate,
  };
}

async function reverseStripePayment(
  store: StripePledgeStore,
  object: StripeEventObject,
  status: 'refunded' | 'disputed',
): Promise<StripeWebhookHttpResponse> {
  const paymentIntentId = stripeId(
    object.payment_intent as string | { id?: string } | null | undefined,
  );
  let intent = paymentIntentId
    ? await store.stripePledgeIntentByPaymentIntent(paymentIntentId)
    : null;
  if (!intent) {
    const metadata = metadataOfSession(object);
    if (metadata.kind === 'idif_pledge' && metadata.intentId) {
      const byIntent = await store.stripePledgeIntent(metadata.intentId);
      if (
        byIntent &&
        (!paymentIntentId ||
          !byIntent.paymentIntentId ||
          byIntent.paymentIntentId === paymentIntentId)
      ) {
        intent = byIntent;
      }
    }
  }
  if (!intent) return { received: true, ignored: 'not_idif_payment' };
  const result = await store.reverseStripePledge(intent.id, status);
  return { received: true, settled: false, ignored: result.reversed ? status : 'not_paid' };
}

/** Convert a Stripe client failure into the HTTP error shape used by routes. */
export function stripeErrorResponse(error: unknown): {
  status: number;
  body: { error: string; code?: string };
} {
  if (error instanceof StripePledgeError) {
    return { status: error.status, body: { error: error.message, code: error.code } };
  }
  if (error instanceof StripeError) {
    return { status: 502, body: { error: error.message, code: 'stripe_error' } };
  }
  return {
    status: 500,
    body: {
      error: error instanceof Error ? error.message : 'Stripe payment processing failed.',
      code: 'stripe_internal',
    },
  };
}

export type { StripeEventObject };
