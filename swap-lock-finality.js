// Swap lock finality checks (buyer side) and non-replaceable PSETv2 rewriting (sender side).
//
// Part A — checkLockTxFinality (staged for buyer-side enforcement behind seqdex#155):
//   Inspects a counterparty's Sequentia lock transaction from wire bytes and refuses any lock
//   that carries a non-zero nLockTime or signals BIP-125 opt-in RBF (any input with
//   nSequence < 0xfffffffe). A Sequentia reorg returns valid transactions to the mempool, where
//   a replaceable or timelocked lock can be double-spent or withheld while the buyer's secret is
//   already public. Returns three distinct verdicts: ok, unreadable/malformed (unreadable: true,
//   unsafe: false), or terminal policy refusal (unsafe: true, unreadable: false).
//
// Part B — makePsetNonReplaceable / finishNonReplaceablePset (active on this wallet's own swap locks):
//   Rewrites a PSETv2 before signing so every input carries PSBT_IN_SEQUENCE = 0xffffffff
//   (disabling both RBF and nLockTime) and verifies no non-zero global or per-input locktime is
//   present. All other key-value entries (including Elements proprietary 0xfc fields, blinded
//   outputs, rangeproofs, surjection proofs, and BIP32 derivations) are preserved verbatim.
//
// Browser-safe ES module: no DOM, no wasm at import time, no node: imports.

import { parseElementsTx } from './own-txs.js';
import { sha256 } from './btc.js';

export const NON_RBF_SEQUENCE = 0xfffffffe;
export const FINAL_SEQUENCE = 0xffffffff;

const PSET_MAGIC = Uint8Array.of(0x70, 0x73, 0x65, 0x74, 0xff);

// BIP-370 / Elements PSETv2 standard key types (single-byte keys without keydata).
const PSBT_GLOBAL_FALLBACK_LOCKTIME = 0x03;
const PSBT_GLOBAL_INPUT_COUNT = 0x04;
const PSBT_GLOBAL_OUTPUT_COUNT = 0x05;
const PSBT_GLOBAL_VERSION = 0xfb;

const PSBT_IN_SEQUENCE = 0x10;
const PSBT_IN_REQUIRED_TIME_LOCKTIME = 0x11;
const PSBT_IN_REQUIRED_HEIGHT_LOCKTIME = 0x12;

const FINAL_SEQ_BYTES = Uint8Array.of(0xff, 0xff, 0xff, 0xff);

// ---------------------------------------------------------------------------
// Part A — Buyer-side lock finality gate
// ---------------------------------------------------------------------------

const HEX64 = /^[0-9a-f]{64}$/i;

function computeTxidFromNoWit(noWit) {
  const hash = sha256(sha256(noWit));
  let hex = '';
  for (let i = hash.length - 1; i >= 0; i--) {
    hex += hash[i].toString(16).padStart(2, '0');
  }
  return hex;
}

// Verify a Sequentia/Elements swap lock transaction is non-replaceable and has nLockTime === 0.
// Accepts raw transaction hex (authoritative wire truth, parsed via parseElementsTx) or, when
// expectedTxid is omitted, an already-parsed transaction object { locktime, inputs: [{ sequence }] }.
// When expectedTxid is supplied, raw transaction hex is required so noWit, locktime, and inputs
// come from the same parsed wire bytes; computes the double-SHA256 txid of noWit and refuses any
// mismatch as a terminal policy refusal (unsafe: true, unreadable: false).
// Separates unreadable/malformed inputs (unreadable: true, unsafe: false) from terminal policy
// refusals (unsafe: true, unreadable: false for RBF-signaling sequence, non-zero nLockTime, or
// txid mismatch).
export function checkLockTxFinality(txHexOrParsed, expectedTxid) {
  const hasExpectedTxid = expectedTxid !== undefined && expectedTxid !== null;
  let tx;
  if (typeof txHexOrParsed === 'string') {
    const hex = txHexOrParsed.trim();
    if (!hex) {
      return { ok: false, unsafe: false, unreadable: true, reason: 'lock transaction hex is empty' };
    }
    try {
      tx = parseElementsTx(hex);
    } catch (e) {
      return {
        ok: false,
        unsafe: false,
        unreadable: true,
        reason: 'could not parse lock transaction hex: ' + ((e && e.message) || String(e)),
      };
    }
  } else if (txHexOrParsed && typeof txHexOrParsed === 'object') {
    if (hasExpectedTxid) {
      return {
        ok: false,
        unsafe: false,
        unreadable: true,
        reason: 'raw transaction hex is required when expectedTxid is provided',
      };
    }
    tx = txHexOrParsed;
  } else {
    return { ok: false, unsafe: false, unreadable: true, reason: 'lock transaction is missing' };
  }

  let verifiedTxid;
  if (hasExpectedTxid) {
    if (typeof expectedTxid !== 'string' || !HEX64.test(expectedTxid.trim())) {
      return { ok: false, unsafe: false, unreadable: true, reason: 'expected txid is invalid' };
    }
    const wantTxid = expectedTxid.trim().toLowerCase();
    if (!(tx.noWit instanceof Uint8Array)) {
      return {
        ok: false,
        unsafe: false,
        unreadable: true,
        reason: 'cannot verify expected txid without wire bytes (noWit)',
      };
    }
    verifiedTxid = computeTxidFromNoWit(tx.noWit);
    if (verifiedTxid !== wantTxid) {
      return {
        ok: false,
        unsafe: true,
        unreadable: false,
        txid: verifiedTxid,
        expectedTxid: wantTxid,
        reason: `lock transaction txid mismatch (got ${verifiedTxid}, expected ${wantTxid})`,
      };
    }
  }

  if (!Array.isArray(tx.inputs) || tx.inputs.length === 0) {
    return { ok: false, unsafe: false, unreadable: true, reason: 'lock transaction has no inputs' };
  }

  if (typeof tx.locktime !== 'number' || !Number.isInteger(tx.locktime) || tx.locktime < 0 || tx.locktime > 0xffffffff) {
    return { ok: false, unsafe: false, unreadable: true, reason: 'lock transaction has unreadable nLockTime' };
  }
  const locktime = tx.locktime >>> 0;
  if (locktime !== 0) {
    return {
      ok: false,
      unsafe: true,
      unreadable: false,
      locktime,
      reason: `lock transaction carries non-zero nLockTime (${locktime})`,
    };
  }

  for (let i = 0; i < tx.inputs.length; i++) {
    const inp = tx.inputs[i];
    const rawSeq = inp && inp.sequence;
    if (typeof rawSeq !== 'number' || !Number.isInteger(rawSeq) || rawSeq < 0 || rawSeq > 0xffffffff) {
      return {
        ok: false,
        unsafe: false,
        unreadable: true,
        inputIndex: i,
        reason: `lock transaction input ${i} has unreadable nSequence`,
      };
    }
    const seq = rawSeq >>> 0;
    if (seq < NON_RBF_SEQUENCE) {
      const hexSeq = '0x' + seq.toString(16).padStart(8, '0');
      return {
        ok: false,
        unsafe: true,
        unreadable: false,
        inputIndex: i,
        sequence: seq,
        reason: `lock transaction input ${i} signals replace-by-fee (nSequence ${hexSeq} < 0xfffffffe)`,
      };
    }
  }

  return verifiedTxid
    ? { ok: true, locktime: 0, inputs: tx.inputs.length, txid: verifiedTxid }
    : { ok: true, locktime: 0, inputs: tx.inputs.length };
}

// ---------------------------------------------------------------------------
// Part B — Non-replaceable PSETv2 rewriter
// ---------------------------------------------------------------------------

function base64ToBytes(b64) {
  if (typeof b64 !== 'string') throw new Error('PSET must be a base64 string or Uint8Array');
  const clean = b64.replace(/\s+/g, '');
  if (!clean || clean.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(clean)) {
    throw new Error('invalid PSET base64');
  }
  let bin;
  try { bin = atob(clean); } catch { throw new Error('invalid PSET base64'); }
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function bytesToBase64(bytes) {
  let bin = '';
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    const end = Math.min(i + CHUNK, bytes.length);
    for (let j = i; j < end; j++) bin += String.fromCharCode(bytes[j]);
  }
  return btoa(bin);
}

function readU32LE(b, off = 0) {
  if (off + 4 > b.length) throw new Error('truncated u32 in PSET');
  return (b[off] | (b[off + 1] << 8) | (b[off + 2] << 16) | (b[off + 3] << 24)) >>> 0;
}

function encodeCompactSize(n) {
  if (!Number.isSafeInteger(n) || n < 0) throw new Error('invalid compactSize value: ' + n);
  if (n < 0xfd) return Uint8Array.of(n);
  if (n <= 0xffff) return Uint8Array.of(0xfd, n & 0xff, (n >>> 8) & 0xff);
  if (n <= 0xffffffff) {
    return Uint8Array.of(0xfe, n & 0xff, (n >>> 8) & 0xff, (n >>> 16) & 0xff, (n >>> 24) & 0xff);
  }
  const lo = n >>> 0;
  const hi = Math.floor(n / 0x100000000) >>> 0;
  return Uint8Array.of(
    0xff,
    lo & 0xff, (lo >>> 8) & 0xff, (lo >>> 16) & 0xff, (lo >>> 24) & 0xff,
    hi & 0xff, (hi >>> 8) & 0xff, (hi >>> 16) & 0xff, (hi >>> 24) & 0xff,
  );
}

function decodeCompactSizeAt(b, pos) {
  if (pos >= b.length) throw new Error('truncated compactSize in PSET');
  const first = b[pos++];
  if (first < 0xfd) return { value: first, next: pos };
  if (first === 0xfd) {
    if (pos + 2 > b.length) throw new Error('truncated 2-byte compactSize in PSET');
    const v = b[pos] | (b[pos + 1] << 8);
    if (v < 0xfd) throw new Error('non-canonical 2-byte compactSize in PSET');
    return { value: v, next: pos + 2 };
  }
  if (first === 0xfe) {
    if (pos + 4 > b.length) throw new Error('truncated 4-byte compactSize in PSET');
    const v = readU32LE(b, pos);
    if (v <= 0xffff) throw new Error('non-canonical 4-byte compactSize in PSET');
    return { value: v, next: pos + 4 };
  }
  if (pos + 8 > b.length) throw new Error('truncated 8-byte compactSize in PSET');
  const lo = readU32LE(b, pos);
  const hi = readU32LE(b, pos + 4);
  const v = hi * 0x100000000 + lo;
  if (v <= 0xffffffff || !Number.isSafeInteger(v)) {
    throw new Error('non-canonical or unsafe 8-byte compactSize in PSET');
  }
  return { value: v, next: pos + 8 };
}

function decodeCompactSizeExact(b, label) {
  const { value, next } = decodeCompactSizeAt(b, 0);
  if (next !== b.length) throw new Error(`trailing bytes in PSET ${label}`);
  return value;
}

function bytesKeyHex(b) {
  let s = '';
  for (let i = 0; i < b.length; i++) s += b[i].toString(16).padStart(2, '0');
  return s;
}

function compareKeyBytes(a, b) {
  const len = Math.min(a.length, b.length);
  for (let i = 0; i < len; i++) {
    if (a[i] !== b[i]) return a[i] - b[i];
  }
  return a.length - b.length;
}

function concatBytes(parts) {
  let total = 0;
  for (const p of parts) total += p.length;
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) { out.set(p, off); off += p.length; }
  return out;
}

function parsePsetV2(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length < PSET_MAGIC.length) {
    throw new Error('PSET is too short');
  }
  for (let i = 0; i < PSET_MAGIC.length; i++) {
    if (bytes[i] !== PSET_MAGIC[i]) throw new Error('invalid PSET magic bytes');
  }
  let pos = PSET_MAGIC.length;

  function readMap(label) {
    const entries = [];
    const seen = new Set();
    for (;;) {
      if (pos >= bytes.length) throw new Error(`unterminated PSET ${label} map`);
      const kLenRes = decodeCompactSizeAt(bytes, pos);
      pos = kLenRes.next;
      if (kLenRes.value === 0) break;
      if (pos + kLenRes.value > bytes.length) throw new Error(`truncated key in PSET ${label} map`);
      const key = bytes.slice(pos, pos + kLenRes.value);
      pos += kLenRes.value;
      const kh = bytesKeyHex(key);
      if (seen.has(kh)) throw new Error(`duplicate key 0x${kh} in PSET ${label} map`);
      seen.add(kh);
      const vLenRes = decodeCompactSizeAt(bytes, pos);
      pos = vLenRes.next;
      if (pos + vLenRes.value > bytes.length) throw new Error(`truncated value in PSET ${label} map`);
      const value = bytes.slice(pos, pos + vLenRes.value);
      pos += vLenRes.value;
      entries.push({ key, value });
    }
    return entries;
  }

  const global = readMap('global');
  const findSingleByteKey = (entries, keyType) =>
    entries.find((e) => e.key.length === 1 && e.key[0] === keyType) || null;

  const verEntry = findSingleByteKey(global, PSBT_GLOBAL_VERSION);
  if (verEntry) {
    if (verEntry.value.length !== 4 || readU32LE(verEntry.value) !== 2) {
      throw new Error('PSET global version must be 2');
    }
  }

  const inCountEntry = findSingleByteKey(global, PSBT_GLOBAL_INPUT_COUNT);
  if (!inCountEntry) throw new Error('PSETv2 missing PSBT_GLOBAL_INPUT_COUNT (0x04)');
  const nInputs = decodeCompactSizeExact(inCountEntry.value, 'PSBT_GLOBAL_INPUT_COUNT');

  const outCountEntry = findSingleByteKey(global, PSBT_GLOBAL_OUTPUT_COUNT);
  if (!outCountEntry) throw new Error('PSETv2 missing PSBT_GLOBAL_OUTPUT_COUNT (0x05)');
  const nOutputs = decodeCompactSizeExact(outCountEntry.value, 'PSBT_GLOBAL_OUTPUT_COUNT');

  const inputs = [];
  for (let i = 0; i < nInputs; i++) inputs.push(readMap(`input[${i}]`));
  const outputs = [];
  for (let i = 0; i < nOutputs; i++) outputs.push(readMap(`output[${i}]`));

  if (pos !== bytes.length) throw new Error(`PSET has ${bytes.length - pos} trailing byte(s)`);
  return { global, inputs, outputs };
}

function serializePsetV2({ global, inputs, outputs }) {
  const parts = [PSET_MAGIC];
  const emitMap = (entries) => {
    for (const { key, value } of entries) {
      parts.push(encodeCompactSize(key.length), key, encodeCompactSize(value.length), value);
    }
    parts.push(Uint8Array.of(0x00));
  };
  emitMap(global);
  for (const inp of inputs) emitMap(inp);
  for (const out of outputs) emitMap(out);
  return concatBytes(parts);
}

// Rewrite a PSETv2 so every input has PSBT_IN_SEQUENCE = 0xffffffff (non-replaceable, locktime
// disabled) and assert that no non-zero global fallback locktime (0x03) or per-input required
// time/height locktime (0x11 / 0x12) is present.
// Accepts a base64 string or Uint8Array and returns the same representation.
export function makePsetNonReplaceable(psetBase64OrBytes) {
  const isString = typeof psetBase64OrBytes === 'string';
  const raw = isString ? base64ToBytes(psetBase64OrBytes) : psetBase64OrBytes;
  if (!(raw instanceof Uint8Array)) {
    throw new Error('makePsetNonReplaceable expects a base64 string or Uint8Array');
  }

  const parsed = parsePsetV2(raw);

  // Verify global PSBT_GLOBAL_FALLBACK_LOCKTIME (0x03) is absent or 0.
  const fbLock = parsed.global.find((e) => e.key.length === 1 && e.key[0] === PSBT_GLOBAL_FALLBACK_LOCKTIME);
  if (fbLock) {
    if (fbLock.value.length !== 4) {
      throw new Error('PSET has malformed PSBT_GLOBAL_FALLBACK_LOCKTIME (0x03)');
    }
    const lt = readU32LE(fbLock.value);
    if (lt !== 0) {
      throw new Error(`refusing to rewrite PSET with non-zero PSBT_GLOBAL_FALLBACK_LOCKTIME (${lt})`);
    }
  }

  for (let i = 0; i < parsed.inputs.length; i++) {
    const map = parsed.inputs[i];

    const reqTime = map.find((e) => e.key.length === 1 && e.key[0] === PSBT_IN_REQUIRED_TIME_LOCKTIME);
    if (reqTime) {
      if (reqTime.value.length !== 4) {
        throw new Error(`PSET input ${i} has malformed PSBT_IN_REQUIRED_TIME_LOCKTIME (0x11)`);
      }
      const v = readU32LE(reqTime.value);
      if (v !== 0) {
        throw new Error(`refusing to rewrite PSET input ${i} with non-zero PSBT_IN_REQUIRED_TIME_LOCKTIME (${v})`);
      }
    }

    const reqHeight = map.find((e) => e.key.length === 1 && e.key[0] === PSBT_IN_REQUIRED_HEIGHT_LOCKTIME);
    if (reqHeight) {
      if (reqHeight.value.length !== 4) {
        throw new Error(`PSET input ${i} has malformed PSBT_IN_REQUIRED_HEIGHT_LOCKTIME (0x12)`);
      }
      const v = readU32LE(reqHeight.value);
      if (v !== 0) {
        throw new Error(`refusing to rewrite PSET input ${i} with non-zero PSBT_IN_REQUIRED_HEIGHT_LOCKTIME (${v})`);
      }
    }

    const seqEntry = map.find((e) => e.key.length === 1 && e.key[0] === PSBT_IN_SEQUENCE);
    if (seqEntry) {
      if (seqEntry.value.length !== 4) {
        throw new Error(`PSET input ${i} has malformed PSBT_IN_SEQUENCE (0x10)`);
      }
      seqEntry.value = FINAL_SEQ_BYTES.slice();
    } else {
      const newEntry = { key: Uint8Array.of(PSBT_IN_SEQUENCE), value: FINAL_SEQ_BYTES.slice() };
      const insertAt = map.findIndex((e) => compareKeyBytes(e.key, newEntry.key) > 0);
      if (insertAt === -1) map.push(newEntry);
      else map.splice(insertAt, 0, newEntry);
    }
  }

  const outBytes = serializePsetV2(parsed);
  return isString ? bytesToBase64(outBytes) : outBytes;
}

// Build a non-replaceable PSET from an lwk_wasm TxBuilder before signing.
// Uses native builder methods if present in a newer lwk_wasm build, and always patches the
// resulting PSETv2 and round-trips it through PsetCtor so every input is guaranteed 0xffffffff
// and nLockTime is 0 before signer.sign(pset).
export function finishNonReplaceablePset(txBuilder, wollet, PsetCtor) {
  if (!txBuilder || typeof txBuilder.finish !== 'function') {
    throw new Error('finishNonReplaceablePset requires a TxBuilder');
  }
  if (typeof PsetCtor !== 'function') {
    throw new Error('finishNonReplaceablePset requires the wasm Pset constructor');
  }
  let b = txBuilder;
  if (typeof b.disableRbf === 'function') b = b.disableRbf();
  else if (typeof b.replaceable === 'function') b = b.replaceable(false);
  const rawPset = b.finish(wollet);
  const patchedBase64 = makePsetNonReplaceable(rawPset.toString());
  return new PsetCtor(patchedBase64);
}
