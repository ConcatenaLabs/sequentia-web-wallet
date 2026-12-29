// The two BTC wizards (xswap.js, xrswap.js) and the payment lock (paylock-view.js): where the page
// offers it, a trade goes that way and the hash-locked handshake never starts; a maker without it,
// or a page without a service that answers, trades the hash-locked way as before.
//
// Run: node --test paylock-wizards.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';

const store = new Map();
globalThis.localStorage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) };
globalThis.document = { getElementById: () => null };
const X = await import('./xswap.js'), R = await import('./xrswap.js');

const ASSET = 'aa'.repeat(32);
const buyOffer = { offer_id: 'o1', maker_pubkey: '02' + 'bb'.repeat(32), base_amount: '1000000', want_amount: '100000', want_asset: 'BTC' };
const sellOffer = { offer_id: 'o2', maker_pubkey: '02' + 'bb'.repeat(32), want_amount: '1000000', offer_amount: '100000', offer_asset: 'BTC' };

function ctx(paylock){
  const did = [], node = () => ({ textContent: '', style: {}, classList: { toggle(){}, add(){}, remove(){} }, appendChild(){}, querySelector: () => null });
  const session = { sessionId: 's', send: async (m) => did.push('send ' + m.type), recv: async (t) => { did.push('wait ' + t); throw new Error('no answer'); },
    fail: async (c) => did.push('fail ' + c), close: () => did.push('close') };
  const C = { $: () => null, el: node, toast: () => {}, notice: (m) => did.push('notice ' + m), onExit: () => did.push('exit'), prettyErr: (e) => String(e.message || e), noteErr: (m) => m,
    assetMeta: () => ({ ticker: 'GOLD', precision: 8 }), fmtAtoms: String, feeRateFor: () => 100000000n, EXCHANGE_RATE_SCALE: 100000000,
    btcLeg: { claimKey: () => ({}) }, seqLeg: { refundKey: () => ({}) }, openCourierSession: async (o, atoms) => { did.push('open ' + atoms); return session; },
    modalRows: (r) => { did.push('review ' + r.title); return { m: { remove(){}, querySelector: () => null }, ok: {}, st: {} }; }, paylock };
  return { C, did };
}
const lock = (answer, did, ready = true) => ({ ready: async () => ready,
  takeBuy: async (o) => { did.push(`buy ${o.atoms} for ${o.sats}`); if (answer instanceof Error) throw answer; return answer; },
  takeSell: async (o) => { did.push(`sell ${o.atoms} for ${o.sats}`); if (answer instanceof Error) throw answer; return answer; } });
const settle = () => new Promise((r) => setTimeout(r, 30));
async function buy(answer, ready){
  const calls = [], t = ctx(lock(answer, calls, ready));
  X.initXswap(t.C);
  X.openFromComposer({ courier: true, offer: buyOffer, market: { seq_asset: ASSET }, seq_amount: 250000n, btc_amount: 25000n });
  await settle(); return { calls, did: t.did };
}
async function sell(answer, ready){
  const calls = [], t = ctx(lock(answer, calls, ready));
  R.initXrswap(t.C);
  R.openReverseFromComposer({ offer: sellOffer, market: { seq_asset: ASSET }, seq_amount: 250000n, btc_amount: 25000n });
  await settle(); return { calls, did: t.did };
}

test('a trade under way with the payment lock never starts the hash-locked handshake', async () => {
  for (const [go, call] of [[buy, 'buy 250000 for 25000'], [sell, 'sell 250000 for 25000']]){
    const { calls, did } = await go({ started: true });
    assert.deepEqual(calls, [call], 'the slice at the signed price');
    assert.ok(!did.some((d) => /^(send|wait|review)/.test(d)), did.join());
    assert.ok(!did.includes('close'), 'the engine keeps the session');
    assert.ok(did.includes('exit'), 'back to the composer');
  }
});

test('a user who declines ends it, and nothing else is tried', async () => {
  for (const go of [buy, sell]){
    const { did } = await go({ declined: true });
    assert.ok(did.includes('close') && !did.some((d) => /^(send|wait|review)/.test(d)), did.join());
  }
});

test('a maker without it: a buy goes on with the terms it already gave, a sale opens a session of its own', async () => {
  const b = await buy({ unsupported: true, reply: { type: 'terms', seq_amount: 1, btc_amount: 1 } });
  assert.ok(!b.did.includes('send terms_request') && !b.did.includes('wait terms'), b.did.join());
  assert.ok(b.did.includes('fail terms_mismatch'), 'its terms are checked as any other');
  const s = await sell({ unsupported: true });
  assert.ok(s.did.includes('close') && s.did.includes('review Sell GOLD for BTC'), s.did.join());
});

test('without a service that answers, and without the payment lock at all, trades are as before', async () => {
  for (const [go, sign] of [[buy, 'send terms_request'], [sell, 'review Sell GOLD for BTC']]){
    const { calls, did } = await go({ started: true }, false);
    assert.deepEqual(calls, []); assert.ok(did.includes(sign), did.join());
  }
  const t = ctx(null); X.initXswap(t.C);
  X.openFromComposer({ courier: true, offer: buyOffer, market: { seq_asset: ASSET }, seq_amount: 250000n, btc_amount: 25000n });
  await settle(); assert.ok(t.did.includes('send terms_request'));
});

test('a payment-lock sale that cannot start never turns into a hash-locked one', async () => {
  const { did } = await sell(new Error('the kit is missing'));
  assert.ok(!did.some((d) => /^(send|wait|review)/.test(d)), did.join());
  assert.ok(did.includes('exit') && did.some((d) => /^notice .*did not start.*Nothing was sold/.test(d)), did.join());
});

test('a buyer without the coins is told so, and no other offer is tried', async () => {
  const { did } = await buy(Object.assign(new Error('Your confirmed BTC does not cover this'), { noFunds: true }));
  assert.ok(did.includes('notice Your confirmed BTC does not cover this'), did.join());
  assert.equal(did.filter((d) => d.startsWith('open')).length, 1);
});

test('an offer still held from a trade just cancelled is waited for', async () => {
  const { openWhenFree } = await import('./xcourier.js');
  let n = 0, waits = 0;
  assert.equal(await openWhenFree(async () => { if (++n < 3) throw new Error('relay: offer has a lift in progress; retry when it frees'); return 'open'; }, () => waits++, { everyMs: 1 }), 'open');
  assert.deepEqual([n, waits], [3, 1]);
  await assert.rejects(openWhenFree(async () => { n++; throw new Error('relay down'); }, null, { everyMs: 1 }), /relay down/);
  assert.equal(n, 4, 'any other refusal is not repeated');
});
