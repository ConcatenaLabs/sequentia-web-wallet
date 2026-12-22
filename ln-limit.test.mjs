import test from 'node:test';
import assert from 'node:assert/strict';
import { lnRatesFor, lnLimitRefusal, lnLimitReference, LN_DAILY_LIMIT_REFERENCE } from './ln-limit.js';
import { DEFAULT_PAYMENT_LIMIT } from './seqln.js';
import { allowanceAtoms, SIGNER_DEFAULT_REFERENCE, SIGNER_UNVALUED_ATOMS } from './lightning-to-ark.js';
import { forbiddenIn } from './user-trade.js';

const USDX = '2a515539da5e6a60caa7766ecd65bac0c10d15717ddd2088844ba58f4d04b9de';
const EURX = 'e39685e718516156679088d9400d11a1eb82bf7cc27c5b9f5a614b8c91246d13';

test('the rates are the node\'s, by asset id, and Bitcoin\'s from its price', () => {
  const rates = { [USDX]: 100000000, [EURX]: 112000000 };
  const out = lnRatesFor([USDX, EURX, 'BTC', 'oamp:x', USDX], (h) => rates[h], 60000);
  assert.deepEqual(out, { [USDX]: 100000000, [EURX]: 112000000, btc: 6000000000000 });
});

test('an asset the node does not price gets no rate (the device holds it to its own atoms)', () => {
  assert.deepEqual(lnRatesFor([USDX], () => undefined, null), {});
  assert.deepEqual(lnRatesFor([USDX], () => 0, 0), {});
});

test('the default limit is 1,000 reference units a day, the signer\'s own figure', () => {
  assert.equal(LN_DAILY_LIMIT_REFERENCE, 1000);
  assert.deepEqual(DEFAULT_PAYMENT_LIMIT, { reference: 100_000_000_000, period: 86_400 });
  assert.equal(BigInt(DEFAULT_PAYMENT_LIMIT.reference), SIGNER_DEFAULT_REFERENCE);
  assert.equal(lnLimitReference(DEFAULT_PAYMENT_LIMIT), 1000);
  assert.ok(Object.isFrozen(DEFAULT_PAYMENT_LIMIT), 'nothing lifts the default by writing to it');
});

test('what the default lets a day\'s payments reach, in each asset', () => {
  // 1,000 units at one unit an atom-hundred-million: 1,000 whole USDX.
  assert.equal(allowanceAtoms(DEFAULT_PAYMENT_LIMIT, USDX, 100_000_000n), 1000n * 100_000_000n);
  // Bitcoin at 100,000 a coin: a hundredth of a coin.
  assert.equal(allowanceAtoms(DEFAULT_PAYMENT_LIMIT, 'btc', 100_000n * 100_000_000n), 1_000_000n);
  // An asset the wallet has no rate for.
  assert.equal(allowanceAtoms(DEFAULT_PAYMENT_LIMIT, EURX, null), SIGNER_UNVALUED_ATOMS);
  // Never none.
  for (const rate of [1n, 100_000_000n, null]) assert.notEqual(allowanceAtoms(DEFAULT_PAYMENT_LIMIT, USDX, rate), null);
});

test('the figure a page set is the one named, and none is named for limits in atoms', () => {
  assert.equal(lnLimitReference({ reference: 25_000_000_000 }), 250);
  assert.equal(lnLimitReference({}), 1000);
  assert.equal(lnLimitReference({ reference: null }), null);
  assert.equal(lnLimitReference({ default: 5_000_000 }), null);
});

test('a payment over the limit reads in plain words; anything else does not', () => {
  const m = "Your device declined this payment of 100000000 atoms of USDX: it is more than your device's payment limit for USDX still allows in this period. Nothing was sent and your channel is unchanged.";
  assert.equal(lnLimitRefusal(m),
    'This payment is over the daily limit your device sets for payments like it (about 1,000 USD a day). Nothing was sent.');
  assert.equal(lnLimitRefusal(m, 250), 'This payment is over the daily limit your device sets for payments like it (about 250 USD a day). Nothing was sent.');
  assert.equal(lnLimitRefusal(m, null), 'This payment is over the daily limit your device sets for payments like it. Nothing was sent.');
  assert.equal(lnLimitRefusal('pay: no route'), null);
  assert.deepEqual(forbiddenIn(lnLimitRefusal(m)), [], 'the words suit default mode too');
});
