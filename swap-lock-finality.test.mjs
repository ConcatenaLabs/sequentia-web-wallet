// Unit tests for #873:
//   Part A — Buyer-side lock finality gate (checkLockTxFinality + xswap / xmaker / subswap gates)
//   Part B — Non-replaceable PSETv2 rewriter (makePsetNonReplaceable + finishNonReplaceablePset + lwk_wasm round-trip)
//
// Run: node --test swap-lock-finality.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  NON_RBF_SEQUENCE,
  FINAL_SEQUENCE,
  checkLockTxFinality,
  makePsetNonReplaceable,
  finishNonReplaceablePset,
} from './swap-lock-finality.js';
import { parseElementsTx } from './own-txs.js';
import { psetOf } from './restricted-trade.js';
import { __test__ as XSWAP, initXswap } from './xswap.js';
import { __test__ as XMAKER, RunMakerReverse, initXmaker } from './xmaker.js';
import {
  verifySeqLeg,
  runTakerReverseSubmarine,
  runLspPayerBridge,
  claimReverseSeqLeg,
} from './subswap.js';

// ---------------------------------------------------------------------------
// Helpers to encode real Elements/Sequentia wire transactions and PSETv2 binaries
// ---------------------------------------------------------------------------
const u32le = (n) => Uint8Array.of(n & 0xff, (n >>> 8) & 0xff, (n >>> 16) & 0xff, (n >>> 24) & 0xff);
const toHex = (b) => [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
const fromHex = (h) => {
  const out = new Uint8Array(h.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(h.slice(i * 2, i * 2 + 2), 16);
  return out;
};
const cat = (parts) => {
  let n = 0; for (const p of parts) n += p.length;
  const out = new Uint8Array(n); let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
};
const compact = (n) => (n < 0xfd ? Uint8Array.of(n) : Uint8Array.of(0xfd, n & 0xff, (n >>> 8) & 0xff));
const vb = (b) => cat([compact(b.length), b]);
const kv = (type, data, value) => cat([vb(cat([Uint8Array.of(type), data || new Uint8Array(0)])), vb(value)]);
const prop = (sub, value) => cat([vb(cat([Uint8Array.of(0xfc), vb(new TextEncoder().encode('pset')), Uint8Array.of(sub)])), vb(value)]);
const toB64 = (b) => Buffer.from(b).toString('base64');

const ASSET_A = '11'.repeat(32);

function encodeElementsTx({ inputs = [{ txid: '22'.repeat(32), vout: 0, sequence: FINAL_SEQUENCE }], outputs = [{ asset: ASSET_A, value: 1000n, script: '0014' + '33'.repeat(20) }], locktime = 0, version = 2 } = {}) {
  const be8 = (v) => {
    let x = BigInt(v);
    const b = new Uint8Array(8);
    for (let i = 7; i >= 0; i--) { b[i] = Number(x & 0xffn); x >>= 8n; }
    return b;
  };
  const parts = [u32le(version), Uint8Array.of(0), compact(inputs.length)];
  for (const inp of inputs) {
    parts.push(fromHex(inp.txid).reverse(), u32le(inp.vout), Uint8Array.of(0), u32le(inp.sequence >>> 0));
  }
  parts.push(compact(outputs.length));
  for (const o of outputs) {
    parts.push(Uint8Array.of(1), fromHex(o.asset).reverse(), Uint8Array.of(1), be8(o.value), Uint8Array.of(0), vb(fromHex(o.script || '')));
  }
  parts.push(u32le(locktime >>> 0));
  return toHex(cat(parts));
}

function buildCustomPsetV2({
  globalExtras = [],
  inputs = [{ txid: '22'.repeat(32), vout: 0, sequence: 0xfffffffd }],
  outputs = [{ value: 1000n, script: '0014' + '33'.repeat(20), asset: ASSET_A }],
} = {}) {
  const le8 = (v) => {
    let x = BigInt(v);
    const b = new Uint8Array(8);
    for (let i = 0; i < 8; i++) { b[i] = Number(x & 0xffn); x >>= 8n; }
    return b;
  };
  const parts = [
    Uint8Array.of(0x70, 0x73, 0x65, 0x74, 0xff),
    kv(0x02, null, u32le(2)),
    kv(0x04, null, compact(inputs.length)),
    kv(0x05, null, compact(outputs.length)),
    kv(0xfb, null, u32le(2)),
    ...globalExtras,
    Uint8Array.of(0x00),
  ];
  for (const inp of inputs) {
    parts.push(
      kv(0x0e, null, fromHex(inp.txid).reverse()),
      kv(0x0f, null, u32le(inp.vout)),
    );
    if (inp.sequence !== undefined) parts.push(kv(0x10, null, u32le(inp.sequence >>> 0)));
    if (inp.extras) parts.push(...inp.extras);
    parts.push(Uint8Array.of(0x00));
  }
  for (const o of outputs) {
    parts.push(
      kv(0x03, null, le8(o.value)),
      kv(0x04, null, fromHex(o.script || '')),
      prop(0x02, fromHex(o.asset).reverse()),
    );
    if (o.extras) parts.push(...o.extras);
    parts.push(Uint8Array.of(0x00));
  }
  return cat(parts);
}

const FINAL_TX_HEX = encodeElementsTx({ locktime: 0, inputs: [{ txid: '22'.repeat(32), vout: 0, sequence: FINAL_SEQUENCE }] });
const NON_RBF_TX_HEX = encodeElementsTx({ locktime: 0, inputs: [{ txid: '22'.repeat(32), vout: 0, sequence: NON_RBF_SEQUENCE }] });
const RBF_TX_HEX = encodeElementsTx({ locktime: 0, inputs: [{ txid: '22'.repeat(32), vout: 0, sequence: 0xfffffffd }] });
const TIMELOCK_HEIGHT_TX_HEX = encodeElementsTx({ locktime: 250000, inputs: [{ txid: '22'.repeat(32), vout: 0, sequence: FINAL_SEQUENCE }] });
const TIMELOCK_TIME_TX_HEX = encodeElementsTx({ locktime: 1750000000, inputs: [{ txid: '22'.repeat(32), vout: 0, sequence: FINAL_SEQUENCE }] });

// ===========================================================================
// Part A.1 — checkLockTxFinality pure tests on encoded Elements tx hex
// ===========================================================================
test('checkLockTxFinality accepts locktime=0 with all inputs 0xffffffff or 0xfffffffe', () => {
  const r1 = checkLockTxFinality(FINAL_TX_HEX);
  assert.equal(r1.ok, true);
  assert.equal(r1.locktime, 0);
  assert.equal(r1.inputs, 1);

  const r2 = checkLockTxFinality(NON_RBF_TX_HEX);
  assert.equal(r2.ok, true);

  const multiOk = encodeElementsTx({
    locktime: 0,
    inputs: [
      { txid: '22'.repeat(32), vout: 0, sequence: FINAL_SEQUENCE },
      { txid: '33'.repeat(32), vout: 1, sequence: NON_RBF_SEQUENCE },
    ],
  });
  const r3 = checkLockTxFinality(multiOk);
  assert.equal(r3.ok, true);
  assert.equal(r3.inputs, 2);
});

test('checkLockTxFinality rejects any RBF-signaling input (0xfffffffd, 0x00000000, or 2nd input)', () => {
  const r1 = checkLockTxFinality(RBF_TX_HEX);
  assert.equal(r1.ok, false);
  assert.equal(r1.unsafe, true);
  assert.equal(r1.inputIndex, 0);
  assert.equal(r1.sequence, 0xfffffffd);
  assert.match(r1.reason, /replace-by-fee/i);

  const zeroSeq = encodeElementsTx({ locktime: 0, inputs: [{ txid: '22'.repeat(32), vout: 0, sequence: 0 }] });
  const r2 = checkLockTxFinality(zeroSeq);
  assert.equal(r2.ok, false);
  assert.equal(r2.unsafe, true);
  assert.equal(r2.sequence, 0);

  const secondInputRbf = encodeElementsTx({
    locktime: 0,
    inputs: [
      { txid: '22'.repeat(32), vout: 0, sequence: FINAL_SEQUENCE },
      { txid: '33'.repeat(32), vout: 1, sequence: 0xfffffffd },
    ],
  });
  const r3 = checkLockTxFinality(secondInputRbf);
  assert.equal(r3.ok, false);
  assert.equal(r3.unsafe, true);
  assert.equal(r3.inputIndex, 1);
  assert.equal(r3.sequence, 0xfffffffd);
});

test('checkLockTxFinality rejects non-zero nLockTime (height or UNIX timestamp)', () => {
  const rHeight = checkLockTxFinality(TIMELOCK_HEIGHT_TX_HEX);
  assert.equal(rHeight.ok, false);
  assert.equal(rHeight.unsafe, true);
  assert.equal(rHeight.locktime, 250000);
  assert.match(rHeight.reason, /nLockTime/i);

  const rTime = checkLockTxFinality(TIMELOCK_TIME_TX_HEX);
  assert.equal(rTime.ok, false);
  assert.equal(rTime.unsafe, true);
  assert.equal(rTime.locktime, 1750000000);
});

test('checkLockTxFinality fails closed on 0 inputs, empty hex, malformed hex, or null', () => {
  const noInputs = encodeElementsTx({ inputs: [], locktime: 0 });
  assert.equal(checkLockTxFinality(noInputs).ok, false);
  assert.equal(checkLockTxFinality('').ok, false);
  assert.equal(checkLockTxFinality('not-hex').ok, false);
  assert.equal(checkLockTxFinality('02000000').ok, false);
  assert.equal(checkLockTxFinality(FINAL_TX_HEX + '00').ok, false);
  assert.equal(checkLockTxFinality(null).ok, false);
  assert.equal(checkLockTxFinality(undefined).ok, false);
});

// ===========================================================================
// Part A.2 — Buyer claim gates (xswap.js, xmaker.js, subswap.js)
// ===========================================================================
test('xswap.js: verifyAnchorFull and claimSeq refuse RBF, timelocked, and unreadable locks BEFORE revealing secret', async () => {
  const store = new Map();
  globalThis.localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
  };
  globalThis.document = { getElementById: () => null };

  let currentTxHex = FINAL_TX_HEX;
  let hexReads = 0;
  let broadcastCount = 0;

  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.includes('/anchor?')) return { ok: true, json: async () => ({ ok: true, anchor_height: 142600, anchor_status: 'ok', poscertified: true }) };
    if (u.endsWith('/anchor')) return { ok: true, json: async () => ({ ok: true, height: 16500, anchor_status: 'ok' }) };
    if (/\/tx\/[^/]+\/hex$/.test(u)) {
      hexReads++;
      if (currentTxHex === null) return { ok: false, status: 404, text: async () => '' };
      return { ok: true, text: async () => currentTxHex };
    }
    return { ok: false, status: 404, text: async () => '', json: async () => ({}) };
  };

  initXswap({
    SEQ_ESPLORA: 'http://esplora.test/api',
    DEFAULT_FEERATE: 100,
    EXCHANGE_RATE_SCALE: 1e8,
    feeRateFor: () => 1e8,
    assetMeta: () => ({ ticker: 'GOLD', precision: 8 }),
    broadcastSeqTx: async () => { broadcastCount++; return 'claimtxid'; },
    wasm: {
      buildSeqHtlcRedeemScript: (h, c, r, l) => `R:${h}:${c}:${r}:${l}`,
      buildSeqHtlcClaimTx: () => 'deadbeef',
    },
    wollet: { address: () => ({ address: () => ({ toUnconfidential: () => ({ scriptPubkey: () => ({ bytes: () => [0x00, 0x14, 0xaa] }) }) }) }) },
  });

  const makeSwap = () => ({
    state: XSWAP.ST.SEQ_LOCKED,
    market: { seq_asset: ASSET_A },
    hash_hex: 'cd'.repeat(32),
    secret_hex: 'ab'.repeat(32),
    seq_claim_pub: '02claim',
    seq_claim_secret: 'ee'.repeat(32),
    maker_seq_refund_pub: '02refund',
    btc_locktime: 142900,
    seq_locktime: 16740,
    seq_amount: 5000000n,
    btc_leg: { txid: 'btcleg', vout: 0, height: 142600, amount: 25000n },
    seq_leg: {
      txid: 'seqleg1234', vout: 0, asset_id: ASSET_A, amount: 5000000n,
      redeem_script: `R:${'cd'.repeat(32)}:02claim:02refund:16740`, block_hash: 'blk1',
    },
  });

  // 1. RBF lock refused terminally; claimSeq never broadcasts.
  currentTxHex = RBF_TX_HEX;
  XSWAP.setSwap(makeSwap());
  const gRbf = await XSWAP.verifyAnchorFull();
  assert.equal(gRbf.ok, false);
  assert.equal(gRbf.unsafe, true);
  assert.match(gRbf.reason, /replace-by-fee/i);
  await assert.rejects(XSWAP.claimSeq(), /replace-by-fee|unsafe/i);
  assert.equal(broadcastCount, 0, 'secret must NEVER be revealed on RBF lock');

  // 2. Timelocked lock refused terminally; claimSeq never broadcasts.
  currentTxHex = TIMELOCK_HEIGHT_TX_HEX;
  const gLock = await XSWAP.verifyAnchorFull();
  assert.equal(gLock.ok, false);
  assert.equal(gLock.unsafe, true);
  assert.match(gLock.reason, /nLockTime/i);
  await assert.rejects(XSWAP.claimSeq(), /nLockTime|unsafe/i);
  assert.equal(broadcastCount, 0, 'secret must NEVER be revealed on timelocked lock');

  // 3. Unreadable tx hex fails closed at claimSeq (no broadcast).
  currentTxHex = null;
  const gMissing = await XSWAP.verifyAnchorFull();
  assert.equal(gMissing.ok, false);
  assert.equal(gMissing.unconfirmed, true);
  await assert.rejects(XSWAP.claimSeq(), /finality|read/i);
  assert.equal(broadcastCount, 0, 'secret must NEVER be revealed when lock hex is unreadable');

  // 4. Live re-read check: verify passes on FINAL_TX_HEX, then hex flips to RBF before claimSeq -> refused!
  currentTxHex = FINAL_TX_HEX;
  const readsBefore = hexReads;
  assert.equal((await XSWAP.verifyAnchorFull()).ok, true);
  assert.equal(hexReads, readsBefore + 1);
  currentTxHex = RBF_TX_HEX;
  await assert.rejects(XSWAP.claimSeq(), /replace-by-fee/i);
  assert.equal(hexReads, readsBefore + 2, 'claimSeq must re-read raw tx hex live, never using cached metadata');
  assert.equal(broadcastCount, 0);

  // 5. Valid non-replaceable lock proceeds to claim.
  currentTxHex = FINAL_TX_HEX;
  const txid = await XSWAP.claimSeq();
  assert.equal(txid, 'claimtxid');
  assert.equal(broadcastCount, 1);
  XSWAP.clearSwap();
});

test('xmaker.js (RunMakerReverse): refuses RBF, timelocked, and unreadable locks BEFORE revealing secret', async () => {
  const store = new Map();
  globalThis.localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
  };

  async function runCase(readTxHexImpl) {
    let claimCalled = false;
    let refunded = false;
    let btcTipNow = 142500; // btcLocktime = 142500 + 100 = 142600; waitConf advances btcTipNow past locktime so refundReverseBtc executes immediately
    const sent = [];
    const ctx = {
      btcTip: async () => btcTipNow,
      seqTip: async () => 16500,
      anchorHeightOf: async () => 142600,
      anchorStatusOk: async () => true,
      posCertifiedOf: async () => true,
      wasm: {
        buildSeqHtlcRedeemScript: (h, c, r, l) => `R:${h}:${c}:${r}:${l}`,
        generateSwapSecret: () => ({ secret_hex: 'aa'.repeat(32), hash_hex: 'bb'.repeat(32) }),
      },
      signer: { htlcKeypair: () => ({ public_key: '02makerSeqClaim', secret_hex: 'ee'.repeat(32) }) },
      btcLeg: {
        refundKey: () => ({ public_key: '02makerBtcRefund', secret_hex: 'ff'.repeat(32) }),
        fund: async (_r, amount) => ({ txid: 'maker_btc_txid', vout: 0, height: 142600, amount }),
        findFunding: async () => ({ confirmed: true, height: 142600 }),
        refund: async () => { refunded = true; return 'btc_refund_txid'; },
      },
      seqLeg: {
        waitConf: async () => { btcTipNow = 142700; return { vout: 0, height: 16700, block_hash: 'seqblk' }; },
        readOutput: async () => ({ value: 5000000n, asset: ASSET_A }),
        ...(readTxHexImpl ? { readTxHex: readTxHexImpl } : {}),
        claim: async () => { claimCalled = true; return 'seq_claim_txid'; },
      },
    };
    initXmaker(ctx);
    XMAKER.setC(ctx);
    XMAKER.setTiming({ poll: 5 });

    const scripted = [
      { type: 'terms_request', taker_seq_refund_pub: '03takerSeqRef', taker_btc_claim_pub: '03takerBtcClaim' },
      { type: 'seq_leg_funded', leg: { txid: 'taker_seq_txid', vout: 0, amount: 5000000, asset: ASSET_A, block_hash: 'seqblk', anchor_height: 142600 } },
    ];
    let i = 0;
    const session = {
      send: async (m) => sent.push(m),
      recv: async () => scripted[i++],
      fail: async (code, message) => sent.push({ type: 'fail', code, message }),
      close: () => {},
    };
    const offer = {
      pair: { base_asset: ASSET_A, quote_asset: 'BTC' },
      offer_amount: '25000', want_amount: '5000000', base_amount: '5000000',
    };
    const res = await RunMakerReverse(session, { sessionId: 's1', offerId: 'o1', takeAmount: 5000000n }, offer);
    XMAKER.setTiming(null);
    return { res, claimCalled, refunded, sent };
  }

  for (const [label, reader] of [
    ['RBF lock', async () => RBF_TX_HEX],
    ['timelocked lock', async () => TIMELOCK_HEIGHT_TX_HEX],
    ['unreadable lock (null)', async () => null],
    ['unwired readTxHex', null],
  ]) {
    const out = await runCase(reader);
    assert.equal(out.claimCalled, false, `${label}: claim must NEVER be called`);
    assert.equal(out.sent.some((m) => m.type === 'secret_revealed'), false, `${label}: secret must NEVER be revealed`);
    assert.equal(out.refunded, true, `${label}: must route to BTC refund`);
    assert.equal(out.res.settled, false);
  }

  // Re-read gate: 1st read succeeds (after waitConf), 2nd read (immediately before claim) returns RBF -> refused!
  let calls = 0;
  const outReread = await runCase(async () => (++calls === 1 ? FINAL_TX_HEX : RBF_TX_HEX));
  assert.equal(calls, 2, 'must re-read lock tx hex immediately before revealing secret');
  assert.equal(outReread.claimCalled, false, 're-read RBF must block claim before secret reveal');
  assert.equal(outReread.refunded, true);
});

test('subswap.js: verifySeqLeg, runTakerReverseSubmarine, runLspPayerBridge, and bare-P claimReverseSeqLeg refuse unsafe locks', async () => {
  const H = '11'.repeat(32);
  const P = 'dd'.repeat(32);
  const MYCLAIM = '02' + 'a'.repeat(64);
  const MAKERREFUND = '03' + 'b'.repeat(64);
  const LOCK = 500;
  const buildRedeem = (h, c, r, l) => `${h}:${c}:${r}:${l}`;
  const htlcSpkHex = (rdm) => 'a914' + Buffer.from(rdm).toString('hex').slice(0, 40) + '87';
  const redeem = buildRedeem(H, MYCLAIM, MAKERREFUND, LOCK);
  const leg = { txid: 'aa'.repeat(32), vout: 0, amount: 1000, asset: ASSET_A, redeem_script: redeem, locktime: LOCK, block_hash: 'bb'.repeat(32) };

  const baseDeps = (over = {}) => ({
    buildRedeem, htlcSpkHex,
    readOutput: async () => ({ value: 1000n, asset: ASSET_A, spk: htlcSpkHex(redeem) }),
    readTxHex: async () => FINAL_TX_HEX,
    txStatus: async () => ({ confirmed: true, block_hash: leg.block_hash, block_height: 100 }),
    anchorHeightOf: async () => 100,
    btcTip: async () => 106,
    seqTip: async () => 100,
    ...over,
  });
  const baseArgs = { hashH: H, myClaimPub: MYCLAIM, makerRefundPub: MAKERREFUND, leg, expectAsset: ASSET_A, expectAtoms: 1000, expectLocktime: LOCK, minAnchorDepth: 3, max0ConfAtoms: 0 };

  assert.equal((await verifySeqLeg(baseArgs, baseDeps())).ok, true);
  assert.equal((await verifySeqLeg(baseArgs, baseDeps({ readTxHex: async () => RBF_TX_HEX }))).ok, false);
  assert.equal((await verifySeqLeg(baseArgs, baseDeps({ readTxHex: async () => TIMELOCK_HEIGHT_TX_HEX }))).ok, false);
  assert.equal((await verifySeqLeg(baseArgs, baseDeps({ readTxHex: async () => null }))).ok, false);
  assert.equal((await verifySeqLeg(baseArgs, baseDeps({ readTxHex: undefined }))).ok, false);

  // runTakerReverseSubmarine: refuses RBF lock BEFORE calling payInvoice
  let paid = false;
  const revSession = {
    sent: [], failed: null,
    async send(m) { this.sent.push(m); },
    async recv() { return { type: 'sub_asset_locked', hash_h: H, maker_refund_pub: MAKERREFUND, seq_locktime: LOCK, bolt11: 'lnbc1p...', leg }; },
    async fail(code, message) { this.failed = { code, message }; },
    close() {},
  };
  await assert.rejects(
    runTakerReverseSubmarine({
      ...baseDeps({ readTxHex: async () => RBF_TX_HEX }),
      session: revSession,
      seqClaimKey: { public_key: MYCLAIM, secret_hex: 'ff'.repeat(32) },
      expect: { asset: ASSET_A, atoms: 1000n, msat: 500000n },
      payInvoice: async () => { paid = true; return P; },
      claimSeq: async () => 'claimtx',
      sha256Hex: async () => H,
      minAnchorDepth: 3, max0ConfAtoms: 0, claimMargin: 120, anchorWaitMs: 50, anchorPollMs: 1,
    }),
    /replace-by-fee|unsafe/i,
  );
  assert.equal(paid, false, 'reverse submarine must NEVER pay BTC-LN against an RBF asset lock');

  // runLspPayerBridge: refuses timelocked lock BEFORE calling claimSeq (P never revealed)
  let bridgeClaimed = false;
  await assert.rejects(
    runLspPayerBridge({
      ...baseDeps({ readTxHex: async () => TIMELOCK_TIME_TX_HEX }),
      asset: ASSET_A, assetAtoms: 1000, btcSats: 500n,
      offer: { id: 'o1', maker: MAKERREFUND },
      seqClaimKey: { public_key: MYCLAIM, secret_hex: 'ff'.repeat(32) },
      randomSecret: async () => P,
      sha256Hex: async () => H,
      lspSwap: async () => ({ job_id: 'j1', poll: '/swap/j1' }),
      lspSwapStatus: async () => ({ bridge_terms: { hash_h: H, maker_seq_refund_pub: MAKERREFUND, seq_locktime: LOCK }, maker_seq_leg: leg }),
      lspBridgeHold: async () => ({ ok: true, node_id: '02' + 'd'.repeat(64), payment_hash: H, amount_msat: 500000, hold_min_final_cltv: 210 }),
      payHold: async () => null,
      claimSeq: async () => { bridgeClaimed = true; return 'claimtx'; },
      minAnchorDepth: 3, max0ConfAtoms: 0, pollMs: 1, handshakeWaitMs: 50, legWaitMs: 50,
    }),
    /nLockTime|unsafe/i,
  );
  assert.equal(bridgeClaimed, false, 'payer bridge must NEVER reveal P against a timelocked asset lock');

  // claimReverseSeqLeg with claimWindowGate (bare-P self-custody resume): refuses RBF lock
  let resumeClaimed = false;
  await assert.rejects(
    claimReverseSeqLeg({ preimage: P, leg, asset: ASSET_A }, {
      seqClaimKey: { secret_hex: 'ff'.repeat(32) },
      claimSeq: async () => { resumeClaimed = true; return 'x'; },
      readTxHex: async () => RBF_TX_HEX,
      seqTip: async () => 100,
      claimMargin: 120,
      claimWindowGate: true,
    }),
    /replace-by-fee|unsafe/i,
  );
  assert.equal(resumeClaimed, false, 'bare-P resume must NEVER reveal P against an RBF lock');
});

// ===========================================================================
// Part B — makePsetNonReplaceable & finishNonReplaceablePset
// ===========================================================================
test('makePsetNonReplaceable patches existing 0x10 and inserts missing 0x10 across multi-input/multi-output PSETv2 with blinded fields', () => {
  const blindedRangeproof = new Uint8Array(64).fill(0xab);
  const blindedSurjection = new Uint8Array(36).fill(0xcd);
  const psetBytes = buildCustomPsetV2({
    globalExtras: [kv(0x03, null, u32le(0))], // explicit zero fallback locktime is valid
    inputs: [
      { txid: '22'.repeat(32), vout: 0, sequence: 0xfffffffd }, // RBF
      { txid: '33'.repeat(32), vout: 1 },                       // 0x10 absent
      { txid: '44'.repeat(32), vout: 2, sequence: 0x00000000 }, // 0 sequence
    ],
    outputs: [
      { value: 1000n, script: '0014' + '55'.repeat(20), asset: ASSET_A },
      {
        value: 2000n, script: '0014' + '66'.repeat(20), asset: ASSET_A,
        extras: [
          prop(0x01, new Uint8Array(33).fill(0x08)), // value commitment
          prop(0x04, blindedRangeproof),
          prop(0x05, blindedSurjection),
        ],
      },
      { value: 500n, script: '', asset: ASSET_A }, // explicit fee output
    ],
  });

  // Base64 string round-trip
  const b64In = toB64(psetBytes);
  const b64Out = makePsetNonReplaceable(b64In);
  assert.equal(typeof b64Out, 'string');

  // Uint8Array round-trip
  const bytesOut = makePsetNonReplaceable(psetBytes);
  assert.ok(bytesOut instanceof Uint8Array);
  assert.equal(toB64(bytesOut), b64Out);

  // Verify proprietary blinded fields survived intact
  assert.ok(Buffer.from(bytesOut).includes(Buffer.from(blindedRangeproof)), 'rangeproof bytes preserved verbatim');
  assert.ok(Buffer.from(bytesOut).includes(Buffer.from(blindedSurjection)), 'surjection proof bytes preserved verbatim');

  // Verify idempotency
  assert.equal(makePsetNonReplaceable(b64Out), b64Out);
});

test('makePsetNonReplaceable rejects non-zero global fallback locktime and non-zero per-input required locktimes', () => {
  const nonZeroFallback = buildCustomPsetV2({
    globalExtras: [kv(0x03, null, u32le(500000))],
  });
  assert.throws(() => makePsetNonReplaceable(nonZeroFallback), /FALLBACK_LOCKTIME.*500000/);

  const reqTimeLock = buildCustomPsetV2({
    inputs: [{ txid: '22'.repeat(32), vout: 0, sequence: 0xfffffffd, extras: [kv(0x11, null, u32le(1750000000))] }],
  });
  assert.throws(() => makePsetNonReplaceable(reqTimeLock), /REQUIRED_TIME_LOCKTIME.*1750000000/);

  const reqHeightLock = buildCustomPsetV2({
    inputs: [{ txid: '22'.repeat(32), vout: 0, sequence: 0xfffffffd, extras: [kv(0x12, null, u32le(800000))] }],
  });
  assert.throws(() => makePsetNonReplaceable(reqHeightLock), /REQUIRED_HEIGHT_LOCKTIME.*800000/);
});

test('makePsetNonReplaceable rejects malformed PSET binaries fail-closed', () => {
  assert.throws(() => makePsetNonReplaceable('not-valid-base64!!!'), /base64/i);
  assert.throws(() => makePsetNonReplaceable(Uint8Array.of(0x70, 0x73, 0x62, 0x74, 0xff)), /magic/i);
  const valid = buildCustomPsetV2();
  assert.throws(() => makePsetNonReplaceable(cat([valid, Uint8Array.of(0x00)])), /trailing/i);
  assert.throws(() => makePsetNonReplaceable(valid.subarray(0, valid.length - 5)), /truncated|unterminated/i);
});

test('finishNonReplaceablePset supports native disableRbf()/replaceable(false) and always patches PSET', () => {
  const psetB64 = toB64(buildCustomPsetV2());
  let disableCalled = false;
  let constructedWith = null;
  const builder = {
    disableRbf() { disableCalled = true; return this; },
    finish() { return { toString: () => psetB64 }; },
  };
  class FakePset {
    constructor(b64) { constructedWith = b64; this.b64 = b64; }
  }
  const res = finishNonReplaceablePset(builder, {}, FakePset);
  assert.equal(disableCalled, true);
  assert.ok(res instanceof FakePset);
  assert.equal(constructedWith, makePsetNonReplaceable(psetB64));
});

test('lwk_wasm Pset round-trip: patched PSET extracts tx with all inputs 0xffffffff, locktime 0, passing checkLockTxFinality', async (t) => {
  const candidates = [
    path.resolve('pkg'),
    '/home/aejkohl/SWK/lwk_wasm/pkg',
  ];
  const pkgDir = candidates.find((d) => fs.existsSync(path.join(d, 'lwk_wasm.js')) && fs.existsSync(path.join(d, 'lwk_wasm_bg.wasm')));
  if (!pkgDir) {
    t.skip('lwk_wasm pkg not built/present in this environment');
    return;
  }

  const mod = await import(path.join(pkgDir, 'lwk_wasm.js'));
  await mod.default({ module_or_path: fs.readFileSync(path.join(pkgDir, 'lwk_wasm_bg.wasm')) });
  const { Pset } = mod;

  // Multi-input RBF tx -> psetOf -> makePsetNonReplaceable -> new Pset(...) -> extractTx()
  const rbfMultiTx = encodeElementsTx({
    locktime: 0,
    inputs: [
      { txid: '22'.repeat(32), vout: 0, sequence: 0xfffffffd },
      { txid: '33'.repeat(32), vout: 1, sequence: 0x00000000 },
    ],
    outputs: [
      { asset: ASSET_A, value: 900n, script: '0014' + '44'.repeat(20) },
      { asset: ASSET_A, value: 100n, script: '' },
    ],
  });
  assert.equal(checkLockTxFinality(rbfMultiTx).ok, false, 'unpatched RBF tx must be rejected');

  const rawPsetB64 = psetOf(rbfMultiTx, [
    { asset: ASSET_A, value: 600n, script: '0014' + 'aa'.repeat(20) },
    { asset: ASSET_A, value: 400n, script: '0014' + 'bb'.repeat(20) },
  ]);
  const patchedB64 = makePsetNonReplaceable(rawPsetB64);
  const pset = new Pset(patchedB64);
  const extractedHex = pset.extractTx().toString();
  const parsed = parseElementsTx(extractedHex);

  assert.equal(parsed.locktime, 0, 'extracted tx locktime must be 0');
  assert.equal(parsed.inputs.length, 2);
  for (let i = 0; i < parsed.inputs.length; i++) {
    assert.equal(parsed.inputs[i].sequence, FINAL_SEQUENCE, `input ${i} sequence must be 0xffffffff`);
  }
  const fin = checkLockTxFinality(extractedHex);
  assert.equal(fin.ok, true, 'patched tx must pass checkLockTxFinality');

  // Also test PSET where 0x10 was omitted entirely from an input
  const noSeqPset = buildCustomPsetV2({
    inputs: [{ txid: '55'.repeat(32), vout: 0 }], // no 0x10
    outputs: [{ value: 1000n, script: '', asset: ASSET_A }],
  });
  const patchedNoSeq = makePsetNonReplaceable(toB64(noSeqPset));
  const extractedNoSeq = new Pset(patchedNoSeq).extractTx().toString();
  const parsedNoSeq = parseElementsTx(extractedNoSeq);
  assert.equal(parsedNoSeq.locktime, 0);
  assert.equal(parsedNoSeq.inputs[0].sequence, FINAL_SEQUENCE);
  assert.equal(checkLockTxFinality(extractedNoSeq).ok, true);
});
