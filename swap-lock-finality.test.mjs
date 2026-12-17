// Unit tests for #873:
//   Part A — checkLockTxFinality (locktime, RBF sequence, and expectedTxid double-SHA256 verification)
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
  makePsetNonReplaceable,
  finishNonReplaceablePset,
} from './swap-lock-finality.js';
import { parseElementsTx } from './own-txs.js';
import { sha256 } from './btc.js';
import { psetOf } from './restricted-trade.js';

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
    parts.push(fromHex(inp.txid).reverse(), u32le(inp.vout), Uint8Array.of(0), u32le(inp.sequence >>> 0));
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

  // Invalid expectedTxid values fail closed as unreadable (never terminal policy refusal).
  for (const bad of ['', '   ', '1234', 'zz'.repeat(32), 12345, {}]) {
    const r = checkLockTxFinality(FINAL_TX_HEX, bad);
    assert.equal(r.ok, false, `expectedTxid=${String(bad)} must fail closed`);
    assert.equal(r.unsafe, false, `invalid expectedTxid=${String(bad)} must not set unsafe=true`);
    assert.equal(r.unreadable, true, `invalid expectedTxid=${String(bad)} must set unreadable=true`);
  }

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
