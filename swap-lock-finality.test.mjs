// Unit tests for #873:
//   Part A — checkLockTxFinality (locktime, RBF sequence, expectedTxid verification including null),
//            checkLockChainFinality (recursive BFS parent-chain finality verification),
//            buyer-path wiring (xswap.js, xmaker.js, subswap.js, swap.js),
//            and BIP-125 RBF UI replaceability gating (isTxRbfReplaceable, index.html).
//   Part B — Non-replaceable PSETv2 rewriter (makePsetNonReplaceable, BIP-370 key ordering,
//            finishNonReplaceablePset, and real lwk_wasm Pset round-trip)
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
  checkLockChainFinality,
  isTxRbfReplaceable,
  makePsetNonReplaceable,
  finishNonReplaceablePset,
} from './swap-lock-finality.js';
import { parseElementsTx } from './own-txs.js';
import { sha256 } from './btc.js';
import { psetOf } from './restricted-trade.js';
import { __test__ as XSWAP, initXswap } from './xswap.js';
import { __test__ as XMAKER, initXmaker } from './xmaker.js';
import { runTakerReverseSubmarine, resumeReversePay, runLspPayerBridge } from './subswap.js';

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

function txidOfHex(hex) {
  const { noWit } = parseElementsTx(hex);
  const d = sha256(sha256(noWit));
  let s = '';
  for (let i = d.length - 1; i >= 0; i--) s += d[i].toString(16).padStart(2, '0');
  return s;
}

function encodeElementsTx({
  inputs = [{ txid: '22'.repeat(32), vout: 0, sequence: FINAL_SEQUENCE }],
  outputs = [{ asset: ASSET_A, value: 1000n, script: '0014' + '33'.repeat(20) }],
  locktime = 0,
  version = 2,
  witness = false,
} = {}) {
  const be8 = (v) => {
    let x = BigInt(v);
    const b = new Uint8Array(8);
    for (let i = 7; i >= 0; i--) { b[i] = Number(x & 0xffn); x >>= 8n; }
    return b;
  };
  const parts = [u32le(version), Uint8Array.of(witness ? 1 : 0), compact(inputs.length)];
  for (const inp of inputs) {
    const rawVout = inp.pegin ? ((inp.vout >>> 0) | 0x40000000) >>> 0 : (inp.vout >>> 0);
    parts.push(fromHex(inp.txid).reverse(), u32le(rawVout), Uint8Array.of(0), u32le(inp.sequence >>> 0));
  }
  parts.push(compact(outputs.length));
  for (const o of outputs) {
    parts.push(Uint8Array.of(1), fromHex(o.asset).reverse(), Uint8Array.of(1), be8(o.value), Uint8Array.of(0), vb(fromHex(o.script || '')));
  }
  parts.push(u32le(locktime >>> 0));
  if (witness) {
    for (const inp of inputs) {
      const stack = inp.witness || [new Uint8Array(64).fill(0x5a)];
      parts.push(Uint8Array.of(0), Uint8Array.of(0), compact(stack.length));
      for (const item of stack) parts.push(vb(item));
      parts.push(Uint8Array.of(0));
    }
    for (let i = 0; i < outputs.length; i++) {
      parts.push(Uint8Array.of(0), Uint8Array.of(0));
    }
  }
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

// Parse PSETv2 maps to inspect raw key order directly.
function readPsetInputKeys(bytes) {
  let pos = 5; // skip pset\xff
  const readVarint = () => {
    const f = bytes[pos++];
    if (f < 0xfd) return f;
    if (f === 0xfd) { const v = bytes[pos] | (bytes[pos + 1] << 8); pos += 2; return v; }
    throw new Error('unexpected varint');
  };
  const readMap = () => {
    const entries = [];
    for (;;) {
      const kLen = readVarint();
      if (kLen === 0) break;
      const key = bytes.slice(pos, pos + kLen); pos += kLen;
      const vLen = readVarint();
      const value = bytes.slice(pos, pos + vLen); pos += vLen;
      entries.push({ key, value });
    }
    return entries;
  };
  const global = readMap();
  const inCount = global.find((e) => e.key.length === 1 && e.key[0] === 0x04).value[0];
  const inputs = [];
  for (let i = 0; i < inCount; i++) inputs.push(readMap());
  return inputs;
}

function findLwkPkgDir() {
  const candidates = [
    process.env.LWK_PKG,
    process.env.SWK_PKG,
    path.resolve('pkg'),
    path.resolve('../SWK/lwk_wasm/pkg'),
    path.resolve('../../SWK/lwk_wasm/pkg'),
  ].filter(Boolean);
  return candidates.find((d) =>
    fs.existsSync(path.join(d, 'lwk_wasm.js')) && fs.existsSync(path.join(d, 'lwk_wasm_bg.wasm')));
}

const FINAL_TX_HEX = encodeElementsTx({ locktime: 0, inputs: [{ txid: '22'.repeat(32), vout: 0, sequence: FINAL_SEQUENCE }] });
const NON_RBF_TX_HEX = encodeElementsTx({ locktime: 0, inputs: [{ txid: '22'.repeat(32), vout: 0, sequence: NON_RBF_SEQUENCE }] });
const RBF_TX_HEX = encodeElementsTx({ locktime: 0, inputs: [{ txid: '22'.repeat(32), vout: 0, sequence: 0xfffffffd }] });
const TIMELOCK_HEIGHT_TX_HEX = encodeElementsTx({ locktime: 250000, inputs: [{ txid: '22'.repeat(32), vout: 0, sequence: FINAL_SEQUENCE }] });
const TIMELOCK_TIME_TX_HEX = encodeElementsTx({ locktime: 1750000000, inputs: [{ txid: '22'.repeat(32), vout: 0, sequence: FINAL_SEQUENCE }] });

// ===========================================================================
// Part A — checkLockTxFinality pure tests on encoded Elements tx hex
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

test('checkLockTxFinality verifies expectedTxid via double-SHA256 of witness-stripped noWit bytes and fails closed on mismatch', () => {
  const expected = txidOfHex(FINAL_TX_HEX);
  const okLower = checkLockTxFinality(FINAL_TX_HEX, expected);
  assert.equal(okLower.ok, true);
  assert.equal(okLower.txid, expected);

  const okUpper = checkLockTxFinality(FINAL_TX_HEX, expected.toUpperCase());
  assert.equal(okUpper.ok, true);
  assert.equal(okUpper.txid, expected);

  // Witness transaction (flags=1) must hash its witness-stripped noWit bytes to the same txid.
  const witTxHex = encodeElementsTx({
    locktime: 0,
    inputs: [{ txid: '22'.repeat(32), vout: 0, sequence: FINAL_SEQUENCE }],
    witness: true,
  });
  assert.notEqual(witTxHex, FINAL_TX_HEX);
  const okWit = checkLockTxFinality(witTxHex, expected);
  assert.equal(okWit.ok, true, 'witness tx must verify against its witness-stripped txid');
  assert.equal(okWit.txid, expected);

  // Mismatched txid (e.g., substituting a different valid final tx) must fail closed as a terminal policy refusal.
  const otherTxid = 'ab'.repeat(32);
  const mismatch = checkLockTxFinality(FINAL_TX_HEX, otherTxid);
  assert.equal(mismatch.ok, false);
  assert.equal(mismatch.unsafe, true);
  assert.equal(mismatch.unreadable, false);
  assert.equal(mismatch.txid, expected);
  assert.equal(mismatch.expectedTxid, otherTxid);
  assert.match(mismatch.reason, /txid mismatch/i);

  // Invalid expectedTxid values (including explicit null!) fail closed as unreadable (never terminal policy refusal).
  for (const bad of [null, '', '   ', '1234', 'zz'.repeat(32), 12345, {}]) {
    const r = checkLockTxFinality(FINAL_TX_HEX, bad);
    assert.equal(r.ok, false, `expectedTxid=${String(bad)} must fail closed`);
    assert.equal(r.unsafe, false, `invalid expectedTxid=${String(bad)} must not set unsafe=true`);
    assert.equal(r.unreadable, true, `invalid expectedTxid=${String(bad)} must set unreadable=true`);
  }

  // Explicit expectedTxid: null with a parsed object must NOT bypass the wire-byte requirement.
  const rObjNull = checkLockTxFinality({ locktime: 0, inputs: [{ sequence: FINAL_SEQUENCE }] }, null);
  assert.equal(rObjNull.ok, false, 'parsed object with explicit expectedTxid: null must fail closed');
  assert.equal(rObjNull.unsafe, false);
  assert.equal(rObjNull.unreadable, true);
  assert.match(rObjNull.reason, /raw transaction hex is required/i);

  // Parsed-object overload is rejected whenever expectedTxid is supplied (even if noWit is
  // provided alongside fabricated locktime/inputs), preventing split-truth bypass.
  const noBytesObj = { locktime: 0, inputs: [{ sequence: FINAL_SEQUENCE }] };
  const rNoWit = checkLockTxFinality(noBytesObj, expected);
  assert.equal(rNoWit.ok, false);
  assert.equal(rNoWit.unsafe, false);
  assert.equal(rNoWit.unreadable, true);
  assert.match(rNoWit.reason, /raw transaction hex is required/i);

  const rbfParsed = parseElementsTx(RBF_TX_HEX);
  const rbfTxid = txidOfHex(RBF_TX_HEX);
  const forgedObj = {
    noWit: rbfParsed.noWit,
    locktime: 0,
    inputs: [{ sequence: FINAL_SEQUENCE }],
  };
  const rForged = checkLockTxFinality(forgedObj, rbfTxid);
  assert.equal(rForged.ok, false, 'forged parsed object with valid noWit must be rejected when expectedTxid is provided');
  assert.equal(rForged.unsafe, false);
  assert.equal(rForged.unreadable, true);
  assert.match(rForged.reason, /raw transaction hex is required/i);

  // Without expectedTxid, parsed-object overload still works for unit/internal callers.
  const rParsedOk = checkLockTxFinality({ locktime: 0, inputs: [{ sequence: FINAL_SEQUENCE }] });
  assert.equal(rParsedOk.ok, true);
  assert.equal(rParsedOk.locktime, 0);
  assert.equal(rParsedOk.inputs, 1);
});

test('checkLockTxFinality rejects any RBF-signaling input (0xfffffffd, 0x00000000, or 2nd input)', () => {
  const r1 = checkLockTxFinality(RBF_TX_HEX);
  assert.equal(r1.ok, false);
  assert.equal(r1.unsafe, true);
  assert.equal(r1.unreadable, false);
  assert.equal(r1.inputIndex, 0);
  assert.equal(r1.sequence, 0xfffffffd);
  assert.match(r1.reason, /replace-by-fee/i);

  const zeroSeq = encodeElementsTx({ locktime: 0, inputs: [{ txid: '22'.repeat(32), vout: 0, sequence: 0 }] });
  const r2 = checkLockTxFinality(zeroSeq);
  assert.equal(r2.ok, false);
  assert.equal(r2.unsafe, true);
  assert.equal(r2.unreadable, false);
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
  assert.equal(r3.unreadable, false);
  assert.equal(r3.inputIndex, 1);
  assert.equal(r3.sequence, 0xfffffffd);
});

test('checkLockTxFinality rejects non-zero nLockTime (height or UNIX timestamp)', () => {
  const rHeight = checkLockTxFinality(TIMELOCK_HEIGHT_TX_HEX);
  assert.equal(rHeight.ok, false);
  assert.equal(rHeight.unsafe, true);
  assert.equal(rHeight.unreadable, false);
  assert.equal(rHeight.locktime, 250000);
  assert.match(rHeight.reason, /nLockTime/i);

  const rTime = checkLockTxFinality(TIMELOCK_TIME_TX_HEX);
  assert.equal(rTime.ok, false);
  assert.equal(rTime.unsafe, true);
  assert.equal(rTime.unreadable, false);
  assert.equal(rTime.locktime, 1750000000);
});

test('checkLockTxFinality separates unreadable/malformed inputs (unreadable: true, unsafe: false) from terminal policy refusals', () => {
  const noInputs = encodeElementsTx({ inputs: [], locktime: 0 });
  const unreadableCases = [
    ['0 inputs', noInputs],
    ['empty string', ''],
    ['whitespace string', '   '],
    ['non-hex string', 'not-hex'],
    ['truncated hex', '02000000'],
    ['trailing byte', FINAL_TX_HEX + '00'],
    ['null', null],
    ['undefined', undefined],
    ['missing inputs array', { locktime: 0 }],
    ['unreadable locktime', { locktime: NaN, inputs: [{ sequence: FINAL_SEQUENCE }] }],
    ['unreadable sequence', { locktime: 0, inputs: [{ sequence: 'bad' }] }],
  ];
  for (const [label, input] of unreadableCases) {
    const r = checkLockTxFinality(input);
    assert.equal(r.ok, false, `${label}: ok must be false`);
    assert.equal(r.unreadable, true, `${label}: unreadable must be true`);
    assert.equal(r.unsafe, false, `${label}: unsafe must be false (not a terminal policy refusal)`);
  }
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

test('makePsetNonReplaceable inserts missing 0x10 BEFORE 0xfc proprietary keys in canonical BIP-370 lexicographic order', () => {
  // Input map has [0x0e, 0x0f, 0xfc...] with no 0x10.
  const psetBytes = buildCustomPsetV2({
    inputs: [{
      txid: '66'.repeat(32),
      vout: 0,
      extras: [prop(0x0a, Uint8Array.of(0xe8, 0x03, 0, 0, 0, 0, 0, 0))], // 0xfc "pset" 0x0a (explicit value 1000)
    }],
    outputs: [{ value: 1000n, script: '', asset: ASSET_A }],
  });

  const beforeKeys = readPsetInputKeys(psetBytes)[0].map((e) => e.key[0]);
  assert.deepEqual(beforeKeys, [0x0e, 0x0f, 0xfc]);

  const patched = makePsetNonReplaceable(psetBytes);
  const afterEntries = readPsetInputKeys(patched)[0];
  const afterKeys = afterEntries.map((e) => e.key[0]);
  assert.deepEqual(afterKeys, [0x0e, 0x0f, 0x10, 0xfc], '0x10 must be inserted before 0xfc in canonical BIP-370 order');
  assert.deepEqual(afterEntries[2].value, Uint8Array.of(0xff, 0xff, 0xff, 0xff));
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

test('lwk_wasm Pset round-trip: patched PSET (including [0x0e, 0x0f, 0xfc] insertion) extracts tx with 0xffffffff, locktime 0, and matching txid', async (t) => {
  const pkgDir = findLwkPkgDir();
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
  const extractedTx = pset.extractTx();
  const extractedHex = extractedTx.toString();
  const wasmTxid = extractedTx.txid().toString();
  const parsed = parseElementsTx(extractedHex);

  assert.equal(parsed.locktime, 0, 'extracted tx locktime must be 0');
  assert.equal(parsed.inputs.length, 2);
  for (let i = 0; i < parsed.inputs.length; i++) {
    assert.equal(parsed.inputs[i].sequence, FINAL_SEQUENCE, `input ${i} sequence must be 0xffffffff`);
  }
  const fin = checkLockTxFinality(extractedHex, wasmTxid);
  assert.equal(fin.ok, true, 'patched tx must pass checkLockTxFinality with lwk_wasm txid');
  assert.equal(fin.txid, wasmTxid);
  assert.equal(checkLockTxFinality(extractedHex, '00'.repeat(32)).ok, false, 'wrong txid must fail closed');

  // Input map with [0x0e, 0x0f, 0xfc...] (no 0x10) -> 0x10 inserted before 0xfc -> real lwk_wasm round-trip
  const propNoSeqPset = buildCustomPsetV2({
    inputs: [{
      txid: '55'.repeat(32),
      vout: 0,
      extras: [prop(0x0a, Uint8Array.of(0xe8, 0x03, 0, 0, 0, 0, 0, 0))], // 0xfc "pset" 0x0a
    }],
    outputs: [{ value: 1000n, script: '', asset: ASSET_A }],
  });
  const patchedPropBytes = makePsetNonReplaceable(propNoSeqPset);
  const patchedKeys = readPsetInputKeys(patchedPropBytes)[0].map((e) => e.key[0]);
  assert.deepEqual(patchedKeys, [0x0e, 0x0f, 0x10, 0xfc]);

  const extractedPropTx = new Pset(toB64(patchedPropBytes)).extractTx();
  const extractedPropHex = extractedPropTx.toString();
  const parsedProp = parseElementsTx(extractedPropHex);
  assert.equal(parsedProp.locktime, 0);
  assert.equal(parsedProp.inputs[0].sequence, FINAL_SEQUENCE);
  assert.equal(checkLockTxFinality(extractedPropHex, extractedPropTx.txid().toString()).ok, true);
});

// ===========================================================================
// Part A.2 — checkLockChainFinality (recursive BFS parent-chain verification)
// ===========================================================================
function makeChainTx({ inputs, locktime = 0 }) {
  const hex = encodeElementsTx({ inputs, locktime });
  return { hex, txid: txidOfHex(hex) };
}

test('checkLockChainFinality: final lock with parent confirmed < safeAnchorHeight passes without fetching parent/grandparent hex', async () => {
  const grand = makeChainTx({ inputs: [{ txid: 'aa'.repeat(32), vout: 0, sequence: 0xfffffffd }] }); // RBF grandparent
  const parent = makeChainTx({ inputs: [{ txid: grand.txid, vout: 0, sequence: 0xfffffffd }] });    // RBF parent, but deeply anchored
  const lock = makeChainTx({ inputs: [{ txid: parent.txid, vout: 0, sequence: FINAL_SEQUENCE }] });

  const hexFetched = [];
  const anchorFetched = [];
  const res = await checkLockChainFinality(lock.txid, {
    safeAnchorHeight: 142600,
    fetchTxHex: async (id) => {
      hexFetched.push(id);
      if (id === lock.txid) return lock.hex;
      throw new Error('must not fetch hex for safely anchored parent/grandparent: ' + id);
    },
    fetchTxAnchor: async (id) => {
      anchorFetched.push(id);
      if (id === parent.txid) return { confirmed: true, anchorHeight: 142599, statusKnown: true };
      throw new Error('must not query grandparent anchor: ' + id);
    },
  });
  assert.equal(res.ok, true);
  assert.deepEqual(hexFetched, [lock.txid]);
  assert.deepEqual(anchorFetched, [parent.txid]);
});

test('checkLockChainFinality: final lock with unconfirmed RBF parent fails as unsafe', async () => {
  const parent = makeChainTx({ inputs: [{ txid: 'aa'.repeat(32), vout: 0, sequence: 0xfffffffd }] });
  const lock = makeChainTx({ inputs: [{ txid: parent.txid, vout: 0, sequence: FINAL_SEQUENCE }] });
  const hexMap = new Map([[lock.txid, lock.hex], [parent.txid, parent.hex]]);

  const res = await checkLockChainFinality(lock.txid, {
    safeAnchorHeight: 142600,
    fetchTxHex: async (id) => hexMap.get(id) || null,
    fetchTxAnchor: async () => ({ confirmed: false, anchorHeight: null, statusKnown: true }),
  });
  assert.equal(res.ok, false);
  assert.equal(res.unsafe, true);
  assert.equal(res.unreadable, false);
  assert.match(res.reason, new RegExp(`ancestor ${parent.txid}.*replace-by-fee`, 'i'));
});

test('checkLockChainFinality: parent confirmed at anchorHeight >= safeAnchorHeight with RBF or non-zero nLockTime fails as unsafe', async () => {
  const rbfParent = makeChainTx({ inputs: [{ txid: 'aa'.repeat(32), vout: 0, sequence: 0xfffffffd }] });
  const lock1 = makeChainTx({ inputs: [{ txid: rbfParent.txid, vout: 0, sequence: FINAL_SEQUENCE }] });
  const hexMap1 = new Map([[lock1.txid, lock1.hex], [rbfParent.txid, rbfParent.hex]]);

  const r1 = await checkLockChainFinality(lock1.txid, {
    safeAnchorHeight: 142600,
    fetchTxHex: async (id) => hexMap1.get(id) || null,
    fetchTxAnchor: async () => ({ confirmed: true, anchorHeight: 142600, statusKnown: true }), // == safeAnchorHeight
  });
  assert.equal(r1.ok, false);
  assert.equal(r1.unsafe, true);
  assert.equal(r1.unreadable, false);
  assert.match(r1.reason, /replace-by-fee/i);

  const locktimeParent = makeChainTx({ inputs: [{ txid: 'bb'.repeat(32), vout: 0, sequence: FINAL_SEQUENCE }], locktime: 180000 });
  const lock2 = makeChainTx({ inputs: [{ txid: locktimeParent.txid, vout: 0, sequence: FINAL_SEQUENCE }] });
  const hexMap2 = new Map([[lock2.txid, lock2.hex], [locktimeParent.txid, locktimeParent.hex]]);

  const r2 = await checkLockChainFinality(lock2.txid, {
    safeAnchorHeight: 142600,
    fetchTxHex: async (id) => hexMap2.get(id) || null,
    fetchTxAnchor: async () => ({ confirmed: true, anchorHeight: 142605, statusKnown: true }), // > safeAnchorHeight
  });
  assert.equal(r2.ok, false);
  assert.equal(r2.unsafe, true);
  assert.equal(r2.unreadable, false);
  assert.match(r2.reason, /nLockTime/i);
});

test('checkLockChainFinality: multi-hop catches RBF grandparent >= safeAnchorHeight and passes when grandparent < safeAnchorHeight', async () => {
  const rbfGrand = makeChainTx({ inputs: [{ txid: '11'.repeat(32), vout: 0, sequence: 0xfffffffd }] });
  const finalParent = makeChainTx({ inputs: [{ txid: rbfGrand.txid, vout: 0, sequence: FINAL_SEQUENCE }] });
  const lock = makeChainTx({ inputs: [{ txid: finalParent.txid, vout: 0, sequence: FINAL_SEQUENCE }] });
  const hexMap = new Map([[lock.txid, lock.hex], [finalParent.txid, finalParent.hex], [rbfGrand.txid, rbfGrand.hex]]);

  // Grandparent anchored >= safeAnchorHeight -> inspected -> RBF -> unsafe: true
  const rFail = await checkLockChainFinality(lock.txid, {
    safeAnchorHeight: 142600,
    fetchTxHex: async (id) => hexMap.get(id) || null,
    fetchTxAnchor: async (id) => ({
      confirmed: true,
      anchorHeight: id === finalParent.txid ? 142602 : 142600,
      statusKnown: true,
    }),
  });
  assert.equal(rFail.ok, false);
  assert.equal(rFail.unsafe, true);
  assert.equal(rFail.unreadable, false);
  assert.match(rFail.reason, new RegExp(`ancestor ${rbfGrand.txid}`, 'i'));

  // Grandparent anchored < safeAnchorHeight -> stops at grandparent -> ok: true
  const fetchedHex = [];
  const rOk = await checkLockChainFinality(lock.txid, {
    safeAnchorHeight: 142600,
    fetchTxHex: async (id) => { fetchedHex.push(id); return hexMap.get(id) || null; },
    fetchTxAnchor: async (id) => ({
      confirmed: true,
      anchorHeight: id === finalParent.txid ? 142602 : 142599,
      statusKnown: true,
    }),
  });
  assert.equal(rOk.ok, true);
  assert.deepEqual(fetchedHex, [lock.txid, finalParent.txid]);
});

test('checkLockChainFinality: coinbase and peg-in inputs terminate cleanly without ancestor lookups', async () => {
  const coinbaseAndPeginLock = makeChainTx({
    inputs: [
      { txid: '00'.repeat(32), vout: 0xffffffff, sequence: FINAL_SEQUENCE },
      { txid: '44'.repeat(32), vout: 0, pegin: true, sequence: FINAL_SEQUENCE },
    ],
  });
  const parsed = parseElementsTx(coinbaseAndPeginLock.hex);
  assert.equal(parsed.inputs[0].vout, 0xffffffff);
  assert.equal(parsed.inputs[1].isPegin, true);
  assert.equal(parsed.inputs[1].pegin, true);

  let anchorQueries = 0;
  const res = await checkLockChainFinality(coinbaseAndPeginLock.txid, {
    safeAnchorHeight: 142600,
    fetchTxHex: async (id) => (id === coinbaseAndPeginLock.txid ? coinbaseAndPeginLock.hex : null),
    fetchTxAnchor: async () => { anchorQueries++; return { confirmed: false, anchorHeight: null, statusKnown: true }; },
  });
  assert.equal(res.ok, true);
  assert.equal(anchorQueries, 0, 'coinbase and peg-in inputs must not trigger ancestor lookups');
});

test('checkLockChainFinality: transient fetchTxHex and fetchTxAnchor errors return unreadable: true, unsafe: false', async () => {
  const parent = makeChainTx({ inputs: [{ txid: '55'.repeat(32), vout: 0, sequence: FINAL_SEQUENCE }] });
  const lock = makeChainTx({ inputs: [{ txid: parent.txid, vout: 0, sequence: FINAL_SEQUENCE }] });

  // Root hex fetch throws
  const rRootThrow = await checkLockChainFinality(lock.txid, {
    safeAnchorHeight: 142600,
    fetchTxHex: async () => { throw new Error('network down'); },
    fetchTxAnchor: async () => ({ confirmed: true, anchorHeight: 142500, statusKnown: true }),
  });
  assert.equal(rRootThrow.ok, false);
  assert.equal(rRootThrow.unreadable, true);
  assert.equal(rRootThrow.unsafe, false);

  // Parent anchor lookup throws
  const rAnchorThrow = await checkLockChainFinality(lock.txid, {
    safeAnchorHeight: 142600,
    fetchTxHex: async (id) => (id === lock.txid ? lock.hex : parent.hex),
    fetchTxAnchor: async () => { throw new Error('502 bad gateway'); },
  });
  assert.equal(rAnchorThrow.ok, false);
  assert.equal(rAnchorThrow.unreadable, true);
  assert.equal(rAnchorThrow.unsafe, false);

  // Parent anchor statusKnown: false
  const rStatusUnknown = await checkLockChainFinality(lock.txid, {
    safeAnchorHeight: 142600,
    fetchTxHex: async (id) => (id === lock.txid ? lock.hex : parent.hex),
    fetchTxAnchor: async () => ({ confirmed: false, anchorHeight: null, statusKnown: false }),
  });
  assert.equal(rStatusUnknown.ok, false);
  assert.equal(rStatusUnknown.unreadable, true);
  assert.equal(rStatusUnknown.unsafe, false);

  // Parent hex unavailable (null)
  const rParentHexNull = await checkLockChainFinality(lock.txid, {
    safeAnchorHeight: 142600,
    fetchTxHex: async (id) => (id === lock.txid ? lock.hex : null),
    fetchTxAnchor: async () => ({ confirmed: false, anchorHeight: null, statusKnown: true }),
  });
  assert.equal(rParentHexNull.ok, false);
  assert.equal(rParentHexNull.unreadable, true);
  assert.equal(rParentHexNull.unsafe, false);
});

test('checkLockChainFinality: maxDepth and maxTxs caps fail closed as unsafe: true', async () => {
  // Build a 4-hop chain of final unconfirmed txs: t0 -> t1 -> t2 -> t3 -> t4
  const t4 = makeChainTx({ inputs: [{ txid: '77'.repeat(32), vout: 0, sequence: FINAL_SEQUENCE }] });
  const t3 = makeChainTx({ inputs: [{ txid: t4.txid, vout: 0, sequence: FINAL_SEQUENCE }] });
  const t2 = makeChainTx({ inputs: [{ txid: t3.txid, vout: 0, sequence: FINAL_SEQUENCE }] });
  const t1 = makeChainTx({ inputs: [{ txid: t2.txid, vout: 0, sequence: FINAL_SEQUENCE }] });
  const t0 = makeChainTx({ inputs: [{ txid: t1.txid, vout: 0, sequence: FINAL_SEQUENCE }] });
  const hexMap = new Map([t0, t1, t2, t3, t4].map((x) => [x.txid, x.hex]));

  // Exceeds maxDepth=2 (t1 depth 1, t2 depth 2, t3 depth 3 > 2)
  const rDepth = await checkLockChainFinality(t0.txid, {
    safeAnchorHeight: 142600,
    maxDepth: 2,
    maxTxs: 32,
    fetchTxHex: async (id) => hexMap.get(id) || null,
    fetchTxAnchor: async () => ({ confirmed: false, anchorHeight: null, statusKnown: true }),
  });
  assert.equal(rDepth.ok, false);
  assert.equal(rDepth.unsafe, true);
  assert.equal(rDepth.unreadable, false);
  assert.equal(rDepth.reason, 'lock ancestor chain exceeds finality check limit');

  // Exceeds maxTxs=3 (wide fan-out at depth 1: 3 distinct unconfirmed parents -> t0 + 2 parents = 3, 3rd hits cap)
  const pA = makeChainTx({ inputs: [{ txid: '81'.repeat(32), vout: 0, sequence: FINAL_SEQUENCE }] });
  const pB = makeChainTx({ inputs: [{ txid: '82'.repeat(32), vout: 0, sequence: FINAL_SEQUENCE }] });
  const pC = makeChainTx({ inputs: [{ txid: '83'.repeat(32), vout: 0, sequence: FINAL_SEQUENCE }] });
  const wide = makeChainTx({
    inputs: [
      { txid: pA.txid, vout: 0, sequence: FINAL_SEQUENCE },
      { txid: pB.txid, vout: 0, sequence: FINAL_SEQUENCE },
      { txid: pC.txid, vout: 0, sequence: FINAL_SEQUENCE },
    ],
  });
  const wideMap = new Map([wide, pA, pB, pC].map((x) => [x.txid, x.hex]));
  const rTxs = await checkLockChainFinality(wide.txid, {
    safeAnchorHeight: 142600,
    maxDepth: 8,
    maxTxs: 3,
    fetchTxHex: async (id) => wideMap.get(id) || null,
    fetchTxAnchor: async () => ({ confirmed: false, anchorHeight: null, statusKnown: true }),
  });
  assert.equal(rTxs.ok, false);
  assert.equal(rTxs.unsafe, true);
  assert.equal(rTxs.unreadable, false);
  assert.equal(rTxs.reason, 'lock ancestor chain exceeds finality check limit');
});

// ===========================================================================
// Part A.3 — Buyer-path wiring tests (unsafe aborts; unreadable retries!)
// ===========================================================================
test('xswap.js wiring: unsafe lock/ancestor aborts without claiming; unreadable retries and succeeds on next poll tick', async () => {
  const store = new Map();
  globalThis.localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => { store.set(k, String(v)); },
    removeItem: (k) => { store.delete(k); },
  };
  globalThis.document = { getElementById: () => null };

  const parentRbf = makeChainTx({ inputs: [{ txid: 'a1'.repeat(32), vout: 0, sequence: 0xfffffffd }] });
  const lockWithRbfParent = makeChainTx({ inputs: [{ txid: parentRbf.txid, vout: 0, sequence: FINAL_SEQUENCE }] });
  const finalLock = makeChainTx({ inputs: [{ txid: 'a2'.repeat(32), vout: 0, sequence: FINAL_SEQUENCE }] });

  const CONF_H = 142600;
  const T_BTC = 142900;
  const T_SEQ = 16740;
  const ASSET = 'GOLDASSET';
  const HASH = 'cd'.repeat(32);
  const SECRET = 'ab'.repeat(32);
  const redeemOf = (h, c, r, l) => `R:${h}:${c}:${r}:${l}`;
  const REDEEM = redeemOf(HASH, '02seqclaim', '02msr', T_SEQ);

  const mkSwap = (txid) => ({
    state: XSWAP.ST.SEQ_LOCKED,
    courier: true,
    market: { btc_asset: '', seq_asset: ASSET, name: 'BTC / GOLD' },
    hash_hex: HASH,
    secret_hex: SECRET,
    seq_claim_pub: '02seqclaim',
    seq_claim_secret: '11'.repeat(32),
    maker_seq_refund_pub: '02msr',
    btc_locktime: T_BTC,
    seq_locktime: T_SEQ,
    seq_amount: 1000000n,
    btc_amount: 5000n,
    btc_leg: { txid: 'btcfund', vout: 0, height: CONF_H, amount: 5000n },
    seq_leg: { txid, vout: 0, amount: 1000000n, asset_id: ASSET, redeem_script: REDEEM, block_hash: 'seqblk', anchor_height: CONF_H },
  });

  // (1) Unanchored RBF parent -> terminal unsafe refusal, never broadcasts claim
  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.includes('/anchor?')) return { ok: true, json: async () => ({ ok: true, anchor_height: CONF_H, anchor_status: 'ok', poscertified: true }) };
    if (u.endsWith('/anchor')) return { ok: true, json: async () => ({ ok: true, height: 16500, anchor_status: 'ok' }) };
    if (u.endsWith('/blocks/tip/height')) return { ok: true, text: async () => '142520' };
    return { ok: false, status: 404, text: async () => '', json: async () => ({}) };
  };
  let claims1 = 0;
  initXswap({
    $: () => null, el: () => ({}), assetMeta: () => ({ ticker: 'GOLD', precision: 8 }),
    fmtAtoms: String, prettyErr: String, toast: () => {},
    feeRateFor: () => 1e8, DEFAULT_FEERATE: 1000, EXCHANGE_RATE_SCALE: 1e8,
    anchorPollMs: 5,
    broadcastSeqTx: async () => { claims1++; return 'claim1'; },
    wasm: { buildSeqHtlcRedeemScript: redeemOf, buildSeqHtlcClaimTx: () => 'claimhex' },
    wollet: { address: () => ({ address: () => ({ toUnconfidential: () => ({ scriptPubkey: () => ({ bytes: () => [0, 20, 1] }) }) }) }) },
    seqLeg: { txHex: async (id) => (id === lockWithRbfParent.txid ? lockWithRbfParent.hex : id === parentRbf.txid ? parentRbf.hex : null) },
    fetchTxAnchor: async () => ({ confirmed: true, anchorHeight: CONF_H, statusKnown: true }),
  });
  XSWAP.setSwap(mkSwap(lockWithRbfParent.txid));
  const gateUnsafe = await XSWAP.verifyAnchorFull();
  assert.equal(gateUnsafe.ok, false);
  assert.equal(gateUnsafe.unsafe, true);
  assert.equal(gateUnsafe.finalityRefused, true);
  await XSWAP.resumeAnchorClaim();
  assert.equal(claims1, 0, 'xswap must NEVER broadcast claim on unsafe lock/ancestor');
  assert.equal(XSWAP.getSwap().state, XSWAP.ST.FAILED);

  // (2) Transient unreadable hex on first poll -> retries without aborting, then claims on second poll
  let hexAttempts = 0;
  let claims2 = 0;
  initXswap({
    $: () => null, el: () => ({}), assetMeta: () => ({ ticker: 'GOLD', precision: 8 }),
    fmtAtoms: String, prettyErr: String, toast: () => {},
    feeRateFor: () => 1e8, DEFAULT_FEERATE: 1000, EXCHANGE_RATE_SCALE: 1e8,
    anchorPollMs: 5,
    broadcastSeqTx: async () => { claims2++; return 'claim2'; },
    wasm: { buildSeqHtlcRedeemScript: redeemOf, buildSeqHtlcClaimTx: () => 'claimhex' },
    wollet: { address: () => ({ address: () => ({ toUnconfidential: () => ({ scriptPubkey: () => ({ bytes: () => [0, 20, 1] }) }) }) }) },
    seqLeg: {
      txHex: async (id) => {
        hexAttempts++;
        if (hexAttempts === 1) throw new Error('transient esplora blip');
        return id === finalLock.txid ? finalLock.hex : null;
      },
    },
    fetchTxAnchor: async () => ({ confirmed: true, anchorHeight: CONF_H - 1, statusKnown: true }),
  });
  XSWAP.setSwap(mkSwap(finalLock.txid));
  await XSWAP.resumeAnchorClaim();
  assert.ok(hexAttempts >= 2, 'xswap must retry after transient unreadable finality error');
  assert.equal(claims2, 1, 'xswap claims once the transient error clears');
  assert.equal(XSWAP.getSwap().state, XSWAP.ST.SEQ_CLAIMED);
  XSWAP.clearSwap();
});

test('xmaker.js wiring: RunMakerReverse refuses unsafe lock without revealing secret and retries on unreadable', async () => {
  const store = new Map();
  globalThis.localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => { store.set(k, String(v)); },
    removeItem: (k) => { store.delete(k); },
  };
  const secretR = 'dd'.repeat(32);
  const hashR = XMAKER.sha256Hex(secretR);
  const redeem = (h, claim, ref, lock) => `redeem:${h}:${claim}:${ref}:${lock}`;
  const offerR = {
    pair: { base_asset: 'GOLDHEX', quote_asset: 'BTC' },
    offer_asset: 'BTC', offer_amount: '25000',
    want_asset: 'GOLDHEX', want_amount: '5000000',
    base_amount: '5000000', cross_chain: { direction: 1 },
  };

  const rbfLock = makeChainTx({ inputs: [{ txid: 'b1'.repeat(32), vout: 0, sequence: 0xfffffffd }] });
  const finalLock = makeChainTx({ inputs: [{ txid: 'b2'.repeat(32), vout: 0, sequence: FINAL_SEQUENCE }] });

  const runReverseCase = async ({ lockTx, txHexFn }) => {
    let claimed = false, refunded = false, btcNow = 142500;
    const sent = [];
    const C = {
      SEQOB: '/seqob',
      btcTip: async () => btcNow,
      seqTip: async () => 16500,
      anchorHeightOf: async () => 142600,
      anchorStatusOk: async () => true,
      posCertifiedOf: async () => true,
      fetchTxAnchor: async () => ({ confirmed: true, anchorHeight: 142590, statusKnown: true }),
      wasm: {
        buildSeqHtlcRedeemScript: redeem,
        generateSwapSecret: () => ({ secret_hex: secretR, hash_hex: hashR }),
      },
      signer: { htlcKeypair: () => ({ public_key: '02makerSeqClaim', secret_hex: 'ee'.repeat(32) }) },
      btcLeg: {
        refundKey: () => ({ public_key: '02makerBtcRefund', secret_hex: 'ff'.repeat(32) }),
        fund: async (_r, amount) => {
          btcNow = 142700; // past T_btc so refund path completes immediately if taken
          return { txid: 'maker_btc_txid', vout: 0, height: 142600, amount };
        },
        findFunding: async () => ({ confirmed: true, height: 142600 }),
        refund: async () => { refunded = true; return 'btc_refund_txid'; },
      },
      seqLeg: {
        waitConf: async () => ({ vout: 0, height: 16700, block_hash: 'seqblkR' }),
        readOutput: async () => ({ value: 5000000n, asset: 'GOLDHEX' }),
        txHex: txHexFn,
        claim: async () => { claimed = true; return 'seq_claim_txid'; },
      },
    };
    initXmaker(C);
    XMAKER.setC(C);
    XMAKER.setTiming({ poll: 5 });
    const msgs = [
      { type: 'terms_request', taker_seq_refund_pub: '03takerSeqRefund', taker_btc_claim_pub: '03takerBtcClaim' },
      { type: 'seq_leg_funded', leg: { txid: lockTx.txid, vout: 0, amount: 5000000, asset: 'GOLDHEX', block_hash: 'seqblkR', anchor_height: 142600 } },
    ];
    let idx = 0;
    const session = {
      send: async (m) => sent.push(m),
      recv: async () => msgs[idx++],
      fail: async (code, message) => sent.push({ type: 'fail', code, message }),
      close: () => {},
    };
    const res = await XMAKER.RunMakerReverse(session, { sessionId: 'sess-' + lockTx.txid.slice(0, 8), offerId: 'offR', takeAmount: 5000000n }, offerR);
    XMAKER.setTiming(null);
    return { res, sent, claimed, refunded };
  };

  // (1) Unsafe RBF lock -> aborts with seq_leg_not_final, refunds BTC, never claims/reveals secret
  const rUnsafe = await runReverseCase({
    lockTx: rbfLock,
    txHexFn: async (id) => (id === rbfLock.txid ? rbfLock.hex : null),
  });
  assert.equal(rUnsafe.claimed, false, 'RunMakerReverse must NOT claim unsafe RBF lock');
  assert.equal(rUnsafe.refunded, true, 'RunMakerReverse must refund BTC leg on unsafe lock');
  assert.ok(rUnsafe.sent.some((m) => m.type === 'fail' && m.code === 'seq_leg_not_final'));

  // (2) Transient unreadable hex on first poll -> retries and settles on second poll
  let attempts = 0;
  const rRetry = await runReverseCase({
    lockTx: finalLock,
    txHexFn: async (id) => {
      attempts++;
      if (attempts === 1) return null;
      return id === finalLock.txid ? finalLock.hex : null;
    },
  });
  assert.equal(attempts, 2, 'RunMakerReverse must retry on unreadable finality error');
  assert.equal(rRetry.claimed, true, 'RunMakerReverse claims once transient read error clears');
  assert.equal(rRetry.res.settled, true);
});

test('subswap.js wiring: runTakerReverseSubmarine, resumeReversePay, and runLspPayerBridge refuse unsafe locks and retry unreadable', async () => {
  const GOLD = 'aa'.repeat(32);
  const HVEC = '0001020304050607080900010203040506070809000102030405060708090102';
  const BOLT11_VEC = 'lnbc2500u1pvjluezpp5qqqsyqcyq5rqwzqfqqqsyqcyq5rqwzqfqqqsyqcyq5rqwzqfqypqdq5xysxxatsyp3k7enxv4jsxqzpuaztrnwngzn3kdzw5hydlzf03qdgm2hdq27cqv3agm2awhz5se903vruatfhq77w3ls4evs3ch9zw97j25emudupq63nyw24cg27h2rspfj9srp';
  const VEC_MSAT = 250000000n;
  const P = '99'.repeat(32);
  const MYCLAIM = '02' + 'a'.repeat(64);
  const MAKERREFUND = '03' + 'b'.repeat(64);
  const LOCK = 5000;
  const buildRedeem = (h, c, r, l) => (String(h) + String(c) + String(r) + Number(l).toString(16)).toLowerCase();
  const htlcSpkHex = (r) => 'a914' + r.slice(0, 40) + '87';
  const redeem = buildRedeem(HVEC, MYCLAIM, MAKERREFUND, LOCK);

  const rbfLock = makeChainTx({ inputs: [{ txid: 'c1'.repeat(32), vout: 0, sequence: 0xfffffffd }] });
  const finalLock = makeChainTx({ inputs: [{ txid: 'c2'.repeat(32), vout: 0, sequence: FINAL_SEQUENCE }] });

  const mkSession = (leg) => {
    const failed = [];
    const q = [{ type: 'sub_asset_locked', hash_h: HVEC, maker_refund_pub: MAKERREFUND, seq_locktime: LOCK, bolt11: BOLT11_VEC, leg }];
    return {
      failed,
      send: async () => {},
      recv: async () => q.shift(),
      fail: async (code, message) => { failed.push({ code, message }); },
      close: () => {},
    };
  };

  // (1a) runTakerReverseSubmarine: unsafe RBF lock -> aborts without paying
  let paid1 = false;
  const s1 = mkSession({ txid: rbfLock.txid, vout: 0, amount: 1000, asset: GOLD, redeem_script: redeem, locktime: LOCK, block_hash: 'dd'.repeat(32) });
  await assert.rejects(
    runTakerReverseSubmarine({
      session: s1,
      seqClaimKey: { public_key: MYCLAIM, secret_hex: 'ff'.repeat(32) },
      expect: { asset: GOLD, atoms: 1000n, msat: VEC_MSAT },
      buildRedeem, htlcSpkHex,
      readOutput: async () => ({ value: 1000n, asset: GOLD, spk: htlcSpkHex(redeem) }),
      fetchTxHex: async (id) => (id === rbfLock.txid ? rbfLock.hex : null),
      txStatus: async () => ({ confirmed: true, block_hash: 'dd'.repeat(32) }),
      anchorHeightOf: async () => 100, btcTip: async () => 106, seqTip: async () => 100,
      sha256Hex: async () => HVEC,
      payInvoice: async () => { paid1 = true; return P; },
      claimSeq: async () => 'claimtx',
      minAnchorDepth: 3, max0ConfAtoms: 0, claimMargin: 120, anchorWaitMs: 50, anchorPollMs: 1, sleep: async () => {},
    }),
    /finality|replace-by-fee/i,
  );
  assert.equal(paid1, false, 'runTakerReverseSubmarine must NEVER pay against an unsafe RBF lock');
  assert.equal(s1.failed[0].code, 'SEQ_LEG_NOT_FINAL');

  // (1b) runTakerReverseSubmarine: transient unreadable hex -> retries and settles
  let hexTries = 0, paid2 = false;
  const s2 = mkSession({ txid: finalLock.txid, vout: 0, amount: 1000, asset: GOLD, redeem_script: redeem, locktime: LOCK, block_hash: 'dd'.repeat(32) });
  const rSubOk = await runTakerReverseSubmarine({
    session: s2,
    seqClaimKey: { public_key: MYCLAIM, secret_hex: 'ff'.repeat(32) },
    expect: { asset: GOLD, atoms: 1000n, msat: VEC_MSAT },
    buildRedeem, htlcSpkHex,
    readOutput: async () => ({ value: 1000n, asset: GOLD, spk: htlcSpkHex(redeem) }),
    fetchTxHex: async (id) => { hexTries++; return hexTries === 1 ? null : (id === finalLock.txid ? finalLock.hex : null); },
    txStatus: async () => ({ confirmed: true, block_hash: 'dd'.repeat(32) }),
    anchorHeightOf: async () => 100, btcTip: async () => 106, seqTip: async () => 100,
    sha256Hex: async () => HVEC,
    payInvoice: async () => { paid2 = true; return P; },
    claimSeq: async () => 'claimtx2',
    minAnchorDepth: 3, max0ConfAtoms: 0, claimMargin: 120, anchorWaitMs: 500, anchorPollMs: 1, sleep: async () => {},
  });
  assert.equal(hexTries, 2);
  assert.equal(paid2, true);
  assert.equal(rSubOk.ok, true);

  // (2) resumeReversePay: unsafe lock refuses to pay; unreadable/unconfirmed keeps resumable without paying
  let resumePaid = false;
  const recRbf = { hash_h: HVEC, bolt11: BOLT11_VEC, asset: GOLD, leg: { txid: rbfLock.txid, vout: 0, amount: 1000, asset: GOLD, redeem_script: redeem, locktime: LOCK } };
  const rrUnsafe = await resumeReversePay(recRbf, {
    fetchTxHex: async (id) => (id === rbfLock.txid ? rbfLock.hex : null),
    txStatus: async () => ({ confirmed: true, block_hash: 'dd'.repeat(32) }),
    anchorHeightOf: async () => 100, btcTip: async () => 106, seqTip: async () => 100, claimMargin: 120,
    payInvoice: async () => { resumePaid = true; return P; },
    seqClaimKey: { secret_hex: 'ff'.repeat(32) }, claimSeq: async () => 'c',
  });
  assert.equal(rrUnsafe.ok, false);
  assert.equal(rrUnsafe.unsafe, true);
  assert.equal(resumePaid, false, 'resumeReversePay must NOT re-pay an unsafe lock');

  const recFinal = { hash_h: HVEC, bolt11: BOLT11_VEC, asset: GOLD, leg: { txid: finalLock.txid, vout: 0, amount: 1000, asset: GOLD, redeem_script: redeem, locktime: LOCK } };
  const rrUnreadable = await resumeReversePay(recFinal, {
    fetchTxHex: async () => { throw new Error('blip'); },
    txStatus: async () => ({ confirmed: true, block_hash: 'dd'.repeat(32) }),
    anchorHeightOf: async () => 100, btcTip: async () => 106, seqTip: async () => 100, claimMargin: 120,
    payInvoice: async () => { resumePaid = true; return P; },
    seqClaimKey: { secret_hex: 'ff'.repeat(32) }, claimSeq: async () => 'c',
  });
  assert.equal(rrUnreadable.ok, false);
  assert.equal(rrUnreadable.unreadable, true);
  assert.equal(rrUnreadable.unsafe, undefined);
  assert.equal(resumePaid, false, 'resumeReversePay keeps resumable without paying on unreadable error');

  // (3) runLspPayerBridge: unsafe lock refuses without revealing P; unreadable retries and claims
  const LSPNODE = '02' + 'd'.repeat(64);
  const mkPayerDeps = (leg, fetchTxHex) => ({
    asset: GOLD, assetAtoms: 1000, btcSats: 500n,
    offer: { id: 'offer-1', maker: MAKERREFUND },
    seqClaimKey: { public_key: MYCLAIM, secret_hex: 'ff'.repeat(32) },
    randomSecret: async () => P, sha256Hex: async () => HVEC,
    buildRedeem, htlcSpkHex,
    readOutput: async () => ({ value: 1000n, asset: GOLD, spk: htlcSpkHex(redeem) }),
    fetchTxHex,
    txStatus: async () => ({ confirmed: true, block_hash: 'dd'.repeat(32) }),
    anchorHeightOf: async () => 100, btcTip: async () => 106, seqTip: async () => 100,
    minAnchorDepth: 3, max0ConfAtoms: 0,
    lspSwap: async () => ({ job_id: 'j1', poll: '/swap/j1' }),
    lspSwapStatus: async () => ({ bridge_terms: { hash_h: HVEC, maker_seq_refund_pub: MAKERREFUND, seq_locktime: LOCK }, maker_seq_leg: leg }),
    lspBridgeHold: async () => ({ ok: true, node_id: LSPNODE, payment_hash: HVEC, amount_msat: 500000, hold_min_final_cltv: 210 }),
    payHold: async () => null,
    pollMs: 1, handshakeWaitMs: 50, legWaitMs: 200, sleep: async () => {},
  });

  let bridgeClaimed1 = false;
  await assert.rejects(
    runLspPayerBridge({
      ...mkPayerDeps(
        { txid: rbfLock.txid, vout: 0, amount: 1000, asset: GOLD, redeem_script: redeem, locktime: LOCK, block_hash: 'dd'.repeat(32) },
        async (id) => (id === rbfLock.txid ? rbfLock.hex : null),
      ),
      claimSeq: async () => { bridgeClaimed1 = true; return 'c1'; },
    }),
    /finality|replace-by-fee/i,
  );
  assert.equal(bridgeClaimed1, false, 'runLspPayerBridge must NOT claim (reveal P) against an unsafe lock');

  let bridgeHexTries = 0, bridgeClaimed2 = false;
  const rBridgeOk = await runLspPayerBridge({
    ...mkPayerDeps(
      { txid: finalLock.txid, vout: 0, amount: 1000, asset: GOLD, redeem_script: redeem, locktime: LOCK, block_hash: 'dd'.repeat(32) },
      async (id) => { bridgeHexTries++; return bridgeHexTries === 1 ? null : (id === finalLock.txid ? finalLock.hex : null); },
    ),
    claimSeq: async () => { bridgeClaimed2 = true; return 'c2'; },
  });
  assert.equal(bridgeHexTries, 2);
  assert.equal(bridgeClaimed2, true);
  assert.equal(rBridgeOk.ok, true);
});

// ===========================================================================
// Part A.4 — BIP-125 RBF replaceability UI helper & swap review labels
// ===========================================================================
test('isTxRbfReplaceable distinguishes BIP-125 replaceable txs from final (non-replaceable) swap locks', () => {
  assert.equal(isTxRbfReplaceable(FINAL_TX_HEX), false, '0xffffffff input is not RBF-replaceable');
  assert.equal(isTxRbfReplaceable(NON_RBF_TX_HEX), false, '0xfffffffe input is not RBF-replaceable');
  assert.equal(isTxRbfReplaceable(RBF_TX_HEX), true, '0xfffffffd input signals BIP-125 RBF');

  const multiFinal = encodeElementsTx({
    inputs: [
      { txid: '22'.repeat(32), vout: 0, sequence: FINAL_SEQUENCE },
      { txid: '33'.repeat(32), vout: 1, sequence: NON_RBF_SEQUENCE },
    ],
  });
  assert.equal(isTxRbfReplaceable(multiFinal), false, 'all inputs >= 0xfffffffe is not RBF-replaceable');

  const multiOneRbf = encodeElementsTx({
    inputs: [
      { txid: '22'.repeat(32), vout: 0, sequence: FINAL_SEQUENCE },
      { txid: '33'.repeat(32), vout: 1, sequence: 0xfffffffd },
    ],
  });
  assert.equal(isTxRbfReplaceable(multiOneRbf), true, 'any input < 0xfffffffe makes tx RBF-replaceable');

  const zeroSeq = encodeElementsTx({ inputs: [{ txid: '22'.repeat(32), vout: 0, sequence: 0 }] });
  assert.equal(isTxRbfReplaceable(zeroSeq), true, 'sequence 0 signals BIP-125 RBF');

  assert.equal(isTxRbfReplaceable(''), false);
  assert.equal(isTxRbfReplaceable(null), false);
  assert.equal(isTxRbfReplaceable('not-hex'), false);
  assert.equal(isTxRbfReplaceable({ inputs: [] }), false);

  // Verify index.html gates Bump fee / Replace on isTxRbfReplaceable and swap.js labels pegged-BTC rows clearly.
  const html = fs.readFileSync(new URL('./index.html', import.meta.url), 'utf8');
  assert.match(html, /isTxRbfReplaceable/);
  assert.match(html, /r\.replaceable === true/);
  assert.doesNotMatch(html, /RBF is on by default \(every send signals it\), so any send is replaceable/);

  const swapSrc = fs.readFileSync(new URL('./swap.js', import.meta.url), 'utf8');
  const pegLabels = swapSrc.match(/\['Sequentia fill finality'/g) || [];
  assert.equal(pegLabels.length, 2, 'both pegged-BTC review rows must use the "Sequentia fill finality" label');
});
