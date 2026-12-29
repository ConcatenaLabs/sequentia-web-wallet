// A sale found again from the phrase alone (paylock-recover.js), over chains and a library made up
// here; tooling/paylock_webwallet.py runs it on real nodes (lost, lostpaid, lostback).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { HDKey, mnemonicToSeedSync } from './btc.js';
import { saleKey, sealSale, openSale, claimLeaves, receiveProgram, createRecovery } from './paylock-recover.js';

const root = HDKey.fromMasterSeed(mnemonicToSeedSync('abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about'));
const other = HDKey.fromMasterSeed(mnemonicToSeedSync('legal winner thank year wave sausage worth useful legal winner thank yellow'));
const TXID = 'ab'.repeat(32), LOCK = TXID + ':1', ASSET = 'aa'.repeat(32), T0 = 1_800_000_000;
const hex = (n, len) => n.toString(16).padStart(len * 2, '0');
const flip = (h) => h.match(/../g).reverse().join('');
const keys = (i) => ({ buyer: 'b0' + hex(i, 31), seller: '5e' + hex(i, 31), receiveKey: '02' + hex(i, 32) });
const terms = (i) => ({ asset: ASSET, atoms: 1000, price_sat: 50000, buyer: '77'.repeat(32), seller: keys(i).seller, receive_key: keys(i).receiveKey, floor: 99, deadline: 106, refund_at: 106 });
// As PayLockTerms::claim_leaf writes it.
const leaf = async (t) => '20' + t.buyer + 'ad' + 'b8' + '7576' + '01' + hex(t.floor, 1) + 'a069' + '01' + hex(t.deadline, 1) + 'a169' + '53' + 'b9' + '00' + '88'
  + '20' + await receiveProgram(t.receive_key) + '88' + '08' + flip(hex(t.price_sat, 8)) + 'df';
// A script of its own for every set of terms.
const spkOf = (t) => '5120' + createHash('sha256').update(JSON.stringify(t)).digest('hex');

test('the note is this wallet\'s alone, and of one lock', async () => {
  const k = await saleKey(root), t = terms(T0), n = await sealSale(k, LOCK, { index: T0, terms: t });
  assert.deepEqual(await openSale(k, LOCK, n), { index: T0, terms: t });
  assert.equal(await openSale(await saleKey(other), LOCK, n), null);
  assert.equal(await openSale(k, TXID + ':0', n), null);
  assert.equal(await openSale(k, LOCK, n.slice(0, -2) + '00'), null);
  assert.notEqual(n, await sealSale(k, LOCK, { index: T0, terms: t }), 'two notes of one sale share nothing');
  assert.ok(n.length / 2 < 1024, 'fits what a service keeps');
});

test('a claim shows the terms of its lock', async () => {
  const t = terms(T0);
  const [l, ...more] = claimLeaves('0200ff' + await leaf(t) + '21c0');
  assert.deepEqual([l.buyer, l.floor, l.deadline, l.price_sat, l.program], [t.buyer, 99, 106, 50000, await receiveProgram(t.receive_key)]);
  assert.equal(more.length, 0);
  assert.deepEqual(claimLeaves('00'.repeat(500)), []);
  // Heights as script numbers: 144,256 is 803302 with its sign byte clear.
  const far = claimLeaves((await leaf(t)).replace('0163a069', '03803302a069'));
  assert.equal(far[0].floor, 144256);
});

// One own spend paying `t`'s lock at output 1. `w` says what the chains and the services answer.
function finder(t, w = {}){
  const checked = new Set();
  const ctx = {
    wasm: { payLockScripts: (T) => ({ scriptPubkey: spkOf(JSON.parse(T)), receiveAddress: 'addr', receiveScriptPubkey: 'rspk' }) }, btcNetwork: 'testnet',
    signer: () => ({ payLockKeys: keys }), root: () => root, now: () => (T0 + 3600) * 1000,
    services: [{ url: 'a' }, { url: 'b' }],
    ask: async (v) => { const r = (w.services || {})[v.url]; if (r === undefined) throw new Error('no such sale'); if (r === 'down') throw new Error('timeout'); return r; },
    btc: { paymentsTo: async () => [{ txid: 'p', vout: 0, confirmed: true }], outspend: async () => ({ known: true, spent: !!w.collected, confirmed: !!w.collected }) },
    seq: { txStatus: async () => ({ confirmed: true }), blockTime: async () => T0 + (w.late || 90), outspend: async () => (w.spent ? { known: true, spent: true, confirmed: true, txid: 'claim' } : { known: true, spent: false }),
      txHex: async () => w.spent },
    ownSpends: () => [{ txid: TXID, hex: () => tx(t) }], known: () => new Set(w.known || []), checked,
  };
  return { find: () => createRecovery(ctx).find(), checked };
}
// An Elements transaction with one input and two explicit outputs; the lock is the second.
function tx(t){
  const out = (spk, v) => '01' + flip(ASSET) + '01' + hex(v, 8) + '00' + hex(spk.length / 2, 1) + spk;
  return '02000000' + '00' + '01' + '11'.repeat(32) + '00000000' + '00' + 'feffffff' + '02' + out('0014' + '22'.repeat(20), 5) + out(spkOf(t), t.atoms) + '00000000';
}

test('claimed: the sale is rebuilt from the chain and the phrase, with every service gone', async () => {
  const t = terms(T0), f = finder(t, { spent: 'ff' + await leaf(t), services: { a: 'down', b: 'down' } });
  const [r, ...more] = await f.find();
  assert.deepEqual([r.terms, r.index, r.role, r.lock.txid, r.lock.vout, more.length], [t, T0, 'seller', TXID, 1, 0]);
  assert.equal(f.checked.size, 0, 'looked at again until the bitcoin is home');
  const done = finder(t, { spent: 'ff' + await leaf(t), collected: true });
  assert.deepEqual(await done.find(), []);
  assert.ok(done.checked.has(TXID));
});

test('claimed: a clock that was an hour wrong does not hide it', async () => {
  const t = terms(T0);
  assert.equal((await finder(t, { spent: 'ff' + await leaf(t), late: -3000 }).find()).length, 1);
});

test('unpaid: one service with the note is enough, and a false note is nothing', async () => {
  const t = terms(T0), good = await sealSale(await saleKey(root), LOCK, { index: T0, terms: t });
  const f = finder(t, { services: { a: 'down', b: { note: good, refund_txids: ['r1'] } } });
  const [r] = await f.find();
  assert.deepEqual([r.terms, r.refund_ids, r.found], [t, ['r1'], true]);
  // Terms that make another lock, and another wallet's keys.
  for (const bad of [{ index: T0, terms: { ...t, price_sat: 1 } }, { index: T0 + 1, terms: t }])
    assert.deepEqual(await finder(t, { services: { a: { note: await sealSale(await saleKey(root), LOCK, bad) } } }).find(), []);
});

test('what cannot be told yet is looked at again, and a known sale is left alone', async () => {
  const t = terms(T0);
  const down = finder(t, { services: { a: 'down' } });
  assert.deepEqual([await down.find(), down.checked.size], [[], 0]);
  const known = finder(t, { known: [LOCK] });
  assert.deepEqual([await known.find(), known.checked.size], [[], 1]);
  const refunded = finder(t, { spent: 'ffff' });
  assert.deepEqual([await refunded.find(), refunded.checked.size], [[], 1]);
});
