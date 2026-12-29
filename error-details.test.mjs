import test from 'node:test';
import assert from 'node:assert';
import { createErrorDetails, rawOf } from './error-details.js';
import { tradeRefusal, TRADE_REFUSALS } from './trade-refusal.js';

test('the words keep what the code said behind them, for ten minutes', () => {
  let t = 1000;
  const d = createErrorDetails({ now: () => t });
  assert.equal(d.note('It did not work.', new Error('rpc -26: bad thing')), 'It did not work.');
  assert.match(d.find('Swap failed: It did not work.').raw, /rpc -26/);
  assert.equal(d.find('Another message'), null);
  d.note('Same.', new Error('Same.'));
  assert.equal(d.find('Same.'), null, 'nothing to add when the words are the error');
  t += 11 * 60 * 1000;
  assert.equal(d.find('It did not work.'), null);
});

test('the details carry the cause and its code, and no key or address', () => {
  const e = new Error('claim failed'); e.cause = Object.assign(new Error('node said no'), { code: -25 });
  assert.equal(rawOf(e), 'claim failed < node said no [-25]');
  const raw = rawOf(new Error('tx ' + 'ab'.repeat(32) + ' to tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx'));
  assert.doesNotMatch(raw, /abab|tb1q/);
});

test('every refusal of the relay and the maker has its words', () => {
  for (const [said, kind] of [
    ['take_amount exceeds active_amount', 'size'],
    ['peer failed the lift: partly_taken other trades took part of this offer; 400 left', 'size'],
    ['peer failed the lift: offer_filled offer already taken; nothing is left', 'gone'],
    ['offer has a lift in progress; retry when it frees', 'busy'],
    ['peer failed the lift: busy another lift is in flight (whole-HTLC, one at a time)', 'busy'],
    ['peer failed the lift: stale_offer this maker process serves offer a, not b', 'changed'],
    ['peer failed the lift: draining this maker is shutting down for a re-quote', 'changed'],
    ['offer not found or not open', 'changed'],
    ['peer failed the lift: below_min_fill take 1 is below this offer\'s min_fill 5', 'small'],
    ['The swap was not confirmed in time.', 'late'],
    ['peer failed the lift: lock_failed the seller could not lock the asset', 'lock'],
    ['no completion service took the refund: no answer', 'service'],
    ['could not reach the order-book relay', 'relay'],
    ['the Bitcoin explorer answered 502', 'explorer'],
    ['timed out waiting for pay_lock_terms', 'silent'],
  ]) assert.deepEqual(tradeRefusal(new Error(said)), { kind, text: TRADE_REFUSALS[kind] }, said);
  assert.equal(tradeRefusal(new Error('something else')), null);
  for (const t of Object.values(TRADE_REFUSALS)) assert.doesNotMatch(t, /maker|taker|lift|HTLC|relay/i);
});
