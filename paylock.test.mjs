// The payment lock's engine (paylock.js) over chains and a library made up here: what it refuses,
// in what order it writes and pays, and that one swap has one driver. The same engine runs against
// real nodes in tooling/paylock_webwallet.py.
//
// Run: node --test paylock.test.mjs
import { btc, secp256k1 } from './btc.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { HDKey } from './btc.js';
import { createPayLock, termsRefusal, PayLockUnsupported, describe } from './paylock.js';
import { exclusively, browserStore, bitcoinSide } from './paylock-host.js';
import { reviewRows } from './paylock-view.js';

const ASSET = 'aa'.repeat(32), LOCK = 'bb'.repeat(32), PAY = 'cc'.repeat(32), CANCEL = 'dd'.repeat(32), CLAIM = 'ee'.repeat(32);
const TERMS = { asset: ASSET, atoms: 1000, price_sat: 50000, buyer: 'B'.repeat(16), seller: 'S', receive_key: 'R', floor: 99, deadline: 106, refund_at: 106 };
const want = { asset: ASSET, atoms: 1000n, sats: 50000n, buyer: TERMS.buyer };

// A world: one maker, one service, two chains. Every action is written to `did` in order.
function world(over = {}){
  const did = [], w = { did, tip: 100, saved: [], payable: { payable: true, lock_anchor: 100, anchor_hash: 'h100' }, claimed: false, paid: false,
    reply: { type: 'pay_lock_terms', pay_lock: { terms: TERMS } }, wallet: 'w1', saveFails: false, ...over };
  w.session = { maker: '02ab', sent: [], failed: [], send: async (m) => { w.session.sent.push(m); did.push('send ' + m.type); }, close(){},
    fail: async (c) => { w.session.failed.push(c); },
    recv: async (types) => { if ([].concat(types).includes('pay_lock_locked')) return { type: 'pay_lock_locked', pay_lock: { txid: LOCK } }; if (w.reply instanceof Error) throw w.reply; return w.reply; } };
  w.ctx = {
    wasm: { payLockScripts: () => ({ scriptPubkey: 'spk', receiveAddress: 'addr', receiveScriptPubkey: 'rspk' }), payLockCheck: () => w.ownReasons || [],
      payLockCheckPayment: () => {}, payLockTopFee: () => 20n, payLockCancel: (...a) => { w.cancelArgs = a; return 'unsigned'; }, payLockComplete: () => 'complete',
      Transaction: class { constructor(h){ this.h = h; } txid(){ return { toString: () => (this.h === 'rawlock' ? LOCK : CLAIM) }; } } },
    signer: () => ({ payLockKeys: () => ({ buyer: TERMS.buyer, seller: 'S', receiveKey: 'R' }), payLockSignClaim: () => { did.push('sign claim'); return 'claim'; } }),
    btcNetwork: 'testnet', services: [{ url: 'http://svc' }], pollMs: 1, sleep: () => new Promise((r) => setTimeout(r, 1)), walletId: () => w.wallet,
    exclusive: (id, f) => exclusively(id, f, null),
    btc: { ensure: async () => { if (w.poor) throw Object.assign(new Error('not enough'), { noFunds: true }); }, tipHeight: async () => w.tip, blockHash: async (h) => 'h' + h, newSpk: () => '00', feeRate: () => 1,
      txStatus: async (t) => (t === PAY ? { known: w.paid, confirmed: w.paid, height: 101, block_hash: 'x' } : { known: false, confirmed: false }),
      outspend: async () => (w.taken ? { known: true, spent: true, confirmed: true, txid: CANCEL } : { known: true, spent: false }),
      setAside: async (o) => { w.set = o; if (w.none) throw new Error('nothing left'); did.push('set aside'); return { coins: [{ txid: '11', vout: 0, sig: 'mine' }], release: () => did.push('free') }; },
      build: async (o) => { did.push('sign payment'); w.built = o; return { hex: 'pay', txid: PAY, inputs: [{ txid: '11', vout: 0, value: 9n }], sats_fee: 100n, release: () => did.push('release'), signCancel: () => ({ hex: 'cancel', txid: CANCEL }) }; },
      broadcast: async (h) => { did.push('broadcast ' + h); if (h === 'pay') w.claimed = true; if (h === 'cancel') w.taken = true; } },
    seq: { txStatus: async () => ({ known: true, confirmed: true, anchor_height: 100 }), txHex: async () => 'rawlock', findLock: async () => [], genesis: async () => 'g',
      ownSpk: () => '00', feeAtoms: () => 5n, tipAnchor: async () => 100, broadcast: async () => {},
      outspend: async () => (w.claimed ? { known: true, spent: true, confirmed: true, txid: CLAIM } : { known: true, spent: false }) },
    store: { load: () => JSON.parse(JSON.stringify(w.saved)), save: (l) => { if (w.saveFails) throw new Error('storage is full'); w.saved = l; did.push('save ' + l.at(-1).status); } },
    fetch: async (url, o) => {
      const path = new URL(url).pathname; did.push(o && o.method === 'POST' ? 'post ' + path : 'get ' + path);
      if (w.down) throw new Error('connection refused');
      const body = path === '/check-lock' ? w.payable : path === '/jobs' ? { id: 'job1' } : { state: 'final' };
      if (path === '/jobs') w.posted = JSON.parse(o.body);
      return { ok: true, json: async () => body };
    },
  };
  // The claims' ids: CLAIM is only the lock's spend, not a transaction seen by itself.
  w.ctx.seq.txStatus = async (t) => (t === CLAIM ? { known: false, confirmed: false } : { known: true, confirmed: true, anchor_height: 100 });
  w.engine = createPayLock(w.ctx);
  w.buy = (o = {}) => w.engine.buy({ session: w.session, asset: ASSET, atoms: 1000n, sats: 50000n, confirm: async () => true, ...o });
  return w;
}
const at = (w, what) => w.did.findIndex((d) => d.startsWith(what));

test('terms that are not the offer\'s, not this wallet\'s, or leave no time are refused', () => {
  assert.equal(termsRefusal(TERMS, want, 100), null);
  for (const [k, v, re] of [['asset', 'ab', /offer/], ['atoms', 999, /offer/], ['price_sat', 50001, /offer/], ['buyer', 'X', /keys/], ['seller', TERMS.buyer, /one key/],
    ['refund_at', 107, /refund/], ['floor', 100, /floor/], ['deadline', 103, /refund/], ['atoms', 1.5, /usable/], ['atoms', 2 ** 60, /usable/], ['fee_pot', { atoms: 1 }, /fee pot/]])
    assert.match(termsRefusal({ ...TERMS, [k]: v }, want, 100) || 'accepted', re, k);
  assert.match(termsRefusal({ ...TERMS, deadline: 103, refund_at: 103 }, want, 100), /no time/);
  assert.match(termsRefusal({ ...TERMS, deadline: 125, refund_at: 125 }, want, 100), /more than 24/);
  assert.match(termsRefusal(null, want, 100), /no terms/);
});

test('a purchase: the lock is checked twice before the payment is written down, and written before it is sent', async () => {
  const w = world();
  const s = await w.buy();
  assert.equal(s.status, 'done');
  assert.equal(w.built.lockTime, TERMS.floor, 'nLockTime at the floor');
  assert.equal(w.built.sats, 50000n);
  assert.ok(at(w, 'post /check-lock') < at(w, 'sign payment'), 'nothing is signed before the check');
  assert.equal(w.did.filter((d) => d === 'post /check-lock').length, 2);
  assert.ok(at(w, 'save paying') > at(w, 'sign payment') && at(w, 'save paying') < at(w, 'post /jobs') && at(w, 'save paying') < at(w, 'broadcast pay'));
  assert.equal(w.posted.payment_hex, 'pay');
  assert.equal(w.posted.cancel, 'cancel', 'a service takes the payment back if it does not confirm, this page closed or not');
  assert.equal(w.cancelArgs[4], TERMS.deadline, 'locked by the deadline: nobody can use it sooner');
  assert.ok(w.session.sent.every((m) => !JSON.stringify(m).includes('"pay"')), 'the maker is never handed the payment');
});

test('an asset the network takes no fee in is not traded this way, and the seller is asked for nothing', async () => {
  const w = world();
  w.ctx.seq.feeAtoms = () => { throw new Error('no rate'); };
  await assert.rejects(w.buy(), PayLockUnsupported);
  assert.deepEqual(w.did, []);
});

test('BTC split into too many pieces (UTXOs) is refused before the seller is asked', async () => {
  const coins = (n, value) => Array.from({ length: n }, (_, i) => ({ txid: String(i % 10).repeat(64), vout: i, value, confirmed: true }));
  const side = (list) => bitcoinSide('http://x', { gather: async () => list, feeRate: () => 1 });
  await side(coins(7, 10000n)).ensure(60000n);
  await assert.rejects(side(coins(9, 10000n)).ensure(75000n), (e) => e.noFunds && /too many pieces \(UTXOs\)/.test(e.message));
  await assert.rejects(side(coins(9, 10000n)).ensure(200000n), (e) => e.noFunds && /does not cover/.test(e.message));
});

const ASKS = { type: 'pay_lock_terms', pay_lock: { terms: TERMS, notice: true } };
test('a seller that asks is told which UTXOs will pay before it locks, and those pay', async () => {
  const w = world({ reply: ASKS });
  assert.equal((await w.buy()).status, 'done');
  assert.deepEqual(w.session.sent.find((m) => m.type === 'pay_lock_accept').pay_lock, { coins: [{ txid: '11', vout: 0, sig: 'mine' }] });
  assert.ok(at(w, 'save agreed') < at(w, 'send pay_lock_accept'), 'written down before it is said');
  assert.deepEqual([w.built.aside, w.set.sats], [[{ txid: '11', vout: 0 }], 50000n]);
  // One that does not ask is told nothing.
  const old = world(); await old.buy();
  assert.deepEqual(old.session.sent.find((m) => m.type === 'pay_lock_accept').pay_lock, {});
  const none = world({ reply: ASKS, none: true });
  await assert.rejects(none.buy(), /nothing left/);
  assert.deepEqual([none.saved, none.session.failed], [[], ['cancelled']]);
});

test('a seller\'s refusal is said in words the user can act on, and spends nothing', async () => {
  for (const [code, re] of [['utxo_busy', /set aside for another swap/], ['utxo_unpaid', /not paid in time/], ['utxo_unknown', /held for longer/], ['utxo_spent', /one confirmation/], ['lock_failed', /could not lock/]]){
    const w = world({ reply: ASKS });
    const recv = w.session.recv;
    w.session.recv = async (types) => { if ([].concat(types).includes('pay_lock_locked')) throw new Error('peer failed the lift: ' + code + ' said the maker'); return recv(types); };
    await assert.rejects(w.buy(), (e) => re.test(e.message) && /nothing was spent/i.test(e.message), code);
    assert.equal(w.saved[0].status, 'cancelled');
    assert.match(describe(w.saved[0]).text, code === 'lock_failed' ? /did not go through/ : re, 'the card says why');
    assert.equal(at(w, 'sign payment'), -1);
    const next = world({ reply: ASKS, saved: w.saved }); await next.buy();
    assert.equal(next.set.busy.size, 0, 'no lock was made for it: the BTC is free');
  }
});

test('UTXOs of an open purchase, or of one given up after the seller locked, are not offered again', async () => {
  const w = world({ reply: ASKS, payable: { payable: false, reasons: ['no'] } });
  const first = w.buy();
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(w.saved[0].status, 'agreed');
  const during = world({ reply: ASKS, saved: w.saved.map((r) => ({ ...r, id: 'other' })) });
  during.engine = createPayLock({ ...during.ctx, exclusive: (_id, f) => f() }); await during.buy();   // another tab's lock is not this test's

  assert.deepEqual([...during.set.busy], [['11:0', 0]]);
  w.tip = 103; await assert.rejects(first, /was not made/);
  const until = w.saved[0].aside_until;
  assert.ok(Math.abs(until - Date.now() - (24 * 60 + 30) * 60000) < 60000, 'a day after the deadline');
  const after = world({ reply: ASKS, saved: w.saved.map((r) => ({ ...r, id: 'other' })) }); await after.buy();
  assert.deepEqual([...after.set.busy], [['11:0', until]]);
  const later = world({ reply: ASKS, saved: w.saved.map((r) => ({ ...r, id: 'other', aside_until: Date.now() - 1 })) }); await later.buy();
  assert.equal(later.set.busy.size, 0);
});

test('the UTXOs set aside are the wallet\'s largest free ones, each signed by its key', async () => {
  const priv = new Uint8Array(32).fill(7), own = btc.p2wpkh(secp256k1.getPublicKey(priv, true), btc.TEST_NETWORK);
  const utxo = (n, value, confirmed = true) => ({ txid: String(n).repeat(64), vout: 0, value, confirmed, script: own.script, address: own.address, priv });
  const side = bitcoinSide('http://x', { gather: async () => [utxo(1, 40000n), utxo(2, 90000n), utxo(3, 60000n), utxo(4, 900000n, false)],
    feeRate: () => 1, changeAddress: () => own.address }, btc.TEST_NETWORK);
  // What SWK gives to sign: version 0, one input of a transaction that does not exist, no value.
  const toSign = '0000000001' + 'ab'.repeat(32) + '00000000' + '00' + '00000000' + '01' + '0000000000000000' + '016a' + '00000000';
  const ask = (o) => side.setAside({ notice: (txid) => ({ message: 'for ' + txid, tx: toSign }), signature: (m, script, hex) => {
    const t = btc.RawTx.decode(Uint8Array.from(Buffer.from(hex, 'hex')));
    assert.deepEqual([t.version, t.witnesses[0].length, t.outputs[0].amount, script], [0, 2, 0n, Buffer.from(own.script).toString('hex')]);
    return m;
  }, ...o });
  const names = (r) => r.coins.map((c) => c.txid[0]).join('');
  const one = await ask({ sats: 50000n });
  assert.deepEqual([names(one), one.coins[0].sig], ['2', 'for ' + '2'.repeat(64)]);
  const two = await ask({ sats: 50000n });
  assert.equal(names(two), '3', 'the first is held until its record is written');
  one.release(); two.release();
  const busy = new Map([['2'.repeat(64) + ':0', 0]]);
  assert.equal(names(await ask({ sats: 70000n, busy }).then((r) => (r.release(), r))), '31');
  for (const f of [ask, (o) => side.ensure(o.sats, o.busy)]){
    await assert.rejects(f({ sats: 150000n, busy }), (e) => e.noFunds && /still open/.test(e.message));
    await assert.rejects(f({ sats: 150000n, busy: new Map([['2'.repeat(64) + ':0', Date.now() + 3600000]]) }), (e) => e.noFunds && /again until .*other BTC/.test(e.message));
    await assert.rejects(f({ sats: 500000n, busy }), /does not cover|not enough/);
  }
  // The payment spends what was set aside, and other UTXOs only when that is gone.
  const pays = async (o) => (await side.build({ address: own.address, sats: 30000n, lockTime: 100, ...o }).then((p) => (p.release(), p))).inputs.map((i) => i.txid[0]).join('');
  assert.equal(await pays({ aside: [{ txid: '1'.repeat(64), vout: 0 }] }), '1');
  assert.equal(await pays({ aside: [{ txid: '9'.repeat(64), vout: 0 }], busy }), '3');
});

test('the cancel is signed with the lock time SWK gave it', async () => {
  const priv = new Uint8Array(32).fill(7), own = btc.p2wpkh(secp256k1.getPublicKey(priv, true), btc.TEST_NETWORK);
  const side = bitcoinSide('http://x', { gather: async () => [{ txid: '1'.repeat(64), vout: 0, value: 100000n, confirmed: true, script: own.script, address: own.address, priv }],
    feeRate: () => 1, changeAddress: () => own.address }, btc.TEST_NETWORK);
  const p = await side.build({ address: own.address, sats: 50000n, lockTime: 100 });
  const unsigned = new btc.Transaction({ lockTime: 104 });
  unsigned.addInput({ txid: '1'.repeat(64), index: 0, sequence: 0xfffffffd }); unsigned.addOutput({ script: own.script, amount: 99000n });
  const back = btc.RawTx.decode(Uint8Array.from(Buffer.from(p.signCancel(Buffer.from(unsigned.unsignedTx).toString('hex')).hex, 'hex')));
  assert.equal(btc.RawTx.decode(Uint8Array.from(Buffer.from(p.hex, 'hex'))).lockTime, 100);
  assert.deepEqual([back.lockTime, back.inputs[0].sequence, back.outputs[0].amount], [104, 0xfffffffd, 99000n]);
});

test('a user who says no commits nothing', async () => {
  const w = world();
  assert.equal(await w.buy({ confirm: async () => false }), null);
  assert.deepEqual([w.saved, w.session.failed], [[], ['cancelled']]);
  assert.equal(at(w, 'sign'), -1);
});

test('a lock that is not safe is never paid, whoever says so', async () => {
  for (const [name, over] of [
    ['the service', { payable: { payable: false, reasons: ['the block after the lock\'s is not certified yet'] } }],
    ['a service that gives no reason', { payable: { payable: false } }],
    ['the wallet\'s own reading', { ownReasons: ['the lock does not hold the agreed amount in the clear'] }],
    ['an anchor not on Bitcoin\'s chain', { payable: { payable: true, lock_anchor: 100, anchor_hash: 'other' } }],
    ['another anchor than the explorer\'s', { payable: { payable: true, lock_anchor: 101, anchor_hash: 'h101' } }],
    ['no service at all', { down: true }],
  ]){
    const w = world(over);
    setTimeout(() => { w.tip = 103; }, 30);         // D - 3: too late to pay
    await assert.rejects(w.buy(), /was not made/, name);
    assert.equal(at(w, 'sign payment'), -1, name);
    assert.equal(w.saved[0].status, 'cancelled', name);
  }
});

test('a lock that stops being payable while the payment is signed is not paid', async () => {
  const w = world();
  const build = w.ctx.btc.build;
  w.ctx.btc.build = async (o) => { const p = await build(o); w.payable = { payable: false, reasons: ['a finality conflict'] }; w.tip = 103; return p; };
  await assert.rejects(w.buy(), /stopped being payable/);
  assert.ok(at(w, 'release') > 0);
  assert.equal(at(w, 'post /jobs'), -1); assert.equal(at(w, 'broadcast'), -1);
});

test('a browser that cannot store the payment does not send it', async () => {
  const w = world();
  const build = w.ctx.btc.build;
  w.ctx.btc.build = async (o) => { const p = await build(o); w.saveFails = true; setTimeout(() => { w.saveFails = false; w.tip = 103; }, 20); return p; };
  await assert.rejects(w.buy(), /storage is full/);
  assert.equal(at(w, 'post /jobs'), -1); assert.equal(at(w, 'broadcast'), -1);
  assert.throws(() => browserStore({ getItem: () => null, setItem(){} }).save([1]), /did not store/);
});

test('without the coins, the seller is never asked', async () => {
  const w = world({ poor: true });
  await assert.rejects(w.buy(), (e) => e.noFunds);
  assert.deepEqual([w.session.sent, w.saved], [[], []]);
});

test('a failure while preparing the payment is tried again, and pays once', async () => {
  const w = world();
  const build = w.ctx.btc.build; let n = 0;
  w.ctx.btc.build = async (o) => { if (n++ < 3) throw new Error('the explorer answered 502'); return build(o); };
  assert.equal((await w.buy()).status, 'done');
  assert.equal(w.did.filter((d) => d === 'sign payment').length, 1);
  assert.equal(w.did.filter((d) => d === 'broadcast pay').length, 1);
});

test('a maker without the payment lock is said so, with its answer, before anything is committed', async () => {
  for (const [reply, given] of [[{ type: 'terms', btc_amount: 5 }, 5], [new Error('peer failed the lift: bad_pubkey x'), undefined]]){
    const w = world({ reply });
    await assert.rejects(w.buy(), (e) => e instanceof PayLockUnsupported && (e.reply ? e.reply.btc_amount : undefined) === given);
    assert.deepEqual(w.saved, []);
  }
});

test('an unconfirmed payment is taken back two blocks before the deadline', async () => {
  const w = world();
  w.ctx.btc.broadcast = async (h) => { w.did.push('broadcast ' + h); if (h === 'pay') w.tip = 104; if (h === 'cancel') w.taken = true; };
  assert.equal((await w.buy()).status, 'cancelled');
  assert.ok(at(w, 'broadcast cancel') > at(w, 'broadcast pay'));
});

test('one swap has one driver, and only while its own wallet is open', async () => {
  const w = world();
  await w.buy();
  const s = w.saved[0];
  for (const k of ['payment', 'claims', 'claim_ids', 'jobs', 'handed', 'claim_txid']) delete s[k];
  s.status = 'agreed'; w.claimed = false; w.did.length = 0;
  w.wallet = 'w2'; w.engine.resume();
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(w.did, [], 'another wallet is open');
  assert.equal(w.engine.active().length, 0);
  w.wallet = 'w1';
  const other = createPayLock(w.ctx);               // a second tab
  w.engine.resume(); other.resume(); w.engine.resume();
  for (let i = 0; i < 200 && w.saved[0].status !== 'done'; i++) await new Promise((r) => setTimeout(r, 5));
  assert.equal(w.saved[0].status, 'done');
  assert.equal(w.did.filter((d) => d === 'sign payment').length, 1, 'paid once');
});

test('an ended swap is shown until it is read, and a new state shows it again', async () => {
  const w = world();
  const s = await w.buy();
  assert.equal(w.engine.shown().length, 1);
  w.engine.dismiss(s.id);
  assert.equal(w.engine.shown().length, 0);
  assert.equal(w.saved.length, 1, 'its record is kept');
});

test('the review says the swap is final, and when the page may close', () => {
  const fmt = { fmtAtoms: (a, p) => (Number(a) / 10 ** p).toFixed(p), assetMeta: () => ({ ticker: 'GOLD', precision: 2 }) };
  for (const role of ['buyer', 'seller']){
    const r = reviewRows(role, TERMS, fmt), all = [...r.kv.flat(), ...r.notes].join(' ');
    assert.match(all, /can't be cancelled/); assert.match(all, /10\.00 GOLD/); assert.match(all, /0\.00050000 BTC/);
  }
  assert.match(reviewRows('buyer', TERMS, fmt).notes.join(' '), /Keep this page open/);
  assert.equal(describe({ role: 'buyer', status: 'agreed' }).keepOpen, true);
  assert.equal(describe({ role: 'buyer', status: 'paid' }).keepOpen, false);
});

// ---- selling -----------------------------------------------------------------
// The same world, with this wallet on the other side.
function selling(over = {}){
  const w = world({ terms: { ...TERMS, buyer: 'M'.repeat(16) }, ...over });
  w.reply = { type: 'pay_lock_terms', pay_lock: { terms: w.terms } };
  w.ctx.root = () => HDKey.fromMasterSeed(new Uint8Array(32).fill(7));
  w.ctx.signer = () => ({ payLockKeys: () => ({ buyer: 'mine'.repeat(4), seller: 'S', receiveKey: 'R' }), payLockSignRefund: (_i, _t, _l, _v, _to, fee) => { w.did.push('sign refund ' + fee); return 'refund' + fee; } });
  w.ctx.wasm.Transaction = class { constructor(h){ this.h = h; } txid(){ return { toString: () => 'id-' + this.h }; } };
  Object.assign(w.ctx.seq, { buildLock: async () => { w.did.push('build lock'); return { hex: 'lock', txid: LOCK, vout: 0, inputs: [] }; },
    broadcast: async (h) => { w.did.push('broadcast ' + h); if (h.startsWith('refund')){ if (w.refuseFirst && h === 'refund10') throw new Error('min relay fee not met'); w.spentBy = 'id-' + h; } },
    outspend: async () => (w.spentBy ? { known: true, spent: true, confirmed: true, txid: w.spentBy } : { known: true, spent: false }) });
  w.ctx.btc.paymentsTo = async () => [];
  const answer = w.ctx.fetch;
  w.ctx.fetch = async (url, o) => { if (!url.endsWith('/refunds')) return answer(url, o); w.did.push('post /refunds'); if (w.noRefunds) throw new Error('connection refused'); w.kept = JSON.parse(o.body); return { ok: true, json: async () => ({ id: 'r' }) }; };
  w.engine = createPayLock(w.ctx);
  w.sell = () => w.engine.sell({ session: w.session, asset: ASSET, atoms: 1000n, sats: 50000n, confirm: async () => true });
  return w;
}

test('a sale: the refund is with a service, and the record written, before the lock is sent', async () => {
  const w = selling({ tip: 100 });
  setTimeout(() => { w.tip = 106; }, 20);         // nobody pays
  const s = await w.sell();
  assert.equal(s.status, 'refunded');
  assert.ok(at(w, 'post /refunds') > at(w, 'build lock') && at(w, 'post /refunds') < at(w, 'save locking') && at(w, 'save locking') < at(w, 'broadcast lock'), w.did.join());
  assert.deepEqual(w.kept.refunds, ['refund10', 'refund50'], 'at the going fee doubled, and at one that still passes later');
  assert.ok(!w.kept.note.includes('price') && w.kept.note.length > 100, 'the note is sealed');
  assert.equal(s.refund_txid, 'id-refund10', 'the page sends the refund the service holds: one refund, whoever is first');
  assert.ok(!('refunds' in w.saved.at(-1)), 'an ended sale keeps no signed transaction');
});

test('a refund refused for its fee goes at the next one, and a service\'s refund ends the sale too', async () => {
  const w = selling({ refuseFirst: true, tip: 106 });
  w.terms.deadline = w.terms.refund_at = 112; setTimeout(() => { w.tip = 112; }, 20);
  assert.equal((await w.sell()).refund_txid, 'id-refund50');
  const v = selling({ tip: 100 });
  setTimeout(() => { v.spentBy = 'id-refund50'; v.tip = 106; }, 20);
  assert.equal((await v.sell()).status, 'refunded');
  assert.equal(at(v, 'broadcast refund'), -1);
});

test('without a service for its refund, nothing is locked', async () => {
  const w = selling({ noRefunds: true });
  await assert.rejects(w.sell(), /took the refund/);
  assert.deepEqual([w.saved, at(w, 'broadcast'), w.session.failed], [[], -1, ['lock_failed']]);
});

test('a sale found again goes on once, under the wallet that is open', async () => {
  const w = selling({ tip: 106 });
  const rec = { id: 'x1', role: 'seller', index: 1, terms: w.terms, lock: { txid: LOCK, vout: 0, hex: 'lock' }, status: 'locking', found: true, refund_ids: ['id-far'] };
  assert.equal(w.engine.adopt(rec), true);
  assert.equal(w.engine.adopt(rec), false);
  for (let i = 0; i < 200 && w.saved.at(-1).status !== 'refunded'; i++) await new Promise((r) => setTimeout(r, 2));
  assert.deepEqual([w.saved.length, w.saved[0].status, w.saved[0].wallet], [1, 'refunded', 'w1']);
});
