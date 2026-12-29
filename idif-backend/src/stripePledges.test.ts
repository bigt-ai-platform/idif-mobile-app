import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import test from 'node:test';
import {
  createStripePledgeIntent,
  handleStripePledgeWebhook,
  StripePledgeError,
  type StripePledgeIntentRecord,
  type StripePledgeStore,
} from './stripePledges.ts';

const SECRET = 'sk_test_idif';
const WEBHOOK_SECRET = 'whsec_idif_test';

function withStripeEnv<T>(fn: () => Promise<T> | T): Promise<T> {
  const previous = {
    STRIPE_SECRET_KEY: process.env.STRIPE_SECRET_KEY,
    STRIPE_WEBHOOK_SECRET: process.env.STRIPE_WEBHOOK_SECRET,
    STRIPE_FEE_BPS: process.env.STRIPE_FEE_BPS,
    STRIPE_FEE_FIXED_CENTS: process.env.STRIPE_FEE_FIXED_CENTS,
    STRIPE_CURRENCY: process.env.STRIPE_CURRENCY,
    IDIF_PLATFORM_FEE_BPS: process.env.IDIF_PLATFORM_FEE_BPS,
  };
  process.env.STRIPE_SECRET_KEY = SECRET;
  process.env.STRIPE_WEBHOOK_SECRET = WEBHOOK_SECRET;
  process.env.STRIPE_FEE_BPS = '300';
  process.env.STRIPE_FEE_FIXED_CENTS = '25';
  process.env.STRIPE_CURRENCY = 'eur';
  process.env.IDIF_PLATFORM_FEE_BPS = '300';
  return Promise.resolve(fn()).finally(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
}

function intentRecord(
  overrides: Partial<StripePledgeIntentRecord> = {},
): StripePledgeIntentRecord {
  const now = new Date();
  return {
    id: 'intent-1',
    campaignId: 'campaign-1',
    backerHash: 'a'.repeat(64),
    backerDid: 'did:key:z6Mkbacker',
    amount: 100,
    currency: 'BIG',
    fiatCurrency: 'eur',
    method: 'card',
    amountCents: 5000,
    feeCents: 325,
    platformFeeCents: 150,
    platformFeeBps: 300,
    stripeFeeCents: 175,
    totalCents: 5000,
    anon: false,
    units: null,
    status: 'pending',
    checkoutSessionId: null,
    checkoutUrl: null,
    paymentIntentId: null,
    txRef: 'stripe-intent:intent-1',
    paidAt: null,
    expiresAt: new Date(now.getTime() + 60 * 60_000).toISOString(),
    createdAt: now.toISOString(),
    ...overrides,
  };
}

function fakeStore() {
  let intent: StripePledgeIntentRecord | null = null;
  let reusable: StripePledgeIntentRecord | null = null;
  let completed = 0;
  let reversed: string | null = null;
  const store: StripePledgeStore = {
    campaignDetail: async () => ({
      campaign: {
        owner: 'did:key:z6Mkowner',
        status: 'open',
        currency: 'BIG',
        title: 'AquaLoop',
      },
    }),
    findReusableStripePledgeIntent: async () => reusable,
    createStripePledgeIntent: async (input) => {
      intent = intentRecord({
        id: input.id,
        campaignId: input.campaignId,
        backerDid: input.backerDid,
        amount: input.amount,
        currency: input.currency,
        fiatCurrency: input.fiatCurrency,
        method: input.method,
        amountCents: input.amountCents,
        feeCents: input.feeCents,
        platformFeeCents: input.platformFeeCents,
        platformFeeBps: input.platformFeeBps,
        stripeFeeCents: input.stripeFeeCents,
        totalCents: input.totalCents,
        anon: input.anon,
        units: input.units,
        txRef: input.txRef,
        expiresAt: input.expiresAt.toISOString(),
      });
      return intent;
    },
    updateStripePledgeIntentCheckout: async (id, patch) => {
      if (!intent || intent.id !== id) throw new Error('missing intent');
      intent = {
        ...intent,
        checkoutSessionId: patch.checkoutSessionId,
        checkoutUrl: patch.checkoutUrl,
        paymentIntentId: patch.paymentIntentId,
        expiresAt: patch.expiresAt.toISOString(),
      };
      return intent;
    },
    stripePledgeIntent: async (id) => (intent && intent.id === id ? intent : null),
    stripePledgeIntentByPaymentIntent: async (paymentIntentId) =>
      intent && intent.paymentIntentId === paymentIntentId ? intent : null,
    expireStripePledgeIntent: async () => null,
    completeStripePledge: async (_id, input) => {
      completed += 1;
      if (intent) {
        intent = {
          ...intent,
          status: 'paid',
          checkoutSessionId: input.checkoutSessionId,
          paymentIntentId: input.paymentIntentId,
          paidAt: new Date().toISOString(),
        };
      }
      return { settled: true, duplicate: false };
    },
    reverseStripePledge: async (id, status) => {
      reversed = `${id}:${status}`;
      return { reversed: true };
    },
  };
  return {
    store,
    setIntent: (next: StripePledgeIntentRecord | null) => {
      intent = next;
    },
    setReusable: (next: StripePledgeIntentRecord | null) => {
      reusable = next;
    },
    get intent() {
      return intent;
    },
    get completed() {
      return completed;
    },
    get reversed() {
      return reversed;
    },
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body),
  } as unknown as Response;
}

function formBody(init?: RequestInit): URLSearchParams {
  return new URLSearchParams(String(init?.body ?? ''));
}

function signedEvent(type: string, object: Record<string, unknown>) {
  const raw = Buffer.from(JSON.stringify({ id: 'evt_1', type, data: { object } }));
  const timestamp = Math.floor(Date.now() / 1000);
  const signature = createHmac('sha256', WEBHOOK_SECRET)
    .update(`${timestamp}.${raw.toString('utf8')}`)
    .digest('hex');
  return { raw, header: `t=${timestamp},v1=${signature}` };
}

test('creates a card Checkout Session priced from the BIG pledge in USD', async () => {
  const fake = fakeStore();
  let sentBody: URLSearchParams | null = null;
  let sentUrl = '';
  const fetchImpl = async (url: string, init?: RequestInit) => {
    sentUrl = url;
    sentBody = formBody(init);
    return jsonResponse({
      id: 'cs_test_1',
      url: 'https://checkout.stripe.test/c/pay/cs_test_1',
      expires_at: Math.floor(Date.now() / 1000) + 3600,
    });
  };
  await withStripeEnv(async () => {
    const result = await createStripePledgeIntent({
      store: fake.store,
      backerDid: 'did:key:z6Mkbacker',
      campaignId: 'campaign-1',
      amount: 5000,
      fetchImpl,
    });
    assert.equal(result.intent.amountCents, 5000);
    assert.equal(result.intent.feeCents, 325);
    assert.equal(result.intent.platformFeeCents, 150);
    assert.equal(result.intent.stripeFeeCents, 175);
    assert.equal(result.intent.platformFeeBps, 300);
    assert.equal(result.intent.totalCents, 5000);
    assert.equal(result.intent.receiverNetCents, 4675);
    assert.equal(result.intent.checkoutUrl, 'https://checkout.stripe.test/c/pay/cs_test_1');
    assert.equal(result.intent.txRef, `stripe-intent:${result.intent.id}`);
  });
  assert.match(sentUrl, /\/v1\/checkout\/sessions$/);
  const body = sentBody as unknown as URLSearchParams;
  assert.equal(body.get('line_items[0][price_data][unit_amount]'), '5000');
  assert.equal(body.get('line_items[1][price_data][unit_amount]'), null);
  assert.equal(body.get('line_items[0][price_data][currency]'), 'eur');
  assert.equal(body.get('payment_method_types[0]'), 'card');
  assert.equal(body.get('metadata[kind]'), 'idif_pledge');
  assert.equal(body.get('metadata[intentId]'), resultId(fake));
  assert.match(String(body.get('success_url')), /stripe=success/);
});

test('creates Alipay and WeChat Pay Checkout Sessions in CNY', async () => {
  for (const method of ['alipay', 'wechat_pay'] as const) {
    const fake = fakeStore();
    let sentBody: URLSearchParams | null = null;
    const fetchImpl = async (_url: string, init?: RequestInit) => {
      sentBody = formBody(init);
      return jsonResponse({
        id: `cs_${method}`,
        url: `https://checkout.stripe.test/c/pay/cs_${method}`,
        expires_at: Math.floor(Date.now() / 1000) + 3600,
      });
    };
    await withStripeEnv(async () => {
      const result = await createStripePledgeIntent({
        store: fake.store,
        backerDid: 'did:key:z6Mkbacker',
        campaignId: 'campaign-1',
        amount: 5000,
        method,
        cnyPerEur: 7.8,
        platformFeeBps: 300,
        fetchImpl,
      });
      assert.equal(result.intent.method, method);
      assert.equal(result.intent.fiatCurrency, 'cny');
      assert.equal(result.intent.amountCents, 39000);
      assert.equal(result.intent.totalCents, 39000);
      assert.equal(result.intent.platformFeeCents, 1170);
      assert.equal(result.intent.stripeFeeCents, 1365);
      assert.equal(result.intent.feeCents, 2535);
      assert.equal(result.intent.receiverNetCents, 36465);
    });
    const body = sentBody as unknown as URLSearchParams;
    assert.equal(body.get('payment_method_types[0]'), method);
    assert.equal(body.get('line_items[0][price_data][currency]'), 'cny');
    assert.equal(body.get('line_items[0][price_data][unit_amount]'), '39000');
    assert.equal(body.get('line_items[1][price_data][unit_amount]'), null);
    if (method === 'wechat_pay') {
      assert.equal(body.get('payment_method_options[wechat_pay][client]'), 'web');
    }
  }
});

function resultId(fake: ReturnType<typeof fakeStore>): string {
  return fake.intent?.id ?? '';
}

test('reuses an unexpired pending Checkout Session', async () => {
  const fake = fakeStore();
  const existing = intentRecord({
    id: 'intent-reused',
    checkoutSessionId: 'cs_existing',
    checkoutUrl: 'https://checkout.stripe.test/c/pay/cs_existing',
  });
  fake.setReusable(existing);
  let called = 0;
  await withStripeEnv(async () => {
    const result = await createStripePledgeIntent({
      store: fake.store,
      backerDid: 'did:key:z6Mkbacker',
      campaignId: 'campaign-1',
      amount: 100,
      fetchImpl: async () => {
        called += 1;
        return jsonResponse({});
      },
    });
    assert.equal(result.intent.id, 'intent-reused');
    assert.equal(result.intent.checkoutUrl, 'https://checkout.stripe.test/c/pay/cs_existing');
  });
  assert.equal(called, 0);
});

test('webhook settles a pledge only after re-reading the paid session from Stripe', async () => {
  const fake = fakeStore();
  fake.setIntent(intentRecord({ checkoutSessionId: 'cs_test_1' }));
  let getUrl = '';
  const fetchImpl = async (url: string) => {
    getUrl = url;
    return jsonResponse({
      id: 'cs_test_1',
      status: 'complete',
      payment_status: 'paid',
      amount_total: 5000,
      currency: 'eur',
      metadata: { kind: 'idif_pledge', intentId: 'intent-1' },
      payment_intent: {
        id: 'pi_1',
        status: 'succeeded',
        amount: 5000,
        amount_received: 5000,
        currency: 'eur',
        metadata: { kind: 'idif_pledge', intentId: 'intent-1' },
        latest_charge: { id: 'ch_1', refunded: false, disputed: false, amount_refunded: 0 },
      },
    });
  };
  const event = signedEvent('checkout.session.completed', {
    id: 'cs_test_1',
    payment_status: 'paid',
    amount_total: 5000,
    currency: 'eur',
    metadata: { kind: 'idif_pledge', intentId: 'intent-1', campaignId: 'campaign-1' },
  });
  await withStripeEnv(async () => {
    const result = await handleStripePledgeWebhook({
      store: fake.store,
      rawBody: event.raw,
      signature: event.header,
      fetchImpl,
    });
    assert.equal(result.received, true);
    assert.equal(result.settled, true);
  });
  assert.equal(fake.completed, 1);
  assert.match(getUrl, /\/v1\/checkout\/sessions\/cs_test_1\?/);
  assert.equal(fake.intent?.status, 'paid');
});

test('webhook ignores sessions from another product and rejects bad signatures', async () => {
  const fake = fakeStore();
  const otherProduct = signedEvent('checkout.session.completed', {
    id: 'cs_other',
    payment_status: 'paid',
    amount_total: 100,
    currency: 'usd',
    metadata: { kind: 'router_credits', intentId: 'x' },
  });
  await withStripeEnv(async () => {
    const ignored = await handleStripePledgeWebhook({
      store: fake.store,
      rawBody: otherProduct.raw,
      signature: otherProduct.header,
    });
    assert.equal(ignored.ignored, 'not_idif_pledge');
    await assert.rejects(
      () =>
        handleStripePledgeWebhook({
          store: fake.store,
          rawBody: otherProduct.raw,
          signature: 't=1,v1=deadbeef',
        }),
      (error: unknown) =>
        error instanceof StripePledgeError &&
        error.status === 400 &&
        error.code === 'invalid_signature',
    );
  });
});

test('a refund event reverses a settled card pledge', async () => {
  const fake = fakeStore();
  fake.setIntent(
    intentRecord({
      status: 'paid',
      checkoutSessionId: 'cs_test_1',
      paymentIntentId: 'pi_1',
    }),
  );
  const event = signedEvent('charge.refunded', {
    id: 'ch_1',
    payment_intent: 'pi_1',
    amount_refunded: 5178,
    currency: 'usd',
  });
  await withStripeEnv(async () => {
    const result = await handleStripePledgeWebhook({
      store: fake.store,
      rawBody: event.raw,
      signature: event.header,
    });
    assert.equal(result.ignored, 'refunded');
  });
  assert.equal(fake.reversed, 'intent-1:refunded');
});
