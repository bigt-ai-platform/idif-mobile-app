import assert from 'node:assert/strict';
import test from 'node:test';
import {
  grossUpStripeChargeCents,
  stripeProviderState,
  stripeRuntimeConfig,
  verifyStripeCapture,
  verifyStripeWebhookEvent,
} from './stripe.ts';
import {
  centsForBig,
  cnyCentsForEurCents,
  ethAmountForBig,
  ethAmountForEur,
  parseCnyPerEurSpot,
  parseEthEurSpot,
  EUR_PER_BIG,
  eurForBig,
} from './rates.ts';

test('grosses up a card charge to cover the Stripe fee', () => {
  assert.equal(grossUpStripeChargeCents(5000, 300, 25), 5181);
  assert.equal(grossUpStripeChargeCents(5000, 0, 0), 5000);
  assert.throws(() => grossUpStripeChargeCents(0, 300, 25));
});

test('maps a paid Checkout Session to a captured provider state', () => {
  const state = stripeProviderState({
    id: 'cs_test_1',
    status: 'complete',
    payment_status: 'paid',
    amount_total: 5178,
    currency: 'usd',
    client_reference_id: 'intent-1',
    metadata: { kind: 'idif_pledge', intentId: 'intent-1' },
    payment_intent: {
      id: 'pi_1',
      status: 'succeeded',
      amount: 5178,
      amount_received: 5178,
      currency: 'usd',
      metadata: { kind: 'idif_pledge', intentId: 'intent-1' },
      latest_charge: { id: 'ch_1', refunded: false, disputed: false, amount_refunded: 0 },
    },
  });
  assert.equal(state.status, 'succeeded');
  assert.equal(state.amountCents, 5178);
  assert.equal(state.currency, 'usd');
  assert.equal(state.chargeId, 'pi_1');
  const verdict = verifyStripeCapture(state, {
    intentId: 'intent-1',
    amountCents: 5178,
    currency: 'usd',
  });
  assert.deepEqual(verdict, { ok: true, chargeId: 'pi_1' });
});

test('rejects a capture with mismatched amount, currency, product or refund', () => {
  const base = stripeProviderState({
    id: 'cs_test_1',
    status: 'complete',
    payment_status: 'paid',
    amount_total: 5178,
    currency: 'usd',
    payment_intent: {
      id: 'pi_1',
      status: 'succeeded',
      amount_received: 5178,
      currency: 'usd',
      metadata: { kind: 'idif_pledge', intentId: 'intent-1' },
      latest_charge: { id: 'ch_1' },
    },
  });
  assert.equal(
    verifyStripeCapture(base, { intentId: 'intent-1', amountCents: 5000, currency: 'usd' }).ok,
    false,
  );
  assert.equal(
    verifyStripeCapture(base, { intentId: 'intent-1', amountCents: 5178, currency: 'eur' }).ok,
    false,
  );
  assert.equal(
    verifyStripeCapture(base, { intentId: 'other', amountCents: 5178, currency: 'usd' }).ok,
    false,
  );
  const refunded = stripeProviderState({
    id: 'cs_test_1',
    status: 'complete',
    payment_status: 'paid',
    amount_total: 5178,
    currency: 'usd',
    payment_intent: {
      id: 'pi_1',
      status: 'succeeded',
      amount_received: 5178,
      currency: 'usd',
      metadata: { kind: 'idif_pledge', intentId: 'intent-1' },
      latest_charge: { id: 'ch_1', refunded: true, amount_refunded: 5178 },
    },
  });
  const verdict = verifyStripeCapture(refunded, {
    intentId: 'intent-1',
    amountCents: 5178,
    currency: 'usd',
  });
  assert.equal(verdict.ok, false);
  if (!verdict.ok) assert.equal(verdict.code, 'payment_refunded');
});

test('verifies a signed webhook payload and rejects a tampered one', async () => {
  const { createHmac } = await import('node:crypto');
  const secret = 'whsec_test_secret';
  const raw = Buffer.from(
    JSON.stringify({
      id: 'evt_1',
      type: 'checkout.session.completed',
      data: { object: { id: 'cs_test_1', metadata: { kind: 'idif_pledge', intentId: 'intent-1' } } },
    }),
  );
  const now = Math.floor(Date.now() / 1000);
  const sign = (body: Buffer) =>
    createHmac('sha256', secret).update(`${now}.${body.toString('utf8')}`).digest('hex');
  const event = verifyStripeWebhookEvent(raw, `t=${now},v1=${sign(raw)}`, secret, 300, now);
  assert.equal(event.id, 'evt_1');
  assert.equal(event.type, 'checkout.session.completed');
  const tampered = Buffer.from(raw.toString('utf8').replace('intent-1', 'intent-2'));
  assert.throws(() =>
    verifyStripeWebhookEvent(tampered, `t=${now},v1=${sign(raw)}`, secret, 300, now),
  );
});

test('resolves Stripe configuration defaults from the environment', () => {
  const config = stripeRuntimeConfig({
    STRIPE_SECRET_KEY: ' sk_test_1 ',
    STRIPE_WEBHOOK_SECRET: 'whsec_1',
    STRIPE_FEE_BPS: '250',
    STRIPE_FEE_FIXED_CENTS: '30',
    STRIPE_MIN_EUR: '2',
    STRIPE_MAX_EUR: '500',
  } as NodeJS.ProcessEnv);
  assert.equal(config.secretKey, 'sk_test_1');
  assert.equal(config.currency, 'eur');
  assert.equal(config.feeBps, 250);
  assert.equal(config.feeFixedCents, 30);
  assert.equal(config.minEur, 2);
  assert.equal(config.maxEur, 500);
});

test('converts BIG pledges to EUR cents and ETH quotes', () => {
  assert.equal(EUR_PER_BIG, 0.01);
  assert.equal(eurForBig(100), 1);
  assert.equal(centsForBig(100), 100);
  assert.equal(cnyCentsForEurCents(100, 7.2), 720);
  assert.equal(ethAmountForEur(50, 3000), '0.016667');
  assert.equal(ethAmountForBig(100, 3000), '0.000334');
  assert.equal(parseEthEurSpot({ data: { amount: '3123.45' } }), 3123.45);
  assert.equal(parseEthEurSpot({ data: { amount: 'nope' } }), null);
  assert.equal(parseCnyPerEurSpot({ rates: { CNY: 7.12 } }), 7.12);
  assert.equal(parseCnyPerEurSpot({ rates: { CNY: 'nope' } }), null);
});
