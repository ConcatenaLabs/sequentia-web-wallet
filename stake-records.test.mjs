// stake-records.js against fakes: the rules that decide what the wallet signs
// and when. tooling/stake-records-regtest.mjs runs the same module against a
// real node; this runs without one.
import { explorerScriptHash } from './explorer-script-hash.js';
import { test } from 'node:test';
import assert from 'node:assert';
import * as SR from './stake-records.js';
import { STAKE_WORDS } from './stake-words.js';

const ME = '02' + '11'.repeat(32), P = '03' + '22'.repeat(32), Q = '02' + '33'.repeat(32);
const signing = (tip, v2) => (tip + 1 >= v2 ? 'segwitV0' : 'legacy');
const GENESIS = 'ab'.repeat(32), POLICY = 'cd'.repeat(32), KEY_SPK = '0014' + 'ab'.repeat(20);

// Transactions the fake SWK builds are real Elements serializations, so the
// module can measure them: one input with a witness of `witness` bytes, and
// explicit outputs. What a fake record transaction creates is kept beside it.
const RECORDS = new Map();
let nonce = 0;
const varint = (n) => (n < 0xfd ? n.toString(16).padStart(2, '0') : 'fd' + (n & 0xff).toString(16).padStart(2, '0') + (n >> 8).toString(16).padStart(2, '0'));
const rev = (h) => h.match(/../g).reverse().join('');
// A transaction id as the kit gives one (64 hex digits), distinct for each transaction made.
const hexId = (tag) => tag + nonce.toString(16).padStart(63, '0');
function fakeTx({ outputs = [{ script: '6a', value: 0n }], witness = 107, records = [], spends = null } = {}) {
  ++nonce;
  // The outpoint it spends: { txid, vout } given (a txid that is not 64 hex digits stands for one of
  // its own), else one of its own.
  const prev = spends && /^[0-9a-f]{64}$/.test(String(spends.txid)) ? spends : { txid: nonce.toString(16).padStart(64, '0'), vout: 0 };
  let h = '02000000' + '01' + '01' + rev(prev.txid) + rev(prev.vout.toString(16).padStart(8, '0')) + '00' + 'ffffffff';
  h += varint(outputs.length);
  for (const o of outputs) h += '01' + rev(o.asset || POLICY) + '01' + BigInt(o.value).toString(16).padStart(16, '0') + '00' + varint(o.script.length / 2) + o.script;
  h += '00000000';
  h += '0000' + '01' + varint(witness) + '00'.repeat(witness) + '00';
  for (const _ of outputs) h += '0000';
  RECORDS.set(h, records);
  return h;
}

// A statement output as the kit writes it: OP_RETURN "SEQREC" <record output> <expiry> <signature>,
// the numbers as minimal script numbers.
function pushNum(n) {
  if (n === 0) return '00';
  if (n >= 1 && n <= 16) return (0x50 + n).toString(16);
  const b = [];
  for (let v = n; v > 0; v = Math.floor(v / 256)) b.push(v & 0xff);
  if (b[b.length - 1] & 0x80) b.push(0);
  return b.length.toString(16).padStart(2, '0') + b.map((x) => x.toString(16).padStart(2, '0')).join('');
}
const statement = (expiry, vout = 0) => '6a06534551524543' + pushNum(vout) + pushNum(expiry) + '40' + '5a'.repeat(64);
// A record transaction with its statement (when `expiry` is given), as the kit builds one.
function recordTx({ expiry, records = [], witness = 171, spends = null } = {}) {
  const outputs = [{ script: '6a', value: 0n }];
  if (expiry != null) outputs.push({ script: statement(expiry), value: 0n });
  return fakeTx({ outputs, witness, records, spends });
}
// A built transaction with its id read from its bytes, as the kit's ids are.
const withTxid = (b) => ({ ...b, txid: SR.txidOf(b.rawHex) });

// A fake SWK: scripts are hex tags; record transactions carry what they create. It signs a
// statement only when the wallet passes an expiry: it has no default of its own, so a wallet
// that passes none is seen to pass none.
const lwk = {
  stakeRecordSigning: (_n, tip, v2) => signing(tip, v2 ?? 163000),
  sequentiaStakeScript: (pub, csv) => 'aa' + pub + csv.toString(16).padStart(4, '0'),
  sequentiaUnbondScript: (pub) => 'bb' + pub,
  sequentiaDelegationScript: (pub, sg) => 'cc' + pub + sg,
  unbondFeeCap: (v) => String(BigInt(v) / 100n),
  findDelegationRecords: (hex, mine) => (RECORDS.get(hex) || []).filter((r) => r.controller === mine)
    .map((r) => ({ vout: r.vout, signer: r.signer, value: r.value })),
  buildDelegationCreateTx: (r) => {
    let spends = null;
    try { spends = { txid: SR.txidOf(r.coinTxHex), vout: r.coinVout ?? SR.parseTx(r.coinTxHex).outputs.findIndex((o) => o.script === KEY_SPK) }; } catch {}
    const rawHex = recordTx({ expiry: r.expiryHeight, spends, records: [{ controller: ME, signer: r.signer, vout: 0, value: r.recordValue }] });
    return { rawHex, txid: SR.txidOf(rawHex), changeValue: '0', recordValue: r.recordValue,
             expiryHeight: r.expiryHeight ?? null, recipe: r };
  },
  buildDelegationSpendTx: (r) => withTxid({ rawHex: r.rotateTo ? recordTx({ expiry: r.expiryHeight, witness: 300, spends: { txid: r.recordTxid, vout: r.recordVout } })
      : fakeTx({ witness: 100, spends: { txid: r.recordTxid, vout: r.recordVout } }), signing: signing(r.tipHeight, r.recordsV2Height ?? 163000), recipe: r,
    ...(r.rotateTo ? { expiryHeight: r.expiryHeight ?? null } : {}) }),
  buildUnbondTx: (r) => ({ rawHex: fakeTx({ witness: 120 }), txid: 'unbond', signing: signing(r.tipHeight, r.recordsV2Height ?? 163000), recipe: r,
    unbondingValue: String(BigInt(r.stakes[0].value) - BigInt(r.feeAtoms)) }),
  buildUnbondClaimTx: (r) => ({ rawHex: fakeTx({ witness: 120 }), txid: 'claim', signing: signing(r.tipHeight, r.recordsV2Height ?? 163000), recipe: r,
    outValue: String(BigInt(r.unbonding[0].value) - BigInt(r.feeAtoms)) }),
  findDelegationRecordsOk: true,
  // The fake record spends the coin it is handed, as the kit's does: output `coinVout` of
  // `coinTxHex`, or its first output to the staking key.
  // A kit whose wallet holds the staking address's coins (SWK stakingKeyCoins, spendableUtxos).
  Wollet: class { stakingKeyCoins() { return []; } spendableUtxos() { return []; } },
};
// Where the note and the notices of this test's key (ME) are stored.
const NOTES = `${SR.NOTES_KEY}.${ME}`, NOTICES = `${SR.NOTICE_KEY}.${ME}`;
// The notes as stored: every one, newest first, in one value.
const notesIn = (store) => JSON.parse(store.getItem(NOTES) || '[]');
const R1 = 'ab'.repeat(32);

function memStore() {
  const m = new Map();
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), m };
}

// An explorer answering from a table of path -> body (404 when absent). It serves the fake
// network's genesis unless the table says otherwise. As the explorer answers: /tx/<id>/status gives
// {"confirmed":false} for an id it does not know, and /tx/<id> gives 404; a transaction given here as
// /tx/<id> carries its status, read for /status too.
function explorer(table) {
  table = { '/block-height/0': GENESIS, '/blocks/tip/hash': '00'.repeat(32), '/blocks/tip/height': '100', ...table };
  return async (path) => {
    const st = /^\/tx\/([0-9a-f]+|[a-z0-9]+)\/status$/.exec(path);
    if (st && !(path in table)) {
      const t = table[`/tx/${st[1]}`];
      const v = (t && t.status) || { confirmed: false };
      return { ok: true, status: 200, json: async () => v, text: async () => JSON.stringify(v) };
    }
    // And /outspend says {"spent":false} for an output of any id at all.
    if (/^\/tx\/[0-9a-z]+\/outspend\/\d+$/.test(path) && !(path in table)) {
      const v = { spent: false };
      return { ok: true, status: 200, json: async () => v, text: async () => JSON.stringify(v) };
    }
    // Conforming Esplora returns 200 [] for an unused scripthash history path, never 404.
    if (/^\/scripthash\/[0-9a-f]{64}\/txs(?:\/chain\/[0-9a-z]+)?$/.test(path) && !(path in table)) {
      return { ok: true, status: 200, json: async () => [], text: async () => '[]' };
    }
    if (!(path in table)) return { ok: false, status: 404, json: async () => null, text: async () => '' };
    const v = table[path];
    return { ok: true, status: 200, json: async () => v, text: async () => (typeof v === 'string' ? v : JSON.stringify(v)) };
  };
}

// A transaction that spends `coin`, as the explorer serves it (GET /tx/:txid): its inputs and its
// status (in a block at 121, or not in a block).
function spenderTx(txid, coin, inBlock) {
  if (!txid) return {};
  return { [`/tx/${txid}`]: { txid, vin: [{ txid: coin.txid, vout: coin.vout }], status: inBlock ? { confirmed: true, block_height: 121, block_hash: '12'.repeat(32) } : { confirmed: false } } };
}

// The wallet's payment to its own staking key: `atoms` on the key's P2WPKH, beside its change.
function authorization(atoms) {
  const hex = fakeTx({ outputs: [{ script: '0014' + 'ee'.repeat(20), value: 5000n }, { script: KEY_SPK, value: atoms }] });
  return { hex, txid: SR.txidOf(hex) };
}

function ctx(over = {}) {
  return {
    lwk, network: { genesisBlockHash: () => GENESIS, policyAsset: () => POLICY },
    mnemonic: () => 'seed', stakerPublicKey: () => ME, stakerScript: () => KEY_SPK,
    esplora: explorer({}), broadcast: async () => 'txid', signAuthorization: async (_k, atoms) => authorization(atoms),
    tipHeight: async () => 100, recordsV2Height: 163000, feeRate: 2000, hints: () => [[], []], walletTxs: () => [],
    anchorHeightOf: async () => null, spendAnchorHeight: async () => null, unbondDepth: 2016,
    store: memStore(), stakesKey: 'stakes', ...over,
  };
}

test('no chain tip, no signature: every spend refuses rather than guessing', async () => {
  for (const tipHeight of [async () => 0, async () => undefined, async () => { throw new Error('offline'); }]) {
    const c = ctx({ tipHeight });
    await assert.rejects(SR.chainTip(c), /could not read the chain tip/);
    await assert.rejects(SR.buildMove(c, { txid: 't', vout: 0, atoms: 100000n, signer: P, confirmed: true }, Q), /chain tip/);
    await assert.rejects(SR.buildLeave(c, { txid: 't', vout: 0, atoms: 100000n, signer: P, confirmed: true }, 'addr'), /chain tip/);
    await assert.rejects(SR.prepareJoin(c, P), /chain tip/);
  }
});

test('the tip and the records-v2 height reach the builder', async () => {
  const built = await SR.buildMove(ctx({ tipHeight: async () => 162998 }), { txid: 't', vout: 0, atoms: 100000n, signer: P, confirmed: true }, Q);
  assert.strictEqual(built.recipe.tipHeight, 162998);
  assert.strictEqual(built.recipe.locktime, 162998);
  assert.strictEqual(built.recipe.recordsV2Height, 163000);
  assert.strictEqual(built.signing, 'legacy');
  const after = await SR.buildMove(ctx({ tipHeight: async () => 162999 }), { txid: 't', vout: 0, atoms: 100000n, signer: P, confirmed: true }, Q);
  assert.strictEqual(after.signing, 'segwitV0');
});

test('a block crossing the fork height while a spend is built makes it build again', async () => {
  let reads = 0;
  const tips = [162998, 162999, 162999, 162999];
  const built = await SR.buildLeave(ctx({ tipHeight: async () => tips[Math.min(reads++, 3)] }),
    { txid: 't', vout: 0, atoms: 100000n, signer: P, confirmed: true }, 'addr');
  assert.strictEqual(built.signing, 'segwitV0');
  assert.ok(reads >= 3);
});

test('a builder that signs the wrong way is refused, not broadcast', async () => {
  const bad = { ...lwk, buildDelegationSpendTx: () => ({ rawHex: fakeTx(), txid: 'x', signing: 'legacy' }) };
  await assert.rejects(SR.buildLeave(ctx({ lwk: bad, tipHeight: async () => 170000 }),
    { txid: 't', vout: 0, atoms: 100000n, signer: P, confirmed: true }, 'addr'), /refusing to broadcast/);
});

test('a join\'s payment and record are both signed before either is sent, then sent in one action, the note written first', async () => {
  const store = memStore();
  const seen = [];
  let signed = 0;
  const c = ctx({ store, signAuthorization: async (_k, atoms) => { signed++; return authorization(atoms); },
                  broadcast: async (hex) => { seen.push([hex, notesIn(store)[0]]); return 'id'; } });
  const p = await SR.prepareJoin(c, P);
  assert.strictEqual(signed, 1, 'the payment is signed');
  assert.ok(p.authHex && p.createHex, 'and the record, before anything is sent');
  assert.deepStrictEqual(seen, []);
  assert.strictEqual(p.recordAtoms, SR.joinRecordAtoms(c));
  await SR.sendJoin(c, p);
  assert.deepStrictEqual(seen.map((s) => s[0]), [p.authHex, p.createHex]);
  const ins = SR.parseTx(p.authHex).inputs.map((i) => ({ txid: i.txid, vout: i.vout }));
  assert.deepStrictEqual(seen[0][1], { txid: p.createTxid, kind: 'join', signer: P, at: 100, expiry: 100 + 144,
    spends: { txid: p.authTxid, vout: 1 }, pay: p.authTxid, payIns: ins, family: p.createTxid },
    'the note, whole, written before anything is sent (R1): the record, its coin, its last block, the payment and its coins');
  assert.deepStrictEqual(seen[1][1], seen[0][1], 'and nothing about the answer is written into it');
  assert.ok(!/Hex/.test(store.getItem(NOTES)), 'it holds nothing that can be signed or sent');
  await assert.rejects(SR.prepareJoin(c, ME), /your own staking key/);
  await assert.rejects(SR.prepareJoin(c, 'nonsense'), /paste a pool\u2019s key/);
});

// ------------------------------------------------------------------ statements

test('a join and a move are built with a statement made at the tip: tip and expiry reach the kit', async () => {
  const p = await SR.prepareJoin(ctx({ tipHeight: async () => 5000 }), P);
  assert.strictEqual(p.expiry, 5000 + SR.STATEMENT_BLOCKS);
  assert.strictEqual(SR.statementExpiryIn(p.createHex), 5000 + SR.STATEMENT_BLOCKS, 'signed into the join');
  const mv = await SR.buildMove(ctx({ tipHeight: async () => 5000 }), { txid: 't', vout: 0, atoms: 100000n, signer: P, confirmed: true }, Q);
  assert.strictEqual(mv.recipe.expiryHeight, 5000 + SR.STATEMENT_BLOCKS);
  assert.strictEqual(mv.recipe.rotateTo, Q);
  const short = await SR.buildMove(ctx({ tipHeight: async () => 5000, statementBlocks: 3 }), { txid: 't', vout: 0, atoms: 100000n, signer: P, confirmed: true }, Q);
  assert.strictEqual(short.recipe.expiryHeight, 5003);
  // A reclaim makes no record, so it signs no statement.
  const lv = await SR.buildLeave(ctx(), { txid: 't', vout: 0, atoms: 100000n, signer: P, confirmed: true }, 'addr');
  assert.strictEqual(lv.recipe.expiryHeight, undefined);
});

test('the wallet signs only for the network its explorer serves', async () => {
  const deleg = { txid: 't', vout: 0, atoms: 100000n, signer: P, confirmed: true };
  const other = ctx({ esplora: explorer({ '/block-height/0': 'ef'.repeat(32) }) });
  await assert.rejects(SR.prepareJoin(other, P), /different network/);
  await assert.rejects(SR.buildMove(other, deleg, Q), /different network/);
  const unread = ctx({ esplora: async () => { throw new Error('offline'); } });
  await assert.rejects(SR.prepareJoin(unread, P), /could not read which network/);
  await assert.rejects(SR.buildMove(unread, deleg, Q), /could not read which network/);
});

test('a kit that signs no statement is refused: its records are refused by the chain', async () => {
  const old = { ...lwk,
    buildDelegationCreateTx: (r) => { const b = lwk.buildDelegationCreateTx(r); delete b.expiryHeight; return b; },
    buildDelegationSpendTx: (r) => { const b = lwk.buildDelegationSpendTx(r); delete b.expiryHeight; return b; } };
  await assert.rejects(SR.prepareJoin(ctx({ lwk: old }), P), /reload the page to update it/);
  await assert.rejects(SR.buildMove(ctx({ lwk: old }), { txid: 't', vout: 0, atoms: 100000n, signer: P, confirmed: true }, Q), /reload the page to update it/);
});

// ------------------------------------------------------------------ fees

test('a step pays no more than its review showed: built larger than its shared size, it pays what was shown, or nothing is sent', async () => {
  // Built larger than the shared size every review is priced at.
  const big = { ...lwk,
    buildDelegationCreateTx: (r) => ({ ...lwk.buildDelegationCreateTx(r), rawHex: recordTx({ expiry: r.expiryHeight, witness: 1200 }) }),
    buildDelegationSpendTx: (r) => ({ ...lwk.buildDelegationSpendTx(r), rawHex: recordTx({ expiry: r.expiryHeight, witness: 1400 }) }) };
  for (const feeRate of [1000, 2000, 7777]) {
    const c = ctx({ lwk: big, feeRate });
    const plan = await SR.planJoin(c, P);
    const p = await SR.executeJoin(c, plan);
    assert.ok(SR.txVsize(p.createHex) > SR.VBYTES.create);
    assert.strictEqual(p.createFee, plan.createFee, `join at ${feeRate}: the fee shown`);
    assert.strictEqual(p.recordAtoms, plan.recordAtoms, 'what is kept with the pool is what was shown');
    const deleg = { txid: 't', vout: 0, atoms: 10_000_000n, signer: P, confirmed: true };
    const mp = SR.planMove(c, deleg, Q);
    const mv = await SR.executeMove(c, mp, deleg);
    assert.ok(SR.txVsize(mv.rawHex) > SR.VBYTES.move);
    assert.strictEqual(mv.feeAtoms, mp.fee, `move at ${feeRate}: the fee shown`);
    assert.strictEqual(mv.recipe.feeAtoms, mp.fee.toString());
  }
  // At the network's minimum rate, what was shown is under the minimum on the built size: nothing is sent.
  const c = ctx({ lwk: big, feeRate: 100 });
  await assert.rejects(SR.executeJoin(c, await SR.planJoin(c, P)), (e) => e.code === 'step-changed');
  const deleg = { txid: 't', vout: 0, atoms: 10_000_000n, signer: P, confirmed: true };
  await assert.rejects(SR.executeMove(c, SR.planMove(c, deleg, Q), deleg), (e) => e.code === 'step-changed');
});

test('a review is built without signing anything; Confirm signs it', async () => {
  const signed = [];
  const spy = { ...lwk,
    buildDelegationCreateTx: (r) => { signed.push('create'); return lwk.buildDelegationCreateTx(r); },
    buildDelegationSpendTx: (r) => { signed.push(r.rotateTo ? 'move' : 'leave'); return lwk.buildDelegationSpendTx(r); },
    buildUnbondTx: (r) => { signed.push('unbond'); return lwk.buildUnbondTx(r); },
    buildUnbondClaimTx: (r) => { signed.push('claim'); return lwk.buildUnbondClaimTx(r); } };
  let paid = 0;
  const c = ctx({ lwk: spy, planAuthorization: async (_k, atoms) => ({ atoms, fee: 700n, id: 'unsigned' }),
                  signPlannedAuthorization: async (pl) => { paid++; return { ...authorization(pl.atoms), fee: pl.fee }; } });
  const deleg = { txid: 't', vout: 0, atoms: 10_000_000n, signer: P, confirmed: true };
  const stake = { state: 'unbondable', stake: { txid: 's', vout: 0, value: '4000000000000', script: 'aa' } };
  const unb = { state: 'claimable', unbonding: { txid: 'u', vout: 0, value: '4000000000000' } };
  const plans = [await SR.planJoin(c, P), SR.planMove(c, deleg, Q), SR.planLeave(c, deleg), SR.planUnbond(c, stake), SR.planClaim(c, unb)];
  assert.deepStrictEqual(signed, [], 'every review planned, nothing signed');
  assert.strictEqual(paid, 0, 'the payment is built unsigned');
  assert.strictEqual(plans[0].payment.fee, 700n, 'its fee is shown from the unsigned build');
  await SR.executeJoin(c, plans[0]);
  await SR.executeMove(c, plans[1], deleg);
  await SR.executeLeave(c, plans[2], deleg, 'addr');
  await SR.executeUnbond(c, plans[3], stake);
  await SR.executeClaim(c, plans[4], unb, 'addr');
  assert.deepStrictEqual([...new Set(signed)], ['create', 'move', 'leave', 'unbond', 'claim']);
  assert.strictEqual(paid, 1);
});

test('Confirm on a review whose coin or record is gone, or whose fee the rate has outrun, sends nothing', async () => {
  const deleg = { txid: 't', vout: 0, atoms: 10_000_000n, signer: P, confirmed: true };
  const c = ctx();
  // The record moved meanwhile (another device): a move or a leave planned on the old one is not signed.
  const moved = { ...deleg, txid: 't2' };
  await assert.rejects(SR.executeMove(c, SR.planMove(c, deleg, Q), moved), (e) => e.code === 'step-changed');
  await assert.rejects(SR.executeLeave(c, SR.planLeave(c, deleg), moved, 'addr'), (e) => e.code === 'step-changed');
  // tSEQ 25 times cheaper between the review and Confirm: the fee shown is under the minimum now.
  const before = ctx({ feeRate: 100 });
  const lp = SR.planLeave(before, deleg), mp = SR.planMove(before, deleg, Q);
  const after = ctx({ feeRate: 100, policyRate: 4_000_000 });
  await assert.rejects(SR.executeLeave(after, lp, deleg, 'addr'), (e) => e.code === 'step-changed');
  await assert.rejects(SR.executeMove(after, mp, deleg), (e) => e.code === 'step-changed');
  // The join's payment: built unsigned at the old rate, it is under the minimum at the new one.
  const pay = { planAuthorization: async (_k, atoms) => ({ atoms, fee: 20n }),
                signPlannedAuthorization: async (pl) => ({ ...authorization(pl.atoms), fee: pl.fee }) };
  const jp = await SR.planJoin(ctx({ ...pay, feeRate: 100 }), P);
  await assert.rejects(SR.executeJoin(ctx({ ...pay, feeRate: 100, policyRate: 4_000_000 }), jp), (e) => e.code === 'step-changed');
  // The payment alone short: the record's fee shown still clears the minimum, the payment's does not.
  const jp3 = await SR.planJoin(ctx({ ...pay, feeRate: 50000 }), P);
  let sent = 0;
  await assert.rejects(SR.executeJoin(ctx({ ...pay, feeRate: 50000, policyRate: 4_000_000, broadcast: async () => { sent++; return 'x'; } }), jp3), (e) => e.code === 'step-changed' && e.why === 'fee');
  assert.strictEqual(sent, 0);
  // Its coins spent elsewhere meanwhile: the page's signer says so, and nothing is built.
  const gone = { ...pay, signPlannedAuthorization: async () => { const e = new Error(SR.STEP_CHANGED); e.code = 'step-changed'; throw e; } };
  await assert.rejects(SR.executeJoin(ctx(gone), await SR.planJoin(ctx(gone), P)), (e) => e.code === 'step-changed');
  // A stake no longer where it was (taken back elsewhere).
  const stake = { state: 'unbondable', stake: { txid: 's', vout: 0, value: '4000000000000', script: 'aa' } };
  await assert.rejects(SR.executeUnbond(c, SR.planUnbond(c, stake), { ...stake, state: 'unbonding' }), (e) => e.code === 'step-changed');
});

test('the sizes every threshold is priced from, and the thresholds at today\'s rate, the same in every wallet', () => {
  // The measured sizes at the testnet's heights, the same three in every Sequentia wallet.
  assert.deepStrictEqual([SR.VBYTES.create, SR.VBYTES.move, SR.VBYTES.leave], [370, 413, 235]);
  const today = ctx({ feeRate: 2000 });
  assert.strictEqual(SR.moveFee(today), 826n, 'a move at today\'s rate');
  assert.strictEqual(SR.minRecordAtoms(today), 1826n, 'the least a membership keeps: 1,000 and one move');
  assert.strictEqual(SR.joinRecordAtoms(today), 100000n, 'what a join puts in: RECORD_ATOMS, above 1,000 and eleven moves (10,086)');
  assert.strictEqual(SR.minRecordAtoms(today) + SR.feeFor(today, 'create'), 2566n, 'the least coin a join can be finished from');
  const twelve = ctx({ feeRate: 24000 });
  assert.strictEqual(SR.joinRecordAtoms(twelve), 1000n + 11n * 9912n, 'at a rate twelve times higher, 1,000 and eleven moves');
});
test('the size parser reads an Elements serialization: outputs, explicit values and assets, witness discount', () => {
  const hex = fakeTx({ outputs: [{ script: KEY_SPK, value: 100520n }, { script: '6a', value: 0n, asset: 'ef'.repeat(32) }], witness: 400 });
  const t = SR.parseTx(hex);
  assert.deepStrictEqual(t.outputs.map((o) => [o.script, o.value, o.asset]), [[KEY_SPK, 100520n, POLICY], ['6a', 0n, 'ef'.repeat(32)]]);
  const bytes = hex.length / 2, stripped = bytes - (2 + 1 + 3 + 400 + 1 + 4);
  assert.strictEqual(t.vsize, Math.ceil((stripped * 3 + bytes) / 4));
  assert.throws(() => SR.parseTx(hex.slice(0, -2)), /ends early/);
  assert.throws(() => SR.parseTx(hex + '00'), /trailing/);
});

// ------------------------------------------------------------------ a join in flight

// A stored join clicked 20 minutes ago: past the wait for a resend, within the day it may be acted on.
const CLICKED = Date.now() - 20 * 60 * 1000;

test('the statement\'s expiry is read as the kit writes it, whatever its length', () => {
  for (const e of [1, 16, 17, 127, 128, 244, 32767, 32768, 163144, 8_388_607, 8_388_608])
    assert.strictEqual(SR.statementExpiryIn(recordTx({ expiry: e })), e, String(e));
  assert.strictEqual(SR.statementExpiryIn(recordTx({})), null, 'no statement');
  assert.strictEqual(SR.statementExpiryIn('nonsense'), null);
  const bad = fakeTx({ outputs: [{ script: '6a06534551524543' + '00' + '02f400' + '20' + '5a'.repeat(32), value: 0n }] });
  assert.strictEqual(SR.statementExpiryIn(bad), null, 'a signature of the wrong length is no statement');
});

// The staking key's P2WPKH: this wallet's own payment `pay`, a pool's payout and anyone's gift
// (both larger, and sent by others), a block reward, another asset, and a small own coin.
async function keyTable() {
  const sh = await explorerScriptHash(KEY_SPK);
  return {
    [`/scripthash/${sh}/utxo`]: [
      { txid: 'payout', vout: 3, value: 2_500_000, asset: POLICY, status: { confirmed: true } },
      { txid: 'gift', vout: 0, value: 900_000, asset: POLICY, status: { confirmed: true } },
      { txid: 'pay', vout: 1, value: 100520, asset: POLICY, status: { confirmed: true } },
      { txid: 'reward', vout: 0, value: 800_000, asset: POLICY, status: { confirmed: true } },
      { txid: 'other', vout: 0, value: 5, asset: 'ef'.repeat(32), status: { confirmed: true } },
      { txid: 'crumb', vout: 1, value: 1500, asset: POLICY, status: { confirmed: true } },
      { txid: 'cosigned', vout: 2, value: 3_000_000, asset: POLICY, status: { confirmed: true } },
    ],
    '/tx/pay/hex': authorization(100520n).hex,
  };
}
// What the wallet's own history says: it sent `pay` and `crumb` from its own coins alone; it
// signed `cosigned` beside inputs that were not its own (a transaction others assembled); the
// payout and the reward reached it (incoming), the gift is not in it at all.
const sentByMe = () => [{ txid: 'pay', outgoing: true, allInputsMine: true }, { txid: 'crumb', outgoing: true, allInputsMine: true },
  { txid: 'cosigned', outgoing: true, allInputsMine: false },
  { txid: 'payout', outgoing: false }, { txid: 'reward', outgoing: false }];

test('the record created from the staking key coin is found through that key history', async () => {
  const spk = '0014' + 'ab'.repeat(20);
  const sh = await explorerScriptHash(spk);
  const createHex = fakeTx({ records: [{ controller: ME, signer: P, vout: 0, value: '99480' }] });
  const c = ctx({ esplora: explorer({
    [`/scripthash/${sh}/txs`]: [
      { txid: 'reward', vin: [{ is_coinbase: true }], status: { confirmed: true, block_height: 9 } },
      { txid: 'create', vin: [{ is_coinbase: false, prevout: { scriptpubkey: spk } }], status: { confirmed: true, block_height: 8 } },
      { txid: 'auth', vin: [{ is_coinbase: false, prevout: { scriptpubkey: '0014' + 'cd'.repeat(20) } }], status: { confirmed: true, block_height: 8 } },
    ],
    '/tx/create/hex': createHex,
    '/tx/create/outspend/0': { spent: false },
    '/tx/create': { txid: 'create', status: { confirmed: true, block_height: 8 } },
  }) });
  const d = await SR.findDelegation(c);
  assert.deepStrictEqual({ txid: d.txid, vout: d.vout, signer: d.signer, atoms: d.atoms, confirmed: d.confirmed },
    { txid: 'create', vout: 0, signer: P, atoms: 99480n, confirmed: true });
});

test('a spent record is not taken for the live one; the probe finds the moved record', async () => {
  const spk = '0014' + 'ab'.repeat(20);
  const sh = await explorerScriptHash(spk);
  const qsh = await explorerScriptHash('cc' + ME + Q);
  const CREATE = 'c1'.repeat(32), MOVE = 'c2'.repeat(32);
  const table = {
    [`/scripthash/${sh}/txs`]: [{ txid: CREATE, vin: [{ prevout: { scriptpubkey: spk } }], status: { confirmed: true, block_height: 8 } }],
    [`/tx/${CREATE}`]: { txid: CREATE, vin: [{ prevout: { scriptpubkey: spk } }], status: { confirmed: true, block_height: 8 } },
    [`/tx/${CREATE}/hex`]: fakeTx({ records: [{ controller: ME, signer: P, vout: 0, value: '99480' }] }),
    [`/tx/${CREATE}/outspend/0`]: { spent: true, txid: MOVE },
    [`/scripthash/${qsh}/utxo`]: [{ txid: MOVE, vout: 0, value: 98880, status: { confirmed: true, block_height: 9 } }],
    [`/tx/${MOVE}`]: { txid: MOVE, vin: [{ txid: CREATE, vout: 0 }], status: { confirmed: true, block_height: 9 } },
  };
  await assert.rejects(SR.findDelegation(ctx({ esplora: explorer(table) })), /HTTP 404/);
  const d = await SR.findDelegation(ctx({ esplora: explorer(table), hints: () => [[Q], []] }));
  assert.strictEqual(d.txid, MOVE);
  assert.strictEqual(d.signer, Q);
  // With the move's transaction readable, the spent record is followed to it: no hint needed.
  table[`/tx/${MOVE}/hex`] = fakeTx({ records: [{ controller: ME, signer: Q, vout: 0, value: '98880' }] });
  table[`/tx/${MOVE}/outspend/0`] = { spent: false };
  const followed = await SR.findDelegation(ctx({ esplora: explorer(table) }));
  assert.deepStrictEqual([followed.txid, followed.signer, followed.atoms], [MOVE, Q, 98880n]);
  // Every read that fails rejects rather than claiming no delegation: spender, key history, probe, or wallet history.
  const broken = explorer(table);
  const failing = (bad) => async (path) => (path === bad ? { ok: false, status: 500 } : broken(path));
  await assert.rejects(SR.findDelegation(ctx({ esplora: failing(`/tx/${MOVE}/hex`) })), /HTTP 500/);
  await assert.rejects(SR.findDelegation(ctx({ esplora: failing(`/tx/${CREATE}/hex`) })), /HTTP 500/);
  await assert.rejects(SR.findDelegation(ctx({ esplora: failing(`/scripthash/${qsh}/utxo`), hints: () => [[Q], []] })), /HTTP 500/);
  await assert.rejects(SR.findDelegation(ctx({ esplora: broken, walletTxs: () => { throw new Error('wallet busy'); } })), /wallet busy/);
  // When a probe finds the live record first, an unreadable older history transaction is not needed.
  assert.strictEqual((await SR.findDelegation(ctx({ esplora: failing(`/tx/${CREATE}/hex`), hints: () => [[Q], []] }))).txid, MOVE);
});

test('a stake goes bonded, unbondable, unbonding, claimable, claiming, claimed', async () => {
  const entry = { pubkey: ME, csv: 43200, atoms: '4000000000000', txid: 'bond' };
  const stakeSpk = lwk.sequentiaStakeScript(ME, 43200), unbondSpk = lwk.sequentiaUnbondScript(ME);
  const bondTx = { txid: 'bond', vout: [{ scriptpubkey: '0014ff', value: 5 }, { scriptpubkey: stakeSpk, value: 4000000000000 }],
                   status: { confirmed: true, block_height: 1000 } };
  const t = { '/tx/bond': bondTx, '/tx/bond/outspend/1': { spent: false } };
  let s = await SR.stakeState(ctx({ esplora: explorer(t) }), entry, 1000 + 43198);
  assert.deepStrictEqual([s.state, s.maturesAt, s.stake.vout], ['bonded', 44200, 1]);
  await assert.rejects(SR.buildUnbond(ctx(), s), /cannot be unbonded yet/);
  s = await SR.stakeState(ctx({ esplora: explorer(t) }), entry, 1000 + 43199);
  assert.strictEqual(s.state, 'unbondable');
  const ub = await SR.buildUnbond(ctx(), s);
  assert.strictEqual(ub.recipe.stakes[0].script, stakeSpk);
  assert.strictEqual(SR.planUnbond(ctx(), s).fee, 540n);    // shown: 270 vB at 2 atoms a vbyte, under the 1% cap
  assert.strictEqual(ub.feeAtoms, SR.feeForSize(ctx(), ub.vsize), 'paid: the rate on the size built, which is less');
  assert.strictEqual(ub.recipe.feeAtoms, String(ub.feeAtoms));

  t['/tx/bond/outspend/1'] = { spent: true, txid: 'ub' };
  t['/tx/ub'] = { txid: 'ub', vout: [{ scriptpubkey: unbondSpk, value: 3999999999460 }], status: { confirmed: false } };
  s = await SR.stakeState(ctx({ esplora: explorer(t) }), entry, 50000);
  assert.deepStrictEqual([s.state, s.claimableAt], ['unbonding', null]);

  t['/tx/ub'].status = { confirmed: true, block_height: 50001, block_hash: 'h' };
  t['/tx/ub/outspend/0'] = { spent: false };
  const at = (tipAnchor) => ctx({ esplora: explorer(t), anchorHeightOf: async (h) => (h === 'h' ? 120000 : null), spendAnchorHeight: async () => tipAnchor });
  s = await SR.stakeState(at(122015), entry, 50002);
  assert.deepStrictEqual([s.state, s.claimableAt], ['unbonding', 122016]);
  await assert.rejects(SR.buildClaim(ctx(), s, 'addr'), /cannot be claimed yet/);
  s = await SR.stakeState(at(122016), entry, 50003);
  assert.strictEqual(s.state, 'claimable');
  const cl = await SR.buildClaim(ctx(), s, 'addr');
  assert.deepStrictEqual(cl.recipe.unbonding, [{ txid: 'ub', vout: 0, value: '3999999999460' }]);

  t['/tx/ub/outspend/0'] = { spent: true, txid: 'cl', status: { confirmed: false } };
  assert.strictEqual((await SR.stakeState(at(122016), entry, 50004)).state, 'claiming');
  t['/tx/ub/outspend/0'].status = { confirmed: true };
  assert.strictEqual((await SR.stakeState(at(122016), entry, 50005)).state, 'claimed');
});

test('an unread anchor never reads as claimable', async () => {
  const entry = { pubkey: ME, csv: 5, txid: 'bond' };
  const t = {
    '/tx/bond': { vout: [{ scriptpubkey: lwk.sequentiaStakeScript(ME, 5), value: 10 }], status: { confirmed: true, block_height: 1 } },
    '/tx/bond/outspend/0': { spent: true, txid: 'ub' },
    '/tx/ub': { vout: [{ scriptpubkey: lwk.sequentiaUnbondScript(ME), value: 9 }], status: { confirmed: true, block_hash: 'h' } },
    '/tx/ub/outspend/0': { spent: false },
  };
  for (const [a, sp] of [[null, 999999], [-1, 999999], [10, null]]) {
    const s = await SR.stakeState(ctx({ esplora: explorer(t), anchorHeightOf: async () => a, spendAnchorHeight: async () => sp }), entry, 100);
    assert.strictEqual(s.state, 'unbonding', `anchor ${a}, tip anchor ${sp}`);
  }
});

test('a stake spent some other way is not shown as unbonding', async () => {
  const entry = { pubkey: ME, csv: 5, txid: 'bond' };
  const t = {
    '/tx/bond': { vout: [{ scriptpubkey: lwk.sequentiaStakeScript(ME, 5), value: 10 }], status: { confirmed: true, block_height: 1 } },
    '/tx/bond/outspend/0': { spent: true, txid: 'restake' },
    '/tx/restake': { vout: [{ scriptpubkey: lwk.sequentiaStakeScript(ME, 5), value: 9 }], status: { confirmed: true } },
  };
  assert.strictEqual((await SR.stakeState(ctx({ esplora: explorer(t) }), entry, 100)).state, 'left');
});

test('feature probes name every entry point each flow needs', () => {
  assert.ok(SR.delegationSupported(lwk));
  assert.ok(SR.unbondingSupported(lwk));
  const old = { ...lwk }; delete old.buildDelegationCreateTx;
  assert.ok(!SR.delegationSupported(old));
  // A kit whose wallet ignores the staking key is refused for staking: every join would pay again.
  for (const Wollet of [undefined, class {}, class { stakingKeyCoins() {} }]) {
    assert.ok(!SR.delegationSupported({ ...lwk, Wollet }));
    assert.ok(!SR.stakingAddressSupported({ ...lwk, Wollet }));
  }
  assert.ok(SR.stakingAddressSupported(lwk));
  const older = { ...lwk }; delete older.buildUnbondClaimTx;
  assert.ok(!SR.unbondingSupported(older));
});

test('a restored wallet finds its stakes on the chain: bonded ones, and unbonding ones by the stake they came from', async () => {
  const csv = 43200;
  const stakeSpk = lwk.sequentiaStakeScript(ME, csv), unbondSpk = lwk.sequentiaUnbondScript(ME);
  const sS = await explorerScriptHash(stakeSpk), sU = await explorerScriptHash(unbondSpk);
  const c = ctx({ esplora: explorer({
    [`/scripthash/${sS}/utxo`]: [
      { txid: 'bond1', vout: 0, value: 4000000000000, status: { confirmed: true, block_time: 1792590000 } },
      { txid: 'bond2', vout: 0, value: 5000000000000, status: { confirmed: false } },
    ],
    [`/scripthash/${sU}/utxo`]: [{ txid: 'unbond3', vout: 0, value: 3990000000000, status: { confirmed: true } }],
    '/tx/unbond3': { vin: [{ txid: 'bond3', vout: 1, prevout: { scriptpubkey: stakeSpk, value: 4000000000000 } }] },
    '/tx/bond3/status': { confirmed: true, block_time: 1792500000 },
  }) });
  const found = await SR.findStakes(c, csv);
  assert.deepStrictEqual(found.map((f) => f.txid).sort(), ['bond1', 'bond2', 'bond3']);
  const b1 = found.find((f) => f.txid === 'bond1'), b3 = found.find((f) => f.txid === 'bond3');
  assert.deepStrictEqual(b1, { pubkey: ME, csv, txid: 'bond1', atoms: '4000000000000', time: 1792590000000 });
  assert.strictEqual(b3.atoms, '4000000000000');
  assert.strictEqual(b3.time, 1792500000000);
});

test('finding stakes: another key\'s unbonding output is not taken for ours, and nothing found is nothing', async () => {
  const csv = 43200;
  const sU = await explorerScriptHash(lwk.sequentiaUnbondScript(ME));
  const c = ctx({ esplora: explorer({
    [`/scripthash/${sU}/utxo`]: [{ txid: 'u', vout: 0, value: 1 }],
    '/tx/u': { vin: [{ txid: 'x', vout: 0, prevout: { scriptpubkey: lwk.sequentiaStakeScript(P, csv), value: 1 } }] },
  }) });
  assert.deepStrictEqual(await SR.findStakes(c, csv), []);
  assert.deepStrictEqual(await SR.findStakes(ctx({ stakerPublicKey: () => { throw new Error('no wallet'); } }), csv), []);
});

test('a time-locked stake (as Ambra bonds) is found, matures by median time, and unbonds from its own script', async () => {
  assert.deepStrictEqual(SR.STAKE_CSVS, [43200, (1 << 22) | 2532]);
  assert.ok(SR.isTimeCsv(SR.TIME_CSV) && !SR.isTimeCsv(SR.HEIGHT_CSV));
  assert.strictEqual(SR.csvSeconds(SR.TIME_CSV), 2532 * 512);
  const csv = SR.TIME_CSV;
  const stakeSpk = lwk.sequentiaStakeScript(ME, csv);
  const t = {
    [`/scripthash/${await explorerScriptHash(stakeSpk)}/utxo`]: [{ txid: 'tb', vout: 0, value: 4000000000000, status: { confirmed: true, block_time: 1700000000 } }],
    '/tx/tb': { txid: 'tb', vout: [{ scriptpubkey: stakeSpk, value: 4000000000000 }], status: { confirmed: true, block_height: 500, block_hash: 'B' } },
    '/tx/tb/outspend/0': { spent: false },
    '/block/B': { id: 'B', previousblockhash: 'P', mediantime: 1700000100 },
    '/block/P': { id: 'P', mediantime: 1700000000 },
    '/blocks/tip/hash': 'T',
    '/block/T': { id: 'T', mediantime: 1700000000 + 2532 * 512 - 1 },
  };
  const found = await SR.findStakes(ctx({ esplora: explorer(t) }), csv);
  assert.deepStrictEqual(found.map((f) => [f.txid, f.csv, f.atoms]), [['tb', csv, '4000000000000']]);
  // One second short of the lock, judged by the tip's median time: still bonded, whatever the height.
  let s = await SR.stakeState(ctx({ esplora: explorer(t) }), found[0], 10 ** 6);
  assert.deepStrictEqual([s.state, s.maturesAtTime], ['bonded', 1700000000 + 2532 * 512]);
  await assert.rejects(SR.buildUnbond(ctx(), s), /cannot be unbonded yet/);
  t['/block/T'].mediantime += 1;
  s = await SR.stakeState(ctx({ esplora: explorer(t) }), found[0], 501);
  assert.strictEqual(s.state, 'unbondable');
  const ub = await SR.buildUnbond(ctx(), s);
  assert.strictEqual(ub.recipe.stakes[0].script, stakeSpk);
});


// ------------------------------------------------------------------ what a record must hold

// Today's rate, and tSEQ priced 4 and 12 times lower (so a fee takes 4 and 12 times the atoms).
const RATES = [2000, 8000, 24000];

test('a join puts in the floor and eleven moves\' fees, or RECORD_ATOMS, whichever is more', async () => {
  for (const feeRate of RATES) {
    const c = ctx({ feeRate });
    const want = SR.RECORD_DUST + 11n * SR.feeFor(c, 'move');
    assert.strictEqual(SR.joinRecordAtoms(c), want > SR.RECORD_ATOMS ? want : SR.RECORD_ATOMS, `rate ${feeRate}`);
    const p = await SR.prepareJoin(c, P);
    assert.strictEqual(p.recordAtoms, SR.joinRecordAtoms(c));
    assert.ok(p.recordAtoms >= SR.minRecordAtoms(c) + 10n * SR.moveFee(c), `ten moves and a leave fit, rate ${feeRate}`);
  }
  assert.strictEqual(SR.joinRecordAtoms(ctx({ feeRate: 2000 })), SR.RECORD_ATOMS);
  assert.ok(SR.joinRecordAtoms(ctx({ feeRate: 24000 })) > SR.RECORD_ATOMS);
});

test('moves until one would leave too little: that one is refused before anything is signed, and leaving still works', async () => {
  for (const feeRate of RATES) {
    let signed = 0;
    const counting = { ...lwk, buildDelegationSpendTx: (r) => { signed++; return lwk.buildDelegationSpendTx(r); } };
    const c = ctx({ feeRate, lwk: counting });
    let deleg = { txid: 't', vout: 0, atoms: SR.joinRecordAtoms(c), signer: P, confirmed: true };
    let moves = 0;
    for (;;) {
      const before = signed;
      try {
        const mv = await SR.buildMove(c, deleg, deleg.signer === P ? Q : P);
        deleg = { ...deleg, atoms: deleg.atoms - BigInt(mv.feeAtoms), signer: mv.recipe.rotateTo };
        assert.ok(deleg.atoms >= SR.minRecordAtoms(c), 'what a move leaves pays for the next step');
        moves++;
      } catch (e) {
        assert.strictEqual(e.code, 'move-unaffordable');
        assert.strictEqual(e.message, SR.MOVE_UNAFFORDABLE);
        assert.strictEqual(signed, before, 'refused before the kit signed anything');
        break;
      }
      assert.ok(moves < 1000);
    }
    assert.ok(moves >= 10, `at least ten moves at rate ${feeRate}: ${moves}`);
    const lv = await SR.buildLeave(c, deleg, 'addr');
    assert.ok(deleg.atoms - BigInt(lv.feeAtoms) >= SR.RECORD_DUST, `the leave pays for itself, rate ${feeRate}`);
  }
});

test('a move keeps with the pool what its review showed, whatever size it is built at; one that cannot is refused first', async () => {
  const c = ctx();
  const min = SR.minRecordAtoms(c), fee = SR.moveFee(c);
  const big = { ...lwk, buildDelegationSpendTx: (r) => ({ ...lwk.buildDelegationSpendTx(r), rawHex: recordTx({ expiry: r.expiryHeight, witness: 1400 }) }) };
  // Just enough: built larger than its shared size, it still pays the fee shown, so what is kept
  // with the pool is what the review showed.
  const deleg = { txid: 't', vout: 0, atoms: min + fee, signer: P, confirmed: true };
  const mv = await SR.buildMove(ctx({ lwk: big }), deleg, Q);
  assert.strictEqual(deleg.atoms - mv.feeAtoms, min);
  // One atom short: refused before anything is signed.
  await assert.rejects(SR.buildMove(c, { ...deleg, atoms: min + fee - 1n }, Q), (e) => e.code === 'move-unaffordable');
});

test('a key coin is spent only when what it leaves the record pays for the next step', async () => {
  const c = ctx();
  const atoms = SR.minRecordAtoms(c) + SR.feeFor(c, 'create') - 1n;
  const k = ctx({ esplora: explorer({ '/tx/k/hex': authorization(atoms).hex }) });
  await assert.rejects(SR.prepareJoin(k, P, { keyCoin: { txid: 'k', vout: 1, atoms } }), /could not pay for leaving/);
  const enough = ctx({ esplora: explorer({ '/tx/k/hex': authorization(atoms + 1n).hex }) });
  assert.ok(await SR.prepareJoin(enough, P, { keyCoin: { txid: 'k', vout: 1, atoms: atoms + 1n } }));
});

// ------------------------------------------------------------------ one join at a time

test('a fee is set from the kit\'s own measure of the transaction where the kit has one', async () => {
  class T { constructor (hex) { this.hex = hex } vsize () { return 999 } free () {} }
  const p = await SR.prepareJoin(ctx({ lwk: { ...lwk, Transaction: T } }), P);
  assert.strictEqual(p.createVsize, 999);
  assert.strictEqual(p.createFee, SR.feeFor(ctx(), 'create'), 'the fee shown, which clears the minimum on 999 vB');
  const lv = await SR.buildLeave(ctx({ lwk: { ...lwk, Transaction: T } }), { txid: 't', vout: 0, atoms: 10_000_000n, signer: P, confirmed: true }, 'addr');
  assert.strictEqual(lv.vsize, 999);
  const hex = recordTx({ expiry: 5 });
  assert.strictEqual(SR.measuredVsize(ctx(), hex), SR.txVsize(hex), 'without it, the parser');
});

// ------------------------------------------------------------------ fees a step pays

test('leaving pays the wallet\'s rate when it can, else what the membership holds, never below the network\'s minimum', async () => {
  const leave = (atoms, over = {}) => SR.buildLeave(ctx({ policyRate: 100000000, ...over }), { txid: 't', vout: 0, atoms, signer: P, confirmed: true }, 'addr');
  const rate = await leave(100000n);
  assert.strictEqual(SR.planLeave(ctx(), { txid: 't', vout: 0, atoms: 100000n, signer: P, confirmed: true }).fee, SR.feeFor(ctx(), 'leave'), 'shown: the wallet\'s rate on the shared size');
  assert.strictEqual(BigInt(rate.feeAtoms), SR.feeForSize(ctx(), rate.vsize), 'paid: the wallet\'s rate on the size built');
  // At a rate twenty times higher, a membership at its minimum holds less than the rate wants.
  const r20 = { feeRate: 40000 };
  const atoms = SR.RECORD_DUST + 2000n;
  const held = await leave(atoms, r20);
  assert.strictEqual(BigInt(held.feeAtoms), atoms - SR.RECORD_DUST, 'what it holds above the floor of the coin that comes back');
  assert.ok(BigInt(held.feeAtoms) >= SR.floorFeeAtoms({ policyRate: 100000000 }, held.vsize), 'not below the minimum');
  // Less than the minimum: nothing is built, and it says so in Ambra's words.
  let built = 0;
  const counting = { ...lwk, buildDelegationSpendTx: (r) => { built++; return lwk.buildDelegationSpendTx(r); } };
  await assert.rejects(leave(SR.RECORD_DUST + 10n, { ...r20, lwk: counting, policyRate: 5000000 }), (e) => e.code === 'leave-unaffordable' && e.message === SR.LEAVE_UNAFFORDABLE);
  assert.strictEqual(built, 0);
  assert.doesNotMatch(SR.MOVE_UNAFFORDABLE, /always works/);
  assert.match(SR.MOVE_UNAFFORDABLE, /Leave this pool, then join the other one\.$/);
});

test('a join of this wallet waiting for the network is found before a leave is signed', async () => {
  const sh = await explorerScriptHash(KEY_SPK);
  const waiting = fakeTx({ records: [{ controller: ME, signer: Q, vout: 0, value: '100000' }] });
  const table = {
    [`/scripthash/${sh}/txs`]: [
      { txid: 'w', vin: [{ prevout: { scriptpubkey: KEY_SPK } }], status: { confirmed: false } },
      { txid: 'live', vin: [{ prevout: { scriptpubkey: KEY_SPK } }], status: { confirmed: true, block_height: 9 } },
      { txid: 'pay', vin: [{ prevout: { scriptpubkey: '0014' + 'ee'.repeat(20) } }], status: { confirmed: false } },
    ],
    '/tx/w/hex': waiting,
  };
  assert.deepStrictEqual(await SR.waitingRecords(ctx({ esplora: explorer(table) }), { except: 'live' }), [{ txid: 'w', vout: 0, signer: Q, atoms: 100000n, expiry: null, kind: 'join' }]);
  assert.deepStrictEqual(await SR.waitingRecords(ctx({ esplora: explorer(table) }), { except: 'w' }), []);
  await assert.rejects(SR.waitingRecords(ctx({ esplora: async (path) => (path === '/tx/w/hex' ? { ok: false, status: 500 } : explorer(table)(path)) })), /HTTP 500/);
});

test('a leave whose built size needs more than the membership holds at the minimum is refused after measuring', async () => {
  // Built at 2.5 times its estimate: the estimate fits the minimum, the built transaction does not.
  const big = { ...lwk, buildDelegationSpendTx: (r) => ({ ...lwk.buildDelegationSpendTx(r), rawHex: fakeTx({ witness: 2000 }) }) };
  const policyRate = 5000000, atoms = SR.RECORD_DUST + SR.floorFeeAtoms({ policyRate }, SR.VBYTES.leave) + 10n;
  await assert.rejects(SR.buildLeave(ctx({ lwk: big, feeRate: 40000, policyRate }), { txid: 't', vout: 0, atoms, signer: P, confirmed: true }, 'addr'),
    (e) => e.code === 'leave-unaffordable');
  // The same membership at a size its estimate covers: it pays what it holds.
  const ok = await SR.buildLeave(ctx({ feeRate: 40000, policyRate }), { txid: 't', vout: 0, atoms, signer: P, confirmed: true }, 'addr');
  assert.strictEqual(BigInt(ok.feeAtoms), atoms - SR.RECORD_DUST);
});

test('a leave whose signature length wavers by a byte between builds still settles its fee', async () => {
  // Sizes as the kit's signatures give them: one byte longer, then shorter, then longer again.
  let n = 0;
  const witnesses = [0, 4, 0, 4];
  const wavering = { ...lwk, buildDelegationSpendTx: (r) => ({ ...lwk.buildDelegationSpendTx(r), rawHex: fakeTx({ witness: 600 + witnesses[n++ % 4] }) }) };
  const sizes = [0, 1, 2, 3].map((k) => SR.txVsize(fakeTx({ witness: 600 + witnesses[k] })));
  assert.ok(sizes[1] > sizes[0], 'the sizes waver');
  const lv = await SR.buildLeave(ctx({ lwk: wavering }), { txid: 't', vout: 0, atoms: 100000n, signer: P, confirmed: true }, 'addr');
  assert.ok(BigInt(lv.feeAtoms) >= SR.feeForSize(ctx(), lv.vsize) || BigInt(lv.feeAtoms) >= SR.floorFeeAtoms(ctx(), lv.vsize));
  assert.ok(BigInt(lv.feeAtoms) <= SR.feeForSize(ctx(), lv.vsize + 2));
});

// ------------------------------------------------------------------ the network's minimum

test('the network\'s minimum is rounded as the node rounds it: never one reference atom short', () => {
  const nodeValue = (atoms, R) => (BigInt(atoms) * BigInt(R)) / 100000000n;         // floor, as the node
  const nodeNeeds = (v) => { const r = (100n * BigInt(v) + 999n) / 1000n; return r < 1n ? 1n : r; };
  // 236 vB at a tSEQ rate of 3.7e7 needs 24 reference; 64 atoms are worth 23.
  assert.strictEqual(SR.floorFeeAtoms({ policyRate: 37_000_000 }, 236), 65n);
  assert.ok(nodeValue(64, 37_000_000) < 24n && nodeValue(65, 37_000_000) >= 24n);
  for (const R of [1e8, 3.7e7, 1e7, 2.5e7, 8_333_333, 123_456_789, 999_999])
    for (const v of [1, 9, 10, 11, 234, 235, 236, 413, 1000, 1001])
      assert.ok(nodeValue(SR.floorFeeAtoms({ policyRate: R }, v), R) >= nodeNeeds(v), `rate ${R}, ${v} vB`);
});

test('the coin a leave returns is never dust at tSEQ\'s price', async () => {
  assert.strictEqual(SR.returnFloorAtoms({ policyRate: 1e8 }), 1000n, 'at 1:1, the kit\'s 1,000');
  assert.strictEqual(SR.returnFloorAtoms({ policyRate: 37_000_000 }), 1000n, 'at today\'s price, still 1,000 (dust is 38)');
  assert.strictEqual(SR.returnFloorAtoms({ policyRate: 500_000 }), 2800n, '200 times lower: the node\'s dust, 14 reference');
  const lv = await SR.buildLeave(ctx({ feeRate: 400000, policyRate: 500_000 }), { txid: 't', vout: 0, atoms: 12000n, signer: P, confirmed: true }, 'addr');
  assert.strictEqual(12000n - BigInt(lv.feeAtoms), 2800n, 'what comes back is the dust floor, not 1,000');
});

// ------------------------------------------------------------------ replacements

// A retired join whose record still waits, with a move built on it since (another device):
// `childFee` in `childAsset` (tSEQ unless given).
async function retiredWithChild({ childFee = 50000n, childAsset, recordMined = false } = {}) {
  const store = memStore(), sent = [];
  const auth = authorization(100750n);
  const record = fakeTx({ outputs: [{ script: '6a', value: 0n }, { script: '', value: 750n }], records: [{ controller: ME, signer: P, vout: 0, value: '100000' }] });
  const move = fakeTx({ outputs: [{ script: '6a', value: 0n }, { script: '', value: childFee, asset: childAsset }], records: [{ controller: ME, signer: Q, vout: 0, value: '50000' }] });
  stored(store, { signer: P, authHex: auth.hex, authTxid: 'a', coinVout: 1, coinAtoms: '100750', createHex: record, createTxid: 'c', time: Date.now() - 25 * 3600e3 });
  const sh = await explorerScriptHash(KEY_SPK);
  const table = {
    '/tx/c/status': { confirmed: recordMined },
    '/tx/a/outspend/1': { spent: true, txid: 'c', status: { confirmed: recordMined } },
    '/tx/a/hex': auth.hex,
    '/tx/c/hex': record,
    '/tx/c/outspend/0': { spent: true, txid: 'm', status: { confirmed: false } },
    '/tx/m/hex': move,
    '/tx/m/status': { confirmed: false },
    [`/scripthash/${sh}/txs`]: [{ txid: 'c', vin: [{ prevout: { scriptpubkey: KEY_SPK } }], status: { confirmed: false } }],
    [`/scripthash/${sh}/utxo`]: [],
  };
  const make = (over = {}) => ctx({ store, esplora: explorer(table), walletTxs: () => [{ txid: 'a', outgoing: true, allInputsMine: true }],
    broadcast: async (h) => { sent.push(h); return 'x'; }, ...over });
  return { store, sent, table, record, move, make };
}
// The node's replacement rule, written out on its own (policy/rbf.cpp, validation.cpp), in
// reference value: what a replacement of `vsize` must be worth, given the evicted fees as
// [atoms, rate] and the record's own fee and size.
function nodeNeeds(evicted, record, vsize) {
  const val = ([atoms, R]) => (BigInt(atoms) * BigInt(R)) / 100000000n;
  let need = evicted.reduce((t, f) => t + val(f), 0n) + (100n * BigInt(vsize) + 999n) / 1000n;
  const oldRate = (val(record.fee) * 1000n) / BigInt(record.vsize);
  for (let V = need; ; V++) if ((V * 1000n) / BigInt(vsize) > oldRate) return V;
}

test('no staking step is built before this session\'s first fee-rate read', async () => {
  const unread = ctx({ ratesRead: false });
  const deleg = { txid: 't', vout: 0, atoms: 10_000_000n, signer: P, confirmed: true };
  const stake = { state: 'unbondable', stake: { txid: 's', vout: 0, value: '4000000000000', script: 'aa' } };
  for (const step of [() => SR.planJoin(unread, P), () => SR.planMove(unread, deleg, Q), () => SR.planLeave(unread, deleg),
                      () => SR.planUnbond(unread, stake), () => SR.planClaim(unread, { ...stake, state: 'claimable', unbonding: { txid: 'u', vout: 0, value: '1' } })])
    await assert.rejects(async () => step(), (e) => e.code === 'rates-not-read' && e.message === SR.RATES_NOT_READ);
  const plan = SR.planMove(ctx(), deleg, Q);
  await assert.rejects(SR.executeMove(unread, plan, deleg), (e) => e.code === 'rates-not-read');
});

test('fees are checked at the size built, as the node counts it: no margin', async () => {
  // A leave settles on the rate for exactly the size built.
  for (const witness of [100, 101, 102, 103]) {
    const k = { ...lwk, buildDelegationSpendTx: (r) => ({ ...lwk.buildDelegationSpendTx(r), rawHex: fakeTx({ witness }) }) };
    const lv = await SR.buildLeave(ctx({ lwk: k }), { txid: 't', vout: 0, atoms: 10_000_000n, signer: P, confirmed: true }, 'addr');
    assert.strictEqual(lv.feeAtoms, SR.feeForSize(ctx(), lv.vsize), `witness ${witness}`);
  }
  // And the minimum is the node's on the size built: at a leave capped by what it holds, the fee
  // exactly at the minimum on the built size is taken.
  // Built at 240 vB, where the node's minimum is 24 reference; at 241 it would be 25.
  let w = 100; while (SR.txVsize(fakeTx({ witness: w })) < 240) w++;
  const v = SR.txVsize(fakeTx({ witness: w }));
  assert.strictEqual(v, 240);
  const policyRate = 5000000;
  assert.ok(SR.floorFeeAtoms({ policyRate }, v + 1) > SR.floorFeeAtoms({ policyRate }, v));
  const atoms = SR.returnFloorAtoms({ policyRate }) + SR.floorFeeAtoms({ policyRate }, v);
  const at240 = { ...lwk, buildDelegationSpendTx: (r) => ({ ...lwk.buildDelegationSpendTx(r), rawHex: fakeTx({ witness: w }) }) };
  const lv = await SR.buildLeave(ctx({ lwk: at240, feeRate: 400000, policyRate }), { txid: 't', vout: 0, atoms, signer: P, confirmed: true }, 'addr');
  assert.strictEqual(lv.feeAtoms, SR.floorFeeAtoms({ policyRate }, v));
});


// ------------------------------------------------------------------ states read, not remembered

// The explorer's view of this key: records created by spending the staking address's coin
// (`created`: [{ txid, confirmed, signer, spentBy? }]); a spender without records is a leave.
async function chainOf({ created = [], leaves = {} } = {}) {
  const sh = await explorerScriptHash(KEY_SPK);
  const table = { [`/scripthash/${sh}/txs`]: [] };
  for (const r of created) {
    const hex = recordTx({ expiry: r.expiry ?? 300, records: [{ controller: ME, signer: r.signer, vout: 0, value: '100000' }] });
    table[`/scripthash/${sh}/txs`].push({ txid: r.txid, vin: [{ prevout: { scriptpubkey: KEY_SPK } }], status: { confirmed: r.confirmed, ...(r.confirmed ? { block_height: 9 } : {}) } });
    table[`/tx/${r.txid}/hex`] = hex;
    table[`/tx/${r.txid}`] = { txid: r.txid, vin: [{ prevout: { scriptpubkey: KEY_SPK } }], vout: [], status: { confirmed: r.confirmed, ...(r.confirmed ? { block_height: 9 } : {}) } };
    table[`/tx/${r.txid}/status`] = { confirmed: r.confirmed };
    table[`/tx/${r.txid}/outspend/0`] = r.spentBy ? { spent: true, txid: r.spentBy, status: { confirmed: false } } : { spent: false };
  }
  for (const [txid, hex] of Object.entries(leaves)) table[`/tx/${txid}/hex`] = hex;
  // Unconfirmed first, as the explorer lists them.
  table[`/scripthash/${sh}/txs`].sort((a, b) => Number(a.status.confirmed) - Number(b.status.confirmed));
  return table;
}

test('a join an earlier version kept is dropped at the first start, said once its record is known not to be mined or waiting, and discarded for good once it is seen mined', async () => {
  const keep = (txid) => {
    const store = memStore();
    store.setItem('swk.sequentia.pendingDelegation', JSON.stringify({ authHex: 'aa', createHex: 'bb', createTxid: txid, time: 1 }));
    store.setItem('swk.sequentia.retiredJoin', JSON.stringify({ txid: 'a', vout: 1 }));
    return store;
  };
  let store = keep(R1);
  assert.strictEqual(SR.dropLegacyJoin(ctx({ store })), true);
  assert.strictEqual(store.getItem('swk.sequentia.pendingDelegation'), null);
  assert.strictEqual(store.getItem('swk.sequentia.retiredJoin'), null);
  assert.strictEqual(SR.dropLegacyJoin(ctx({ store })), false, 'and only once');
  assert.deepStrictEqual(SR.takeNotice(ctx({ store })), [], 'nothing said before a reading');
  // A reading that did not answer resolves nothing.
  await SR.stakingState(ctx({ store, esplora: async () => ({ ok: false, status: 500 }) }));
  assert.deepStrictEqual(SR.takeNotice(ctx({ store })), []);
  // Its record waiting: kept, unsaid.
  await SR.stakingState(ctx({ store, esplora: explorer({ [`/tx/${R1}`]: { txid: R1, status: { confirmed: false } } }) }));
  assert.deepStrictEqual(SR.takeNotice(ctx({ store })), []);
  // Unknown to the chain: said once.
  await SR.stakingState(ctx({ store }));
  assert.deepStrictEqual(SR.takeNotice(ctx({ store })), [{ kind: 'earlier', txid: R1, ready: true }]);
  assert.deepStrictEqual(SR.takeNotice(ctx({ store })), []);
  // Mined: discarded for good, even after it is moved or left later.
  store = keep(R1);
  SR.dropLegacyJoin(ctx({ store }));
  await SR.stakingState(ctx({ store, esplora: explorer({ [`/tx/${R1}`]: { txid: R1, status: { confirmed: true } } }) }));
  assert.strictEqual(store.getItem(NOTICES), null);
  await SR.stakingState(ctx({ store }));
  assert.deepStrictEqual(SR.takeNotice(ctx({ store })), []);
  // A kept join that named no record: said at the first reading.
  store = keep(null);
  SR.dropLegacyJoin(ctx({ store }));
  await SR.stakingState(ctx({ store }));
  assert.deepStrictEqual(SR.takeNotice(ctx({ store })), [{ kind: 'earlier', txid: null, ready: true }]);
});

test('a record is funded by a confirmed coin at the staking address holding a full join and at most twice that, or by the payment the join makes', async () => {
  const atoms = (n) => BigInt(n);
  const full = SR.joinRecordAtoms(ctx()) + SR.feeFor(ctx(), 'create');
  const list = [
    { txid: 'payout', vout: 3, atoms: atoms(2_500_000), confirmed: true },
    { txid: 'gift', vout: 0, atoms: atoms(900_000), confirmed: true },
    { txid: 'stranger', vout: 0, atoms: atoms(2566), confirmed: false },    // anyone can pay the address
    { txid: 'strangerFull', vout: 0, atoms: full, confirmed: false },        // even a full one, unconfirmed
    { txid: 'below', vout: 1, atoms: full - 1n, confirmed: true },
    { txid: 'mid', vout: 2, atoms: atoms(150_000), confirmed: true },
    { txid: 'crumb', vout: 1, atoms: atoms(1500), confirmed: true },
  ];
  const c = ctx({ keyCoins: async () => list });
  assert.deepStrictEqual((await SR.stakingAddressCoins(c)).map((x) => x.txid), ['crumb', 'stranger', 'below', 'strangerFull', 'mid', 'gift', 'payout'], 'smallest first');
  assert.strictEqual((await SR.keyCoinFor(c)).txid, 'mid', 'the smallest confirmed coin holding a full join');
  // The bounds, both sides.
  const one = (a, confirmed = true) => SR.keyCoinFor(ctx({ keyCoins: async () => [{ txid: 'edge', vout: 0, atoms: a, confirmed }] }));
  assert.strictEqual((await one(full)).txid, 'edge');
  assert.strictEqual(await one(full - 1n), null, 'below a full join: never');
  assert.strictEqual(await one(full, false), null, 'unconfirmed: never');
  assert.strictEqual((await one(2n * full)).txid, 'edge');
  assert.strictEqual(await one(2n * full + 1n), null, 'a larger coin is not locked into a record');
  // No list (a wallet built without the key): no coin, and the join pays first.
  assert.strictEqual(await SR.keyCoinFor(ctx({ esplora: async () => { throw new Error('not read'); } })), null);
  // A list that could not be read is not "no coin": it throws.
  await assert.rejects(SR.keyCoinFor(ctx({ keyCoins: async () => { throw new Error('not read'); } })), /not read/);
  // A join from such a coin pays nothing more: only the record is sent, and it keeps a full join or more.
  const sent = [];
  const midTx = authorization(150_000n);
  const mid = list.find((x) => x.txid === 'mid'); mid.txid = midTx.txid; mid.vout = 1;
  const j = ctx({ keyCoins: async () => list, esplora: explorer({ [`/tx/${midTx.txid}/hex`]: midTx.hex, [`/tx/${midTx.txid}/status`]: { confirmed: true, block_height: 90 } }),
                  signAuthorization: async () => { throw new Error('no payment'); }, broadcast: async (h) => { sent.push(h); return 'x'; } });
  const plan = await SR.planJoin(j, P, { keyCoin: await SR.keyCoinFor(j) });
  assert.ok(plan.recordAtoms >= SR.joinRecordAtoms(j));
  const p = await SR.executeJoin(j, plan);
  assert.strictEqual(p.recordAtoms, plan.recordAtoms, 'kept exactly what the review shows');
  assert.strictEqual(p.recordAtoms + p.createFee, 150_000n);
  await SR.sendJoin(j, p);
  assert.deepStrictEqual(sent, [p.createHex]);
});

test('a pool step\'s own transactions are known by kind: a record\'s, a leave\'s, and a join\'s payment while its record waits', () => {
  // A payment to the staking address; the record spending it; a leave spending the record; an ordinary payment.
  const pay = fakeTx({ outputs: [{ script: KEY_SPK, value: 100740n }] });
  const payId = 'aa'.repeat(32), recId = 'bb'.repeat(32), leaveId = 'cc'.repeat(32), plainId = 'dd'.repeat(32), oldId = 'ee'.repeat(32);
  const rec = recordTx({ expiry: 300, records: [{ controller: ME, signer: P, vout: 0, value: '100000' }] });
  const recSpending = fakeTx({ outputs: [{ script: '6a', value: 0n }], spends: { txid: payId, vout: 0 }, records: RECORDS.get(rec) });
  const leave = fakeTx({ spends: { txid: recId, vout: 0 } });
  const plain = fakeTx({ spends: { txid: payId, vout: 1 } });
  // A leave of a record this wallet's history does not hold (made by a move elsewhere): known from the record in force.
  const leaveOld = fakeTx({ spends: { txid: oldId, vout: 2 } });
  const txs = [{ txid: payId, hex: pay, height: null }, { txid: recId, hex: recSpending, height: null },
               { txid: leaveId, hex: leave, height: null }, { txid: plainId, hex: plain, height: null }, { txid: 'ff'.repeat(32), hex: leaveOld, height: null }];
  const cache = new Map();
  const kinds = SR.recordTxids(lwk, ME, txs, [{ txid: oldId, vout: 2 }], cache);
  assert.strictEqual(kinds.get(recId), 'record');
  assert.strictEqual(kinds.get(payId), 'payment', 'the payment its waiting record spends');
  assert.strictEqual(kinds.get(leaveId), 'leave');
  assert.strictEqual(kinds.get('ff'.repeat(32)), 'leave', 'the leave of the record in force');
  assert.ok(!kinds.has(plainId), 'not an ordinary payment');
  assert.strictEqual(cache.size, 5);
  // Nothing further back: a join's payment spends confirmed coins only, so nothing unconfirmed stands behind it.
  const grand = fakeTx({}), grandId = '99'.repeat(32);
  const pay2 = fakeTx({ outputs: [{ script: KEY_SPK, value: 100740n }], spends: { txid: grandId, vout: 0 } });
  const rec2 = fakeTx({ spends: { txid: payId, vout: 0 }, records: RECORDS.get(rec) });
  const two = SR.recordTxids(lwk, ME, [{ txid: grandId, hex: grand, height: null }, { txid: payId, hex: pay2, height: null }, { txid: recId, hex: rec2, height: null }], [], new Map());
  assert.deepStrictEqual([...two.keys()].sort(), [payId, recId].sort());
  // Once the record is mined, its payment is ordinary again.
  const mined = SR.recordTxids(lwk, ME, txs.map((t) => (t.txid === recId ? { ...t, height: 9 } : t)), [], new Map());
  assert.ok(mined.has(recId) && !mined.has(payId));
  // Another key's records are not this wallet's steps.
  assert.ok(!SR.recordTxids(lwk, '02' + '44'.repeat(32), txs, [], new Map()).has(recId));
  // The page reads its own inputs right.
  assert.deepStrictEqual(SR.parseTx(leave).inputs.map((i) => ({ txid: i.txid, vout: i.vout })), [{ txid: recId, vout: 0 }]);
});

test('a waiting record of this key found any way (not only in the staking address\'s history) never hides the live one', async () => {
  const table = await chainOf({ created: [{ txid: 'c', confirmed: true, signer: P }] })
  // A record the wallet's own history holds, waiting (made by another device from wallet coins).
  const w = recordTx({ expiry: 300, records: [{ controller: ME, signer: Q, vout: 0, value: '100000' }] })
  Object.assign(table, { '/tx/w/hex': w, '/tx/w/status': { confirmed: false }, '/tx/w/outspend/0': { spent: false }, '/tx/w': { txid: 'w', vin: [], vout: [] } })
  const s = await SR.stakingState(ctx({ esplora: explorer(table), walletTxs: () => [{ txid: 'w', hex: w, height: null, outgoing: true }] }))
  assert.deepStrictEqual([s.state, s.record && s.record.txid], ['in-pool', 'c'])
})

test('a join\'s payment spends confirmed, explicit coins of the stake\'s asset only, largest first; anything else is said for what it is', () => {
  const T = 'aa'.repeat(32), X = 'bb'.repeat(32)
  const coins = [
    { txid: 'small', asset: T, explicit: true, height: 5, atoms: 30_000n },
    { txid: 'big', asset: T, explicit: true, height: 5, atoms: 900_000n },
    { txid: 'mid', asset: T, explicit: true, height: 6, atoms: 200_000n },
    { txid: 'arriving', asset: T, explicit: true, height: null, atoms: 5_000_000n },   // not in a block yet
    { txid: 'hidden', asset: T, explicit: false, height: 5, atoms: 7_000_000n },        // confidential
    { txid: 'issued', asset: X, explicit: true, height: 5, atoms: 1000n },              // another asset
    { txid: 'token', asset: X, explicit: false, height: 5, atoms: 1n },
  ]
  assert.deepStrictEqual(SR.paymentCoins(coins, T).map((c) => c.txid), ['big', 'mid', 'small'])
  assert.strictEqual(SR.joinCoinsShort(coins, T, 1_130_000n), null, 'covered by the payment\'s coins')
  assert.strictEqual(SR.joinCoinsShort(coins, T, 1_130_001n), 'arriving', 'the rest not in a block yet')
  assert.strictEqual(SR.joinCoinsShort(coins, T, 6_130_001n), 'confidential', 'the rest in confidential coins')
  assert.strictEqual(SR.joinCoinsShort(coins, T, 13_130_001n), 'short', 'not on the chain at all')
  assert.strictEqual(SR.joinCoinsShort(coins.filter((c) => c.txid !== 'arriving'), T, 1_130_001n), 'confidential')
})

test('a payment the kit cannot build says what the join needs, from the kit\'s own figure', () => {
  const e = SR.joinShortError(new Error('Insufficient funds: missing 100742 units for asset ' + 'aa'.repeat(32)), 5000n)
  assert.deepStrictEqual([e.code, e.need], ['join-short', 105742n])
  assert.match(e.message, /Insufficient funds/)
  assert.strictEqual(SR.joinShortError(new Error('Insufficient funds'), 5000n).need, null, 'no figure: none made up')
})


// ------------------------------------------------------------------ the one rule (R1 to R8)

// A join of this key as the kit builds one: its payment `pay` (to the staking key, output 1) and
// its record spending that coin; `note` is what R1 writes before either is sent.
function joinOf({ atoms = 210_000n, expiry = 244, at = 100, signer = P, payHex = null } = {}) {
  const pay = payHex ? { hex: payHex, txid: SR.txidOf(payHex) } : authorization(atoms);
  const rec = lwk.buildDelegationCreateTx({ coinTxHex: pay.hex, coinVout: 1, signer, recordValue: String(atoms - 1000n), expiryHeight: expiry });
  const payIns = SR.parseTx(pay.hex).inputs.map((i) => ({ txid: i.txid, vout: i.vout }));
  const note = { txid: rec.txid, kind: 'join', signer, at, expiry, spends: { txid: pay.txid, vout: 1 }, pay: pay.txid, payIns, family: rec.txid };
  return { pay, rec, note, payIns, p: { signer, authHex: pay.hex, authTxid: pay.txid, createHex: rec.rawHex, createTxid: rec.txid, expiry, keyCoin: false } };
}
// What the explorer says about a join: `rec`/`pay` 'block' | 'mempool' | null (shown nowhere); the
// payment's coins unspent unless `spentIn` names a transaction in a block that spent the first one.
function joinFacts(j, { rec = null, pay = null, spentIn = null, coinSpent = null } = {}) {
  const st = (w) => (w === 'block' ? { confirmed: true, block_height: 90, block_hash: '90'.repeat(32) } : w === 'mempool' ? { confirmed: false } : undefined);
  const t = {};
  if (st(rec)) t[`/tx/${j.rec.txid}`] = { txid: j.rec.txid, status: st(rec) };
  if (st(pay)) {
    t[`/tx/${j.pay.txid}/status`] = st(pay);
    t[`/tx/${j.pay.txid}`] = { txid: j.pay.txid, vout: [{ value: 5000 }, { value: Number(SR.parseTx(j.pay.hex).outputs[1].value) }], status: st(pay) };
    t[`/tx/${j.pay.txid}/outspend/1`] = coinSpent ? { spent: true, txid: coinSpent, status: { confirmed: true, block_height: 121 } } : { spent: false };
  }
  for (const [k, c] of j.payIns.entries())
    t[`/tx/${c.txid}/outspend/${c.vout}`] = (spentIn && k === 0) ? { spent: true, txid: spentIn, status: { confirmed: true, block_height: 121 } } : { spent: false };
  if (spentIn) Object.assign(t, spenderTx(spentIn, j.payIns[0], true));
  if (coinSpent) Object.assign(t, spenderTx(coinSpent, { txid: j.pay.txid, vout: 1 }, true));
  return t;
}
const withNotes = (store, notes) => { store.setItem(NOTES, JSON.stringify(notes)); return store; };

test('the explorer\'s answers, as this network\'s explorer gives them, choose one sentence; they never change a note', async () => {
  // Read from the testnet's explorer (SA3t_evidence/explorer_rejections.txt): its server passes on the
  // last line of the node's error, with no code. And as an explorer that passes the error on whole words it.
  const real = { 'invalid transaction hex': 'unknown', 'TX decode failed. Make sure the tx has at least one input.': 'refused',
    'bad-txns-inputs-missingorspent': 'refused' };
  for (const [m, kind] of Object.entries(real)) assert.strictEqual(SR.answerClass(new Error(m)).kind, kind, m);
  assert.strictEqual(SR.answerClass(new Error('sendrawtransaction RPC error -26: txn-mempool-conflict')).kind, 'conflict');
  assert.strictEqual(SR.answerClass(new Error('insufficient fee, rejecting replacement 11ab; new feerate 0.0001 <= old feerate 0.0001')).kind, 'conflict');
  assert.strictEqual(SR.answerClass(new Error('sendrawtransaction RPC error -27: Transaction already in block chain')).kind, 'held');
  assert.strictEqual(SR.answerClass(new Error('sendrawtransaction RPC error -25: bad-txns-inputs-missingorspent')).kind, 'refused');
  assert.strictEqual(SR.answerClass(new Error('sendrawtransaction RPC error -8: something else')).kind, 'unknown');
  // As an explorer that passes the error on as JSON words it.
  assert.deepStrictEqual(SR.answerClass(new Error('sendrawtransaction RPC error: {"code":-26,"message":"min relay fee not met, 37 < 74"}')), { kind: 'refused', words: 'min relay fee not met, 37 < 74' });
  assert.strictEqual(SR.answerClass(new Error('sendrawtransaction RPC error: {"code":-26,"message":"txn-mempool-conflict"}')).kind, 'conflict');
  assert.strictEqual(SR.answerClass(new Error('sendrawtransaction RPC error: {"code":-27,"message":"Transaction already in block chain"}')).kind, 'held');
  assert.strictEqual(SR.answerClass(new TypeError('Failed to fetch')).kind, 'unknown');
  assert.strictEqual(SR.answerClass(new Error('HTTP 502')).kind, 'unknown');
  assert.strictEqual(SR.reasonWords('bad-txns-inputs-missingorspent'), STAKE_WORDS.reasonSpent);
  assert.strictEqual(SR.reasonWords('min relay fee not met, 1 < 37'), STAKE_WORDS.reasonFee);
  assert.strictEqual(SR.reasonWords('TX decode failed. Make sure the tx has at least one input.'), STAKE_WORDS.reasonUnread);
  assert.strictEqual(SR.reasonWords('bad-delegation-exists'), STAKE_WORDS.reasonMember);

  // A join whose payment is refused: one sentence, said until a reading at a later block; the note stays.
  for (const [answer, text, code] of [
    [new Error('bad-txns-inputs-missingorspent'), STAKE_WORDS.notTaken('join', STAKE_WORDS.reasonSpent), 'refused'],
    [new Error('txn-mempool-conflict'), STAKE_WORDS.earlierHeld, 'refused'],
    [new TypeError('Failed to fetch'), 'Failed to fetch', 'no-answer']]) {
    const store = memStore(), j = joinOf();
    let tip = 100;
    const c = ctx({ store, tipHeight: async () => tip, esplora: explorer(joinFacts(j)), broadcast: async () => { throw answer; } });
    const e = await SR.sendJoin(c, j.p).then(() => null, (x) => x);
    assert.strictEqual(e && e.message, text); assert.strictEqual(e.code, code);
    assert.deepStrictEqual(notesIn(store)[0], j.note, 'the note is as written: an answer never changes it');
    const s = await SR.stakingState(c);
    assert.strictEqual(s.row, 9, 'nothing of it shown: the network has not shown this join');
    assert.strictEqual(s.answer, code === 'no-answer' ? null : text, 'the sentence, at this block');
    tip = 101;
    assert.strictEqual((await SR.stakingState(c)).answer, null, 'gone at the next block');
    assert.deepStrictEqual(notesIn(store)[0], j.note);
  }
});

test('R1: the note is written whole and read back before anything is sent, and what is sent is read from its bytes', async () => {
  const j = joinOf();
  const run = async (over, p = j.p) => {
    const sent = [];
    const c = ctx({ broadcast: async (h) => { sent.push(h); return 'x'; }, ...over });
    const e = await SR.sendJoin(c, p).then(() => null, (x) => x);
    return { e, sent, c };
  };
  // A store that cannot be written, or that does not keep what was written: nothing is sent.
  const broken = memStore(); broken.setItem = () => { throw new Error('quota'); };
  let r = await run({ store: broken });
  assert.strictEqual(r.e.message, STAKE_WORDS.noteFailed); assert.deepStrictEqual(r.sent, []);
  const forgetful = memStore(); forgetful.setItem = () => {};
  r = await run({ store: forgetful });
  assert.strictEqual(r.e.message, STAKE_WORDS.noteFailed); assert.deepStrictEqual(r.sent, []);
  // Bytes that are not what the kit said: another record id, a payment the record does not spend.
  r = await run({}, { ...j.p, createTxid: 'ff'.repeat(32) });
  assert.strictEqual(r.e.message, STAKE_WORDS.signedDiffers); assert.deepStrictEqual(r.sent, []);
  const other = joinOf();
  r = await run({}, { ...j.p, authHex: other.pay.hex, authTxid: other.pay.txid });
  assert.strictEqual(r.e.message, STAKE_WORDS.signedDiffers); assert.deepStrictEqual(r.sent, []);
  // As built: the payment, then the record; the note names both and every coin the payment spends.
  r = await run({});
  assert.strictEqual(r.e, null); assert.deepStrictEqual(r.sent, [j.p.authHex, j.p.createHex]);
  assert.deepStrictEqual(notesIn(r.c.store)[0], j.note);
});

test('R3: a join again spends a coin every earlier record of its family spends, by another transaction; reaching a coin through the same payment is no conflict', () => {
  const k = (t, v = 0) => ({ txid: t.repeat(64).slice(0, 64), vout: v });
  const a = k('a'), b = k('b'), c = k('c'), d = k('d')
  const [P1, P2, P3, P0] = ['e1', 'e2', 'e3', 'e0'].map((x) => x.repeat(32))
  let n = 0
  // A join: its record spends its payment's coin `pay`:1; its payment spends `payIns`.
  const join = (pay, payIns) => ({ txid: (++n).toString(16).padStart(64, '0'), kind: 'join', spends: { txid: pay, vout: 1 }, pay, payIns })
  // A record that spends an existing coin, paying nothing.
  const rec = (coin) => ({ txid: (++n).toString(16).padStart(64, '0'), kind: 'join', spends: coin, pay: null, payIns: [] })
  const j1 = join(P1, [a, b]), j2 = join(P2, [b, c])
  assert.strictEqual(SR.familyAllows(join(P3, [c, d]), [j2, j1]), false, 'sharing a coin with the newest only is not enough')
  assert.strictEqual(SR.familyAllows(join(P3, [b, d]), [j2, j1]), true, 'a coin of every earlier one')
  // A record on J1's payment's coin conflicts with J1's record over that coin.
  assert.strictEqual(SR.familyAllows(rec({ txid: P1, vout: 1 }), [j1]), true)
  // J2' spends J1's payment's coin and another; a record on J2''s coin conflicts with J1 through it.
  const j2b = join(P2, [{ txid: P1, vout: 1 }, d])
  assert.strictEqual(SR.familyAllows(rec({ txid: P2, vout: 1 }), [j2b, j1]), true)
  // A payment that spends an earlier payment's change reaches that payment's coins through it, but
  // both can be mined: no conflict, and not one family.
  const j0 = join(P0, [a])
  const changeSpend = join(P3, [{ txid: P0, vout: 0 }])
  assert.strictEqual(SR.familyAllows(changeSpend, [j0]), false)
  assert.strictEqual(SR.__test__.familiesOf([changeSpend, j0]).length, 2)
  // The added coin alone does not reach J1.
  assert.strictEqual(SR.familyAllows(join(P3, [d]), [j2b, j1]), false)
  // Families: notes that conflict over a coin are one.
  const f = SR.__test__.familiesOf([j2, join(P3, [d]), j1])
  assert.deepStrictEqual(f.map((x) => x.notes.length).sort(), [1, 2])
});

test('R4 rows 6 to 10 and a join again planned from the family\'s coins (R3); a note is never dropped for its age or expiry', async () => {
  const j = joinOf();
  const at = (facts, over = {}) => SR.stakingState(ctx({ store: withNotes(memStore(), [j.note]), esplora: explorer(facts), ...over }));
  // Nothing of it shown, long past its expiry, before the rule binds: still live (row 9).
  let s = await at(joinFacts(j), { tipHeight: async () => 100 + 20000 });
  assert.strictEqual(s.row, 9); assert.strictEqual(s.state, 'rejoin');
  assert.deepStrictEqual(s.family.source, { payIns: j.payIns }, 'its payment read nowhere: a new payment spends the same coins');
  assert.strictEqual(s.family.signer, P);
  // Where the rule binds and its last block has passed: row 6, whatever else is shown.
  s = await at(joinFacts(j, { pay: 'block' }), { tipHeight: async () => 244, statementRuleHeight: 1 });
  assert.strictEqual(s.row, 6);
  s = await at(joinFacts(j, { pay: 'block' }), { tipHeight: async () => 243, statementRuleHeight: 1 });
  assert.strictEqual(s.row, 7, 'its payment in a block, its record nowhere');
  assert.deepStrictEqual(s.family.source.coin, { txid: j.pay.txid, vout: 1, atoms: 210_000n, confirmed: true });
  s = await at(joinFacts(j, { pay: 'mempool' }));
  assert.strictEqual(s.row, 8, 'its payment in the mempool, its record nowhere');
  assert.strictEqual(s.family.source.coin.confirmed, false);
  // Row 10: no note.
  s = await SR.stakingState(ctx());
  assert.strictEqual(s.row, 10); assert.strictEqual(s.state, 'none');

  // Join again from the family's coin: the record alone spends it while it pays for a move after it.
  const planned = [];
  const plan = await SR.planJoin(ctx({ planAuthorization: async (k, atoms, o) => { planned.push(o); return { atoms, fee: 100n, inputs: o.must, pset: 'x' }; } }),
    Q, { family: (await at(joinFacts(j, { pay: 'block' }))).family });
  assert.deepStrictEqual(plan.keyCoin, { txid: j.pay.txid, vout: 1, atoms: 210_000n }); assert.strictEqual(plan.payment, null);
  // A coin too small at today's rate: a new payment spends it with other coins.
  const rich = { feeRate: 400_000 };
  const p2 = await SR.planJoin(ctx({ ...rich, planAuthorization: async (k, atoms, o) => { planned.push(o); return { atoms, fee: 100n, inputs: o.must, pset: 'x' }; } }),
    Q, { family: (await at(joinFacts(j, { pay: 'block' }))).family });
  assert.deepStrictEqual(planned.pop().must, [{ txid: j.pay.txid, vout: 1 }]); assert.ok(p2.payment);
  // Its payment read nowhere: a new payment spends every coin the noted one spent.
  await SR.planJoin(ctx({ planAuthorization: async (k, atoms, o) => { planned.push(o); return { atoms, fee: 100n, inputs: o.must, pset: 'x' }; } }),
    Q, { family: (await at(joinFacts(j))).family });
  const last = planned.pop()
  assert.deepStrictEqual(last.must, j.payIns);
  assert.deepStrictEqual(last.free, [j.rec.txid, j.pay.txid], 'with the family\'s own transactions, which the host frees for this build alone');
  // A payment that leaves out a coin it must spend is not built.
  await assert.rejects(SR.planJoin(ctx({ planAuthorization: async (k, atoms) => ({ atoms, fee: 1n, inputs: [], pset: 'x' }) }), Q,
    { family: (await at(joinFacts(j))).family }), (e) => e.message === STAKE_WORDS.joinNotFamily);
});

test('R3 on the signed bytes: while a family is live, a join that does not spend its coins is not sent; one that does is', async () => {
  const j = joinOf();
  const store = withNotes(memStore(), [j.note]);
  const sent = [];
  const c = ctx({ store, esplora: explorer(joinFacts(j)), broadcast: async (h) => { sent.push(h); return 'x'; } });
  // A fresh join from other coins: refused before anything is sent.
  const fresh = joinOf();
  await assert.rejects(SR.sendJoin(c, fresh.p), (e) => e.message === STAKE_WORDS.joinNotFamily);
  assert.deepStrictEqual(sent, []);
  assert.strictEqual(notesIn(store)[0].txid, j.note.txid, 'and nothing is noted');
  // A join again whose payment spends the noted payment's coins: sent, one family.
  const againHex = fakeTx({ outputs: [{ script: '0014' + 'ee'.repeat(20), value: 4000n }, { script: KEY_SPK, value: 220_000n }],
    spends: j.payIns[0] });
  const again = joinOf({ payHex: againHex, signer: Q, atoms: 220_000n });
  await SR.sendJoin(c, again.p);
  assert.deepStrictEqual(sent, [again.p.authHex, again.p.createHex]);
  const notes = notesIn(store);
  assert.deepStrictEqual(notes.map((n) => n.txid), [again.rec.txid, j.rec.txid], 'both kept');
  assert.strictEqual(notes[0].family, j.rec.txid, 'one family');
  // A record that spends a coin at the staking address that is not in a block and is not the
  // family's own: never sent.
  const loose = authorization(300_000n);
  const rec = lwk.buildDelegationCreateTx({ coinTxHex: loose.hex, coinVout: 1, signer: P, recordValue: '200000', expiryHeight: 244 });
  const c2 = ctx({ esplora: explorer({ [`/tx/${loose.txid}/status`]: { confirmed: false } }), broadcast: async (h) => { sent.push(h); return 'x'; } });
  await assert.rejects(SR.sendJoin(c2, { signer: P, authHex: null, authTxid: loose.txid, coinVout: 1, createHex: rec.rawHex, createTxid: rec.txid, expiry: 244, keyCoin: true }),
    (e) => e.message === STAKE_WORDS.joinNotFamily);
  // In rows 1 to 5 no join is sent at all.
  const down = ctx({ store: withNotes(memStore(), [j.note]), esplora: async () => { throw new Error('down'); } });
  await assert.rejects(SR.sendJoin(down, again.p), /already waiting for the network/);
});

test('R2: a block ends a note; a replaced block makes it live again; an ended join family says its sentence once, withdrawn when undone; pruned after the ceiling', async () => {
  const j = joinOf();
  const store = withNotes(memStore(), [j.note]);
  let facts = joinFacts(j), tip = 130;
  const c = ctx({ store, esplora: async (p) => explorer(facts)(p), tipHeight: async () => tip });
  assert.strictEqual((await SR.stakingState(c)).row, 9);
  // A coin of its payment spent by another payment of this wallet, in a block, while the payment is
  // in no block: ended, said once.
  facts = joinFacts(j, { spentIn: 'f0'.repeat(32) });
  let s = await SR.stakingState(c);
  assert.strictEqual(s.row, 10, 'no live family');
  assert.deepStrictEqual(SR.takeNotice(c).map((n) => [n.kind, n.txid]), [['used', j.rec.txid]]);
  await SR.stakingState(c);
  assert.deepStrictEqual(SR.takeNotice(c), [], 'once');
  assert.deepStrictEqual(SR.takeWithdrawn(c), []);
  // That block replaced: the coin unspent again. Live, and the sentence withdrawn for the host.
  facts = joinFacts(j);
  s = await SR.stakingState(c);
  assert.strictEqual(s.row, 9);
  assert.deepStrictEqual(s.withdrawn, [j.rec.txid]);
  assert.deepStrictEqual(SR.takeWithdrawn(c), [j.rec.txid], 'kept for the host, whichever reading made it');
  assert.deepStrictEqual(SR.takeWithdrawn(c), []);
  // Ended again: said again, once.
  facts = joinFacts(j, { spentIn: 'f1'.repeat(32) });
  await SR.stakingState(c);
  assert.strictEqual(SR.takeNotice(c).length, 1);
  // Kept until RECORD_MAX_EXPIRY_BLOCKS after the ending block (121), then pruned.
  tip = 121 + SR.RECORD_MAX_EXPIRY_BLOCKS - 1;
  await SR.stakingState(c);
  assert.strictEqual(notesIn(store).length, 1, 'kept: a replaced block can still undo it');
  tip = 121 + SR.RECORD_MAX_EXPIRY_BLOCKS;
  await SR.stakingState(c);
  assert.strictEqual(notesIn(store).length, 0, 'pruned');
  // A family whose record went through says nothing.
  const k = joinOf();
  const s2 = withNotes(memStore(), [k.note]);
  await SR.stakingState(ctx({ store: s2, esplora: explorer(joinFacts(k, { rec: 'block', pay: 'block', coinSpent: k.rec.txid })) }));
  assert.deepStrictEqual(SR.takeNotice(ctx({ store: s2 })), []);
});

test('R7: a payment of this wallet\'s own coins to the staking address, in the mempool and in no note, is taken for a noted join; a stranger\'s never is', async () => {
  const j = joinOf();
  const sh = await explorerScriptHash(KEY_SPK);
  const hist = [{ txid: j.pay.txid, status: { confirmed: false }, vin: j.payIns.map((c) => ({ ...c, prevout: { scriptpubkey: '0014' + 'dd'.repeat(20) } })),
    vout: [{ scriptpubkey: '0014' + 'ee'.repeat(20), value: 5000 }, { scriptpubkey: KEY_SPK, value: 210000 }] }];
  const facts = { [`/scripthash/${sh}/txs`]: hist, [`/tx/${j.pay.txid}/outspend/1`]: { spent: false } };
  const own = await SR.stakingState(ctx({ esplora: explorer(facts), spendsOnlyOwn: async () => true }));
  assert.strictEqual(own.row, 8, 'another device\'s join: its payment waits, its record is not shown');
  assert.deepStrictEqual(own.family.source.coin, { txid: j.pay.txid, vout: 1, atoms: 210_000n, confirmed: false });
  const stranger = await SR.stakingState(ctx({ esplora: explorer(facts), spendsOnlyOwn: async () => false }));
  assert.strictEqual(stranger.row, 10, 'a payment with anyone else\'s coin is never taken for one');
  // Its coin, spent by a record that waits, is row 5's (read from the key's history), not a family.
});

test('R4 row 3: a move or a leave noted and shown nowhere, beside the membership it spends; Move again is sent as a move', async () => {
  const mem = { txid: 'b1'.repeat(32), vout: 0 };
  const probe = await explorerScriptHash(lwk.sequentiaDelegationScript(ME, P));
  const facts = { [`/scripthash/${probe}/utxo`]: [{ txid: mem.txid, vout: 0, value: 100000, status: { confirmed: true, block_height: 80 } }],
    [`/tx/${mem.txid}`]: { txid: mem.txid, status: { confirmed: true, block_height: 80 } }, [`/tx/${mem.txid}/outspend/0`]: { spent: false } };
  const deleg = { txid: mem.txid, vout: 0, atoms: 100000n, signer: P, confirmed: true };
  const store = memStore(), sent = [];
  const c = ctx({ store, esplora: explorer(facts), hints: () => [[P], []], broadcast: async (h) => { sent.push(h); throw new Error('txn-mempool-conflict'); } });
  assert.strictEqual((await SR.stakingState(c)).row, 4);
  const plan = SR.planMove(c, deleg, Q);
  const built = await SR.executeMove(c, plan, deleg);
  const e = await SR.sendMove(c, built, plan).then(() => null, (x) => x);
  assert.strictEqual(e.message, STAKE_WORDS.earlierHeld, 'R5: refused as a conflict');
  const s = await SR.stakingState(c);
  assert.strictEqual(s.row, 3); assert.strictEqual(s.waiting.kind, 'move'); assert.strictEqual(s.waiting.signer, Q);
  assert.strictEqual(s.answer, STAKE_WORDS.earlierHeld);
  // Move again (a block later, so not the same bytes): allowed in row 3, and noted as one family
  // with the first.
  c.tipHeight = async () => 101;
  const again = await SR.executeMove(c, plan, deleg);
  c.broadcast = async (h) => { sent.push(h); return 'x'; };
  await SR.sendMove(c, again, plan);
  assert.strictEqual(sent.length, 2);
  const notes = notesIn(store);
  assert.strictEqual(notes[0].family, notes[1].txid, 'the move again is of the first one\'s family: both spend the membership');
  // A leave noted the same way reads as the leave.
  const lp = SR.planLeave(c, deleg);
  const lb = await SR.executeLeave(c, lp, deleg, 'addr');
  c.broadcast = async () => { throw new TypeError('Failed to fetch'); };
  await assert.rejects(SR.sendLeave(c, lb, lp), (x) => x.code === 'no-answer');
  const s2 = await SR.stakingState(c);
  assert.strictEqual(s2.row, 3); assert.strictEqual(s2.waiting.kind, 'leave');
});

test('a transaction\'s id is read from its bytes as the node computes it (a testnet transaction, its id from the explorer)', () => {
  const hex = '020000000102bd728c4fd9af5ec745f8b17ab3c45b35fdaf85865cc7f5d2c7c85839f393ae8c0000000000ffffffff5a6c1ded16b56faf80818d5a94cc58d152e2ba042d8f2a240b91073dba79f2580300000000ffffffff0501483fd6dc2e293b66e714e0890259b51e6d52e05555def13ecc94f5efb0a6df5701000000043b8263550022512004a4e50136cac769debfcb18a016f3eaa7be5c1f6453e26ec75e0ed123af570901deb9044d8fa54b848820dd7d71150dc1c0ba65cd6e76a7ca606a5eda3955512a01000000000000007c0022512082787a010e745c595a2958091de85a137368c56060987b51d9d1c15c9d63341101483fd6dc2e293b66e714e0890259b51e6d52e05555def13ecc94f5efb0a6df57010000000002a7fd0c001600142b6166eac67f4bb755faf421fedef8714d750b1701deb9044d8fa54b848820dd7d71150dc1c0ba65cd6e76a7ca606a5eda3955512a010000000000000398001600147c55357422bd0a1571d51005f4910e0611788d8001deb9044d8fa54b848820dd7d71150dc1c0ba65cd6e76a7ca606a5eda3955512a01000000000000006200000000000000000247304402204312f7e6ed4fb5960d9d9ae8cebf05d639e231253f8c0b26aa08f1eb8b74ecfc022049c3d5e097fad927da2c054e51ed9c51018c50d62ed741df6a7b3ea0e23562aa01210382579a9ec111fd31eae33d2528aac17c5f226a3d2de270fd010bb1d71facb9a20000000247304402205ce9303b1978c7be272261de01fa7cf9ecf64965cb02bb71e53f8c02a3e13dbc022069929a61aa617027d29c2122b43c269478e0a9ca73c7fdcb63c3c3e6f8633240012103badac69f377c20c7d9d49f5df0745e47e3c52edde16a2a44383c941b6d489d1f0000000000000000000000'
  assert.strictEqual(SR.txidOf(hex), '554a34d624f901f43e3c61c567b29856d70f20bdaafe75ea4a8d32a727b17f09')
  assert.ok(SR.parseTx(hex).inputs.every((i) => Number.isInteger(i.sequence)))
})

test('a transaction\'s id from its bytes: one with confidential outputs (testnet), and one with no witness at all', async () => {
  const { readFileSync } = await import('node:fs')
  const { createHash } = await import('node:crypto')
  const conf = readFileSync(new URL('./test-fixtures/testnet-confidential-tx-3c35bfaf.hex', import.meta.url), 'utf8').trim()
  assert.strictEqual(SR.txidOf(conf), '3c35bfaf58f70a8fca23cd16f7a1ab72f558a23e365c838e35ec4b5f123f33a4')
  assert.deepStrictEqual(SR.parseTx(conf).outputs.map((o) => o.value === null), [true, true, false], 'two confidential amounts, one explicit')
  // No witness (flag byte 0): the id is the double SHA-256 of every byte, read here by Node's own hash.
  const noWit = '02000000' + '00' + '01' + 'ab'.repeat(32) + '01000000' + '00' + 'fdffffff' + '01' + '01' + POLICY + '01' + (5000n).toString(16).padStart(16, '0') + '00' + '16' + '0014' + 'cd'.repeat(20) + '00000000'
  const d = (b) => createHash('sha256').update(b).digest()
  assert.strictEqual(SR.txidOf(noWit), Buffer.from(d(d(Buffer.from(noWit, 'hex')))).reverse().toString('hex'))
  assert.strictEqual(SR.parseTx(noWit).inputs[0].sequence, 0xfffffffd)
})

test('the second read: a payment this wallet has not read yet, a confidential one, a dust refusal, every conflict refusal the node gives', async () => {
  const sh = await explorerScriptHash(KEY_SPK)
  const pay = authorization(210_000n)
  const vin = SR.parseTx(pay.hex).inputs.map((c) => ({ txid: c.txid, vout: c.vout, prevout: { scriptpubkey: '0014' + 'dd'.repeat(20) } }))
  const hist = (value) => ({ [`/scripthash/${sh}/txs`]: [{ txid: pay.txid, status: { confirmed: false }, vin, vout: [{ scriptpubkey: '0014' + 'ee'.repeat(20), value: 5000 }, { scriptpubkey: KEY_SPK, value }] }],
    [`/tx/${pay.txid}/outspend/1`]: { spent: false } })
  // Not read by this wallet yet: nothing is concluded (row 1), never "not in a pool".
  assert.strictEqual((await SR.stakingState(ctx({ esplora: explorer(hist(210000)), spendsOnlyOwn: async () => null }))).row, 1)
  // A confidential amount at the staking address: passed by, and the reading goes on.
  assert.strictEqual((await SR.stakingState(ctx({ esplora: explorer(hist(undefined)), spendsOnlyOwn: async () => true }))).row, 10)
  assert.strictEqual(SR.reasonWords('dust'), STAKE_WORDS.reasonDust)
  assert.notStrictEqual(SR.reasonWords('dust'), STAKE_WORDS.reasonFee)
  // Every refusal the node gives a transaction that conflicts with one it holds, as its line reads
  // (validation.cpp PreChecks and ReplacementChecks, policy/rbf.cpp; reason, then the details).
  for (const line of ['txn-mempool-conflict', 'bip125-replacement-disallowed',
    'insufficient fee, rejecting replacement ab; new feerate 0.00002 RFU/kvB <= old feerate 0.00002 RFU/kvB',
    'insufficient fee, rejecting replacement ab, less fees than conflicting txs; 1 < 2',
    'insufficient fee, rejecting replacement ab, not enough additional fees to relay; 1 < 2',
    'too many potential replacements, rejecting replacement ab; too many potential replacements (101 > 100)',
    'replacement-adds-unconfirmed, replacement ab adds unconfirmed input, idx 0']) assert.strictEqual(SR.answerClass(new Error(line)).kind, 'conflict', line)
})

test('R2: notes that cannot be read are kept as they are and read as "could not read"; a write that fails changes nothing', async () => {
  const j = joinOf()
  for (const raw of ['{not json', JSON.stringify([j.note, { txid: 'x' }]), JSON.stringify({ a: 1 })]) {
    const store = memStore(); store.setItem(NOTES, raw)
    const sent = []
    const c = ctx({ store, esplora: explorer(joinFacts(j)), broadcast: async (h) => { sent.push(h); return 'x' } })
    assert.strictEqual((await SR.stakingState(c)).row, 1, raw.slice(0, 20))
    assert.strictEqual(store.getItem(NOTES), raw, 'kept, not written over')
    await assert.rejects(SR.sendJoin(c, joinOf().p), /already waiting for the network/)
    assert.deepStrictEqual(sent, [])
  }
  // A write that fails: the notes are as they were, and nothing is sent.
  const store = withNotes(memStore(), [j.note])
  const before = store.getItem(NOTES)
  const other = joinOf()
  let writes = 0
  const failing = { ...store, getItem: store.getItem, removeItem: store.removeItem, setItem: (k, v) => { if (k === NOTES) { writes++; throw new Error('quota') } return store.setItem(k, v) } }
  const sent = []
  const c = ctx({ store: failing, esplora: explorer(joinFacts(j)), broadcast: async (h) => { sent.push(h); return 'x' } })
  // (a join again spending the noted payment's coins, so R3 lets it be built)
  const againHex = fakeTx({ outputs: [{ script: '0014' + 'ee'.repeat(20), value: 4000n }, { script: KEY_SPK, value: 220_000n }], spends: j.payIns[0] })
  await assert.rejects(SR.sendJoin(c, joinOf({ payHex: againHex, atoms: 220_000n }).p), (e) => e.message === STAKE_WORDS.noteFailed)
  assert.ok(writes >= 1); assert.deepStrictEqual(sent, []); assert.strictEqual(store.getItem(NOTES), before)
  void other
})

test('the same step again: a join made again to the same pool before the next block is the earlier one byte for byte, and is sent again', async () => {
  const j = joinOf()
  const store = memStore(), sent = []
  let answer = new TypeError('Failed to fetch')
  const c = ctx({ store, esplora: async (p) => explorer(joinFacts(j))(p), broadcast: async (h) => { sent.push(h); if (answer) throw answer; return 'x' } })
  await assert.rejects(SR.sendJoin(c, j.p), (e) => e.code === 'no-answer')
  assert.strictEqual((await SR.stakingState(c)).row, 9)
  // The same bytes again: not refused as "not the same coins"; sent, its answer read like any send.
  answer = new Error('txn-already-in-mempool')
  const r = await SR.sendJoin(c, j.p)
  assert.strictEqual(r.createTxid, j.rec.txid)
  assert.deepStrictEqual(sent, [j.p.authHex, j.p.authHex, j.p.createHex], 'the payment, then (taken: already known) the payment and the record')
  assert.deepStrictEqual(notesIn(store), [j.note], 'one note: it is the same step')
})

test('R2: a note write that fails halfway loses nothing (every second write fails)', async () => {
  // (one family: a second family's coins would stop the join again before any write)
  const j = joinOf()
  const store = withNotes(memStore(), [j.note])
  const before = store.getItem(NOTES)
  let n = 0
  const flaky = { getItem: store.getItem, removeItem: store.removeItem, setItem: (key, v) => { if (key === NOTES && ++n % 2 === 0) throw new Error('quota'); return store.setItem(key, v) } }
  const againHex = fakeTx({ outputs: [{ script: '0014' + 'ee'.repeat(20), value: 4000n }, { script: KEY_SPK, value: 220_000n }], spends: j.payIns[0] })
  const again = joinOf({ payHex: againHex, atoms: 220_000n })
  const c = ctx({ store: flaky, esplora: explorer(joinFacts(j)), broadcast: async () => 'x' })
  try { await SR.sendJoin(c, again.p) } catch {}
  const after = notesIn(store).map((x) => x.txid)
  assert.ok(n >= 1, 'a write was made')
  assert.ok(after.includes(j.note.txid), 'the earlier note is still there')
  assert.ok(store.getItem(NOTES) === before || after.includes(again.rec.txid), 'either nothing changed, or the new note was written with them')
})

test('a Sequentia issuance is read whole: its input carries a denomination byte Elements does not', async () => {
  const { readFileSync } = await import('node:fs')
  const hex = readFileSync(new URL('./test-fixtures/testnet-reissuance-tx-6815c94a.hex', import.meta.url), 'utf8').trim()
  assert.strictEqual(SR.txidOf(hex), '6815c94a8497f22356793945ecf43c4e84e241dcc3328dae1d8b5457275cef37')
  assert.strictEqual(SR.parseTx(hex).outputs.length, 4)
  assert.deepStrictEqual(SR.parseTx(hex).inputs.map((i) => i.vout), [0, 2])
})

// ------------------------------------------------------------------ the read by run (six findings)

test('F2: a join lost before any node had it reads row 9, never row 1 (the explorer\'s /status answers for any id; a lost move: the row 3 test)', async () => {
  const j = joinOf();
  // Nothing of it anywhere: /tx/<id> is 404 for both; /status would say {"confirmed":false} for each.
  const facts = {};
  for (const c of j.payIns) facts[`/tx/${c.txid}/outspend/${c.vout}`] = { spent: false };
  const s = await SR.stakingState(ctx({ store: withNotes(memStore(), [j.note]), esplora: explorer(facts) }));
  assert.strictEqual(s.row, 9, 'the network has not shown this join');
  assert.deepStrictEqual(s.family.source, { payIns: j.payIns }, 'and a join again spends the same coins');
});

test('F1: a join again on the payment\'s coin, its answer lost, then the payment known nowhere: a row with a way forward, and a block on its coins ends it', async () => {
  const j = joinOf();
  // The join again: a record on the payment's coin, paying nothing (row 8 then).
  const again = lwk.buildDelegationCreateTx({ coinTxHex: j.pay.hex, coinVout: 1, signer: Q, recordValue: '200000', expiryHeight: 250 });
  const store = withNotes(memStore(), [j.note]);
  const sent = [];
  const c8 = ctx({ store, esplora: explorer(joinFacts(j, { pay: 'mempool' })), broadcast: async (h) => { sent.push(h); throw new TypeError('Failed to fetch'); } });
  await assert.rejects(SR.sendJoin(c8, { signer: Q, authHex: null, authTxid: j.pay.txid, coinVout: 1, createHex: again.rawHex, createTxid: again.txid, expiry: 250, keyCoin: true }),
    (e) => e.code === 'no-answer');
  const noted = JSON.parse(store.getItem(NOTES)).find((n) => n.txid === again.txid);
  assert.strictEqual(noted.pay, j.pay.txid, 'its note names the payment that made its coin');
  assert.deepStrictEqual(noted.payIns, j.payIns, 'and that payment\'s coins');
  // The payment leaves every mempool: nothing of the family is known anywhere.
  const gone = {}; for (const c of j.payIns) gone[`/tx/${c.txid}/outspend/${c.vout}`] = { spent: false };
  const s = await SR.stakingState(ctx({ store, esplora: explorer(gone) }));
  assert.strictEqual(s.row, 9, 'the network has not shown this join: Join again, Choose another pool, the way out');
  assert.deepStrictEqual(s.family.source, { payIns: j.payIns }, 'a join again spends the payment\'s coins');
  // A block spends one of them by another transaction: the family ends (R2).
  const spentIn = 'f7'.repeat(32);
  const s2 = await SR.stakingState(ctx({ store, esplora: explorer({ ...joinFacts(j, { spentIn }) }) }));
  assert.strictEqual(s2.row, 10, 'ended by that block: not in a pool, Join');
});

test('F4: storage full while a reading ends a note: the row the chain shows stands, and the card is told once it could not save', async () => {
  const j = joinOf();
  const store = withNotes(memStore(), [j.note]);
  const full = { getItem: store.getItem, removeItem: store.removeItem, setItem: () => { throw new Error('QuotaExceededError') } };
  const s = await SR.stakingState(ctx({ store: full, esplora: explorer(joinFacts(j, { spentIn: 'f8'.repeat(32) })) }));
  assert.strictEqual(s.row, 10, 'its coins went to another payment in a block: not in a pool, with Join');
  assert.strictEqual(s.unsaved, true);
  assert.ok(store.getItem(NOTES), 'nothing lost: the next reading writes again');
});

test('F5: two live join families that share no coin: a join again spends a coin of each, or it is refused with the way out', async () => {
  const a = joinOf(), b = joinOf();
  const store = withNotes(memStore(), [a.note, b.note]);
  const facts = { ...joinFacts(a), ...joinFacts(b) };
  const s = await SR.stakingState(ctx({ store, esplora: explorer(facts) }));
  assert.strictEqual(s.families.length, 2);
  const asked = [];
  const c = ctx({ store, esplora: explorer(facts), planAuthorization: async (k, atoms, o) => { asked.push(o); return { atoms, fee: 100n, inputs: o.must, pset: 'x' }; } });
  const plan = await SR.planJoin(c, Q, { family: s.family, families: s.families });
  const keys = (l) => l.map((x) => `${x.txid}:${x.vout}`).sort();
  assert.deepStrictEqual(keys(plan.must), keys([...a.payIns, ...b.payIns]), 'every coin of both noted payments');
  assert.deepStrictEqual([...asked[0].free].sort(), [a.rec.txid, a.pay.txid, b.rec.txid, b.pay.txid].sort());
  // When the wallet cannot build such a payment: refused, with the way out.
  const cant = ctx({ store, esplora: explorer(facts), planAuthorization: async () => { throw new Error(STAKE_WORDS.coinsNotRead); } });
  await assert.rejects(SR.planJoin(cant, Q, { family: s.family, families: s.families }), (e) => e.message === STAKE_WORDS.joinFamiliesApart && e.code === 'families-apart');
});

test('a note whose own coin\'s transaction is known nowhere reads as a coin not free, never as a reading that failed', async () => {
  // A join from a coin at the staking address (no payment), whose coin's transaction a replaced block
  // took away: the explorer knows neither it nor the record.
  const coinTx = authorization(150_000n);
  const rec = lwk.buildDelegationCreateTx({ coinTxHex: coinTx.hex, coinVout: 1, signer: P, recordValue: '140000', expiryHeight: 244 });
  const note = { txid: rec.txid, kind: 'join', signer: P, at: 100, expiry: 244, spends: { txid: coinTx.txid, vout: 1 }, pay: null, payIns: [], family: rec.txid };
  const s = await SR.stakingState(ctx({ store: withNotes(memStore(), [note]), esplora: explorer({ [`/tx/${coinTx.txid}/outspend/1`]: { spent: false } }) }));
  assert.notStrictEqual(s.row, 1, 'an answer of "not found" is an answer');
  assert.strictEqual(s.row, 9);
  assert.strictEqual(s.family.source, null, 'nothing of it can fund a join again: the way out remains');
});

test('R2: a note ended by its own transaction in a block is live again when that block is taken back', async () => {
  const j = joinOf();
  const store = withNotes(memStore(), [j.note]);
  let facts = joinFacts(j, { rec: 'block', pay: 'block' });
  const c = ctx({ store, esplora: async (p) => explorer(facts)(p), tipHeight: async () => 130 });
  await SR.stakingState(c);
  assert.deepStrictEqual(notesIn(store).map((n) => n.ended && n.ended.by), ['record'], 'ended by its record in a block, kept');
  // That block taken back (a Bitcoin reorganisation): the record and its payment wait in no block.
  facts = joinFacts(j, { rec: 'mempool', pay: 'mempool' });
  await SR.stakingState(c);
  assert.deepStrictEqual(notesIn(store).map((n) => n.ended || null), [null], 'live again: read from the chain, not from what was written');
});

// ------------------------------------------------------------------ GET /delegation/<controller> & hardened lookup

const R_POOL = '03' + '44'.repeat(32);
const txid64 = (prefix, n = 0) => (prefix + n.toString(16).padStart(64, '0')).slice(0, 64);
const jsonResp = (status, body) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => (typeof body === 'string' ? JSON.parse(body) : body),
  text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
});

// Build a fake Esplora + /delegation harness with confirmed blocks, mempool, 25-tx scripthash paging,
// and exact request logging.
async function makeModel({ delegation = 'enabled' } = {}) {
  const keySh = await explorerScriptHash(KEY_SPK);
  const blocks = [{ height: 0, hash: GENESIS, txs: [] }];
  const mempool = [];
  const txs = new Map();       // txid -> { tx, hex, height }
  const spends = new Map();    // "txid:vout" -> spenderTxid
  const requests = [];
  let seq = 0;
  let p2wpkhOverride = null;   // { status, body }
  let utxoOverride = null;     // { status, body }
  let tipHashFail = false;
  let onChainPage = null;      // hook fired right when /txs/chain/:anchor is requested

  const shOf = (spk) => explorerScriptHash(spk);
  const nextId = (tag = 'a') => tag + (++seq).toString(16).padStart(63, '0');
  const tipBlock = () => blocks[blocks.length - 1];

  function addTx({ id = nextId('a'), vin = [], vout = [], records = [], expiry = null, confirmed = false }) {
    const hex = recordTx({ expiry, records });
    const entry = {
      txid: id,
      hex,
      vin: vin.map((i) => ({
        txid: i.txid,
        vout: i.vout,
        is_coinbase: !!i.is_coinbase,
        prevout: i.prevout || (txs.has(i.txid) ? txs.get(i.txid).vout[i.vout] : { scriptpubkey: '0014' + 'dd'.repeat(20), value: 200000 }),
      })),
      vout: vout.map((o) => ({ scriptpubkey: o.scriptpubkey, value: Number(o.value) })),
      height: null,
      blockHash: null,
    };
    for (const i of entry.vin) if (!i.is_coinbase && i.txid) spends.set(`${i.txid}:${i.vout}`, id);
    txs.set(id, entry);
    if (confirmed) {
      const b = tipBlock();
      entry.height = b.height;
      entry.blockHash = b.hash;
      b.txs.push(id);
    } else {
      mempool.push(id);
    }
    return entry;
  }

  function mine(hash = nextId('b')) {
    const height = blocks.length;
    const ids = mempool.splice(0, mempool.length);
    for (const id of ids) {
      const e = txs.get(id);
      e.height = height;
      e.blockHash = hash;
    }
    blocks.push({ height, hash, txs: ids });
    return { height, hash };
  }

  function reorgPopTip() {
    if (blocks.length <= 1) return;
    const popped = blocks.pop();
    for (const id of popped.txs) {
      const e = txs.get(id);
      if (!e) continue;
      for (const i of e.vin) if (!i.is_coinbase && i.txid && spends.get(`${i.txid}:${i.vout}`) === id) spends.delete(`${i.txid}:${i.vout}`);
      txs.delete(id);
    }
  }

  function join(signer, { atoms = 99480, expiry = 250, controller = ME } = {}) {
    const payId = nextId('c');
    addTx({ id: payId, vin: [{ txid: nextId('d'), vout: 0 }], vout: [{ scriptpubkey: KEY_SPK, value: atoms + 520 }] });
    const spk = lwk.sequentiaDelegationScript(controller, signer);
    const outs = [{ scriptpubkey: spk, value: atoms }];
    if (expiry != null) outs.push({ scriptpubkey: statement(expiry, 0), value: 0 });
    return addTx({
      id: nextId('e'),
      vin: [{ txid: payId, vout: 0, prevout: { scriptpubkey: KEY_SPK, value: atoms + 520 } }],
      vout: outs,
      records: [{ controller, signer, vout: 0, value: String(atoms) }],
      expiry,
    });
  }

  function move(prev, signer, { atoms = 98600, expiry = 260, controller = ME } = {}) {
    const prevSpk = lwk.sequentiaDelegationScript(controller, prev.signer);
    const spk = lwk.sequentiaDelegationScript(controller, signer);
    const outs = [{ scriptpubkey: spk, value: atoms }];
    if (expiry != null) outs.push({ scriptpubkey: statement(expiry, 0), value: 0 });
    return addTx({
      id: nextId('f'),
      vin: [{ txid: prev.txid, vout: prev.vout ?? 0, prevout: { scriptpubkey: prevSpk, value: Number(prev.atoms ?? 99480) } }],
      vout: outs,
      records: [{ controller, signer, vout: 0, value: String(atoms) }],
      expiry,
    });
  }

  function leave(prev, { atoms = 98000, controller = ME } = {}) {
    const prevSpk = lwk.sequentiaDelegationScript(controller, prev.signer);
    return addTx({
      id: nextId('9'),
      vin: [{ txid: prev.txid, vout: prev.vout ?? 0, prevout: { scriptpubkey: prevSpk, value: Number(prev.atoms ?? 99480) } }],
      vout: [{ scriptpubkey: '0014' + 'ee'.repeat(20), value: atoms }],
      records: [],
    });
  }

  function payout({ atoms = 50000 } = {}) {
    return addTx({
      id: nextId('7'),
      vin: [{ txid: nextId('8'), vout: 0, prevout: { scriptpubkey: '0014' + 'cc'.repeat(20), value: atoms + 500 } }],
      vout: [{ scriptpubkey: KEY_SPK, value: atoms }],
    });
  }

  function statusOf(e) {
    return e.height != null
      ? { confirmed: true, block_height: e.height, block_hash: e.blockHash }
      : { confirmed: false };
  }

  function txBody(e) {
    return { txid: e.txid, vin: e.vin, vout: e.vout, status: statusOf(e) };
  }

  async function historyForScript(sh, forwardWithinBlock = false) {
    const hit = [];
    const orderedIds = [
      ...blocks.flatMap((b) => (forwardWithinBlock ? [...b.txs].reverse() : b.txs)),
      ...mempool,
    ];
    for (const id of orderedIds) {
      const e = txs.get(id);
      if (!e) continue;
      let touches = false;
      for (const o of e.vout) if ((await shOf(o.scriptpubkey)) === sh) { touches = true; break; }
      if (!touches) {
        for (const i of e.vin) if (i.prevout && (await shOf(i.prevout.scriptpubkey)) === sh) { touches = true; break; }
      }
      if (touches) hit.push(txBody(e));
    }
    hit.reverse();
    const unconf = hit.filter((t) => !t.status.confirmed);
    const conf = hit.filter((t) => t.status.confirmed);
    return { unconf, conf };
  }

  let forwardWithinBlock = false;
  const phantomSpenders = new Map(); // "txid:vout" -> phantomTxid

  async function delegationFn(controller) {
    requests.push(`/delegation/${controller}`);
    if (typeof delegation === 'function') return delegation(controller, { tipBlock });
    if (typeof delegation === 'number') return jsonResp(delegation, 'Not Found');
    if (delegation && typeof delegation === 'object') return jsonResp(delegation.status, delegation.body);
    // 'enabled': compute confirmed chainstate delegation just like sequentiad getdelegationinfo
    let activeSigner = null;
    for (const b of blocks) {
      for (const id of b.txs) {
        const e = txs.get(id);
        if (!e) continue;
        const spent = spends.get(`${id}:0`);
        if (spent && txs.has(spent) && txs.get(spent).height != null) continue;
        const recs = lwk.findDelegationRecords(e.hex, controller);
        if (recs.length) activeSigner = recs[0].signer;
      }
    }
    const tip = tipBlock();
    return jsonResp(200, { controller, signer: activeSigner, tip: { height: tip.height, hash: tip.hash }, age_s: 1 });
  }

  async function esploraFn(path) {
    requests.push(path);
    let m;
    if (path === '/blocks/tip/hash') return tipHashFail ? jsonResp(500, 'Internal Server Error') : jsonResp(200, tipBlock().hash);
    if (path === '/blocks/tip/height') return jsonResp(200, String(tipBlock().height));
    if ((m = /^\/block-height\/(\d+)$/.exec(path))) {
      const h = Number(m[1]);
      return h >= 0 && h < blocks.length ? jsonResp(200, blocks[h].hash) : jsonResp(404, 'Block not found');
    }
    if ((m = /^\/tx\/([0-9a-f]{64})\/hex$/.exec(path))) {
      const e = txs.get(m[1]);
      return e ? jsonResp(200, e.hex) : jsonResp(404, 'Transaction not found');
    }
    if ((m = /^\/tx\/([0-9a-f]{64})\/status$/.exec(path))) {
      const e = txs.get(m[1]);
      return jsonResp(200, e ? statusOf(e) : { confirmed: false });
    }
    if ((m = /^\/tx\/([0-9a-f]{64})\/outspend\/(\d+)$/.exec(path))) {
      const key = `${m[1]}:${m[2]}`;
      if (phantomSpenders.has(key)) return jsonResp(200, { spent: true, txid: phantomSpenders.get(key), status: { confirmed: false } });
      const sp = spends.get(key);
      if (sp && txs.has(sp)) return jsonResp(200, { spent: true, txid: sp, status: statusOf(txs.get(sp)) });
      return jsonResp(200, { spent: false });
    }
    if ((m = /^\/tx\/([0-9a-f]{64})$/.exec(path))) {
      const e = txs.get(m[1]);
      return e ? jsonResp(200, txBody(e)) : jsonResp(404, 'Transaction not found');
    }
    if ((m = /^\/scripthash\/([0-9a-f]{64})\/utxo$/.exec(path))) {
      if (utxoOverride) return jsonResp(utxoOverride.status, utxoOverride.body);
      const out = [];
      for (const e of txs.values()) {
        for (let n = 0; n < e.vout.length; n++) {
          if ((await shOf(e.vout[n].scriptpubkey)) !== m[1]) continue;
          const sp = spends.get(`${e.txid}:${n}`);
          if (sp && txs.has(sp)) continue; // Esplora omits confirmed outputs spent in mempool!
          out.push({ txid: e.txid, vout: n, value: e.vout[n].value, status: statusOf(e) });
        }
      }
      return jsonResp(200, out);
    }
    if ((m = /^\/scripthash\/([0-9a-f]{64})\/txs$/.exec(path))) {
      if (p2wpkhOverride && m[1] === keySh) return jsonResp(p2wpkhOverride.status, p2wpkhOverride.body);
      const { unconf, conf } = await historyForScript(m[1], forwardWithinBlock);
      // Esplora caps unconfirmed mempool txs at 50 + up to 25 confirmed txs on page 1.
      return jsonResp(200, [...unconf.slice(0, 50), ...conf.slice(0, 25)]);
    }
    if ((m = /^\/scripthash\/([0-9a-f]{64})\/txs\/chain\/([0-9a-f]{64})$/.exec(path))) {
      if (onChainPage) { const fn = onChainPage; onChainPage = null; fn(); }
      const { conf } = await historyForScript(m[1], forwardWithinBlock);
      const at = conf.findIndex((t) => t.txid === m[2]);
      return jsonResp(200, at < 0 ? [] : conf.slice(at + 1, at + 26));
    }
    return jsonResp(404, 'Not Found');
  }

  return {
    keySh, blocks, mempool, txs, spends, requests, phantomSpenders,
    join, move, leave, payout, mine, reorgPopTip, tipBlock, nextId,
    setP2wpkhOverride: (v) => { p2wpkhOverride = v; },
    setUtxoOverride: (v) => { utxoOverride = v; },
    setTipHashFail: (v) => { tipHashFail = v; },
    setOnChainPage: (fn) => { onChainPage = fn; },
    setForwardWithinBlock: (v) => { forwardWithinBlock = v; },
    makeCtx: (over = {}) => ctx({
      esplora: esploraFn,
      ...(delegation === 'omitted' ? {} : { delegation: delegationFn }),
      tipHeight: async () => Math.max(1, tipBlock().height),
      ...over,
    }),
  };
}

test('delegation route: primary /delegation/<controller> resolves in 2 discovery requests despite 3,000 confirmed payouts, 60 unconfirmed dust txs, and HTTP 500 on P2WPKH /txs', async () => {
  const M = await makeModel({ delegation: 'enabled' });
  const j = M.join(P);
  M.mine();
  const mv = M.move({ txid: j.txid, vout: 0, signer: P, atoms: 99480 }, R_POOL);
  M.mine();
  for (let i = 0; i < 3000; i++) M.payout();
  M.mine();
  for (let i = 0; i < 60; i++) M.payout(); // 60 unconfirmed dust txs flooding P2WPKH(ME)
  M.requests.length = 0;

  // R_POOL is NOT in hints() and NOT in walletTxs()!
  const d = await SR.findDelegation(M.makeCtx());
  assert.ok(d && d.confirmed, 'found live delegation record');
  assert.strictEqual(d.txid, mv.txid);
  assert.strictEqual(d.signer, R_POOL);
  assert.strictEqual(M.requests[0], `/delegation/${ME}`);
  const discovery = M.requests.filter((p) => p.startsWith('/delegation/') || p.startsWith('/scripthash/'));
  assert.strictEqual(discovery.length, 2, `2 discovery requests (/delegation + /scripthash/utxo): ${JSON.stringify(M.requests)}`);
  assert.ok(M.requests.length <= 4, `resolved in <= 4 total requests: ${JSON.stringify(M.requests)}`);

  // Even when P2WPKH /txs returns HTTP 500 or non-array JSON, stakingState still succeeds (row 4) once live is verified!
  for (const bad of [{ status: 500, body: 'Internal Server Error' }, { status: 200, body: { error: 'busy' } }]) {
    M.setP2wpkhOverride(bad);
    const st = await SR.stakingState(M.makeCtx({ spendsOnlyOwn: async () => false }));
    assert.strictEqual(st.row, 4, `P2WPKH /txs ${bad.status} must not block Move/Leave once live is verified`);
    assert.strictEqual(st.record.txid, mv.txid);
  }
  M.setP2wpkhOverride(null);

  // After confirmed Leave, signer is null while 60 unconfirmed dust txs remain -> must reject (row 1), never "not in a pool"!
  M.mempool.splice(0, M.mempool.length);
  M.leave({ txid: mv.txid, vout: 0, signer: R_POOL, atoms: 98600 });
  M.mine();
  for (let i = 0; i < 60; i++) M.payout();
  await assert.rejects(SR.findDelegation(M.makeCtx()), /50|unconfirmed|waiting|could not read/i);
  assert.strictEqual((await SR.stakingState(M.makeCtx())).row, 1);
});

test('delegation route: confirmed record spent by unconfirmed Move or unconfirmed Leave when /scripthash/{sh}/utxo returns []', async () => {
  for (const isLeave of [false, true]) {
    const M = await makeModel({ delegation: 'enabled' });
    const j = M.join(P);
    M.mine();
    for (let i = 0; i < 3000; i++) M.payout();
    M.mine();
    const shP = await explorerScriptHash(lwk.sequentiaDelegationScript(ME, P));
    const sp = isLeave
      ? M.leave({ txid: j.txid, vout: 0, signer: P, atoms: 99480 })
      : M.move({ txid: j.txid, vout: 0, signer: P, atoms: 99480 }, Q, { expiry: 410 });
    // Verify Esplora /scripthash/{shP}/utxo really is [] while unconfirmed spend is in mempool.
    const utxoCheck = await (await M.makeCtx().esplora(`/scripthash/${shP}/utxo`)).json();
    assert.deepStrictEqual(utxoCheck, []);
    M.requests.length = 0;

    const st = await SR.stakingState(M.makeCtx());
    assert.strictEqual(st.row, 2);
    if (isLeave) {
      assert.strictEqual(st.state, 'leaving');
      assert.strictEqual(st.record.txid, j.txid);
      assert.strictEqual(st.waiting.txid, sp.txid);
      assert.strictEqual(st.waiting.kind, 'leave');
    } else {
      assert.strictEqual(st.state, 'waiting');
      assert.strictEqual(st.record, null);
      assert.strictEqual(st.waiting.txid, sp.txid);
      assert.strictEqual(st.waiting.signer, Q);
      assert.strictEqual(st.waiting.kind, 'move');
    }
    const discovery = M.requests.filter((p) => p.startsWith('/delegation/') || p.includes(shP));
    assert.strictEqual(discovery.length, 3, `3 discovery requests (/delegation + /utxo + /txs): ${JSON.stringify(M.requests)}`);
  }
});

test('delegation route: chained mempool spends (unconfirmed Move -> unconfirmed Leave, and Move1 -> Move2) follow to mempool tip', async () => {
  for (const mode of ['enabled', 404]) {
    const M = await makeModel({ delegation: mode });
    const j = M.join(P);
    M.mine();
    const m1 = M.move({ txid: j.txid, vout: 0, signer: P, atoms: 99480 }, Q);
    const l1 = M.leave({ txid: m1.txid, vout: 0, signer: Q, atoms: 98600 });

    const c = M.makeCtx({ hints: () => [[P, Q], []] });
    const d = await SR.findDelegation(c);
    assert.ok(d && d.confirmed);
    assert.strictEqual(d.txid, j.txid);
    assert.strictEqual(d.leaving, l1.txid, `mode ${mode}: Leave after Move must report leaving`);

    const st = await SR.stakingState(c);
    assert.strictEqual(st.row, 2);
    assert.strictEqual(st.state, 'leaving');
    assert.strictEqual(st.waiting.txid, l1.txid);
    assert.strictEqual(st.waiting.kind, 'leave');

    // Move1 -> Move2 chain reports Move2 at the mempool tip.
    const M2 = await makeModel({ delegation: mode });
    const j2 = M2.join(P);
    M2.mine();
    const ma = M2.move({ txid: j2.txid, vout: 0, signer: P, atoms: 99480 }, Q);
    const mb = M2.move({ txid: ma.txid, vout: 0, signer: Q, atoms: 98600 }, R_POOL, { atoms: 97800, expiry: 500 });
    const st2 = await SR.stakingState(M2.makeCtx({ hints: () => [[P], []] }));
    assert.strictEqual(st2.row, 2);
    assert.strictEqual(st2.state, 'waiting');
    assert.strictEqual(st2.waiting.txid, mb.txid);
    assert.strictEqual(st2.waiting.signer, R_POOL);
  }
});

test('delegation route: GET /delegation 502/500/network/malformed/wrong-controller/uppercase-tip-hash/mismatched-height-0-genesis always rejects', async () => {
  const h = 'ab'.repeat(32);
  const cases = [
    ['502', { status: 502, body: { error: 'bad gateway' } }],
    ['500', { status: 500, body: 'Internal Server Error' }],
    ['503', { status: 503, body: '' }],
    ['400', { status: 400, body: { error: 'bad controller' } }],
    ['network error', async () => { throw new TypeError('Failed to fetch'); }],
    ['malformed json', { status: 200, body: '{not json' }],
    ['array json', { status: 200, body: [] }],
    ['wrong controller', { status: 200, body: { controller: P, signer: null, tip: { height: 0, hash: GENESIS } } }],
    ['missing signer', { status: 200, body: { controller: ME, tip: { height: 0, hash: GENESIS } } }],
    ['invalid signer', { status: 200, body: { controller: ME, signer: '04' + '22'.repeat(64), tip: { height: 0, hash: GENESIS } } }],
    ['uppercase signer', { status: 200, body: { controller: ME, signer: '03' + 'AB'.repeat(32), tip: { height: 0, hash: GENESIS } } }],
    ['negative tip.height', { status: 200, body: { controller: ME, signer: null, tip: { height: -1, hash: GENESIS } } }],
    ['uppercase tip.hash (signer null)', { status: 200, body: { controller: ME, signer: null, tip: { height: 0, hash: GENESIS.toUpperCase() } } }],
    ['uppercase tip.hash (signer live)', { status: 200, body: { controller: ME, signer: P, tip: { height: 1, hash: h.toUpperCase() } } }],
    ['short tip.hash', { status: 200, body: { controller: ME, signer: null, tip: { height: 0, hash: 'abcd' } } }],
    ['negative age_s', { status: 200, body: { controller: ME, signer: null, tip: { height: 0, hash: GENESIS }, age_s: -1 } }],
    ['mismatched height-0 genesis hash', { status: 200, body: { controller: ME, signer: null, tip: { height: 0, hash: 'cd'.repeat(32) } } }],
  ];
  for (const [label, del] of cases) {
    const M = await makeModel({ delegation: del });
    M.join(P);
    M.mine();
    await assert.rejects(SR.findDelegation(M.makeCtx()), () => true, `${label}: findDelegation must reject`);
    assert.strictEqual((await SR.stakingState(M.makeCtx())).row, 1, `${label}: stakingState must return row 1`);
  }
});

test('delegation route: 404/405 fallback handles same-block Join1->Leave1->Join2, page-boundary reorgs, 40-page cap, 80-hop move chain, and page-1 confirmed before 50-unconfirmed check', async () => {
  for (const code of [404, 405]) {
    // (a) Same-block Join1 -> Leave1 -> Join2 (forward block order: Join1 scanned before Join2).
    const M = await makeModel({ delegation: code });
    M.setForwardWithinBlock(true);
    const j1 = M.join(P);
    M.leave({ txid: j1.txid, vout: 0, signer: P, atoms: 99480 });
    const j2 = M.join(Q);
    M.mine();
    const d = await SR.findDelegation(M.makeCtx());
    assert.ok(d && d.confirmed, `HTTP ${code}: same-block Join2 found`);
    assert.strictEqual(d.txid, j2.txid);
    assert.strictEqual(d.signer, Q);

    // (b) Confirmed Join on page 1 alongside 60 unconfirmed dust txs succeeds; after Leave, 60 unconfirmed rejects!
    const M2 = await makeModel({ delegation: code });
    const jLive = M2.join(P);
    M2.mine();
    for (let i = 0; i < 60; i++) M2.payout();
    const dLive = await SR.findDelegation(M2.makeCtx());
    assert.strictEqual(dLive && dLive.txid, jLive.txid, `HTTP ${code}: page 1 scanned before 50-unconfirmed rejection`);
    M2.mempool.splice(0, M2.mempool.length);
    M2.leave({ txid: jLive.txid, vout: 0, signer: P, atoms: 99480 });
    M2.mine();
    for (let i = 0; i < 60; i++) M2.payout();
    await assert.rejects(SR.findDelegation(M2.makeCtx()), /50|unconfirmed|waiting|could not read/i);
  }

  // (c) Page-boundary reorg after page 1 (anchor block popped when /txs/chain/:anchor is fetched) -> rejects!
  const Mreorg = await makeModel({ delegation: 404 });
  Mreorg.join(P);
  Mreorg.mine();
  for (let i = 0; i < 25; i++) Mreorg.payout();
  Mreorg.mine();
  Mreorg.setOnChainPage(() => Mreorg.reorgPopTip());
  await assert.rejects(SR.findDelegation(Mreorg.makeCtx()), /anchor|tip|reorg|changed|vanished/i);

  // (d) Same-height reorg after page 1 where anchor stays intact in block 1, but block 2 changes tip hash -> rejects (both null and InForce)!
  for (const hasJoinOnPage2 of [false, true]) {
    const Msame = await makeModel({ delegation: 404 });
    if (hasJoinOnPage2) Msame.join(P);
    Msame.payout(); // tx #25 anchor in block 1
    Msame.mine();
    for (let i = 0; i < 24; i++) Msame.payout();
    Msame.mine();
    Msame.setOnChainPage(() => {
      Msame.blocks[Msame.blocks.length - 1].hash = 'ff'.repeat(32);
    });
    await assert.rejects(SR.findDelegation(Msame.makeCtx()), /tip|changed/i);
  }

  // (e) 40-page cap (1,000 confirmed payouts, no join) throws instead of returning null!
  const Mcap = await makeModel({ delegation: 404 });
  for (let i = 0; i < 1000; i++) Mcap.payout();
  Mcap.mine();
  await assert.rejects(SR.findDelegation(Mcap.makeCtx()), /too long/i);

  // (f) Per-membership 1,000-hop follow (80 consecutive moves) resolves cleanly.
  const Mhops = await makeModel({ delegation: 404 });
  let cur = Mhops.join(P, { atoms: 200000 });
  let curSigner = P;
  Mhops.mine();
  for (let i = 0; i < 80; i++) {
    const nextSigner = curSigner === P ? Q : P;
    cur = Mhops.move({ txid: cur.txid, vout: 0, signer: curSigner, atoms: 200000 - i * 500 }, nextSigner, { atoms: 200000 - (i + 1) * 500 });
    curSigner = nextSigner;
    Mhops.mine();
  }
  const d80 = await SR.findDelegation(Mhops.makeCtx());
  assert.ok(d80 && d80.txid === cur.txid && d80.signer === curSigner, '80 consecutive moves followed cleanly');
});

test('delegation route: stale /delegation cache (confirmed Join or Leave past tip.height) and explorer disagreement at <= tip.height', async () => {
  // (a) Stale signer: null at H while Join confirmed at H + 1.
  const Ma = await makeModel({});
  const staleA = { ...Ma.tipBlock() };
  const ja = Ma.join(P);
  Ma.mine();
  const delStaleNull = () => jsonResp(200, { controller: ME, signer: null, tip: { height: staleA.height, hash: staleA.hash }, age_s: 3 });
  const da = await SR.findDelegation(Ma.makeCtx({ delegation: delStaleNull }));
  assert.ok(da && da.txid === ja.txid && da.signer === P, 'fresh Join above cached null tip.height found');

  // (b) Stale signer: P at H right after Leave confirmed at H + 1 (even with 3,000 older payouts!).
  const Mb = await makeModel({});
  const jb = Mb.join(P);
  Mb.mine();
  for (let i = 0; i < 3000; i++) Mb.payout();
  Mb.mine();
  const staleB = { ...Mb.tipBlock() };
  Mb.leave({ txid: jb.txid, vout: 0, signer: P, atoms: 99480 });
  Mb.mine();
  const delStaleP = () => jsonResp(200, { controller: ME, signer: P, tip: { height: staleB.height, hash: staleB.hash }, age_s: 2 });
  assert.strictEqual(await SR.findDelegation(Mb.makeCtx({ delegation: delStaleP })), null, 'Leave after cached tip.height returns null without scanning 3,000 payouts');

  // And if a newer Join2 to Q ALSO confirmed after that Leave, it is found!
  const jb2 = Mb.join(Q);
  Mb.mine();
  const db2 = await SR.findDelegation(Mb.makeCtx({ delegation: delStaleP }));
  assert.ok(db2 && db2.txid === jb2.txid && db2.signer === Q, 'Join2 after Leave past cached tip.height found');

  // (c) Explorer disagreement: /delegation claims signer: P at current tip H while Esplora has no record (or ended at <= H) -> rejects!
  const Mc = await makeModel({});
  const jc = Mc.join(P);
  Mc.mine();
  Mc.leave({ txid: jc.txid, vout: 0, signer: P, atoms: 99480 });
  const curTip = Mc.mine();
  const delDisagree = () => jsonResp(200, { controller: ME, signer: P, tip: { height: curTip.height, hash: curTip.hash }, age_s: 0 });
  await assert.rejects(SR.findDelegation(Mc.makeCtx({ delegation: delDisagree })), /disagree/i);
});

test('delegation route: spender 404 always rejects (never returns spent record or null)', async () => {
  for (const mode of ['enabled', 404]) {
    const M = await makeModel({ delegation: mode });
    const j = M.join(P);
    M.mine();
    M.phantomSpenders.set(`${j.txid}:0`, txid64('dead'));
    const c = M.makeCtx({ hints: () => [[P], []] });
    await assert.rejects(SR.findDelegation(c), /404|spender/i, `mode ${mode}: default findDelegation must reject on spender 404`);
    await assert.rejects(SR.findDelegation(c, { strict: true }), /404|spender/i, `mode ${mode}: strict findDelegation must reject on spender 404`);
    assert.strictEqual((await SR.stakingState(c)).row, 1, `mode ${mode}: stakingState must return row 1 on spender 404`);
  }
});

test('delegation route: strict /scripthash/{sh}/utxo validation rejects malformed payloads and non-64-hex txids', async () => {
  const valid = 'aa'.repeat(32);
  const badPayloads = [
    { error: 'busy' },
    'not-an-array',
    [{}],
    [{ vout: 0, value: 1000, status: { confirmed: false } }],
    [{ txid: valid, value: 1000, status: { confirmed: false } }],
    [{ txid: valid, vout: 0, status: { confirmed: false } }],
    [{ txid: valid, vout: 0, value: 1000 }],
    [{ txid: valid, vout: 0, value: 1000, status: { confirmed: true } }],
    [{ txid: 'x', vout: 0, value: 1000, status: { confirmed: true, block_height: 1 } }],
    [{ txid: 'x', vout: 0, value: 1000, status: { confirmed: false } }],
    [{ txid: '../foo', vout: 0, value: 1000, status: { confirmed: true, block_height: 1 } }],
    [{ txid: '../foo', vout: 0, value: 1000, status: { confirmed: false } }],
    [{ txid: valid.toUpperCase(), vout: 0, value: 1000, status: { confirmed: true, block_height: 1 } }],
    [{ txid: 'aa'.repeat(31), vout: 0, value: 1000, status: { confirmed: false } }],
    [{ txid: 'aa'.repeat(33), vout: 0, value: 1000, status: { confirmed: false } }],
  ];
  for (const mode of ['enabled', 404]) {
    for (const body of badPayloads) {
      const M = await makeModel({ delegation: mode });
      M.join(P);
      M.mine();
      M.setUtxoOverride({ status: 200, body });
      const c = M.makeCtx({ hints: () => [[P], []] });
      await assert.rejects(SR.findDelegation(c), () => true, `mode ${mode} bad /utxo ${JSON.stringify(body)} must reject`);
    }
  }
});

test('delegation route: explorerOrigin strips /api cleanly and knownRecord shortcut resolves before probes or history', async () => {
  assert.strictEqual(SR.explorerOrigin('https://sequentiatestnet.com/api'), 'https://sequentiatestnet.com');
  assert.strictEqual(SR.explorerOrigin('https://sequentiatestnet.com/api/'), 'https://sequentiatestnet.com');
  assert.strictEqual(SR.explorerOrigin('http://127.0.0.1:18443/api///'), 'http://127.0.0.1:18443');
  assert.strictEqual(SR.explorerOrigin('http://127.0.0.1:18443/'), 'http://127.0.0.1:18443');
  assert.strictEqual(SR.explorerOrigin('/api'), '');

  // knownRecord shortcut in 404 fallback resolves a moved record past 2,000 payouts without hints or P2WPKH scan.
  const M = await makeModel({ delegation: 404 });
  const j = M.join(P);
  M.mine();
  for (let i = 0; i < 2000; i++) M.payout();
  M.mine();
  const mv = M.move({ txid: j.txid, vout: 0, signer: P, atoms: 99480 }, R_POOL);
  M.mine();
  M.requests.length = 0;
  const d = await SR.findDelegation(M.makeCtx({ knownRecord: () => ({ txid: j.txid, vout: 0 }) }));
  assert.ok(d && d.txid === mv.txid && d.signer === R_POOL);
  assert.ok(!M.requests.some((p) => p.startsWith('/scripthash/')), `knownRecord avoided scripthash scans: ${JSON.stringify(M.requests)}`);
});

test('delegation route: HTTP 404 on /scripthash/<key>/txs rejects on fallback, stale-null, and waitingRecords', async () => {
  for (const label of ['fallback-404', 'stale-null']) {
    const M = await makeModel({ delegation: label === 'fallback-404' ? 404 : 'enabled' });
    const tip = M.tipBlock();
    M.setP2wpkhOverride({ status: 404, body: 'Not Found' });
    const c = M.makeCtx(label === 'stale-null'
      ? { delegation: () => jsonResp(200, { controller: ME, signer: null, tip: { height: tip.height, hash: tip.hash }, age_s: 0 }) }
      : {});
    await assert.rejects(SR.findDelegation(c), /HTTP 404/, `${label}: findDelegation must reject on 404 history route`);
    const st = await SR.stakingState(c);
    assert.strictEqual(st.row, 1, `${label}: stakingState must return row 1 (unknown), never row 10`);
  }
  const Mw = await makeModel({ delegation: 'enabled' });
  Mw.setP2wpkhOverride({ status: 404, body: 'Not Found' });
  await assert.rejects(SR.waitingRecords(Mw.makeCtx()), /HTTP 404/, 'waitingRecords must reject on 404 history route');
});

test('delegation route: failing /tx/<old_wallet_tx> (HTTP 500) does not block healthy primary /delegation + /utxo lookup', async () => {
  const M = await makeModel({ delegation: 'enabled' });
  const j = M.join(P);
  M.mine();
  const oldHex = recordTx({ records: [{ controller: ME, signer: Q, vout: 0, value: '100000' }] });
  const oldTxid = SR.txidOf(oldHex);
  const base = M.makeCtx();
  const touched = [];
  const wrappedEsplora = async (path) => {
    touched.push(path);
    if (path === `/tx/${oldTxid}`) return jsonResp(500, 'Internal Server Error');
    return base.esplora(path);
  };
  const c = M.makeCtx({
    esplora: wrappedEsplora,
    walletTxs: () => [{ txid: oldTxid, hex: oldHex, height: null }],
  });
  const d = await SR.findDelegation(c);
  assert.ok(d && d.confirmed && d.txid === j.txid && d.signer === P, 'findDelegation resolves live record');
  assert.ok(!touched.includes(`/tx/${oldTxid}`), 'findDelegation must not fetch /tx/<old_wallet_tx> on healthy primary lookup');
  touched.length = 0;
  const st = await SR.stakingState(c);
  assert.strictEqual(st.row, 4, 'stakingState resolves row 4 despite broken old wallet tx');
  assert.strictEqual(st.record.txid, j.txid);
  assert.ok(!touched.includes(`/tx/${oldTxid}`), 'stakingState must not fetch /tx/<old_wallet_tx> on healthy primary lookup');
});

test('delegation route: parseDelegationAnswer accepts lwk directly with no module global', () => {
  const payload = { controller: ME, signer: P, tip: { height: 1, hash: GENESIS }, age_s: 0 };
  const strictLwk = { sequentiaDelegationScript: () => { throw new Error('invalid secp256k1 point'); } };
  assert.throws(() => SR.__test__.parseDelegationAnswer(payload, ME, strictLwk), /invalid secp256k1 point/);
  const ok = SR.__test__.parseDelegationAnswer(payload, ME, lwk);
  assert.strictEqual(ok.signer, P);
});

test('delegation route: non-safe-integer value on a delegation output throws in recordsInTx and recordsSpentBy', async () => {
  const spk = lwk.sequentiaDelegationScript(ME, P);
  for (const badValue of ['99480', 99480.5, -1, null, undefined]) {
    // recordsInTx path: confirmed tx in P2WPKH history with bad value on delegation vout.
    const M = await makeModel({ delegation: 404 });
    const badTxid = 'e1'.repeat(32);
    const badTx = {
      txid: badTxid,
      vin: [{ txid: 'd1'.repeat(32), vout: 0, prevout: { scriptpubkey: KEY_SPK, value: 100000 } }],
      vout: [{ scriptpubkey: spk, value: badValue }],
      status: { confirmed: true, block_height: 1, block_hash: M.tipBlock().hash },
    };
    const base = M.makeCtx();
    const c = M.makeCtx({
      esplora: async (path) => {
        if (path === `/scripthash/${M.keySh}/txs`) return jsonResp(200, [badTx]);
        if (path === `/tx/${badTxid}`) return jsonResp(200, badTx);
        return base.esplora(path);
      },
    });
    await assert.rejects(SR.findDelegation(c), /value/i, `recordsInTx must throw on value=${JSON.stringify(badValue)}`);
    assert.strictEqual((await SR.stakingState(c)).row, 1, `stakingState must return row 1 on value=${JSON.stringify(badValue)}`);
  }
  // recordsSpentBy path: unconfirmed probe UTXO spending a delegation prevout with non-integer string value.
  const Ms = await makeModel({ delegation: 404 });
  const shQ = await explorerScriptHash(lwk.sequentiaDelegationScript(ME, Q));
  const unconfId = 'e2'.repeat(32);
  const prevId = 'e3'.repeat(32);
  const unconfTx = {
    txid: unconfId,
    vin: [{ txid: prevId, vout: 0, prevout: { scriptpubkey: spk, value: '99480' } }],
    vout: [{ scriptpubkey: lwk.sequentiaDelegationScript(ME, Q), value: 98600 }],
    status: { confirmed: false },
  };
  const baseS = Ms.makeCtx();
  const cs = Ms.makeCtx({
    hints: () => [[Q], []],
    esplora: async (path) => {
      if (path === `/scripthash/${shQ}/utxo`) return jsonResp(200, [{ txid: unconfId, vout: 0, value: 98600, status: { confirmed: false } }]);
      if (path === `/tx/${unconfId}`) return jsonResp(200, unconfTx);
      return baseS.esplora(path);
    },
  });
  await assert.rejects(SR.findDelegation(cs), /value/i, 'recordsSpentBy must throw on string value');
});

test('delegation route: verifyBlockHashAt propagates 5xx/network errors cleanly and compares lowercased hashes', async () => {
  const M = await makeModel({ delegation: 'enabled' });
  const delNull = () => jsonResp(200, { controller: ME, signer: null, tip: { height: 0, hash: GENESIS }, age_s: 0 });
  const base = M.makeCtx();
  // HTTP 500 on /block-height/0 propagates HTTP 500 (not swallowed as "replaced block").
  await assert.rejects(
    SR.findDelegation(M.makeCtx({
      delegation: delNull,
      esplora: async (p) => (p === '/block-height/0' ? jsonResp(500, 'Internal Server Error') : base.esplora(p)),
    })),
    /HTTP 500/,
  );
  // Network error on /block-height/0 propagates network error.
  await assert.rejects(
    SR.findDelegation(M.makeCtx({
      delegation: delNull,
      esplora: async (p) => { if (p === '/block-height/0') throw new TypeError('Failed to fetch'); return base.esplora(p); },
    })),
    /Failed to fetch/,
  );
  // Uppercase hash from /block-height/0 matches lowercase tip.hash.
  const ok = await SR.findDelegation(M.makeCtx({
    delegation: delNull,
    esplora: async (p) => (p === '/block-height/0' ? jsonResp(200, GENESIS.toUpperCase()) : base.esplora(p)),
  }));
  assert.strictEqual(ok, null);
});

test('delegation route: probe follow rejects not-in-block for confirmed UTXO while stale knownRecord stays skippable', async () => {
  const ghostId = 'e4'.repeat(32);
  const shP = await explorerScriptHash(lwk.sequentiaDelegationScript(ME, P));
  // Probe coin list claims ghostId is confirmed, but /tx/<ghostId> returns 404 -> must reject!
  const M = await makeModel({ delegation: 404 });
  const base = M.makeCtx();
  const cProbe = M.makeCtx({
    hints: () => [[P], []],
    esplora: async (p) => {
      if (p === `/scripthash/${shP}/utxo`) return jsonResp(200, [{ txid: ghostId, vout: 0, value: 99480, status: { confirmed: true, block_height: 1 } }]);
      return base.esplora(p);
    },
  });
  await assert.rejects(SR.findDelegation(cProbe), /disagree/i, 'probe confirmed UTXO missing from /tx must reject');

  // Stale knownRecord missing from /tx is skipped cleanly and real live join is found.
  const Mk = await makeModel({ delegation: 404 });
  const j = Mk.join(P);
  Mk.mine();
  const d = await SR.findDelegation(Mk.makeCtx({ knownRecord: () => ({ txid: ghostId, vout: 0 }) }));
  assert.ok(d && d.txid === j.txid && d.signer === P, 'stale knownRecord is skippable');
});

test('delegation route: findDelegation returns null without wallet but propagates TypeError and other stakerPublicKey errors', async () => {
  const M = await makeModel({ delegation: 'enabled' });
  assert.strictEqual(await SR.findDelegation(M.makeCtx({ stakerPublicKey: () => null })), null);
  assert.strictEqual(await SR.findDelegation(M.makeCtx({ stakerPublicKey: () => '' })), null);
  assert.strictEqual(await SR.findDelegation(M.makeCtx({ stakerPublicKey: () => { throw new Error('no wallet'); } })), null);
  await assert.rejects(
    SR.findDelegation(M.makeCtx({
      stakerPublicKey: () => { throw new TypeError("Cannot read properties of undefined (reading 'key')"); },
    })),
    TypeError,
  );
  assert.strictEqual(await SR.findDelegation(M.makeCtx({
    stakerPublicKey: () => { const e = new Error('signer absent'); e.code = 'NO_WALLET'; throw e; },
  })), null);
  assert.deepStrictEqual(await SR.findStakes(M.makeCtx({ stakerPublicKey: () => null }), SR.TIME_CSV), []);
  await assert.rejects(
    SR.findDelegation(M.makeCtx({ stakerPublicKey: () => { throw new Error('wasm signer unreachable'); } })),
    /wasm signer unreachable/,
  );
});

test('delegation route: membershipFrom rejects non-spending spender, detects cycles, and enforces real 1000-hop cap', async () => {
  const spkP = lwk.sequentiaDelegationScript(ME, P);
  const spkQ = lwk.sequentiaDelegationScript(ME, Q);

  // (a) Spender tx does not spend the named outpoint -> throws.
  const M1 = await makeModel({ delegation: 'enabled' });
  const j1 = M1.join(P);
  M1.mine();
  const bogusId = 'd9'.repeat(32);
  M1.phantomSpenders.set(`${j1.txid}:0`, bogusId);
  const base1 = M1.makeCtx();
  const c1 = M1.makeCtx({
    esplora: async (p) => {
      if (p === `/tx/${bogusId}`) {
        return jsonResp(200, {
          txid: bogusId,
          vin: [{ txid: 'ff'.repeat(32), vout: 0 }],
          vout: [{ scriptpubkey: spkQ, value: 98600 }],
          status: { confirmed: true, block_height: 2, block_hash: '22'.repeat(32) },
        });
      }
      return base1.esplora(p);
    },
  });
  await assert.rejects(SR.findDelegation(c1), /does not spend/i);

  // (b) Spend cycle A -> B -> A in membershipFrom -> throws.
  const idA = 'a1'.repeat(32), idB = 'b2'.repeat(32);
  const txA = { txid: idA, vin: [{ txid: idB, vout: 0 }], vout: [{ scriptpubkey: spkP, value: 99480 }], status: { confirmed: true, block_height: 1, block_hash: '11'.repeat(32) } };
  const txB = { txid: idB, vin: [{ txid: idA, vout: 0 }], vout: [{ scriptpubkey: spkQ, value: 98600 }], status: { confirmed: true, block_height: 2, block_hash: '22'.repeat(32) } };
  const cycCtx = ctx({
    esplora: explorer({
      [`/tx/${idA}`]: txA,
      [`/tx/${idB}`]: txB,
      [`/tx/${idA}/outspend/0`]: { spent: true, txid: idB },
      [`/tx/${idB}/outspend/0`]: { spent: true, txid: idA },
    }),
  });
  await assert.rejects(SR.__test__.membershipFrom(cycCtx, ME, { txid: idA, vout: 0 }), /loops/i);

  // (c) Real 1000-hop cap (MEMBERSHIP_HOPS) -> throws HISTORY_TOO_LONG.
  const hopId = (i) => 'a' + i.toString(16).padStart(63, '0');
  const hopEsplora = async (path) => {
    let m;
    if ((m = /^\/tx\/(a[0-9a-f]{63})$/.exec(path))) {
      const i = parseInt(m[1].slice(1), 16);
      const prev = i === 0 ? { txid: 'c'.repeat(64), vout: 0 } : { txid: hopId(i - 1), vout: 0 };
      const spk = i % 2 === 0 ? spkP : spkQ;
      return jsonResp(200, {
        txid: m[1],
        vin: [prev],
        vout: [{ scriptpubkey: spk, value: 99480 }],
        status: { confirmed: true, block_height: i + 1, block_hash: '33'.repeat(32) },
      });
    }
    if ((m = /^\/tx\/(a[0-9a-f]{63})\/outspend\/0$/.exec(path))) {
      const i = parseInt(m[1].slice(1), 16);
      if (i < SR.MEMBERSHIP_HOPS + 5) return jsonResp(200, { spent: true, txid: hopId(i + 1) });
      return jsonResp(200, { spent: false });
    }
    return jsonResp(404, 'Not Found');
  };
  await assert.rejects(
    SR.__test__.membershipFrom(ctx({ esplora: hopEsplora }), ME, { txid: hopId(0), vout: 0 }),
    (e) => e.message === SR.HISTORY_TOO_LONG,
  );
});

test('delegation route: real SEQDEL script bytes parsed by production regex and parser', async () => {
  const realController = '0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798';
  const realSigner = '02c6047f9441ed7d6d3045406e95c07cd85c778e4b8cef3ca7abac09b95c709ee5';
  const realSeqdel = (ctrl, sg) => '0653455144454c7521' + sg + '7521' + ctrl + 'ac';
  const realLwk = { ...lwk, sequentiaDelegationScript: realSeqdel };
  delete realLwk.parseDelegationScript;

  const spk = realSeqdel(realController, realSigner);
  const sh = await explorerScriptHash(spk);
  const keySh = await explorerScriptHash(KEY_SPK);
  const txid = 'f1'.repeat(32);
  const swappedSpk = realSeqdel(realSigner, realController); // wrong controller
  const badPrefixSpk = '065345514445587521' + realSigner + '7521' + realController + 'ac';
  const tx = {
    txid,
    vin: [{ txid: 'c1'.repeat(32), vout: 0, prevout: { scriptpubkey: KEY_SPK, value: 100000 } }],
    vout: [
      { scriptpubkey: swappedSpk, value: 50000 },
      { scriptpubkey: badPrefixSpk, value: 50000 },
      { scriptpubkey: spk.toUpperCase(), value: 99480 },
    ],
    status: { confirmed: true, block_height: 10, block_hash: 'aa'.repeat(32) },
  };
  const table = {
    [`/scripthash/${sh}/utxo`]: [{ txid, vout: 2, value: 99480, status: { confirmed: true, block_height: 10 } }],
    [`/scripthash/${keySh}/txs`]: [tx],
    [`/tx/${txid}`]: tx,
    [`/tx/${txid}/outspend/2`]: { spent: false },
  };
  // Primary /delegation route using production SEQDEL_SCRIPT regex (no parseDelegationScript).
  const c1 = ctx({
    lwk: realLwk,
    stakerPublicKey: () => realController,
    esplora: explorer(table),
    delegation: async () => jsonResp(200, { controller: realController, signer: realSigner, tip: { height: 10, hash: 'aa'.repeat(32) }, age_s: 0 }),
  });
  const d1 = await SR.findDelegation(c1);
  assert.ok(d1 && d1.confirmed);
  assert.deepStrictEqual([d1.txid, d1.vout, d1.signer, d1.atoms], [txid, 2, realSigner, 99480n]);

  // Fallback route with real SEQDEL bytes and uppercase scriptPubKey.
  const d2 = await SR.findDelegation(ctx({
    lwk: realLwk,
    stakerPublicKey: () => realController,
    esplora: explorer(table),
    delegation: async () => jsonResp(404, 'Not Found'),
  }));
  assert.deepStrictEqual([d2.txid, d2.vout, d2.signer, d2.atoms], [txid, 2, realSigner, 99480n]);

  // With lwk.parseDelegationScript present: delegates to it.
  let called = 0;
  const withParser = {
    ...realLwk,
    parseDelegationScript: (s) => {
      called++;
      if (s.toLowerCase() === spk) return { controller: realController, signer: realSigner };
      return null;
    },
  };
  const d3 = await SR.findDelegation(ctx({
    lwk: withParser,
    stakerPublicKey: () => realController,
    esplora: explorer(table),
    delegation: async () => jsonResp(404, 'Not Found'),
  }));
  assert.ok(called >= 1 && d3 && d3.vout === 2 && d3.signer === realSigner);
});

test('waitingRecords: rejects when 50 unconfirmed transactions saturate page 1, succeeds below 50', async () => {
  const sh = await explorerScriptHash(KEY_SPK);
  const dust = (i) => ({
    txid: 'd' + i.toString(16).padStart(63, '0'),
    vin: [{ prevout: { scriptpubkey: '0014' + 'ee'.repeat(20) } }],
    vout: [{ scriptpubkey: KEY_SPK, value: 1000 }],
    status: { confirmed: false },
  });
  const joinHex = fakeTx({ records: [{ controller: ME, signer: Q, vout: 0, value: '100000' }] });
  const joinId = 'e' + '0'.repeat(63);
  const joinTx = {
    txid: joinId,
    vin: [{ prevout: { scriptpubkey: KEY_SPK } }],
    vout: [{ scriptpubkey: lwk.sequentiaDelegationScript(ME, Q), value: 100000 }],
    status: { confirmed: false },
  };
  const confirmedTx = {
    txid: 'c' + '0'.repeat(63),
    vin: [{ prevout: { scriptpubkey: KEY_SPK } }],
    vout: [{ scriptpubkey: KEY_SPK, value: 50000 }],
    status: { confirmed: true, block_height: 12 },
  };

  // 50 unconfirmed dust transactions (no join visible) -> must reject.
  const fullDust = Array.from({ length: 50 }, (_, i) => dust(i));
  await assert.rejects(
    SR.waitingRecords(ctx({ esplora: explorer({ [`/scripthash/${sh}/txs`]: fullDust }) })),
    /saturated/i,
  );

  // 50 unconfirmed transactions including 1 visible waiting join -> still rejects because another join could sit beyond 50.
  const fullWithJoin = [joinTx, ...Array.from({ length: 49 }, (_, i) => dust(i + 1))];
  await assert.rejects(
    SR.waitingRecords(ctx({ esplora: explorer({ [`/scripthash/${sh}/txs`]: fullWithJoin, [`/tx/${joinId}/hex`]: joinHex }) })),
    /saturated/i,
  );

  // 49 unconfirmed transactions (including 1 waiting join) + 1 confirmed transaction -> succeeds and returns the waiting join.
  const underCap = [joinTx, ...Array.from({ length: 48 }, (_, i) => dust(i + 1)), confirmedTx];
  const found = await SR.waitingRecords(ctx({
    esplora: explorer({ [`/scripthash/${sh}/txs`]: underCap, [`/tx/${joinId}/hex`]: joinHex }),
  }));
  assert.deepStrictEqual(found, [{ txid: joinId, vout: 0, signer: Q, atoms: 100000n, expiry: null, kind: 'join' }]);
});
