// The wallet's UTXOs and joining the Bitcoin ones (utxos.js).
//   node --test utxos.test.mjs
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { btc, secp256k1 } from './btc.js';
import { planConsolidation, signConsolidation, MOST_JOINED, UTXO_WORDS, leftText } from './utxos.js';
import { forbiddenIn } from './user-trade.js';

const key = (b) => new Uint8Array(32).fill(b);
const own = (b) => btc.p2wpkh(secp256k1.getPublicKey(key(b), true), btc.TEST_NETWORK);
const size = (n) => Math.ceil(10.75 + 68 * n + 31);
const utxo = (i, value, confirmed = true) => ({ txid: i.toString(16).padStart(64, '0'), vout: 0, value: BigInt(value), confirmed, priv: key(1 + i % 3), script: own(1 + i % 3).script });
const many = (n, value) => Array.from({ length: n }, (_, i) => utxo(i + 1, value));
const opts = { rate: 2, size };

test('every confirmed UTXO goes into one, less the fee', () => {
  const p = planConsolidation([...many(9, 10_000), utxo(50, 7_000, false)], opts);
  assert.equal(p.join.length, 9);
  assert.equal(p.fee, BigInt(size(9) * 2));
  assert.equal(p.out + p.fee, 90_000n);
  assert.deepEqual([p.waiting, p.small, p.more], [1, 0, 0]);
});

test('one that costs more than it is worth stays out', () => {
  const p = planConsolidation([...many(3, 10_000), utxo(60, 136), utxo(61, 137)], opts);   // 68 vB at 2 sat/vB
  assert.equal(p.join.length, 4);
  assert.equal(p.small, 1);
});

test('nothing to do is said, and why', () => {
  assert.equal(planConsolidation([], opts).refused, 'one');
  assert.equal(planConsolidation(many(1, 50_000), opts).refused, 'one');
  assert.equal(planConsolidation([utxo(1, 50_000), utxo(2, 50_000, false)], opts).refused, 'one');
  assert.equal(planConsolidation(many(5, 100), opts).refused, 'small');
  assert.equal(planConsolidation([utxo(1, 50_000), utxo(2, 100)], opts).refused, 'small');
  assert.equal(planConsolidation(many(2, 300), opts).refused, 'small', 'the fee would leave dust');
  for (const why of ['one', 'small']) assert.ok(UTXO_WORDS[why]);
});

test('a very large wallet is joined a part at a time, the largest first, under the relay limit', () => {
  const p = planConsolidation([...many(MOST_JOINED + 30, 5_000), utxo(9999, 90_000)], opts);
  assert.equal(p.join.length, MOST_JOINED);
  assert.equal(p.join[0].value, 90_000n);
  assert.equal(p.more, 31);
  assert.ok(size(MOST_JOINED) < 100_000);
});

test('the signed transaction pays the wallet alone, at the rate asked, and can be replaced', () => {
  for (const rate of [1, 2, 7.5]) for (const n of [2, 9, 40]) {
    const p = planConsolidation(many(n, 10_000), { rate, size }), to = own(9).address, s = signConsolidation(btc, p, to, btc.TEST_NETWORK);
    const tx = btc.Transaction.fromRaw(Uint8Array.from(Buffer.from(s.hex, 'hex')), { allowUnknownInputs: true });
    assert.equal(tx.outputsLength, 1);
    assert.equal(tx.getOutput(0).amount, p.out);
    assert.deepEqual(tx.getOutput(0).script, own(9).script);
    assert.equal(tx.inputsLength, n);
    assert.equal(tx.getInput(0).sequence, 0xfffffffd);
    assert.ok(Number(p.fee) / s.vsize >= rate, `${n} at ${rate}: ${p.fee} for ${s.vsize}`);
  }
});

test('what is left out is said in words', () => {
  assert.equal(leftText({ waiting: 0, small: 0, more: 0 }), '');
  assert.equal(leftText({ waiting: 1, small: 2, more: 0 }), '1 UTXO still waiting for confirmation; 2 UTXOs worth less than the network fee to spend');
});

test('the words are for everyone: none of the wallet\'s internals, and never "coin"', () => {
  for (const [k, w] of Object.entries(UTXO_WORDS)) {
    const s = typeof w === 'function' ? String(w(2, 2, 2)) : w;
    assert.doesNotMatch(s, /\bcoins?\b/i, k);
    assert.deepEqual(forbiddenIn(s) || [], [], k);
  }
});

test('the page opens it from Settings, and holds it back while a swap is about to pay', () => {
  const html = readFileSync(new URL('./index.html', import.meta.url), 'utf8');
  assert.match(html, /\$\('btnUtxos'\)\.onclick=\(\)=>showUtxos\(\)/);
  assert.match(html, /swapPaying: \(\)=> !!payLock && payLock\.engine\.active\(\)/);
});
