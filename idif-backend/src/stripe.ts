/**
 * Stripe hosted Checkout client for campaign pledges (card / fiat).
 *
 * Mirrors ../router's `api/src/services/stripe.ts`: the app only ever receives
 * a hosted Checkout URL. A pledge is settled exclusively by the
 * signature-verified webhook after IDIF re-reads the Checkout Session from
 * Stripe and verifies the captured charge, never from the browser redirect.
 *
 * Configure `STRIPE_SECRET_KEY` and `STRIPE_WEBHOOK_SECRET` on the backend
 * environment; the endpoint is `/pledges/stripe/webhook`.
 */
import { createHmac, timingSafeEqual } from 'node:crypto';

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

/** Stripe hosted Checkout methods offered for campaign pledges. */
export type StripeFiatMethod = 'card' | 'alipay' | 'wechat_pay';
export const STRIPE_FIAT_METHODS: readonly StripeFiatMethod[] = [
  'card',
  'alipay',
  'wechat_pay',
];

export function normalizeStripeFiatMethod(value: unknown): StripeFiatMethod | null {
  if (value === undefined || value === null || value === '') return 'card';
  const method = String(value).trim().toLowerCase();
  return (STRIPE_FIAT_METHODS as readonly string[]).includes(method)
    ? (method as StripeFiatMethod)
    : null;
}

export interface StripeCharge {
  id?: string;
  amount?: number;
  currency?: string;
  refunded?: boolean;
  disputed?: boolean;
  amount_refunded?: number;
}

export interface StripePaymentIntent {
  id?: string;
  status?: string;
  amount?: number;
  amount_received?: number;
  currency?: string;
  metadata?: Record<string, string> | null;
  latest_charge?: StripeCharge | string | null;
}

export interface StripeCheckoutSession {
  id: string;
  object?: string;
  url?: string | null;
  status?: string | null;
  payment_status?: string | null;
  amount_total?: number | null;
  amount_subtotal?: number | null;
  currency?: string | null;
  client_reference_id?: string | null;
  payment_intent?: string | StripePaymentIntent | null;
  metadata?: Record<string, string> | null;
  expires_at?: number | null;
}

export interface StripeProviderState {
  providerIntentId: string;
  status: 'requires_action' | 'processing' | 'succeeded' | 'failed' | 'refunded' | 'disputed';
  amountCents: number;
  currency: string;
  metadata: Record<string, string>;
  chargeId?: string;
  refundedCents?: number;
  disputed?: boolean;
}

export interface ExpectedStripeCapture {
  intentId: string;
  amountCents: number;
  currency: string;
  /** Only accept sessions created by this product. */
  kind?: string;
}

export type StripeCaptureVerdict =
  | { ok: true; chargeId: string }
  | { ok: false; code: string; reason: string; retryable?: boolean };

export interface StripeEventObject {
  id?: string;
  object?: string;
  [key: string]: unknown;
}

export interface StripeVerifiedEvent {
  id: string;
  type: string;
  object: StripeEventObject;
}

export interface StripeRuntimeConfig {
  secretKey: string;
  webhookSecret: string;
  apiBase: string;
  toleranceSec: number;
  ttlMinutes: number;
  currency: string;
  minEur: number;
  maxEur: number;
  feeBps: number;
  feeFixedCents: number;
}

function envNumber(value: string | undefined, fallback: number): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/** Stripe settings resolved from the environment at call time (testable). */
export function stripeRuntimeConfig(env: NodeJS.ProcessEnv = process.env): StripeRuntimeConfig {
  const secretKey = (env.STRIPE_SECRET_KEY ?? '').trim();
  const webhookSecret = (env.STRIPE_WEBHOOK_SECRET ?? '').trim();
  const currency = (env.STRIPE_CURRENCY ?? 'eur').trim().toLowerCase() || 'eur';
  const minEur = Math.max(
    0.5,
    envNumber(env.STRIPE_MIN_EUR ?? env.STRIPE_MIN_USD ?? env.STRIPE_CREDIT_MIN_EUR, 1),
  );
  const maxEur = Math.max(
    minEur,
    envNumber(env.STRIPE_MAX_EUR ?? env.STRIPE_MAX_USD ?? env.STRIPE_CREDIT_MAX_EUR, 10000),
  );
  return {
    secretKey,
    webhookSecret,
    apiBase: (env.STRIPE_API_BASE_URL ?? 'https://api.stripe.com').replace(/\/+$/, ''),
    toleranceSec: clamp(envNumber(env.STRIPE_WEBHOOK_TOLERANCE_SEC, 300), 30, 3600),
    ttlMinutes: clamp(envNumber(env.STRIPE_CREDIT_TTL_MINUTES, 60), 31, 1440),
    currency,
    minEur,
    maxEur,
    feeBps: clamp(envNumber(env.STRIPE_FEE_BPS, 300), 0, 9999),
    feeFixedCents: Math.max(0, Math.round(envNumber(env.STRIPE_FEE_FIXED_CENTS, 25))),
  };
}

export function stripeApiConfigured(env: NodeJS.ProcessEnv = process.env): boolean {
  const config = stripeRuntimeConfig(env);
  return Boolean(config.secretKey && config.webhookSecret);
}

/**
 * Gross up a charge so that after Stripe deducts `bps`% + `fixedCents`, the
 * pledged amount remains. Rounded up to the whole cent.
 */
export function grossUpStripeChargeCents(
  creditCents: number,
  feeBps: number,
  feeFixedCents: number,
): number {
  if (!Number.isSafeInteger(creditCents) || creditCents <= 0) {
    throw new RangeError('creditCents must be a positive integer');
  }
  if (!Number.isSafeInteger(feeBps) || feeBps < 0 || feeBps >= 10_000) {
    throw new RangeError('feeBps must be 0-9999');
  }
  if (!Number.isSafeInteger(feeFixedCents) || feeFixedCents < 0) {
    throw new RangeError('feeFixedCents must be 0 or more');
  }
  const numerator = (creditCents + feeFixedCents) * 10_000;
  const charge = Math.ceil(numerator / (10_000 - feeBps));
  if (!Number.isSafeInteger(charge)) {
    throw new RangeError('amount is too large to charge');
  }
  return charge;
}

export function stripeId(
  value: string | { id?: string } | null | undefined,
): string | undefined {
  if (!value) return undefined;
  if (typeof value === 'string') return value;
  return typeof value.id === 'string' && value.id ? value.id : undefined;
}

function stringMetadata(value: unknown): Record<string, string> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const result: Record<string, string> = {};
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (typeof entry === 'string') result[key] = entry;
  }
  return result;
}

/** Map a retrieved Checkout Session to the provider state used for settlement. */
export function stripeProviderState(session: StripeCheckoutSession): StripeProviderState {
  const paymentIntent =
    session.payment_intent && typeof session.payment_intent === 'object'
      ? session.payment_intent
      : null;
  const charge =
    paymentIntent?.latest_charge && typeof paymentIntent.latest_charge === 'object'
      ? paymentIntent.latest_charge
      : null;
  const rawAmountCents =
    paymentIntent?.amount_received ?? paymentIntent?.amount ?? session.amount_total ?? 0;
  const amountCents =
    typeof rawAmountCents === 'number' && Number.isSafeInteger(rawAmountCents)
      ? rawAmountCents
      : 0;
  const currency = (paymentIntent?.currency ?? session.currency ?? '').toLowerCase();
  const status: StripeProviderState['status'] = (() => {
    if (session.status === 'expired') return 'failed';
    if (session.status === 'complete' && session.payment_status === 'paid') {
      if (charge?.disputed) return 'disputed';
      if (charge?.refunded) return 'refunded';
      if (paymentIntent?.status === 'succeeded' || !paymentIntent) return 'succeeded';
      return 'processing';
    }
    if (session.status === 'complete') return 'processing';
    if (paymentIntent?.status === 'requires_action' || session.status === 'open') {
      return 'requires_action';
    }
    if (paymentIntent?.status === 'processing') return 'processing';
    return 'failed';
  })();
  const metadata = {
    ...stringMetadata(session.metadata),
    ...(session.client_reference_id ? { intentId: session.client_reference_id } : {}),
    ...stringMetadata(paymentIntent?.metadata),
  };
  const refundedCents =
    charge && typeof charge.amount_refunded === 'number' && Number.isSafeInteger(charge.amount_refunded)
      ? charge.amount_refunded
      : undefined;
  return {
    providerIntentId: session.id,
    status,
    amountCents,
    currency,
    metadata,
    ...(paymentIntent?.id ? { chargeId: paymentIntent.id } : {}),
    ...(refundedCents !== undefined ? { refundedCents } : {}),
    ...(charge?.disputed ? { disputed: true } : {}),
  };
}

export function verifyStripeCapture(
  state: StripeProviderState,
  expected: ExpectedStripeCapture,
): StripeCaptureVerdict {
  if (state.status === 'disputed') {
    return { ok: false, code: 'payment_disputed', reason: 'payment is disputed' };
  }
  if (state.status === 'refunded') {
    return { ok: false, code: 'payment_refunded', reason: 'payment is refunded' };
  }
  if (state.status !== 'succeeded') {
    return {
      ok: false,
      code: state.status === 'processing' || state.status === 'requires_action'
        ? 'payment_processing'
        : 'payment_failed',
      reason: `payment is ${state.status}`,
      retryable: state.status === 'processing' || state.status === 'requires_action',
    };
  }
  if (state.currency !== expected.currency.toLowerCase()) {
    return {
      ok: false,
      code: 'currency_mismatch',
      reason: `currency is ${state.currency}, expected ${expected.currency}`,
    };
  }
  if (state.amountCents !== expected.amountCents) {
    return {
      ok: false,
      code: 'amount_mismatch',
      reason: `amount is ${state.amountCents}, expected ${expected.amountCents}`,
    };
  }
  const kind = expected.kind ?? 'idif_pledge';
  if (state.metadata.kind && state.metadata.kind !== kind) {
    return { ok: false, code: 'metadata_mismatch', reason: 'payment belongs to another product' };
  }
  if (state.metadata.intentId && state.metadata.intentId !== expected.intentId) {
    return { ok: false, code: 'metadata_mismatch', reason: 'payment belongs to another intent' };
  }
  if (state.disputed) {
    return { ok: false, code: 'payment_disputed', reason: 'payment is disputed' };
  }
  if (state.refundedCents && state.refundedCents > 0) {
    return { ok: false, code: 'payment_refunded', reason: 'payment is refunded' };
  }
  if (!state.chargeId) {
    return {
      ok: false,
      code: 'no_capture',
      reason: 'payment has no captured charge yet',
      retryable: true,
    };
  }
  return { ok: true, chargeId: state.chargeId };
}

function parseSignature(
  header: string | undefined,
): { timestamp: number; v1: string[] } | null {
  if (!header) return null;
  let timestamp = 0;
  const v1: string[] = [];
  for (const part of header.split(',')) {
    const [key, value] = part.trim().split('=', 2);
    if (key === 't' && value) timestamp = Number(value);
    if (key === 'v1' && value) v1.push(value);
  }
  if (!Number.isSafeInteger(timestamp) || timestamp <= 0 || v1.length === 0) {
    return null;
  }
  return { timestamp, v1 };
}

export function verifyStripeSignature(
  rawBody: Uint8Array,
  signature: string | undefined,
  secret: string,
  toleranceSec = 300,
  nowSec = Math.floor(Date.now() / 1000),
): boolean {
  if (!secret) return false;
  const parsed = parseSignature(signature);
  if (!parsed) return false;
  if (Math.abs(nowSec - parsed.timestamp) > toleranceSec) return false;
  const signed = Buffer.concat([
    Buffer.from(`${parsed.timestamp}.`),
    Buffer.from(rawBody),
  ]);
  const expected = createHmac('sha256', secret).update(signed).digest('hex');
  const expectedBuf = Buffer.from(expected, 'utf8');
  return parsed.v1.some((candidate) => {
    const candidateBuf = Buffer.from(candidate, 'utf8');
    return (
      candidateBuf.length === expectedBuf.length &&
      timingSafeEqual(candidateBuf, expectedBuf)
    );
  });
}

export class StripeSignatureError extends Error {
  constructor(message = 'Invalid Stripe webhook signature') {
    super(message);
    this.name = 'StripeSignatureError';
  }
}

export function verifyStripeWebhookEvent(
  rawBody: Uint8Array,
  signature: string | undefined,
  secret: string,
  toleranceSec = 300,
  nowSec = Math.floor(Date.now() / 1000),
): StripeVerifiedEvent {
  if (!verifyStripeSignature(rawBody, signature, secret, toleranceSec, nowSec)) {
    throw new StripeSignatureError();
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(rawBody).toString('utf8'));
  } catch {
    throw new StripeSignatureError('Stripe webhook body is not valid JSON');
  }
  const event = parsed as {
    id?: unknown;
    type?: unknown;
    data?: { object?: unknown };
  } | null;
  if (
    !event ||
    typeof event.id !== 'string' ||
    !event.id ||
    typeof event.type !== 'string' ||
    !event.type ||
    !event.data ||
    typeof event.data.object !== 'object' ||
    event.data.object === null
  ) {
    throw new StripeSignatureError('Stripe webhook event is malformed');
  }
  return {
    id: event.id,
    type: event.type,
    object: event.data.object as StripeEventObject,
  };
}

export class StripeError extends Error {
  readonly status?: number;
  constructor(message: string, status?: number) {
    super(message);
    this.name = 'StripeError';
    this.status = status;
  }
}

export interface CreatePledgeCheckoutParams {
  intentId: string;
  campaignId: string;
  amountCents: number;
  feeCents?: number;
  currency: string;
  /** Hosted Checkout payment method; defaults to card. */
  method?: StripeFiatMethod;
  expiresAt: Date;
  successUrl: string;
  cancelUrl: string;
  productName?: string;
}

function formBody(
  params: Record<string, string | number | boolean | undefined>,
): string {
  const body = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined) body.set(key, String(value));
  }
  return body.toString();
}

export class StripeClient {
  private readonly cfg: { secretKey: string; apiBase?: string };
  private readonly fetchImpl: FetchLike;

  constructor(
    cfg: { secretKey: string; apiBase?: string },
    fetchImpl: FetchLike = fetch as FetchLike,
  ) {
    this.cfg = cfg;
    this.fetchImpl = fetchImpl;
  }

  private async call(
    path: string,
    init: RequestInit & { body?: string } = {},
  ): Promise<Response> {
    const headers: Record<string, string> = {
      authorization: `Bearer ${this.cfg.secretKey}`,
      ...(init.body ? { 'content-type': 'application/x-www-form-urlencoded' } : {}),
      ...((init.headers as Record<string, string>) ?? {}),
    };
    const timeout =
      typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
        ? AbortSignal.timeout(15_000)
        : undefined;
    const apiBase = (this.cfg.apiBase || 'https://api.stripe.com').replace(/\/+$/, '');
    return this.fetchImpl(`${apiBase}${path}`, {
      ...init,
      headers,
      ...(timeout ? { signal: timeout } : {}),
    });
  }

  private async json<T>(res: Response, what: string): Promise<T> {
    if (!res.ok) {
      const detail = (await res.text().catch(() => '')).slice(0, 300);
      throw new StripeError(
        `stripe ${what} ${res.status}${detail ? `: ${detail}` : ''}`,
        res.status,
      );
    }
    return (await res.json()) as T;
  }

  async createPledgeCheckout(
    params: CreatePledgeCheckoutParams,
  ): Promise<StripeCheckoutSession> {
    const currency = params.currency.toLowerCase();
    const method = params.method ?? 'card';
    if (method === 'wechat_pay' && currency !== 'cny') {
      throw new StripeError('stripe wechat_pay checkout requires CNY');
    }
    const feeCents = params.feeCents ?? 0;
    const lineItems: Record<string, string | number> = {
      'line_items[0][quantity]': 1,
      'line_items[0][price_data][currency]': currency,
      'line_items[0][price_data][unit_amount]': params.amountCents,
      'line_items[0][price_data][product_data][name]':
        params.productName || 'IDIF campaign pledge',
    };
    if (feeCents > 0) {
      // Shown as its own line so the payer sees the card fee added on top of
      // the pledged amount, matching ../router.
      lineItems['line_items[1][quantity]'] = 1;
      lineItems['line_items[1][price_data][currency]'] = currency;
      lineItems['line_items[1][price_data][unit_amount]'] = feeCents;
      lineItems['line_items[1][price_data][product_data][name]'] =
        'Stripe processing fee';
    }
    const body = formBody({
      mode: 'payment',
      success_url: params.successUrl,
      cancel_url: params.cancelUrl,
      client_reference_id: params.intentId,
      expires_at: Math.floor(params.expiresAt.getTime() / 1000),
      'payment_method_types[0]': method,
      ...(method === 'wechat_pay'
        ? { 'payment_method_options[wechat_pay][client]': 'web' }
        : {}),
      'metadata[kind]': 'idif_pledge',
      'metadata[intentId]': params.intentId,
      'metadata[campaignId]': params.campaignId,
      'payment_intent_data[metadata][kind]': 'idif_pledge',
      'payment_intent_data[metadata][intentId]': params.intentId,
      'payment_intent_data[metadata][campaignId]': params.campaignId,
      ...lineItems,
    });
    const res = await this.call('/v1/checkout/sessions', { method: 'POST', body });
    const session = await this.json<StripeCheckoutSession>(res, 'checkout session');
    if (!session.id || !session.url) {
      throw new StripeError('stripe checkout session missing id/url');
    }
    return session;
  }

  /** Retrieve the authoritative Checkout Session before settling a pledge. */
  async getCheckoutSession(sessionId: string): Promise<StripeCheckoutSession> {
    const id = (sessionId ?? '').trim();
    if (!id) throw new StripeError('stripe checkout session id is required');
    const res = await this.call(
      `/v1/checkout/sessions/${encodeURIComponent(id)}`
        + '?expand[]=payment_intent.latest_charge&expand[]=payment_intent.payment_method',
      { method: 'GET' },
    );
    const session = await this.json<StripeCheckoutSession>(res, 'checkout session read');
    if (!session.id) throw new StripeError('stripe checkout session missing id');
    return session;
  }
}
