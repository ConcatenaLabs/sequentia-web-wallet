// Swap lock finality checks (buyer side), BIP-125 replaceability inspection, and
// non-replaceable PSETv2 rewriting (sender side).
//
// Part A — checkLockTxFinality & checkLockChainFinality (active on buyer-side swap paths):
//   Inspects a counterparty's Sequentia lock transaction and its unanchored ancestor chain from
//   wire bytes, refusing any transaction that carries a non-zero nLockTime or signals BIP-125
//   opt-in RBF (any input with nSequence < 0xfffffffe). A Sequentia reorg returns valid
//   transactions to the mempool, where a replaceable or timelocked lock (or an unanchored
//   replaceable parent funding it) can be double-spent or withheld while the buyer's secret is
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

// null preserves anchor-only behavior when neither verdict is available.
// A swap has no minimum burial wait, but a reported depth must be usable.
export function blockFinality(header){
  if (header?.posfinal == null)
    return typeof header?.poscertified === 'boolean' ? header.poscertified : null;
  const status = 'pos_anchor_status' in header ? header.pos_anchor_status : header.anchorstatus;
  return header.posfinal === true && status === 'standing' &&
    header.unresolvedconflict === false && header.chain_operational === true &&
    (header.anchordepth == null || (Number.isSafeInteger(header.anchordepth) && header.anchordepth >= 0));
}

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
  const hasExpectedTxid = arguments.length >= 2 && expectedTxid !== undefined;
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

const ZERO_TXID = '00'.repeat(32);

function hasCoinbaseInput(parsed) {
  if (!parsed || !Array.isArray(parsed.inputs)) return false;
  for (const inp of parsed.inputs) {
    if (!inp || typeof inp.txid !== 'string') continue;
    if (inp.txid.trim().toLowerCase() === ZERO_TXID && (inp.vout >>> 0) === 0xffffffff) {
      return true;
    }
  }
  return false;
}

function enqueueNonRootInputs(parsed, depth, visited, queue) {
  if (!parsed || !Array.isArray(parsed.inputs)) return;
  for (const inp of parsed.inputs) {
    if (!inp || typeof inp.txid !== 'string') continue;
    const pid = inp.txid.trim().toLowerCase();
    if (!HEX64.test(pid)) continue;
    // Skip coinbase (all-zero txid + 0xffffffff vout) and peg-in inputs.
    if (pid === ZERO_TXID && (inp.vout >>> 0) === 0xffffffff) continue;
    if (inp.isPegin || inp.pegin) continue;
    if (visited.has(pid)) continue;
    visited.add(pid);
    queue.push({ txid: pid, depth });
  }
}

// Recursively (iteratively via BFS) verify that a counterparty's Sequentia lock transaction AND
// every ancestor that could re-enter the mempool during a Bitcoin reorg are final (nLockTime === 0
// and all inputs nSequence >= 0xfffffffe).
//
// opts: {
//   safeAnchorHeight?: number | null,
//   fetchTxHex: (txid: string) => Promise<string | null>,
//   fetchTxAnchor: (txid: string) => Promise<{ confirmed: boolean, anchorHeight: number | null, statusKnown?: boolean } | null>,
//   maxDepth?: number (default 8),
//   maxTxs?: number (default 32),
//   maxLookups?: number (default 32),
//   lockHex?: string,
// }
export async function checkLockChainFinality(txid, opts = {}) {
  if (typeof txid !== 'string' || !HEX64.test(txid.trim())) {
    return { ok: false, unsafe: false, unreadable: true, reason: 'expected txid is invalid' };
  }
  const rootTxid = txid.trim().toLowerCase();
  const {
    safeAnchorHeight = null,
    fetchTxHex,
    fetchTxAnchor,
    maxDepth = 8,
    maxTxs = 32,
    maxLookups = 32,
    lockHex,
  } = opts || {};

  if (typeof fetchTxHex !== 'function') {
    return { ok: false, unsafe: false, unreadable: true, reason: 'fetchTxHex callback is required' };
  }
  if (typeof fetchTxAnchor !== 'function') {
    return { ok: false, unsafe: false, unreadable: true, reason: 'fetchTxAnchor callback is required' };
  }
  if (safeAnchorHeight != null && (typeof safeAnchorHeight !== 'number' || !Number.isFinite(safeAnchorHeight))) {
    return { ok: false, unsafe: false, unreadable: true, reason: 'safeAnchorHeight is invalid' };
  }
  const depthCap = Number.isInteger(maxDepth) && maxDepth >= 0 ? maxDepth : 8;
  const txCap = Number.isInteger(maxTxs) && maxTxs >= 1 ? maxTxs : 32;
  const lookupCap = Number.isInteger(maxLookups) && maxLookups >= 1 ? maxLookups : 32;

  let rootHex = lockHex;
  if (rootHex === undefined) {
    try {
      rootHex = await fetchTxHex(rootTxid);
    } catch (e) {
      return {
        ok: false,
        unsafe: false,
        unreadable: true,
        txid: rootTxid,
        reason: 'could not fetch lock transaction hex: ' + ((e && e.message) || String(e)),
      };
    }
  }
  if (typeof rootHex !== 'string' || !rootHex.trim()) {
    return { ok: false, unsafe: false, unreadable: true, txid: rootTxid, reason: 'lock transaction hex is unavailable' };
  }

  const rootRes = checkLockTxFinality(rootHex, rootTxid);
  if (!rootRes.ok) return rootRes;

  let rootParsed;
  try {
    rootParsed = parseElementsTx(rootHex.trim());
  } catch (e) {
    return {
      ok: false,
      unsafe: false,
      unreadable: true,
      txid: rootTxid,
      reason: 'could not parse lock transaction hex: ' + ((e && e.message) || String(e)),
    };
  }

  const visited = new Set([rootTxid]);
  const queue = [];
  enqueueNonRootInputs(rootParsed, 1, visited, queue);

  let checkedTxs = 1;
  let anchorLookups = 0;
  let head = 0;
  while (head < queue.length) {
    const { txid: parentTxid, depth } = queue[head++];

    if (anchorLookups >= lookupCap) {
      const retryable = safeAnchorHeight == null;
      return {
        ok: false,
        unsafe: !retryable,
        unreadable: retryable,
        txid: parentTxid,
        reason: 'lock ancestor chain exceeds finality lookup limit',
      };
    }
    anchorLookups++;

    let info;
    try {
      info = await fetchTxAnchor(parentTxid);
    } catch (e) {
      return {
        ok: false,
        unsafe: false,
        unreadable: true,
        txid: parentTxid,
        reason: 'could not read anchor status for ancestor ' + parentTxid + ': ' + ((e && e.message) || String(e)),
      };
    }
    if (!info || typeof info !== 'object' || info.statusKnown === false || typeof info.confirmed !== 'boolean') {
      return {
        ok: false,
        unsafe: false,
        unreadable: true,
        txid: parentTxid,
        reason: 'confirmation status is unavailable for ancestor ' + parentTxid,
      };
    }

    if (safeAnchorHeight != null) {
      if (info.confirmed) {
        if (
          typeof info.anchorHeight !== 'number' ||
          !Number.isFinite(info.anchorHeight) ||
          (info.anchorHeight === 0 && info.statusKnown !== true)
        ) {
          return {
            ok: false,
            unsafe: false,
            unreadable: true,
            txid: parentTxid,
            reason: 'anchor height is unavailable for confirmed ancestor ' + parentTxid,
          };
        }
        if (info.anchorHeight < safeAnchorHeight) {
          // Confirmed strictly below the parent-chain reorg boundary: safe to stop walking this branch.
          continue;
        }
      }
    } else if (info.confirmed) {
      // No parent-chain reorg boundary provided: confirmed ancestor terminates this branch.
      continue;
    }

    if (depth > depthCap || checkedTxs >= txCap) {
      const retryable = safeAnchorHeight == null;
      return {
        ok: false,
        unsafe: !retryable,
        unreadable: retryable,
        txid: parentTxid,
        reason: 'lock ancestor chain exceeds finality check limit',
      };
    }
    checkedTxs++;

    let parentHex;
    try {
      parentHex = await fetchTxHex(parentTxid);
    } catch (e) {
      return {
        ok: false,
        unsafe: false,
        unreadable: true,
        txid: parentTxid,
        reason: 'could not fetch ancestor ' + parentTxid + ' hex: ' + ((e && e.message) || String(e)),
      };
    }
    if (typeof parentHex !== 'string' || !parentHex.trim()) {
      return {
        ok: false,
        unsafe: false,
        unreadable: true,
        txid: parentTxid,
        reason: 'ancestor ' + parentTxid + ' hex is unavailable',
      };
    }

    const parentRes = checkLockTxFinality(parentHex, parentTxid);
    if (!parentRes.ok) {
      return {
        ok: false,
        unsafe: !!parentRes.unsafe,
        unreadable: !!parentRes.unreadable,
        txid: parentTxid,
        reason: 'ancestor ' + parentTxid + ': ' + parentRes.reason,
      };
    }

    let parentParsed;
    try {
      parentParsed = parseElementsTx(parentHex.trim());
    } catch (e) {
      return {
        ok: false,
        unsafe: false,
        unreadable: true,
        txid: parentTxid,
        reason: 'could not parse ancestor ' + parentTxid + ' hex: ' + ((e && e.message) || String(e)),
      };
    }
    if (safeAnchorHeight != null && info.confirmed && hasCoinbaseInput(parentParsed)) {
      return {
        ok: false,
        unsafe: true,
        unreadable: false,
        txid: parentTxid,
        reason: 'ancestor ' + parentTxid + ' is a coinbase transaction in the reorg window',
      };
    }
    enqueueNonRootInputs(parentParsed, depth + 1, visited, queue);
  }

  return { ok: true, txid: rootTxid, locktime: 0, inputs: rootRes.inputs, checkedTxs, anchorLookups };
}

// Return true iff a Sequentia/Elements transaction explicitly signals BIP-125 opt-in RBF
// (at least one input carries nSequence < 0xfffffffe). Fails closed (false) on unreadable input
// or non-replaceable transactions (all inputs >= 0xfffffffe, where CPFP applies instead).
export function isTxRbfReplaceable(txHexOrParsed) {
  let tx;
  if (typeof txHexOrParsed === 'string') {
    const hex = txHexOrParsed.trim();
    if (!hex) return false;
    try {
      tx = parseElementsTx(hex);
    } catch {
      return false;
    }
  } else if (txHexOrParsed && typeof txHexOrParsed === 'object') {
    tx = txHexOrParsed;
  } else {
    return false;
  }

  if (!Array.isArray(tx.inputs) || tx.inputs.length === 0) return false;
  let replaceable = false;
  for (let i = 0; i < tx.inputs.length; i++) {
    const inp = tx.inputs[i];
    const rawSeq = inp && inp.sequence;
    if (typeof rawSeq !== 'number' || !Number.isInteger(rawSeq) || rawSeq < 0 || rawSeq > 0xffffffff) {
      return false;
    }
    if ((rawSeq >>> 0) < NON_RBF_SEQUENCE) replaceable = true;
  }
  return replaceable;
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
