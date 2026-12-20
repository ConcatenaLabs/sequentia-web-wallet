// STAKE RECORDS: joining, moving and leaving a staking pool, and unbonding a
// stake, as the chain accepts them.
//
// Every one of these is a transaction over a bare script of the wallet's
// staking key (m/2/0, `Signer.stakerPublicKey()`): the delegation record, the
// staking output and the unbonding output. The wallet's PSET signer does not
// touch them; SWK builds and signs them (`buildDelegationCreateTx`,
// `buildDelegationSpendTx`, `buildUnbondTx`, `buildUnbondClaimTx`). Two rules
// of the chain shape everything here:
//
//  * A delegation record is created by a transaction that spends a coin of its
//    controller. The wallet first pays its own staking key's P2WPKH the
//    record's value and fee (`TxBuilder.addRecordAuthorization`), and the
//    record's transaction spends that coin. Both are broadcast together and
//    mined together. A record paid for by ordinary wallet coins is refused.
//  * A spend of a stake record is signed for the block it will enter, which
//    the chain decides by height (`pos_records_v2_height` in the node's
//    chainparams). So every spend is built against the chain tip, and a spend
//    built without a tip is refused here rather than signed the wrong way.
//  * Every new record (a join's, and the new record of a move) carries a
//    statement signed by the staking key, in an output beside it: the chain
//    refuses a new record without one from its stake-authorization height.
//    SWK signs it for the network's genesis (the wallet checks that against
//    the genesis its explorer serves before signing) and for an expiry height,
//    `STATEMENT_BLOCKS` past the tip. Once the rule is active, every node drops
//    a record not mined by its expiry, with whatever was built on it, and the
//    coin it spent is free again; below that height a waiting record waits
//    like any transaction.
//
// A step is built and signed once, at Confirm, from what its review showed
// (plan*, then execute*), and sent in that same action (sendJoin, sendMove,
// sendLeave). Nothing is kept to be signed or sent later. Where the wallet
// stands is read from the chain and the mempool (stakingState); the one note it
// keeps is the id and expiry of the last record it sent (LAST_RECORD_KEY).
//
// Since the record's transaction spends the staking key's coin and not the
// wallet's, the wallet's own history never contains it. The explorer's
// `/delegation/<controller>` route answers which pool signer holds the key's
// confirmed delegation record at the chain tip, and the wallet verifies that
// record on the chain at the bare delegation script (`sequentiaDelegationScript`)
// and follows it forward along its own spend chain. When an explorer does not
// serve `/delegation/<controller>` (404 or 405), the wallet checks the record
// last read in force, probes the bare delegation script for known pool signers,
// checks confirmed records in the wallet's own transactions, and scans the
// staking key's P2WPKH history newest first.
//
// Everything is injected, so the same code runs in the page and under Node
// against a regtest node (tooling/stake-records-regtest.mjs).
//
// ctx:
//   lwk                 the SWK wasm bindings
//   network             the lwk Network
//   mnemonic()          the seed; throws when the wallet has none
//   stakerPublicKey()   33-byte hex, m/2/0
//   stakerScript()      hex of the P2WPKH of that key
//   esplora(path)       GET on the explorer API, a fetch Response
//   delegation(pubkey)  optional: GET on /delegation/<pubkey> at the explorer origin
//   knownRecord()       optional: { txid, vout } of the record last read in force
//   broadcast(hex)      -> txid; throws with the node's reason on refusal
//   planAuthorization(pubkey, atoms) / signPlannedAuthorization(plan)
//                       the wallet's own payment of `atoms` of the Sequence
//                          token to the key's P2WPKH, built unsigned for the
//                          review, then signed on Confirm (or, without them,
//                          signAuthorization(pubkey, atoms), signed at once)
//   keyCoins()          optional: the wallet's own list of coins at the
//                          staking address, once the kit puts it in the wallet
//   ratesRead           false until this session has read the fee rates
//   tipHeight()         -> the chain tip, 0 when it cannot be read
//   statementBlocks     optional: how many blocks past the tip a statement
//                       stays valid (default STATEMENT_BLOCKS)
//   statementRuleHeight the height from which this network's nodes drop a
//                       waiting record at its statement's expiry (null: not
//                       known, and no time is promised)
//   recordsV2Height     the height record spends sign the second-generation way
//                       from (undefined: SWK's value for the network)
//   feeRate             atoms of the Sequence token per 1000 vbytes
//   walletTxs()         -> [{ txid, hex, height }] the wallet's own transactions
//   hints()             -> groups of pool signer keys worth probing for a
//                          record, tried in order: [[...], [...]]
//   anchorHeightOf(blockHash)  -> the Bitcoin height a Sequentia block anchors to, or null
//   spendAnchorHeight() -> the anchor a claim broadcast now is judged against:
//                          the Bitcoin anchor of the chain tip (the node's
//                          PosUnbondingFailsNextBlock), or null
//   unbondDepth         Bitcoin blocks an unbonding output waits before its claim
//   store               localStorage-alike
//   stakesKey           the store key of the wallet's bonded stakes
//   now()               optional clock

import { explorerScriptHash } from './explorer-script-hash.js';
import { STAKE_WORDS } from './stake-words.js';


// The record's own value. It has to clear the dust floor and then pay the fee
// each time it is re-pointed, so it is sized for a handful of moves rather than
// exactly one. It all comes back when the delegation is reclaimed.
export const RECORD_ATOMS = 100000n;   // 0.001 tSEQ

// Sizes of the transactions SWK builds (vbytes). Create, move and leave are the
// sizes measured at the testnet's heights (a record's creation 370, the larger of
// the two its signature gives; a re-point 413 where the statement's expiry takes
// three bytes; a reclaim 235). Every threshold decided before a transaction is
// built is priced from them: what a join puts in, the least a membership keeps
// (one move), the least coin a join can be finished from. Every Sequentia wallet
// prices these thresholds from the same three sizes, so a phrase's membership
// moves, leaves or finishes alike in each. They are also the first estimate of
// a fee: a review shows the fee at this size, the most a step is built at, and
// Confirm pays it, or (a leave, a take-back, a return) the fee for the size
// built (feeAtMostShown).
export const VBYTES = Object.freeze({ create: 370, move: 413, leave: 235, unbond: 270, claim: 250 });

// A statement is valid for this many blocks past the tip it was made at, the
// node wallet's own default (-posauthexpiry).
export const STATEMENT_BLOCKS = 144;

// What a record must hold, the node wallet's rule (MinDelegationRecordAmount and
// DefaultDelegationRecordAmount in src/wallet/rpc/spend.cpp): every move pays
// its fee out of the record, so after any join or move the record holds at
// least the floor for its output plus the fee of one move at the rate in force,
// and can always pay for its next step. Leaving costs less than moving, so a
// record that can no longer move can always leave. A join puts in that floor
// plus eleven moves' fees, or RECORD_ATOMS, whichever is more. The floor is the
// kit's for a record output, above the node's dust threshold for it.
export const RECORD_DUST = 1000n;
export const JOIN_MOVE_FEES = 11n;
export const moveFee = (ctx) => feeFor(ctx, 'move');
export const minRecordAtoms = (ctx) => RECORD_DUST + moveFee(ctx);
export function joinRecordAtoms(ctx){
  const n = RECORD_DUST + JOIN_MOVE_FEES * moveFee(ctx);
  return n > RECORD_ATOMS ? n : RECORD_ATOMS;
}
// A move the record cannot afford, said in plain words with the way forward.
// Ambra's words: the record keeps enough for one more move, which also covers a leave.
export const MOVE_UNAFFORDABLE = 'Moving now would leave too little with this pool to pay for a move after it. '
  + 'Leave this pool, then join the other one.';

// Leaving pays the wallet's rate when the membership holds enough, otherwise
// what it holds above the floor of the coin that comes back, but never less than
// the network's minimum (floorFeeAtoms: the node's default relay rate, rounded
// as the node rounds it). When
// even that cannot be paid, nothing is signed, and it says so in Ambra's words.
export const FLOOR_RATE = 100;
// The node's minimum, as the node counts it: the reference fee for `vsize` at
// FLOOR_RATE, rounded up, then the tSEQ atoms worth it at tSEQ's published rate
// (`ctx.policyRate`, reference units per 1e8 atoms; 1:1 when not given),
// rounded up. The node values those atoms rounding down, so they are always
// worth the reference fee and never one reference atom short.
const SCALE = 100000000n;
// The least the coin a leave returns may hold: the kit's floor of 1,000 atoms,
// or the node's dust for it at tSEQ's price, whichever is more. The node's dust
// is its dust relay rate (100 reference per 1000 vB) on the output's size plus
// the input that would spend it (an explicit P2WPKH output: 66 + 67 bytes),
// rounded up, then the atoms worth it, rounded up.
const RETURN_DUST_VBYTES = 133;
export function returnFloorAtoms(ctx){
  const dust = floorFeeAtoms(ctx, RETURN_DUST_VBYTES);
  return dust > RECORD_DUST ? dust : RECORD_DUST;
}
export function floorFeeAtoms(ctx, vsize){
  const R = BigInt(Math.trunc(Number(ctx.policyRate ?? 100000000)));
  let ref = (BigInt(FLOOR_RATE) * BigInt(vsize) + 999n) / 1000n;
  if (ref < 1n) ref = 1n;
  return (ref * SCALE + R - 1n) / R;
}
export const LEAVE_UNAFFORDABLE = 'At today\u2019s network fees, leaving this pool costs more than the membership holds. '
  + 'Your stake is not affected and can still be taken back; the membership can be left once fees are lower.';

// ---------------------------------------------------------------- what every step keeps to

// No staking step is built before the page has read the network's fee rates in this
// session: rates kept from an earlier visit can be stale either way,
// and a step built on them is refused by the network or overpays. `ctx.ratesRead` is false until
// the page's first successful read this session.
export const RATES_NOT_READ = 'Today\u2019s network fees have not been read yet, so nothing was built. Nothing was done.';
function requireRates(ctx){
  if (ctx.ratesRead === false){ const e = new Error(RATES_NOT_READ); e.code = 'rates-not-read'; throw e; }
}
// A step runs exactly as its review showed it, or not at all: the coin it named, the amount it
// keeps with the pool, a fee no higher than the one shown. When that can no longer be done (the
// network's fee moved, or a coin it used is gone), nothing is sent and the page shows the review
// again with today's figures.
export const STEP_CHANGED = 'Something changed since this was shown: the network\u2019s fee, or a coin it uses. '
  + 'Nothing was sent. Here it is again with today\u2019s figures.';
function stepChanged(why){ const e = new Error(STEP_CHANGED); e.code = 'step-changed'; e.why = why; throw e; }

// The network's refusal of a step, in plain words: what happened to the coins, and what to do.
// The node's own words never reach the page.
export const REFUSED_FEE = 'The network did not take this step: its fee is less than the network asks for today. '
  + 'Nothing moved; your coins are where they were. Open the step again to see today\u2019s figures.';
export const REFUSED_OTHER = 'The network did not take this step. Nothing moved; your coins are where they were. '
  + 'Try again in a few minutes.';
const FEE_REFUSAL = /min relay fee not met|insufficient fee|rejecting replacement|not enough additional fees|\bdust\b|mempool min fee|insufficient priority/i;
// For a step outside the pool rules (taking a stake back, returning it): the words, chosen by what
// the node answered (answerClass), or null for an answer that is not the node's.
export function refusalWords(e){
  const a = answerClass(e);
  if (a.kind !== 'refused' && a.kind !== 'conflict') return null;
  return FEE_REFUSAL.test(a.words) ? REFUSED_FEE : REFUSED_OTHER;
}

// Settle the fee of a step built by `build(fee)` on the size actually built, never above `most`
// (what its review showed, or less): the wallet's rate on the built size, as the node counts
// that size (no margin), and never under the network's minimum on it. A fee that settles within
// two vbytes over the rate is taken, since a rebuilt signature can be a byte longer or shorter.
// When even `most` is under the minimum, the step has changed: nothing is sent; and when the
// minimum is more than the step can pay at all (`unaffordable(floor)` says so), it is refused.
async function feeAtMostShown(ctx, most, build, unaffordable = () => false){
  most = BigInt(most);
  let fee = most, ok = null;
  for (let attempt = 0; attempt < 3; attempt++){
    const built = await build(fee);
    const vsize = measuredVsize(ctx, built.rawHex);
    const floor = floorFeeAtoms(ctx, vsize);
    if (unaffordable(floor)) refuseUnaffordableLeave();
    if (floor > most) stepChanged('fee');
    let want = feeForSize(ctx, vsize);
    if (want < floor) want = floor;
    if (want > most) want = most;
    if (fee >= floor) ok = { ...built, feeAtoms: fee, vsize };
    if (fee >= want && fee - want <= feeForSize(ctx, 2)) return ok;
    fee = want;
  }
  if (ok) return ok;
  stepChanged('fee');
}
function refuseUnaffordableLeave(){ const e = new Error(LEAVE_UNAFFORDABLE); e.code = 'leave-unaffordable'; throw e; }

function refuseUnaffordableMove(){ const e = new Error(MOVE_UNAFFORDABLE); e.code = 'move-unaffordable'; throw e; }

const now = (ctx) => (ctx.now ? ctx.now() : Date.now());

export function feeFor(ctx, kind){
  return feeForSize(ctx, VBYTES[kind]);
}
export function feeForSize(ctx, vsize){
  const atoms = (BigInt(vsize) * BigInt(ctx.feeRate) + 999n) / 1000n;
  return atoms > 0n ? atoms : 1n;
}

// ---------------------------------------------------------------- sizes

// An Elements transaction read from its serialization (hex): its virtual size
// (weight = stripped size × 3 + total size, rounded up to vbytes, as the node
// counts it for an explicit transaction) and its outputs ({ script, value,
// asset }: value a BigInt and asset display hex when explicit, else null).
// SWK's Transaction has no size accessor, so the wallet reads the bytes itself.
export function parseTx(hex){
  const b = hexBytes(hex);
  let i = 0;
  const need = (n) => { if (i + n > b.length) throw new Error('transaction ends early'); };
  const skip = (n) => { need(n); i += n; };
  const varint = () => {
    need(1); const f = b[i++];
    if (f < 0xfd) return f;
    const n = f === 0xfd ? 2 : f === 0xfe ? 4 : 8;
    need(n); let v = 0;
    for (let k = n - 1; k >= 0; k--) v = v * 256 + b[i + k];
    i += n; return v;
  };
  const bytes = () => { const n = varint(); const at = i; skip(n); return b.subarray(at, at + n); };
  // A confidential value, asset or nonce: null unless explicit.
  const conf = (kind) => {
    need(1); const p = b[i];
    if (p === 0){ skip(1); return null; }
    if (p !== 1){ skip(33); return null; }
    const at = i + 1;
    skip(kind === 'value' ? 9 : 33);
    return b.subarray(at, i);
  };
  skip(4);                             // version
  need(1); const flags = b[i++];
  const nIn = varint();
  const inputs = [];
  for (let k = 0; k < nIn; k++){
    need(32); inputs.push({ txid: toHex(b.subarray(i, i + 32).slice().reverse()) }); skip(32); need(4);
    const n = (b[i] | (b[i + 1] << 8) | (b[i + 2] << 16) | (b[i + 3] << 24)) >>> 0;
    i += 4;
    inputs[k].vout = n & 0x3fffffff;   // the issuance and pegin flags are not part of the index
    bytes(); need(4);                  // scriptSig, sequence
    inputs[k].sequence = (b[i] | (b[i + 1] << 8) | (b[i + 2] << 16) | (b[i + 3] << 24)) >>> 0; i += 4;
    // An issuance: blinding nonce, entropy, amount, inflation keys, and (Sequentia) its denomination byte.
    if (n !== 0xffffffff && (n & 0x80000000)){ skip(64); conf('value'); conf('value'); skip(1); }
  }
  const outputs = [];
  for (let k = varint(); k > 0; k--){
    const asset = conf('asset'), value = conf('value'); conf('nonce');
    const script = bytes();
    outputs.push({
      script: toHex(script),
      value: value ? value.reduce((v, x) => v * 256n + BigInt(x), 0n) : null,   // big-endian
      asset: asset ? toHex(asset.slice().reverse()) : null,
    });
  }
  skip(4);                             // locktime
  const stripped = i;
  if (flags & 1){
    for (let k = 0; k < nIn; k++){
      bytes(); bytes();                // issuance and inflation-keys rangeproofs
      for (let w = varint(); w > 0; w--) bytes();
      for (let w = varint(); w > 0; w--) bytes();
    }
    for (let k = 0; k < outputs.length; k++){ bytes(); bytes(); }   // surjection proof, rangeproof
  }
  if (i !== b.length) throw new Error('transaction has trailing bytes');
  return { vsize: Math.ceil((stripped * 3 + b.length) / 4), inputs, outputs, stripped };
}
export const txVsize = (hex) => parseTx(hex).vsize;
// A transaction's id, read from its bytes: the double SHA-256 of its serialization without
// witnesses (the flag byte zero), byte-reversed, as the node computes it. What a send is checked
// against (R1) is read this way, never taken from the kit's word.
export function txidOf(hex){
  const b = hexBytes(hex);
  const { stripped } = parseTx(hex);
  const nw = b.slice(0, stripped); nw[4] = 0;
  return toHex(sha256(sha256(nw)).reverse());
}
const K256 = Uint32Array.from([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2]);
function sha256(msg){
  const len = msg.length, padded = new Uint8Array(((len + 9 + 63) >> 6) << 6);
  padded.set(msg); padded[len] = 0x80;
  const bits = len * 8, dv = new DataView(padded.buffer);
  dv.setUint32(padded.length - 8, Math.floor(bits / 0x100000000)); dv.setUint32(padded.length - 4, bits >>> 0);
  const H = Uint32Array.from([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]);
  const w = new Uint32Array(64), rotr = (x, n) => (x >>> n) | (x << (32 - n));
  for (let o = 0; o < padded.length; o += 64){
    for (let i = 0; i < 16; i++) w[i] = dv.getUint32(o + i * 4);
    for (let i = 16; i < 64; i++){
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3), s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }
    let [a, b, c, d, e, f, g, h] = H;
    for (let i = 0; i < 64; i++){
      const t1 = (h + (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) + ((e & f) ^ (~e & g)) + K256[i] + w[i]) >>> 0;
      const t2 = ((rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) >>> 0;
      h = g; g = f; f = e; e = (d + t1) >>> 0; d = c; c = b; b = a; a = (t1 + t2) >>> 0;
    }
    H[0] += a; H[1] += b; H[2] += c; H[3] += d; H[4] += e; H[5] += f; H[6] += g; H[7] += h;
  }
  const out = new Uint8Array(32), odv = new DataView(out.buffer);
  for (let i = 0; i < 8; i++) odv.setUint32(i * 4, H[i]);
  return out;
}
// The size a fee is set from: the kit's own measure where it has one (SWK's
// Transaction.vsize(), equal to the node's), else this module's parser.
export function measuredVsize(ctx, hex){
  const T = ctx && ctx.lwk && ctx.lwk.Transaction;
  if (typeof T === 'function' && T.prototype && typeof T.prototype.vsize === 'function'){
    const t = new T(hex);
    try { return Number(t.vsize()); } finally { try { t.free && t.free(); } catch {} }
  }
  return txVsize(hex);
}

const toHex = (u8) => Array.from(u8, (x) => x.toString(16).padStart(2, '0')).join('');
function hexBytes(hex){
  const s = String(hex || '').trim();
  if (!/^([0-9a-f]{2})*$/i.test(s)) throw new Error('not a transaction');
  const out = new Uint8Array(s.length / 2);
  for (let k = 0; k < out.length; k++) out[k] = parseInt(s.substr(k * 2, 2), 16);
  return out;
}

// ---------------------------------------------------------------- statements

const statementBlocks = (ctx) => Number(ctx.statementBlocks ?? STATEMENT_BLOCKS);

// The expiry of a statement made at `tip`.
export function statementExpiry(ctx, tip){
  return Number(tip) + statementBlocks(ctx);
}

// A statement is signed for the genesis SWK takes from the wallet's network.
// One signed for another chain is refused by every node, so the wallet checks
// that the chain its explorer serves is that one before it signs.
export async function checkGenesis(ctx){
  let served = null;
  try { served = (await text(ctx, '/block-height/0')).toLowerCase(); } catch { served = null; }
  if (!/^[0-9a-f]{64}$/.test(served || ''))
    throw new Error('could not read which network the wallet is connected to; try again in a moment');
  const mine = String(ctx.network.genesisBlockHash()).toLowerCase();
  if (served !== mine)
    throw new Error('the wallet is connected to a different network than the one it signs for; reload the page');
}

// Which wasm entry points each feature needs. A wallet deployed against an
// older pkg/ has some of them and not others; offering "join a pool" without
// "leave a pool" would be a one-way door.
export function delegationSupported(lwk){
  return typeof lwk.findDelegationRecords === 'function'
      && typeof lwk.buildDelegationCreateTx === 'function'
      && typeof lwk.buildDelegationSpendTx === 'function'
      && typeof lwk.stakeRecordSigning === 'function'
      && stakingAddressSupported(lwk);
}
// Whether the kit's wallet holds the coins at the staking address (built with
// the staking key, SWK `stakingKeyCoins` and `spendableUtxos`). A kit without
// it ignores the key: those coins are neither counted nor spent, and every join
// would pay again, so staking is refused with it.
export function stakingAddressSupported(lwk){
  const W = lwk && lwk.Wollet && lwk.Wollet.prototype;
  return !!W && typeof W.stakingKeyCoins === 'function' && typeof W.spendableUtxos === 'function';
}

// A pool step's own transactions in a list, by kind: 'record' (creates a record
// of this key: a join's or a move's), 'leave' (spends a record and makes none),
// and 'payment' (one an unconfirmed record spends: a join's payment). History
// never replaces any of them, nor builds a child on a record or a payment: only
// a pool step changes a pool step. A waiting leave may be hurried by a child of
// the coin it returns. A join's payment spends only confirmed coins
// (paymentCoins). `txs`: [{ txid, hex, height }]; `records`: records known
// from elsewhere ({ txid, vout }), such as the one in force; `cache`: a Map kept
// between calls, by txid.
export function recordTxids(lwk, mine, txs, records = [], cache = null){
  const recs = new Set(records.filter(Boolean).map((r) => `${r.txid}:${r.vout}`));
  const read = [];
  for (const t of txs){
    let r = cache && cache.get(t.txid);
    if (!r){
      let found = [], inputs = [];
      try { found = lwk.findDelegationRecords(t.hex, mine) || []; } catch {}
      try { inputs = parseTx(t.hex).inputs; } catch {}
      r = { vouts: found.map((f) => Number(f.vout)), inputs };
      if (cache) cache.set(t.txid, r);
    }
    for (const v of r.vouts) recs.add(`${t.txid}:${v}`);
    read.push({ t, r });
  }
  const out = new Map();
  for (const { t, r } of read){
    if (r.vouts.length) out.set(t.txid, 'record');
    else if (r.inputs.some((i) => recs.has(`${i.txid}:${i.vout}`))) out.set(t.txid, 'leave');
  }
  for (const { t, r } of read)
    if (out.get(t.txid) === 'record' && t.height == null)
      for (const i of r.inputs) if (!out.has(i.txid)) out.set(i.txid, 'payment');
  return out;
}
export function unbondingSupported(lwk){
  return typeof lwk.buildUnbondTx === 'function'
      && typeof lwk.buildUnbondClaimTx === 'function'
      && typeof lwk.sequentiaUnbondScript === 'function'
      && typeof lwk.sequentiaStakeScript === 'function'
      && typeof lwk.unbondFeeCap === 'function'
      && typeof lwk.stakeRecordSigning === 'function';
}

// The chain tip a record spend is built against. Unknown is refused: the
// signature a record spend needs depends on the height of the block it enters,
// and guessing it wrong produces a transaction no block will take.
export async function chainTip(ctx){
  let tip = 0;
  try { tip = Number(await ctx.tipHeight()) || 0; } catch { tip = 0; }
  if (!Number.isInteger(tip) || tip <= 0)
    throw new Error('could not read the chain tip, and a staking transaction is signed for the height it enters at; try again in a moment');
  return tip;
}

// The signature the next block wants, in SWK's words ("legacy" | "segwitV0").
export function signingFor(ctx, tip){
  return ctx.lwk.stakeRecordSigning(ctx.network, tip, ctx.recordsV2Height ?? undefined);
}

// Build a record spend for the next block and make sure it still is: the tip
// is read again after building, and if a block arrived that moved the chain
// across the height where the signature changes, it is built again. A spend
// built for one side of that height is refused on the other.
export async function signedForNextBlock(ctx, build){
  for (let attempt = 0; attempt < 3; attempt++){
    const tip = await chainTip(ctx);
    const built = build(tip);
    const want = signingFor(ctx, tip);
    if (built.signing !== want)
      throw new Error(`the wallet built a ${built.signing} signature where the chain wants ${want}; refusing to broadcast it`);
    const after = await chainTip(ctx);
    if (signingFor(ctx, after) === built.signing) return built;
  }
  throw new Error('the chain is crossing the height where staking signatures change; try again in a minute');
}

async function json(ctx, path){
  const r = await ctx.esplora(path);
  if (r.status === 404) return null;
  if (!r.ok) throw new Error(`explorer ${path}: HTTP ${r.status}`);
  return r.json();
}
async function text(ctx, path){
  const r = await ctx.esplora(path);
  if (!r.ok) throw new Error(`explorer ${path}: HTTP ${r.status}`);
  return (await r.text()).trim();
}

function readStore(ctx, key, fallback){
  try { const s = ctx.store.getItem(key); return s ? JSON.parse(s) : fallback; } catch { return fallback; }
}
function writeStore(ctx, key, value){
  if (value == null) ctx.store.removeItem(key);
  else ctx.store.setItem(key, JSON.stringify(value));
}

// The explorer is asked by explorerScriptHash (explorer-script-hash.js says why the reversed form
// must never be used: here it would read as "you are not delegating", the worst possible wrong
// answer for a feature whose whole promise is that you can always leave).

// ---------------------------------------------------------------- finding

const HEX64 = /^[0-9a-f]{64}$/;
const PUB33 = /^0[23][0-9a-f]{64}$/;
const TXID_SAFE = /^[0-9a-z]+$/;
const SEQDEL_SCRIPT = /^0653455144454c7521(0[23][0-9a-f]{64})7521(0[23][0-9a-f]{64})ac$/i;

// Pages of the staking address's P2WPKH history read at most in the fallback
// scan (25 confirmed transactions each, 1,000 confirmed transactions in all).
// Reaching this cap throws HISTORY_TOO_LONG rather than claiming no pool.
export const KEY_HISTORY_PAGES = 40;

// Steps followed forward along one membership at most (a join and its moves).
// Reaching this cap throws HISTORY_TOO_LONG rather than claiming no pool.
export const MEMBERSHIP_HOPS = 1000;

export const HISTORY_TOO_LONG = 'This wallet\u2019s staking history is too long to read here.';

// The explorer's origin derived from its Esplora API base: trailing slashes and
// a trailing `/api` segment stripped (`https://sequentiatestnet.com/api` ->
// `https://sequentiatestnet.com`).
export function explorerOrigin(esploraUrl){
  return String(esploraUrl || '').replace(/\/+$/, '').replace(/\/api$/, '').replace(/\/+$/, '');
}

// Parse a bare delegation output script (`OP_PUSHBYTES_6 "SEQDEL" OP_DROP
// <33-byte signer> OP_DROP <33-byte controller> OP_CHECKSIG`), returning the
// 66-hex lowercase signer when its controller is `mine`, else null.
function parseDelegationOutputScript(ctx, spk, mine){
  if (typeof spk !== 'string' || !spk.length) return null;
  if (ctx.lwk && typeof ctx.lwk.parseDelegationScript === 'function'){
    let p = null;
    try { p = ctx.lwk.parseDelegationScript(spk); } catch { p = null; }
    if (!p || String(p.controller || '').toLowerCase() !== mine) return null;
    const sg = String(p.signer || '').toLowerCase();
    return PUB33.test(sg) ? sg : null;
  }
  const m = SEQDEL_SCRIPT.exec(spk);
  if (m && m[2].toLowerCase() === mine) return m[1].toLowerCase();
  if (spk.length === 134 && spk.slice(2, 68).toLowerCase() === mine){
    const sg = spk.slice(68).toLowerCase();
    if (PUB33.test(sg)){
      try { if (String(ctx.lwk.sequentiaDelegationScript(mine, sg)).toLowerCase() === spk.toLowerCase()) return sg; } catch {}
    }
  }
  return null;
}

// The block height named by an explorer transaction object, or null when it is
// unconfirmed. Any missing or malformed status throws.
function blockHeightOf(tx){
  const st = tx && typeof tx === 'object' ? tx.status : null;
  if (!st || typeof st !== 'object' || typeof st.confirmed !== 'boolean')
    throw new Error('a transaction with no readable status');
  if (!st.confirmed) return null;
  const h = st.block_height;
  if (!Number.isInteger(h) || h < 0)
    throw new Error('a transaction in a block with no height');
  return h;
}

// Fetch `/tx/<txid>` JSON, returning null on 404 and validating `v.txid === txid`.
async function txJson(ctx, txid){
  if (typeof txid !== 'string' || !TXID_SAFE.test(txid))
    throw new Error('invalid transaction id');
  const r = await ctx.esplora(`/tx/${txid}`);
  if (r.status === 404) return null;
  if (!r.ok) throw new Error(`explorer /tx/${txid}: HTTP ${r.status}`);
  const v = await r.json();
  if (!v || typeof v !== 'object' || Array.isArray(v) || v.txid !== txid)
    throw new Error(`the explorer\u2019s answer for ${txid} is not that transaction`);
  return v;
}

// Who spends `txid:vout` according to `/tx/<txid>/outspend/<vout>`: spender txid
// or null when unspent. Malformed answers throw.
async function spenderOf(ctx, txid, vout){
  const r = await ctx.esplora(`/tx/${txid}/outspend/${vout}`);
  if (!r.ok) throw new Error(`explorer /tx/${txid}/outspend/${vout}: HTTP ${r.status}`);
  const v = await r.json();
  if (!v || typeof v !== 'object' || typeof v.spent !== 'boolean')
    throw new Error(`the explorer\u2019s answer for ${txid}:${vout} says nothing of its spender`);
  if (!v.spent) return null;
  if (typeof v.txid !== 'string' || !TXID_SAFE.test(v.txid))
    throw new Error(`the explorer names no spender of ${txid}:${vout}`);
  return v.txid;
}

function spendsOutpoint(tx, txid, vout){
  return Array.isArray(tx.vin) && tx.vin.some((i) => i && i.txid === txid && Number(i.vout) === Number(vout));
}

function spendsFromScript(tx, spk){
  return Array.isArray(tx.vin) && tx.vin.some((v) => v && !v.is_coinbase && v.prevout && v.prevout.scriptpubkey === spk);
}

// Records of `mine` in an explorer transaction object `tx`. Reads explicit
// outputs directly from `tx.vout` when present, falling back to `/tx/<id>/hex`
// only for test stubs that omit `vout`.
async function recordsInTx(ctx, tx, mine, fallbackStart = null){
  if (!tx || typeof tx.txid !== 'string' || !TXID_SAFE.test(tx.txid)) return [];
  const height = (tx.status && typeof tx.status.confirmed === 'boolean') ? blockHeightOf(tx) : null;
  if (Array.isArray(tx.vout) && tx.vout.length > 0){
    const found = [];
    for (let vout = 0; vout < tx.vout.length; vout++){
      const out = tx.vout[vout];
      if (!out || typeof out !== 'object') continue;
      const signer = parseDelegationOutputScript(ctx, out.scriptpubkey, mine);
      if (!signer) continue;
      if (out.value == null && typeof out.valuecommitment === 'string' && out.valuecommitment.length) continue;
      if (!Number.isSafeInteger(out.value) || out.value < 0)
        throw new Error('a delegation output has an unreadable value');
      found.push({ txid: tx.txid, vout, signer, atoms: BigInt(out.value), confirmed: height != null, height });
    }
    return found;
  }
  const r = await ctx.esplora(`/tx/${tx.txid}/hex`);
  if (r.status === 404 && fallbackStart && fallbackStart.fromUtxo && (!ctx.lwk || typeof ctx.lwk.parseDelegationScript !== 'function')){
    return [{ txid: tx.txid, vout: Number(fallbackStart.vout), signer: fallbackStart.signer,
              atoms: BigInt(fallbackStart.atoms), confirmed: height != null, height }];
  }
  if (!r.ok) throw new Error(`explorer /tx/${tx.txid}/hex: HTTP ${r.status}`);
  const hex = (await r.text()).trim();
  const list = ctx.lwk.findDelegationRecords(hex, mine) || [];
  return list.map((f) => ({
    txid: tx.txid, vout: Number(f.vout), signer: String(f.signer).toLowerCase(),
    atoms: BigInt(f.value), confirmed: height != null, height,
  }));
}

// Records of `mine` spent by `tx`, read from its inputs' previous outputs.
function recordsSpentBy(ctx, tx, mine){
  const out = [];
  for (const i of (tx && Array.isArray(tx.vin) ? tx.vin : [])){
    if (!i || i.is_coinbase || typeof i.txid !== 'string' || !TXID_SAFE.test(i.txid) || !Number.isInteger(i.vout) || i.vout < 0) continue;
    const prev = i.prevout;
    if (!prev || typeof prev !== 'object') continue;
    const signer = parseDelegationOutputScript(ctx, prev.scriptpubkey, mine);
    if (!signer) continue;
    if (prev.value == null && typeof prev.valuecommitment === 'string' && prev.valuecommitment.length) continue;
    if (!Number.isSafeInteger(prev.value) || prev.value < 0)
      throw new Error('a spent delegation output has an unreadable value');
    out.push({ txid: i.txid, vout: i.vout, signer, atoms: BigInt(prev.value), confirmed: false });
  }
  return out;
}

function parseScripthashUtxos(list){
  if (!Array.isArray(list)) throw new Error('the explorer\u2019s coin list is not a list');
  const out = [];
  for (const u of list){
    if (!u || typeof u !== 'object') throw new Error('a coin in the explorer\u2019s list is not an object');
    if (typeof u.txid !== 'string' || !HEX64.test(u.txid))
      throw new Error('a coin in the explorer\u2019s list has an invalid txid');
    if (!Number.isInteger(u.vout) || u.vout < 0)
      throw new Error('a coin in the explorer\u2019s list has no vout');
    if (!Number.isSafeInteger(u.value) || u.value < 0)
      throw new Error('a coin in the explorer\u2019s list has no value');
    const st = u.status;
    if (!st || typeof st !== 'object' || typeof st.confirmed !== 'boolean')
      throw new Error('a coin in the explorer\u2019s list has no confirmed status');
    let height = null;
    if (st.confirmed){
      if (!Number.isInteger(st.block_height) || st.block_height < 0)
        throw new Error('a confirmed coin in the explorer\u2019s list has no block height');
      height = st.block_height;
    }
    out.push({ txid: u.txid, vout: u.vout, atoms: BigInt(u.value), height });
  }
  return out;
}

async function scripthashUtxos(ctx, sh){
  const r = await ctx.esplora(`/scripthash/${sh}/utxo`);
  if (!r.ok) throw new Error(`explorer /scripthash/${sh}/utxo: HTTP ${r.status}`);
  return parseScripthashUtxos(await r.json());
}

async function rawHistoryPage(ctx, path){
  const r = await ctx.esplora(path);
  if (!r.ok) throw new Error(`explorer ${path}: HTTP ${r.status}`);
  const txs = await r.json();
  if (!Array.isArray(txs)) throw new Error('the explorer\u2019s history is not a list');
  let unconfirmed = 0;
  for (const tx of txs){
    if (!tx || typeof tx !== 'object' || typeof tx.txid !== 'string' || !TXID_SAFE.test(tx.txid))
      throw new Error('a transaction in the history has no valid id');
    if (blockHeightOf(tx) == null) unconfirmed++;
  }
  return { txs, unconfirmed };
}

async function chainTipSnapshot(ctx){
  const hash = await text(ctx, '/blocks/tip/hash');
  if (!HEX64.test(hash)) throw new Error('the explorer\u2019s tip hash is invalid');
  const heightRaw = await text(ctx, '/blocks/tip/height');
  if (!/^\d+$/.test(heightRaw)) throw new Error('the explorer\u2019s tip height is not a number');
  const height = Number(heightRaw);
  if (!Number.isSafeInteger(height) || height < 0) throw new Error('the explorer\u2019s tip height is invalid');
  return { hash, height };
}

async function verifyBlockHashAt(ctx, height, expectedHash){
  const served = (await text(ctx, `/block-height/${height}`)).toLowerCase();
  if (served !== String(expectedHash).toLowerCase())
    throw new Error('the explorer\u2019s delegation map names a replaced block');
}

function parseDelegationAnswer(v, mine, lwk = null){
  if (!v || typeof v !== 'object' || Array.isArray(v))
    throw new Error('the explorer\u2019s delegation answer is not an object');
  if (v.controller !== mine)
    throw new Error(`the explorer\u2019s delegation answer is not for ${mine}`);
  const tip = v.tip;
  if (!tip || typeof tip !== 'object' || Array.isArray(tip))
    throw new Error('the explorer\u2019s delegation answer has no tip');
  if (!Number.isInteger(tip.height) || tip.height < 0)
    throw new Error('the explorer\u2019s delegation answer has no tip height');
  if (typeof tip.hash !== 'string' || !HEX64.test(tip.hash))
    throw new Error('the explorer\u2019s delegation answer has no tip hash');
  if ('age_s' in v && v.age_s !== undefined && (!Number.isInteger(v.age_s) || v.age_s < 0))
    throw new Error('the explorer\u2019s delegation answer has an unreadable age');
  if (!('signer' in v))
    throw new Error('the explorer\u2019s delegation answer has no signer field');
  let signer = null;
  if (v.signer !== null){
    if (typeof v.signer !== 'string' || !PUB33.test(v.signer))
      throw new Error('the explorer\u2019s delegation answer has an invalid signer key');
    // Verify the compressed key decodes as a valid secp256k1 delegation pubkey when SWK is loaded.
    if (lwk && typeof lwk.sequentiaDelegationScript === 'function'){
      lwk.sequentiaDelegationScript(v.signer, v.signer);
    }
    signer = v.signer;
  }
  return { signer, tipHeight: tip.height, tipHash: tip.hash };
}

async function delegationAtOrigin(ctx, mine){
  if (typeof ctx.delegation !== 'function') return { route: 'absent' };
  const r = await ctx.delegation(mine);
  if (!r || typeof r.status !== 'number') throw new Error('explorer /delegation gave no response');
  if (r.status === 404 || r.status === 405) return { route: 'absent' };
  if (r.status !== 200) throw new Error(`explorer /delegation/${mine}: HTTP ${r.status}`);
  const v = await r.json();
  return { route: 'answered', answer: parseDelegationAnswer(v, mine, ctx.lwk || null) };
}

// Follow one confirmed membership forward from `start` along its spend chain
// (up to MEMBERSHIP_HOPS, cycle-safe). Unconfirmed spends are followed to the
// mempool tip while keeping the confirmed record as `record`. Spender 404 or
// an uncorroborated spender always throws.
async function membershipFrom(ctx, mine, start){
  const tx = await txJson(ctx, start.txid);
  if (!tx) return { kind: 'not-in-block' };
  if (blockHeightOf(tx) == null) return { kind: 'not-in-block' };
  const recs = await recordsInTx(ctx, tx, mine, start);
  const hit = recs.find((r) => Number(r.vout) === Number(start.vout));
  if (!hit) return { kind: 'not-in-block' };
  let rec = { txid: hit.txid, vout: Number(hit.vout), signer: hit.signer, atoms: BigInt(hit.atoms), confirmed: true };
  const visited = new Set([`${rec.txid}:${rec.vout}`]);
  let mempoolCur = null;
  let mempoolSpend = null;
  for (let hop = 0; hop < MEMBERSHIP_HOPS; hop++){
    const cur = mempoolCur || rec;
    const spender = await spenderOf(ctx, cur.txid, cur.vout);
    if (!spender) return { kind: 'in-force', record: rec, mempoolSpend };
    const stx = await txJson(ctx, spender);
    if (!stx)
      throw new Error(`the explorer named spender ${spender} for ${cur.txid}:${cur.vout} but returned 404`);
    if (!spendsOutpoint(stx, cur.txid, cur.vout))
      throw new Error(`the transaction named as the spender does not spend ${cur.txid}:${cur.vout}`);
    const sh = blockHeightOf(stx);
    const next = (await recordsInTx(ctx, stx, mine))[0] || null;
    if (sh == null){
      if (next){
        const key = `${next.txid}:${next.vout}`;
        if (visited.has(key)) throw new Error(`the explorer\u2019s spend chain loops at ${key}`);
        visited.add(key);
        const mrec = { txid: next.txid, vout: Number(next.vout), signer: next.signer, atoms: BigInt(next.atoms), confirmed: false };
        mempoolSpend = { txid: spender, record: mrec };
        mempoolCur = mrec;
      } else {
        return { kind: 'in-force', record: rec, mempoolSpend: { txid: spender, record: null } };
      }
    } else {
      mempoolCur = null;
      mempoolSpend = null;
      if (next){
        const key = `${next.txid}:${next.vout}`;
        if (visited.has(key)) throw new Error(`the explorer\u2019s spend chain loops at ${key}`);
        visited.add(key);
        rec = { txid: next.txid, vout: Number(next.vout), signer: next.signer, atoms: BigInt(next.atoms), confirmed: true };
      } else {
        return { kind: 'ended', height: sh };
      }
    }
  }
  throw new Error(HISTORY_TOO_LONG);
}

// Follow a waiting record forward along any unconfirmed moves in the mempool:
// returns the unspent waiting record at the tip, or null if spent by a block
// or an unconfirmed leave.
async function unspentWaitingTip(ctx, mine, start){
  let cur = start;
  const visited = new Set([`${cur.txid}:${cur.vout}`]);
  for (let hop = 0; hop < MEMBERSHIP_HOPS; hop++){
    const spender = await spenderOf(ctx, cur.txid, cur.vout);
    if (!spender) return cur;
    const stx = await txJson(ctx, spender);
    if (!stx)
      throw new Error(`the explorer named spender ${spender} for ${cur.txid}:${cur.vout} but returned 404`);
    if (!spendsOutpoint(stx, cur.txid, cur.vout))
      throw new Error(`the transaction named as the spender does not spend ${cur.txid}:${cur.vout}`);
    if (blockHeightOf(stx) != null) return null;
    const next = (await recordsInTx(ctx, stx, mine))[0] || null;
    if (!next) return null;
    const key = `${next.txid}:${next.vout}`;
    if (visited.has(key)) throw new Error(`the explorer\u2019s spend chain loops at ${key}`);
    visited.add(key);
    cur = { txid: next.txid, vout: Number(next.vout), signer: next.signer, atoms: BigInt(next.atoms), confirmed: false };
  }
  throw new Error(HISTORY_TOO_LONG);
}

// Scan the staking key's P2WPKH confirmed history newest-first down to
// `minHeight` (inclusive; null scans the whole history up to KEY_HISTORY_PAGES),
// finishing every transaction at `endedHeight` before stopping so same-block
// Join1 -> Leave1 -> Join2 finds Join2, and corroborating page anchors and the
// pre-page-1 tip snapshot across page boundaries before every multi-page return.
async function scanKeyHistoryForLive(ctx, mine, p2wpkhSpk, p2wpkhSh, firstPage, minHeight, tipBefore, follow){
  let page = firstPage;
  let pages = 1;
  let endedHeight = null;
  let prevAnchor = null;

  const verifyPaging = async () => {
    if (prevAnchor){
      const ltx = await txJson(ctx, prevAnchor.txid);
      if (!ltx) throw new Error(`history page anchor ${prevAnchor.txid} vanished`);
      if (blockHeightOf(ltx) !== prevAnchor.height)
        throw new Error(`history page anchor ${prevAnchor.txid} moved out of its block`);
      if (prevAnchor.blockHash != null && (!ltx.status || ltx.status.block_hash !== prevAnchor.blockHash))
        throw new Error(`history page anchor ${prevAnchor.txid} changed block`);
    }
    const nowTip = await chainTipSnapshot(ctx);
    if (nowTip.hash !== tipBefore.hash || nowTip.height !== tipBefore.height)
      throw new Error('the chain tip changed across history pages');
  };

  for (;;){
    let lastConfirmed = null;
    let confirmedCount = 0;
    let stopCleanly = false;
    for (const tx of page){
      const txH = blockHeightOf(tx);
      if (txH == null) continue;
      confirmedCount++;
      const bhash = tx.status && typeof tx.status.block_hash === 'string' ? tx.status.block_hash : null;
      lastConfirmed = { txid: tx.txid, height: txH, blockHash: bhash };
      if ((minHeight != null && txH < minHeight) || (endedHeight != null && txH < endedHeight)){
        stopCleanly = true;
        break;
      }
      if ((!Array.isArray(tx.vout) || tx.vout.length === 0) && !spendsFromScript(tx, p2wpkhSpk)) continue;
      for (const join of await recordsInTx(ctx, tx, mine)){
        const m = await follow(join);
        if (!m) continue;
        if (m.kind === 'in-force'){
          if (pages > 1) await verifyPaging();
          return { record: m.record, mempoolSpend: m.mempoolSpend };
        }
        if (m.kind === 'ended'){
          endedHeight = endedHeight == null ? txH : Math.max(endedHeight, txH);
        } else if (m.kind === 'not-in-block'){
          throw new Error('the explorer\u2019s history and its transaction disagree');
        }
      }
    }
    if (stopCleanly || confirmedCount < 25){
      if (pages > 1) await verifyPaging();
      return null;
    }
    if (pages >= KEY_HISTORY_PAGES) throw new Error(HISTORY_TOO_LONG);
    if (!lastConfirmed) throw new Error('a history page with no transaction in a block');
    const next = await rawHistoryPage(ctx, `/scripthash/${p2wpkhSh}/txs/chain/${lastConfirmed.txid}`);
    prevAnchor = lastConfirmed;
    page = next.txs;
    pages++;
  }
}

function readKnownHint(ctx){
  if (typeof ctx.knownRecord !== 'function') return null;
  let k = null;
  try { k = ctx.knownRecord(); } catch { k = null; }
  if (!k || typeof k !== 'object') return null;
  if (typeof k.txid !== 'string' || !TXID_SAFE.test(k.txid) || !Number.isInteger(k.vout) || k.vout < 0) return null;
  return { txid: k.txid, vout: k.vout, atoms: 0n, signer: '', confirmed: false };
}

function flattenProbeSigners(ctx){
  const seen = new Set(), out = [];
  const groups = typeof ctx.hints === 'function' ? (ctx.hints() || []) : [];
  for (const g of groups){
    for (const sg of (Array.isArray(g) ? g : [])){
      const s = String(sg || '').toLowerCase();
      if (PUB33.test(s) && !seen.has(s)){ seen.add(s); out.push(s); }
    }
  }
  return out;
}

// Determine where `mine` stands:
//  * Primary lookup via `ctx.delegation(mine)` (`GET /delegation/<controller>`):
//    verifies the named `signer` on-chain via `/scripthash/<sh>/utxo` (and
//    `/scripthash/<sh>/txs` when an unconfirmed Move/Leave hides the confirmed
//    UTXO or a Leave confirmed past `tip.height`), followed forward via
//    `membershipFrom`. Once `live` is verified, waiting-join discovery on
//    `P2WPKH(mine)` is best-effort so long payout histories, 50+ unconfirmed
//    dust transactions, or a broken P2WPKH `/txs` page never block Move or Leave.
//  * Fallback (`ctx.delegation` absent or answering 404/405):
//    known record hint -> `hints()` probes -> newest confirmed in `walletTxs` ->
//    `P2WPKH(mine)` confirmed history newest-first (`KEY_HISTORY_PAGES = 40`).
// Any 5xx, malformed answer, disagreement between explorer endpoints, spender
// 404, or cap reached throws rather than claiming the wallet is in no pool.
async function findWhereItStands(ctx, { needWaiting = false, mine: mineArg = null } = {}){
  const mine = String(mineArg != null ? mineArg : ctx.stakerPublicKey()).toLowerCase();
  if (!PUB33.test(mine)) throw new Error('controller must be a 33-byte compressed public key');

  const waiting = [];
  const noteWaiting = (r) => {
    if (!waiting.some((w) => w.txid === r.txid && Number(w.vout) === Number(r.vout)))
      waiting.push({ txid: r.txid, vout: Number(r.vout), signer: r.signer, atoms: BigInt(r.atoms), confirmed: false });
  };

  let ownCache = null;
  const loadOwn = async () => {
    if (ownCache) return ownCache;
    const own = [];
    for (const t of (ctx.walletTxs ? ctx.walletTxs() : []) || []){
      if (!t || typeof t.hex !== 'string' || !t.hex.length) continue;
      const found = ctx.lwk.findDelegationRecords(t.hex, mine) || [];
      if (!found.length) continue;
      let h = Number.isInteger(t.height) && t.height >= 0 ? t.height : null;
      if (h == null){
        const etx = await txJson(ctx, t.txid);
        if (!etx) continue;
        if (etx.status && typeof etx.status.confirmed === 'boolean') h = blockHeightOf(etx);
      }
      for (const f of found){
        const rec = { txid: t.txid, vout: Number(f.vout), signer: String(f.signer).toLowerCase(), atoms: BigInt(f.value), confirmed: h != null };
        if (h != null) own.push({ height: h, record: rec });
        else noteWaiting(rec);
      }
    }
    own.sort((a, b) => b.height - a.height);
    ownCache = own;
    return own;
  };

  let live = null;
  const tried = new Map();
  const follow = async (start) => {
    const key = `${start.txid}:${Number(start.vout)}`;
    if (tried.has(key)){
      const prev = tried.get(key);
      return prev.kind === 'not-in-block' ? prev : null;
    }
    const res = await membershipFrom(ctx, mine, start);
    tried.set(key, res);
    return res;
  };

  const p2wpkhSpk = ctx.stakerScript();
  const p2wpkhSh = await explorerScriptHash(p2wpkhSpk);
  let p2wpkhCache = null;
  const loadP2wpkhFirst = async () => {
    if (p2wpkhCache) return p2wpkhCache;
    const fetched = await rawHistoryPage(ctx, `/scripthash/${p2wpkhSh}/txs`);
    for (const tx of fetched.txs){
      if (blockHeightOf(tx) == null){
        if ((!Array.isArray(tx.vout) || tx.vout.length === 0) && !spendsFromScript(tx, p2wpkhSpk)) continue;
        for (const r of await recordsInTx(ctx, tx, mine)) noteWaiting(r);
      }
    }
    p2wpkhCache = fetched;
    return fetched;
  };
  const tryBestEffortWaiting = async () => {
    if (!needWaiting) return;
    try { await loadP2wpkhFirst(); } catch {}
  };

  const known = readKnownHint(ctx);
  const del = await delegationAtOrigin(ctx, mine);

  if (del.route === 'answered'){
    const ans = del.answer;
    if (ans.signer !== null){
      const spk = ctx.lwk.sequentiaDelegationScript(mine, ans.signer);
      const sh = await explorerScriptHash(spk);
      let endedAt = null;
      for (const u of await scripthashUtxos(ctx, sh)){
        const rec = { txid: u.txid, vout: u.vout, atoms: u.atoms, signer: ans.signer, confirmed: u.height != null, fromUtxo: true };
        if (u.height != null){
          const m = await follow(rec);
          if (!m) continue;
          if (m.kind === 'in-force'){ live = { record: m.record, mempoolSpend: m.mempoolSpend }; break; }
          if (m.kind === 'ended') endedAt = endedAt == null ? m.height : Math.max(endedAt, m.height);
          else if (m.kind === 'not-in-block') throw new Error('the explorer\u2019s coin list and its transaction disagree');
        } else {
          noteWaiting(rec);
        }
      }
      if (!live && endedAt == null){
        const { txs } = await rawHistoryPage(ctx, `/scripthash/${sh}/txs`);
        let topEndedH = null;
        scriptTxs: for (const tx of txs){
          const txH = blockHeightOf(tx);
          if (txH == null){
            for (const r of await recordsInTx(ctx, tx, mine)) noteWaiting(r);
          } else {
            if (topEndedH != null && txH < topEndedH) break;
            for (const r of await recordsInTx(ctx, tx, mine)){
              const m = await follow(r);
              if (!m) continue;
              if (m.kind === 'in-force'){ live = { record: m.record, mempoolSpend: m.mempoolSpend }; break scriptTxs; }
              if (m.kind === 'ended'){
                endedAt = endedAt == null ? m.height : Math.max(endedAt, m.height);
                topEndedH = topEndedH == null ? txH : Math.max(topEndedH, txH);
              } else if (m.kind === 'not-in-block'){
                throw new Error('the explorer\u2019s history and its transaction disagree');
              }
            }
          }
        }
      }
      if (!live){
        if (endedAt == null || endedAt <= ans.tipHeight)
          throw new Error(`the explorer\u2019s delegation map and its index disagree at block ${ans.tipHeight}`);
        await verifyBlockHashAt(ctx, ans.tipHeight, ans.tipHash);
        if (known){
          const m = await follow(known);
          if (m && m.kind === 'in-force') live = { record: m.record, mempoolSpend: m.mempoolSpend };
        }
        if (!live){
          for (const { height, record } of await loadOwn()){
            if (height < endedAt) break;
            const m = await follow(record);
            if (m && m.kind === 'in-force'){ live = { record: m.record, mempoolSpend: m.mempoolSpend }; break; }
          }
        }
        if (!live){
          const tipBefore = await chainTipSnapshot(ctx);
          const first = await loadP2wpkhFirst();
          live = await scanKeyHistoryForLive(ctx, mine, p2wpkhSpk, p2wpkhSh, first.txs, endedAt, tipBefore, follow);
          if (!live && first.unconfirmed >= 50)
            throw new Error('the staking address has too many transactions waiting to read them all');
        } else {
          await tryBestEffortWaiting();
        }
      } else {
        await tryBestEffortWaiting();
      }
    } else {
      await verifyBlockHashAt(ctx, ans.tipHeight, ans.tipHash);
      if (known){
        const m = await follow(known);
        if (m && m.kind === 'in-force') live = { record: m.record, mempoolSpend: m.mempoolSpend };
      }
      if (!live){
        for (const { height, record } of await loadOwn()){
          if (height <= ans.tipHeight) break;
          const m = await follow(record);
          if (m && m.kind === 'in-force'){ live = { record: m.record, mempoolSpend: m.mempoolSpend }; break; }
        }
      }
      if (!live){
        const tipBefore = await chainTipSnapshot(ctx);
        const first = await loadP2wpkhFirst();
        live = await scanKeyHistoryForLive(ctx, mine, p2wpkhSpk, p2wpkhSh, first.txs, ans.tipHeight + 1, tipBefore, follow);
        if (!live && first.unconfirmed >= 50)
          throw new Error('the staking address has too many transactions waiting to read them all');
      } else {
        await tryBestEffortWaiting();
      }
    }
  } else {
    // 1. The record this session last read in force.
    if (known){
      const m = await follow(known);
      if (m && m.kind === 'in-force') live = { record: m.record, mempoolSpend: m.mempoolSpend };
    }
    // 2. Probes of known pool signers.
    if (!live){
      probes: for (const signerHex of flattenProbeSigners(ctx)){
        let spk;
        try { spk = ctx.lwk.sequentiaDelegationScript(mine, signerHex); } catch { continue; }
        const sh = await explorerScriptHash(spk);
        for (const u of await scripthashUtxos(ctx, sh)){
          const rec = { txid: u.txid, vout: u.vout, atoms: u.atoms, signer: signerHex, confirmed: u.height != null, fromUtxo: true };
          let starts;
          if (u.height != null){
            starts = [rec];
          } else {
            const tx = await txJson(ctx, u.txid);
            if (!tx) throw new Error('a waiting record the explorer does not hold');
            noteWaiting(rec);
            starts = recordsSpentBy(ctx, tx, mine);
          }
          for (const start of starts){
            const m = await follow(start);
            if (!m) continue;
            if (m.kind === 'in-force'){ live = { record: m.record, mempoolSpend: m.mempoolSpend }; break probes; }
            if (u.height != null && m.kind === 'not-in-block')
              throw new Error('the explorer\u2019s coin list and its transaction disagree');
          }
        }
      }
    }
    // 3. The newest confirmed record(s) in the wallet's own transactions.
    if (!live){
      const own = await loadOwn();
      if (own.length){
        const topH = own[0].height;
        for (const { height, record } of own){
          if (height < topH) break;
          const m = await follow(record);
          if (m && m.kind === 'in-force'){ live = { record: m.record, mempoolSpend: m.mempoolSpend }; break; }
        }
      }
    }
    // 4. The staking address's P2WPKH history newest-first.
    if (!live){
      const tipBefore = await chainTipSnapshot(ctx);
      const first = await loadP2wpkhFirst();
      live = await scanKeyHistoryForLive(ctx, mine, p2wpkhSpk, p2wpkhSh, first.txs, null, tipBefore, follow);
      if (!live && first.unconfirmed >= 50)
        throw new Error('the staking address has too many transactions waiting to read them all');
    } else {
      await tryBestEffortWaiting();
    }
  }

  if (!needWaiting){
    return { live, waiting: [], p2wpkhFirstPage: p2wpkhCache ? p2wpkhCache.txs : null };
  }
  const still = [];
  const isSameAs = (a, b) => !!a && !!b && a.txid === b.txid && Number(a.vout) === Number(b.vout);
  const liveRec = live ? live.record : null;
  const moveRec = live && live.mempoolSpend ? live.mempoolSpend.record : null;
  for (const r of waiting){
    if (isSameAs(liveRec, r) || isSameAs(moveRec, r)) continue;
    let tipRec = null;
    try {
      tipRec = await unspentWaitingTip(ctx, mine, r);
    } catch (e) {
      if (live) continue;
      throw e;
    }
    if (!tipRec || isSameAs(liveRec, tipRec) || isSameAs(moveRec, tipRec)) continue;
    if (!still.some((w) => isSameAs(w, tipRec))) still.push(tipRec);
  }
  return { live, waiting: still, p2wpkhFirstPage: p2wpkhCache ? p2wpkhCache.txs : null };
}

function isNoWalletKeyError(e){
  return !!(e && (e.code === 'NO_WALLET' || /\bno wallet\b/i.test(String(e.message || ''))));
}

// Find this wallet's confirmed delegation record in force:
// `{ txid, vout, atoms, signer, confirmed: true }` (with `leaving` or `moving`
// noted when an unconfirmed spend is in the mempool), or null when no record is
// in force or the wallet has no staking key. Fails closed on any lookup,
// validation, or explorer-consistency error so a failed read is never taken for
// "not in a pool".
export async function findDelegation(ctx, _opts = {}){
  if (!ctx || typeof ctx.stakerPublicKey !== 'function') return null;
  let mine;
  try { mine = ctx.stakerPublicKey(); } catch (e) {
    if (isNoWalletKeyError(e)) return null;
    throw e;
  }
  if (mine == null || mine === '') return null;
  const { live } = await findWhereItStands(ctx, { needWaiting: false, mine });
  if (!live) return null;
  const out = { ...live.record, confirmed: true };
  if (live.mempoolSpend){
    if (live.mempoolSpend.record) out.moving = { ...live.mempoolSpend.record };
    else out.leaving = live.mempoolSpend.txid;
  }
  return out;
}

// ---------------------------------------------------------------- stakes

// The two locks a Sequentia wallet has bonded with, both the network's shortest
// as consensus judges them (43,200 slots of 30 seconds, 15 days): a time-based
// CSV of 2,532 units of 512 seconds, ceil(43,200 × 30 / 512), which this wallet
// and Ambra bond with, and a height-based CSV of 43,200 blocks, which consensus
// counts in 30-second slots but lasts about 30 days at a block a minute, and
// which this wallet bonded with before. A stake of this wallet's key under
// either is found, shown and taken back here, whichever wallet made it.
export const HEIGHT_CSV = 43200;
export const TIME_CSV = (1 << 22) | 2532;
export const STAKE_CSVS = [HEIGHT_CSV, TIME_CSV];
const CSV_TIME_FLAG = 1 << 22;
const CSV_MASK = 0xffff;
export const isTimeCsv = (csv) => (Number(csv) & CSV_TIME_FLAG) !== 0;
/// What a time-based lock waits, in seconds.
export const csvSeconds = (csv) => (Number(csv) & CSV_MASK) * 512;

// The stakes of this wallet's key that the chain holds, for a browser that remembers none
// of them: a restore from the phrase, or the same phrase in another browser. The page
// keeps its stakes in its own storage, which a restore starts without, so its Stake tab
// said "No stakes yet" with the coins locked. They are the explorer's unspent outputs at
// the staking script of the wallet's key and `csv`, and at the key's unbonding script, an
// unbonding output leading back through its transaction to the stake it came from.
// Answers entries in the shape the page keeps ({ pubkey, csv, txid, atoms, time }, txid
// the bond's). A stake already claimed back is not found: nothing is left to do with it.
export async function findStakes(ctx, csv){
  let mine;
  try { mine = ctx.stakerPublicKey(); } catch { return []; }
  if (mine == null || mine === '') return [];
  const at = (st) => (st && st.confirmed && st.block_time) ? st.block_time * 1000 : Date.now();
  const out = new Map();
  const stakeSpk = ctx.lwk.sequentiaStakeScript(mine, csv);
  for (const u of (await json(ctx, `/scripthash/${await explorerScriptHash(stakeSpk)}/utxo`)) || [])
    if (!out.has(u.txid)) out.set(u.txid, { pubkey: mine, csv, txid: u.txid, atoms: String(u.value), time: at(u.status) });
  const unbondSpk = ctx.lwk.sequentiaUnbondScript(mine);
  for (const u of (await json(ctx, `/scripthash/${await explorerScriptHash(unbondSpk)}/utxo`)) || []){
    const tx = await json(ctx, `/tx/${u.txid}`);
    const vin = ((tx && tx.vin) || []).find(v => v.prevout && v.prevout.scriptpubkey === stakeSpk);
    if (!vin || out.has(vin.txid)) continue;
    const bond = await json(ctx, `/tx/${vin.txid}/status`);
    out.set(vin.txid, { pubkey: mine, csv, txid: vin.txid, atoms: String(vin.prevout.value), time: at(bond) });
  }
  return [...out.values()];
}

// ---------------------------------------------------------------- joining

// The record's transaction spending a coin of the staking key (output `coinVout`
// of `coinTxHex`, or its first such coin), with a statement made at `tip`,
// paying `fee`. The record holds what the coin holds less the fee, so the
// transaction has no change.
function buildCreate(ctx, { coinTxHex, coinVout, coinAtoms, signer, tip, fee }){
  const record = BigInt(coinAtoms) - BigInt(fee);
  if (record < minRecordAtoms(ctx)) throw new Error(JOIN_COIN_SHORT);
  const built = ctx.lwk.buildDelegationCreateTx({
    mnemonic: ctx.mnemonic(),
    coinTxHex,
    ...(coinVout != null ? { coinVout } : {}),
    signer,
    recordValue: record.toString(),
    feeAtoms: fee.toString(),
    locktime: tip,
    tipHeight: tip,
    expiryHeight: statementExpiry(ctx, tip),
  }, ctx.network);
  if (built.changeValue !== '0') throw new Error('the coin set aside for joining holds more than the record and its fee');
  noStatementRefused(built);
  return built;
}
// A kit that answers no expiry signs no statement: its record is refused by
// every node from the chain's stake-authorization height, so it is not sent.
function noStatementRefused(built){
  if (built.expiryHeight == null)
    throw new Error('this wallet build cannot sign for staking pools any more; reload the page to update it');
}

// ---------------------------------------------------------------- the staking address's coins

// The coins at the wallet's staking address (the staking key's P2WPKH) that can
// fund a record: the Sequence token, explicit, spendable now (a block reward
// once mature), whatever put them there: a join that did not finish, a pool's
// payout, anyone's payment. They are the wallet's own coins: the kit's wallet,
// built with the staking key, counts them in its balance, spends them in an
// ordinary send and lists them (`ctx.keyCoins`, from `Wollet.stakingKeyCoins()`).
// Answers [{ txid, vout, atoms, confirmed }], smallest first.
export async function stakingAddressCoins(ctx){
  const coins = typeof ctx.keyCoins === 'function' ? (await ctx.keyCoins()) || [] : [];
  return coins.slice().sort((a, b) => (a.atoms < b.atoms ? -1 : a.atoms > b.atoms ? 1 : 0));
}

// The coin a join spends at the staking address, when one is there: the
// smallest confirmed coin that holds at least a full join (what a join puts in
// plus the record's fee) and at most twice that. A record is funded only by a
// confirmed coin, or by the coin its own join's payment makes. A coin below a
// full join is never used
// either, so what is kept with the pool is a full join or more. A larger coin,
// such as a pool's payout, is not locked into a record: the join then pays an
// exact coin from the balance, which may itself spend that larger coin. Null:
// the join pays first, and its record spends the coin that payment makes.
// Which coin it is does not concern the person: the review shows the pool, what
// is kept with it and the fees.
export async function keyCoinFor(ctx){
  const full = joinRecordAtoms(ctx) + feeFor(ctx, 'create');
  return (await stakingAddressCoins(ctx)).find((c) => c.confirmed && c.atoms >= full && c.atoms <= 2n * full) || null;
}

// The coins a join's payment may spend: confirmed, explicit coins of the stake's
// asset, largest first; the payment takes the fewest of them that cover it and
// its fee. A join moves nothing but the stake's asset, so no other asset is
// spent and no change comes back blinded, and it spends no unconfirmed coin.
// `coins`: [{ asset, explicit, height, atoms }], `height` null
// while unconfirmed.
export function paymentCoins(coins, policyHex){
  return coins.filter((c) => c.height != null && c.explicit && c.asset === policyHex)
    .sort((a, b) => (BigInt(b.atoms) > BigInt(a.atoms) ? 1 : BigInt(b.atoms) < BigInt(a.atoms) ? -1 : 0));
}
// A join's payment that the coins it may spend cannot build: the kit's own
// refusal ("Insufficient funds: missing N units …", after every such coin was
// handed to it), turned into what the join needs in all: those coins and the
// missing part (`need`, null when the kit gave no figure). No fixed margin
// decides it. Code 'join-short'.
export function joinShortError(kitError, tried){
  const m = /missing (\d+) units/i.exec(String(kitError?.message ?? kitError));
  const e = new Error(String(kitError?.message ?? kitError ?? 'Insufficient funds'));
  e.code = 'join-short';
  e.need = m ? BigInt(tried) + BigInt(m[1]) : null;
  e.cause = kitError;
  return e;
}
// Where the stake's asset a join needs is, when the coins a payment may spend do
// not cover it: 'arriving' when the rest is in coins not in a block yet,
// 'confidential' when part of it is in confidential coins, 'short' when the
// wallet does not hold it on the chain at all, null when the payment's coins
// cover it. `coins` as for paymentCoins.
export function joinCoinsShort(coins, policyHex, need){
  const sum = (f) => coins.filter((c) => c.asset === policyHex && f(c)).reduce((t, c) => t + BigInt(c.atoms), 0n);
  const ready = sum((c) => c.height != null && c.explicit);
  if (ready >= need) return null;
  const arriving = sum((c) => c.height == null && c.explicit), hidden = sum((c) => !c.explicit);
  if (ready + arriving >= need) return 'arriving';
  if (ready + arriving + hidden >= need) return 'confidential';
  return 'short';
}

// ---------------------------------------------------------------- joining: review, then sign once

// A join, worked out without signing anything: what its review shows. With
// `keyCoin` (keyCoinFor), that coin is spent and nothing is paid; otherwise the
// wallet pays its staking address the record and the record's fee, in a
// payment `ctx.planAuthorization` builds unsigned. The record's fee is priced
// at the shared size (VBYTES.create), the most it is built at, and is what the
// record's transaction pays, so what is kept with the pool is what the review
// shows.
// With `family` (stakingState's `family`, rows 6 to 9), a join again, built from the family's
// coins (R3): its record coin when the family's payment can be read or it had none, spent by the
// record alone when what it holds less the record's fee still pays for a move after it, else by a
// new payment together with other coins; and when the family's payment can be read nowhere, a new
// payment that spends every coin the noted one spent, and more only if today's figures need more.
// `ctx.planAuthorization(pubkey, atoms, { must })` builds a payment that spends every `must` coin.
// With `families` (stakingState's, every live join family) beside `family`: when more than one is
// live, a join again spends a coin of EACH (R3 applied to every family), so whichever record is mined,
// every other is dead: their coins, all in one new payment. When the wallet cannot build that payment,
// nothing is built, and the refusal says so with the way out (code 'families-apart').
export async function planJoin(ctx, target, { keyCoin, family, families } = {}){
  requireRates(ctx);
  target = String(target || '').trim().toLowerCase();
  if (!/^0[23][0-9a-f]{64}$/.test(target)) throw new Error(BAD_POOL_KEY);
  const controller = ctx.stakerPublicKey();
  if (target === controller) throw new Error('that is your own staking key; delegating to yourself is what already happens with no pool at all');
  const createFee = feeFor(ctx, 'create');
  let must = null, free = family ? family.txids : [];
  if (family && families && families.length > 1){
    const apart = () => stepError(STAKE_WORDS.joinFamiliesApart, 'families-apart');
    if (!ctx.planAuthorization || families.some((f) => !f.source)) apart();
    must = families.flatMap((f) => (f.source.coin ? [f.source.coin] : f.source.payIns)).map((c) => ({ txid: c.txid, vout: Number(c.vout) }));
    free = [...new Set(families.flatMap((f) => f.txids))];
    const recordAtoms = joinRecordAtoms(ctx);
    let payment;
    try { payment = await ctx.planAuthorization(controller, recordAtoms + createFee, { must, free }); } catch { apart(); }
    if (!must.every((c) => (payment.inputs || []).some((i) => i.txid === c.txid && Number(i.vout) === c.vout))) apart();
    return { kind: 'join', signer: target, recordAtoms, createFee, payment, keyCoin: null, family: family.id, must, familyTxids: free };
  }
  if (family){
    const src = family.source;
    if (!src) stepError(STAKE_WORDS.joinNotFamily, 'not-family');
    if (src.coin){
      const recordAtoms = BigInt(src.coin.atoms) - createFee;
      if (recordAtoms >= minRecordAtoms(ctx))
        return { kind: 'join', signer: target, recordAtoms, createFee, payment: null, family: family.id,
                 keyCoin: { txid: src.coin.txid, vout: Number(src.coin.vout), atoms: BigInt(src.coin.atoms) } };
      must = [{ txid: src.coin.txid, vout: Number(src.coin.vout) }];
    } else must = src.payIns.map((c) => ({ txid: c.txid, vout: Number(c.vout) }));
    if (!ctx.planAuthorization) stepError(STAKE_WORDS.joinNotFamily, 'not-family');
  } else if (keyCoin){
    const recordAtoms = BigInt(keyCoin.atoms) - createFee;
    if (recordAtoms < minRecordAtoms(ctx)) throw new Error('what this join would put with the pool could not pay for leaving it; nothing was sent');
    return { kind: 'join', signer: target, recordAtoms, createFee, payment: null,
             keyCoin: { txid: keyCoin.txid, vout: Number(keyCoin.vout), atoms: BigInt(keyCoin.atoms) } };
  }
  const recordAtoms = joinRecordAtoms(ctx);
  // A context without an unsigned build (the regtest tools) signs its payment on Confirm only.
  const payment = ctx.planAuthorization
    ? await ctx.planAuthorization(controller, recordAtoms + createFee, must ? { must, free } : undefined)
    : { atoms: recordAtoms + createFee, fee: null };
  if (must && !must.every((c) => (payment.inputs || []).some((i) => i.txid === c.txid && Number(i.vout) === c.vout)))
    stepError(STAKE_WORDS.joinNotFamily, 'not-family');
  return { kind: 'join', signer: target, recordAtoms, createFee, payment, keyCoin: null,
           ...(family ? { family: family.id, must, familyTxids: family.txids } : {}) };
}
export const BAD_POOL_KEY = 'Pick a pool above, or paste a pool\u2019s key.';

// A planned join, signed now (on Confirm): the payment, when there is one, and
// the record that spends its coin, both signed before either is sent. Checked
// against the plan: the coin it named is the coin used, the record holds what
// was shown, and no fee is higher than shown and none under the network's
// minimum on the built size. Otherwise nothing is sent and the step has
// changed (code 'step-changed'). Sends nothing (sendJoin does).
export async function executeJoin(ctx, plan){
  requireRates(ctx);
  await checkGenesis(ctx);
  const tip = await chainTip(ctx);
  const enough = (fee, vsize) => fee >= floorFeeAtoms(ctx, vsize);
  if (plan.keyCoin){
    const c = plan.keyCoin;
    const os = await json(ctx, `/tx/${c.txid}/outspend/${c.vout}`);
    if (os && os.spent) stepChanged('coin');
    const coinTxHex = await text(ctx, `/tx/${c.txid}/hex`);
    const built = buildCreate(ctx, { coinTxHex, coinVout: c.vout, coinAtoms: c.atoms, signer: plan.signer, tip, fee: plan.createFee });
    const vsize = measuredVsize(ctx, built.rawHex);
    if (!enough(plan.createFee, vsize)) stepChanged('fee');
    return { signer: plan.signer, authHex: null, authTxid: c.txid, authFee: null, coinVout: c.vout,
             coinAtoms: c.atoms, keyCoin: true,
             createHex: built.rawHex, createTxid: built.txid, recordAtoms: BigInt(built.recordValue),
             createFee: plan.createFee, createVsize: vsize, expiry: built.expiryHeight };
  }
  const coinAtoms = plan.recordAtoms + plan.createFee;
  for (const c of plan.must || []){
    const os = await json(ctx, `/tx/${c.txid}/outspend/${c.vout}`);
    if (!os) throw new Error('no answer for a coin this join spends');
    if (os.spent && ((os.status && os.status.confirmed) || !(plan.familyTxids || []).includes(os.txid))) stepChanged('coin');
  }
  const auth = ctx.signPlannedAuthorization
    ? await ctx.signPlannedAuthorization(plan.payment)          // refuses (step-changed) when its coins are gone
    : await ctx.signAuthorization(ctx.stakerPublicKey(), coinAtoms);
  if (plan.payment.fee != null && (auth.fee == null || BigInt(auth.fee) !== BigInt(plan.payment.fee))) stepChanged('fee');
  if (auth.fee != null && !enough(BigInt(auth.fee), measuredVsize(ctx, auth.hex))) stepChanged('fee');
  const built = buildCreate(ctx, { coinTxHex: auth.hex, coinAtoms, signer: plan.signer, tip, fee: plan.createFee });
  const vsize = measuredVsize(ctx, built.rawHex);
  if (!enough(plan.createFee, vsize)) stepChanged('fee');
  if (BigInt(built.recordValue) !== plan.recordAtoms) stepChanged('record');
  return { signer: plan.signer, authHex: auth.hex, authTxid: auth.txid, authFee: auth.fee ?? null,
           coinAtoms, keyCoin: false,
           createHex: built.rawHex, createTxid: built.txid, recordAtoms: BigInt(built.recordValue),
           createFee: plan.createFee, createVsize: vsize, expiry: built.expiryHeight };
}
// Both at once, for what has no review between them (the regtest tools).
export async function prepareJoin(ctx, target, opts = {}){
  return executeJoin(ctx, await planJoin(ctx, target, opts));
}

// ---------------------------------------------------------------- sending, and what is kept

// The notes (the rule's R1 and R2). Before a pool step is sent, the wallet writes a note of it,
// whole, and reads it back; if that fails, nothing is sent. A note: { txid (the record's, or the
// leave's), kind: 'join' | 'move' | 'leave', signer (the pool it goes to, or leaves), at (the tip it
// was sent at), expiry, spends (the coin the transaction spends), pay (a join's payment, or null),
// payIns (every coin that payment spends), family (the first note of its family) }. What is sent is
// checked against it first: the ids and the coins are read from the signed bytes (txidOf, parseTx).
// A note is kept until a BLOCK ends it: its transaction in a block, or every coin it could be funded
// from gone (its coin spent by another transaction in a block; or, while its payment is in no block,
// one of the payment's coins spent so). That is read again at every reading, so a replaced block
// makes it live again (`ended` is only what the last reading found). Nothing else ends a note: not
// an answer from the node, not an expiry, not its age. Notes that share a coin are one family; a
// family stays live while any of its notes is, and once every one is ended it is pruned
// RECORD_MAX_EXPIRY_BLOCKS after the block that ended the last. A note holds nothing that can be
// signed or sent; losing it changes no coin.
export const LAST_RECORD_KEY = 'swk.sequentia.lastRecord';
// What the page says once, a list under the staking key: { kind: 'used', txid } (a join family
// ended because its coins went to another transaction of this wallet; txid names the family), and
// { kind: 'earlier', txid } (a join an earlier version of the wallet kept: said only once the chain
// shows its record neither mined nor waiting, and discarded for good once it is seen mined).
export const NOTICE_KEY = 'swk.sequentia.stakeNotice';
// How long an ended family is kept after the block that ended it, in blocks: a replaced block can
// undo an ending, and this is the kit's ceiling for a statement's expiry (SWK
// sequentia_stake_records.rs RECORD_STATEMENT_MAX_EXPIRY_BLOCKS).
export const RECORD_MAX_EXPIRY_BLOCKS = 10080;
// The notes beside the newest one, as an earlier build kept them (read once, then kept in
// NOTES_KEY with the rest).
export const EARLIER_RECORDS_KEY = 'swk.sequentia.earlierRecords';
// Every note, newest first, in one stored value: written in one write, so a write that fails
// leaves the notes as they were.
export const NOTES_KEY = 'swk.sequentia.stakeNotes';
// The once-sentences a reading withdrew (their ending was undone), for the host to take
// (takeWithdrawn): a reading the module makes for itself inside a send reaches the host this way.
export const WITHDRAWN_KEY = 'swk.sequentia.stakeWithdrawn';
// The sentence the node's answer to a send adds, until a reading at a later block (answerSentence).
export const ANSWER_KEY = 'swk.sequentia.stakeAnswer';
function requireStakerKey(ctx){
  const k = ctx.stakerPublicKey();
  if (k == null || k === ''){
    const e = new Error('no wallet');
    e.code = 'NO_WALLET';
    throw e;
  }
  return k;
}
const noteKey = (ctx) => `${LAST_RECORD_KEY}.${requireStakerKey(ctx)}`;
const notesKey = (ctx) => `${NOTES_KEY}.${requireStakerKey(ctx)}`;
const earlierKey = (ctx) => `${EARLIER_RECORDS_KEY}.${requireStakerKey(ctx)}`;
const noticeKey = (ctx) => `${NOTICE_KEY}.${requireStakerKey(ctx)}`;
const withdrawnKey = (ctx) => `${WITHDRAWN_KEY}.${requireStakerKey(ctx)}`;
const answerKey = (ctx) => `${ANSWER_KEY}.${requireStakerKey(ctx)}`;
// What "Remove this wallet" clears for a staking key.
export function forgetStakeNotes(store, stakerPublicKey){
  for (const k of [NOTES_KEY, LAST_RECORD_KEY, EARLIER_RECORDS_KEY, NOTICE_KEY, `${NOTICE_KEY}.given`, WITHDRAWN_KEY, ANSWER_KEY])
    try { store.removeItem(`${k}.${stakerPublicKey}`); } catch {}
}
const validCoin = (c) => !!c && HEX64.test(String(c.txid)) && Number.isInteger(c.vout) && c.vout >= 0;
// A note as R1 writes it. One that does not name its coin cannot be checked against anything, and
// is not kept.
function validNote(n){
  return !!n && typeof n === 'object' && HEX64.test(String(n.txid)) && Number.isInteger(n.at) && n.at >= 0
    && (n.kind === 'join' || n.kind === 'move' || n.kind === 'leave')
    && (n.expiry == null || (Number.isInteger(n.expiry) && n.expiry > 0))
    && validCoin(n.spends)
    && (n.pay == null || HEX64.test(String(n.pay)))
    && Array.isArray(n.payIns ?? []) && (n.payIns ?? []).every(validCoin)
    && (n.ended == null || (typeof n.ended === 'object' && (n.ended.by === 'record' || n.ended.by === 'spender') && HEX64.test(String(n.ended.txid))));
}
// Every note for this key, newest first. Notes that cannot be read (a value that is not JSON, or an
// element that is not a note) throw: they are kept as they are, and the reading says it could not
// read where the wallet stands, rather than writing over them. Notes an earlier build kept under
// two values are read from them while NOTES_KEY holds none.
export const NOTES_UNREADABLE = 'the notes kept for this wallet\u2019s pool steps cannot be read';
function readNotes(ctx){
  const raw = ctx.store.getItem(notesKey(ctx));
  let list;
  if (raw != null){
    try { list = JSON.parse(raw); } catch { throw new Error(NOTES_UNREADABLE); }
    if (!Array.isArray(list)) throw new Error(NOTES_UNREADABLE);
  } else {
    list = [];
    for (const k of [noteKey(ctx), earlierKey(ctx)]){
      const r = ctx.store.getItem(k);
      if (r == null) continue;
      let v; try { v = JSON.parse(r); } catch { throw new Error(NOTES_UNREADABLE); }
      list.push(...(Array.isArray(v) ? v : [v]));
    }
  }
  if (!list.every(validNote)) throw new Error(NOTES_UNREADABLE);
  const out = [];
  for (const n of list) if (!out.some((o) => o.txid === n.txid)) out.push(n);
  return out;
}
// Every note is kept: none is dropped to make room. One write; the two values an earlier build kept
// are removed only after it.
function writeNotes(ctx, notes){
  ctx.store.setItem(notesKey(ctx), JSON.stringify(notes));
  for (const k of [noteKey(ctx), earlierKey(ctx)]) try { ctx.store.removeItem(k); } catch {}
}
function updateNote(ctx, txid, f){
  const notes = readNotes(ctx);
  const i = notes.findIndex((n) => n.txid === txid);
  if (i < 0) return false;
  const v = f(notes[i]);
  if (v == null) notes.splice(i, 1); else notes[i] = v;
  writeNotes(ctx, notes);
  return true;
}
// R1: the note written whole before anything is sent, and read back; otherwise nothing is sent.
function writeNoteChecked(ctx, note){
  // The same step again (the same transaction, rebuilt byte for byte): its note is already written.
  let had = null;
  try { had = readNotes(ctx).find((n) => n.txid === note.txid) || null; } catch { had = null; }
  if (had && ck(had.spends) === ck(note.spends) && (had.pay ?? null) === (note.pay ?? null)) return;
  let back = null;
  try {
    writeNotes(ctx, [note, ...readNotes(ctx).filter((n) => n.txid !== note.txid)]);
    back = readNotes(ctx).find((n) => n.txid === note.txid) || null;
  } catch { back = null; }
  if (!back || JSON.stringify(back) !== JSON.stringify(note)) stepError(STAKE_WORDS.noteFailed, 'note-failed');
}
function stepError(text, code){ const e = new Error(text); e.code = code; throw e; }
function addNotice(ctx, notice){
  const list = readStore(ctx, noticeKey(ctx), []);
  const all = Array.isArray(list) ? list : [];
  if (!all.some((n) => n && n.kind === notice.kind && (n.txid ?? null) === (notice.txid ?? null))) all.push(notice);
  writeStore(ctx, noticeKey(ctx), all);
}
// What earlier versions of this wallet kept to finish a join later. Dropped at
// the first start (dropLegacyJoin): any coin such a join left at the staking
// address is the wallet's like any other.
const LEGACY_KEYS = ['swk.sequentia.pendingDelegation', 'swk.sequentia.retiredJoin'];
export function dropLegacyJoin(ctx){
  requireStakerKey(ctx);
  let found = false, txid = null;
  for (const k of LEGACY_KEYS){
    const v = readStore(ctx, k, null);
    if (v == null) continue;
    found = true;
    txid = txid || (v && (v.createTxid || v.replaces)) || null;
    writeStore(ctx, k, null);
  }
  if (found) addNotice(ctx, { kind: 'earlier', txid: /^[0-9a-f]{64}$/.test(String(txid)) ? txid : null });
  return found;
}
// The notices ready to be said, each taken once: 'used' at once, 'earlier' once a reading has
// shown its record neither mined nor waiting (stakingState marks it `ready`).
export function takeNotice(ctx){
  const list = readStore(ctx, noticeKey(ctx), []);
  if (!Array.isArray(list) || !list.length) return [];
  const ready = list.filter((n) => n && (n.kind === 'used' || (n.kind === 'earlier' && n.ready)));
  const rest = list.filter((n) => n && n.kind === 'earlier' && !n.ready);
  writeStore(ctx, noticeKey(ctx), rest.length ? rest : null);
  return ready;
}
// The families whose once-sentence a reading withdrew since the host last took them, each taken once.
export function takeWithdrawn(ctx){
  const list = readStore(ctx, withdrawnKey(ctx), []);
  writeStore(ctx, withdrawnKey(ctx), null);
  return Array.isArray(list) ? list.filter((t) => HEX64.test(String(t))) : [];
}
// A once-sentence belongs to the ending that gave it: when that ending is undone it is withdrawn,
// whether the host has taken it yet or not.
function withdrawNotice(ctx, txid, settled){
  // Carried by this reading first, so the host has it even when the store refuses what follows.
  if (!settled.withdrawn.includes(txid)) settled.withdrawn.push(txid);
  const list = readStore(ctx, noticeKey(ctx), []);
  if (Array.isArray(list)){
    const rest = list.filter((n) => !(n && n.kind === 'used' && n.txid === txid));
    if (rest.length !== list.length) writeStore(ctx, noticeKey(ctx), rest.length ? rest : null);
  }
  const w = readStore(ctx, withdrawnKey(ctx), []);
  const all = Array.isArray(w) ? w : [];
  if (!all.includes(txid)){ all.push(txid); writeStore(ctx, withdrawnKey(ctx), all); }
}

// The transactions every live note names (its own and its payment): the page keeps them in its
// replay of its sends, and never says of one that the network dropped it. None when the notes
// cannot be read.
export function liveNoteTxids(ctx){
  try { return readNotes(ctx).filter((n) => !n.ended).flatMap((n) => [n.txid, n.pay].filter(Boolean)); } catch { return []; }
}

// Said when no pool step is offered in the state read: a step waits, or this wallet is in a pool.
export const STEP_WAITS = 'A step with a pool is already waiting for the network, or this wallet is in a pool now. '
  + 'Nothing was sent.';
function refuseNotNow(){ stepError(STEP_WAITS, 'not-now'); }

// ---------------------------------------------------------------- families (R2, R3)

const ck = (c) => `${c.txid}:${Number(c.vout)}`;
// The coins a note's step spends, each with the transaction that spends it: its record (or move,
// or leave) its own coin, its payment the payment's coins.
const spentBy = (n) => [[ck(n.spends), n.txid || 'record'], ...(n.payIns || []).map((c) => [ck(c), n.pay])];
// Those, and, for every payment of these notes whose output they spend (a transaction is mined only
// after the payment it spends), that payment's coins, spent by that payment. -> Map coin -> spenders.
function expandSpends(pairs, notes){
  const out = new Map();
  const add = (k, by) => { if (!out.has(k)) out.set(k, new Set()); const had = out.get(k).has(by); out.get(k).add(by); return !had; };
  for (const [k, by] of pairs) add(k, by);
  for (let grew = true; grew;){
    grew = false;
    for (const n of notes){
      if (!n.pay || ![...out.keys()].some((k) => k.startsWith(n.pay + ':'))) continue;
      for (const c of n.payIns || []) if (add(ck(c), n.pay)) grew = true;
    }
  }
  return out;
}
// Whether two such sets spend one coin by two different transactions: then at most one of them
// can ever be in a block. Two that reach a coin through the same payment do not conflict over it.
function conflicts(a, b){
  for (const [k, sa] of a){ const sb = b.get(k); if (sb) for (const x of sa) for (const y of sb) if (x !== y) return true; }
  return false;
}
// R3: a new join (a note, as R1 writes it) conflicts with every earlier record of the family, over
// a coin they both spend, directly or through the payment they spend, so at most one of them can
// ever be in a block.
export function familyAllows(note, notes){
  const a = expandSpends(spentBy(note), notes);
  return notes.every((n) => conflicts(a, expandSpends(spentBy(n), notes)));
}
// The coins a note's step could be funded from (its own coin, its payment's coins).
const noteCoins = (n) => [ck(n.spends), ...(n.payIns || []).map(ck)];
// The notes in families: notes whose steps conflict over a coin are one (transitively), newest
// first within each, the families in the order of their newest note.
function familiesOf(notes){
  const parent = notes.map((_, i) => i);
  const find = (i) => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  const sets = notes.map((n) => expandSpends(spentBy(n), notes));
  for (let i = 0; i < notes.length; i++) for (let j = 0; j < i; j++) if (conflicts(sets[i], sets[j])) parent[find(i)] = find(j);
  const groups = new Map();
  notes.forEach((n, i) => { const r = find(i); if (!groups.has(r)) groups.set(r, []); groups.get(r).push(n); });
  return [...groups.values()].map((list) => ({ notes: list, id: (list[list.length - 1].txid || list[list.length - 1].pay),
    kind: list[0].kind === 'join' ? 'join' : 'step' }));
}

// ---------------------------------------------------------------- the node's answer

// What a send was answered, for the one sentence said after it (R4, R5); it never changes a note.
// This network's explorer passes on the last line of the node's own error, with no code (its
// server sends through the node's client); an explorer that passes the error on whole says
// "sendrawtransaction RPC error <code>: <words>". Classes: 'conflict' (the node holds an earlier
// step that uses the same coins, or this one pays too little to replace it), 'refused' (the node's
// codes -26, -25 and -22, or its own words for a refusal), 'held' (already known to the network:
// -27, or already in its mempool or a block), 'unknown' (no answer, or an answer not the node's).
const CODED = /RPC error:? (-?\d+): ?([\s\S]*)$/;
const HELD_WORDS = /already in (?:the )?(?:block ?chain|mempool|utxo set)|txn-already-(?:in-mempool|known)/i;
// The node's refusals of a transaction that conflicts with one it holds (validation.cpp
// PreChecks and ReplacementChecks, policy/rbf.cpp): a conflict with one that does not signal, a
// replacement paying no higher a rate, or less than it evicts plus its own relay, one evicting too
// many, one adding an unconfirmed input. Each line starts with its reason.
const CONFLICT_WORDS = /^(?:txn-mempool-conflict|bip125-replacement-disallowed|insufficient fee|too many potential replacements|replacement-adds-unconfirmed)\b|rejecting replacement|not enough additional fees/i;
const NODE_WORDS = /^(?:bad-|txn-|bip125-|non-mandatory-|mandatory-|min relay fee|mempool min fee|insufficient fee|rejecting replacement|not enough additional fees|replacement-adds-unconfirmed|too many potential replacements|too-long-mempool-chain|non-final|non-BIP68-final|dust|tx-size|version|scriptpubkey|scriptsig|multi-op-return|TX decode failed|missing-inputs|absurdly-high-fee|max-fee-exceeded|Fee exceeds maximum)/i;
// An explorer that passes the node's error on as JSON says "sendrawtransaction RPC error:
// {"code":-26,"message":"…"}".
const JSONED = /RPC error:? (\{[\s\S]*\})\s*$/;
export function answerClass(e){
  const m = String((e && e.message) || e || '').trim();
  const c = CODED.exec(m);
  let words = m;
  let code = c ? Number(c[1]) : null;
  if (c) words = c[2].trim();
  const j = !c && JSONED.exec(m);
  if (j) try { const o = JSON.parse(j[1]); if (Number.isInteger(o.code) && typeof o.message === 'string'){ code = o.code; words = o.message.trim(); } } catch {}
  if (code === -27 || HELD_WORDS.test(words)) return { kind: 'held', words };
  if (code != null && code !== -26 && code !== -25 && code !== -22) return { kind: 'unknown', words };
  if (code == null){
    const last = words.split('\n').pop().trim();
    if (!NODE_WORDS.test(last)) return { kind: 'unknown', words };
    words = last;
  }
  return { kind: CONFLICT_WORDS.test(words) ? 'conflict' : 'refused', words };
}
// The node's reason, in plain words.
export function reasonWords(words){
  const W = STAKE_WORDS, w = String(words || '');
  if (/\bdust\b/i.test(w)) return W.reasonDust;
  if (FEE_REFUSAL.test(w)) return W.reasonFee;
  if (/missingorspent|missing-inputs/i.test(w)) return W.reasonSpent;
  if (/bad-delegation-(?:exists|conflict)/i.test(w)) return W.reasonMember;
  if (/decode/i.test(w)) return W.reasonUnread;
  return W.reasonRule;
}
// A send that did not go through: the sentence it adds (R4's, or R5's for a conflict), kept until a
// reading at a later block; an answer that is not the node's adds none. The note stays as it was.
function sendFailed(ctx, kind, e, tip){
  const a = answerClass(e);
  const text = a.kind === 'conflict' ? STAKE_WORDS.earlierHeld
    : a.kind === 'refused' ? STAKE_WORDS.notTaken(kind, reasonWords(a.words)) : null;
  if (text) try { writeStore(ctx, answerKey(ctx), { text, tip: Number(tip) }); } catch {}
  const out = new Error(text || String((e && e.message) || e));
  out.code = a.kind === 'unknown' ? 'no-answer' : 'refused'; out.answer = a.kind; out.cause = e;
  return out;
}
const held = (e) => answerClass(e).kind === 'held';

// ---------------------------------------------------------------- sending

// The rows in which a join is sent: in no pool, or with a join family the wallet can join again from.
const JOIN_ROWS = [6, 7, 8, 9, 10];
// Send a signed join (R1, R3): its note is made from the signed bytes and checked against them, and
// against every earlier record of each live join family (R3), then written and read back; then the
// payment and the record, in this action. A refusal says one sentence and changes no note.
export async function sendJoin(ctx, p){
  const s = await stakingState(ctx);
  if (!JOIN_ROWS.includes(s.row)) refuseNotNow();
  const note = await joinNote(ctx, p, s);
  writeNoteChecked(ctx, note);
  let authTxid = p.authTxid ?? note.pay;
  if (p.authHex){
    try { authTxid = await ctx.broadcast(p.authHex); } catch (e) { if (!held(e)) throw sendFailed(ctx, 'join', e, s.tip); }
  }
  let createTxid = note.txid;
  try { createTxid = await ctx.broadcast(p.createHex); } catch (e) { if (!held(e)) throw sendFailed(ctx, 'join', e, s.tip); }
  return { authTxid, createTxid };
}
// The note of a signed join, read from its bytes; throws (nothing sent) when the bytes are not what
// the kit said, or the join would not spend the coins R3 asks of it.
async function joinNote(ctx, p, s){
  const differs = () => stepError(STAKE_WORDS.signedDiffers, 'signed-differs');
  let rec; try { rec = parseTx(p.createHex); } catch { differs(); }
  const txid = txidOf(p.createHex);
  if (rec.inputs.length !== 1 || txid !== p.createTxid) differs();
  const spends = { txid: rec.inputs[0].txid, vout: rec.inputs[0].vout };
  let pay = null, payIns = [];
  if (p.authHex){
    pay = txidOf(p.authHex);
    if (pay !== p.authTxid || spends.txid !== pay) differs();
    payIns = parseTx(p.authHex).inputs.map((i) => ({ txid: i.txid, vout: i.vout }));
  } else if (p.authTxid != null && (spends.txid !== p.authTxid || spends.vout !== Number(p.coinVout))) differs();
  const fams = s.joinFamilies || [];
  const note = { txid, kind: 'join', signer: p.signer, at: Number(s.tip), expiry: p.expiry ?? null, spends, pay, payIns, family: txid };
  // The same step again: a join again to the same pool before the next block rebuilds the same
  // payment and the same record, byte for byte. It is that step, not a second one: sent again.
  const same = fams.flatMap((f) => f.notes).find((n) => n.txid === txid);
  if (same) return same;
  // A record on the coin of a payment the family made (or another device's, R7): the note names
  // that payment and its coins, so a block that spends one of them ends it (R2) even once the payment
  // is known nowhere.
  if (!pay){
    const made = fams.flatMap((f) => f.notes).find((n) => n.pay && n.pay === spends.txid && (n.payIns || []).length);
    if (made){ note.pay = made.pay; note.payIns = made.payIns.map((c) => ({ ...c })); }
  }
  for (const f of fams) if (!familyAllows(note, f.notes)) stepError(STAKE_WORDS.joinNotFamily, 'not-family');
  // A coin at the staking address that is not in a block, and is not a live family's own, never
  // funds a record.
  if (!pay && !fams.some((f) => f.notes.some((n) => noteCoins(n).includes(ck(spends))))){
    const st = await json(ctx, `/tx/${spends.txid}/status`);
    if (!(st && st.confirmed)) stepError(STAKE_WORDS.joinNotFamily, 'not-family');
  }
  return fams[0] ? { ...note, family: fams[0].id } : note;
}
// The note of a signed move or leave of the membership `record`, read from its bytes.
function stepNote(kind, rawHex, kitTxid, record, signer, expiry, s){
  let tx; try { tx = parseTx(rawHex); } catch { stepError(STAKE_WORDS.signedDiffers, 'signed-differs'); }
  const txid = txidOf(rawHex);
  if (txid !== kitTxid || tx.inputs.length !== 1 || tx.inputs[0].txid !== record.txid || tx.inputs[0].vout !== Number(record.vout))
    stepError(STAKE_WORDS.signedDiffers, 'signed-differs');
  const fam = (s.stepFamilies || []).find((f) => f.notes.some((n) => ck(n.spends) === ck(record)));
  return { txid, kind, signer, at: Number(s.tip), expiry: expiry ?? null, spends: { txid: record.txid, vout: Number(record.vout) },
           pay: null, payIns: [], family: fam ? fam.id : txid };
}
// Send a signed move: in a pool (R4's row 4), or doing again a move or leave the network has not
// shown (row 3); both spend the membership, so at most one can go through.
export async function sendMove(ctx, built, plan){
  const s = await stakingState(ctx);
  if ((s.row !== 3 && s.row !== 4) || !s.record || s.record.txid !== plan.record.txid) refuseNotNow();
  const note = stepNote('move', built.rawHex, built.txid, plan.record, plan.target, built.expiryHeight, s);
  writeNoteChecked(ctx, note);
  try { return await ctx.broadcast(built.rawHex); } catch (e) { if (!held(e)) throw sendFailed(ctx, 'move', e, s.tip); return note.txid; }
}
// Send a signed leave, as a move is sent.
export async function sendLeave(ctx, built, plan){
  const s = await stakingState(ctx);
  if ((s.row !== 3 && s.row !== 4) || !s.record || s.record.txid !== plan.record.txid) refuseNotNow();
  const note = stepNote('leave', built.rawHex, built.txid, plan.record, s.record.signer, null, s);
  writeNoteChecked(ctx, note);
  try { return await ctx.broadcast(built.rawHex); } catch (e) { if (!held(e)) throw sendFailed(ctx, 'leave', e, s.tip); return note.txid; }
}

// ---------------------------------------------------------------- what the wallet reads

// Whether the network has a transaction, and where: its status ({ confirmed, block_height, … }) read
// from the transaction itself, or null when the explorer does not know it (404 on /tx/<id>). Never
// /tx/<id>/status alone: the explorer answers that with {"confirmed":false} for any id at all. A
// request that fails throws (nothing is concluded); "not found" is an answer.
async function txState(ctx, txid){
  const t = await json(ctx, `/tx/${txid}`);
  return t ? (t.status || { confirmed: false }) : null;
}
// One note, read against the chain (throws when a lookup does not answer: nothing is concluded).
// -> { rec, pay, coinFree, coinAtoms, ended }: the statuses of its transaction and its payment
// (null when the network the wallet reads does not show them), whether its own coin is not spent
// in a block (and what it holds), and the block fact that ends it, if any. A spender ends a note
// only once corroborated: its transaction read, spending the coin, its status naming a block.
async function readNote(ctx, note){
  const rec = await txState(ctx, note.txid);
  const pay = note.pay ? await txState(ctx, note.pay) : null;
  const f = { rec, pay, coinFree: false, coinAtoms: null, ended: null };
  if (rec && rec.confirmed) f.ended = { by: 'record', txid: note.txid, height: Number(rec.block_height) };
  // The note's own coin: a payment's output exists only once the payment can be read.
  if (!note.pay || pay){
    // (A coin whose transaction the explorer does not know is not free: it cannot fund anything.)
    const os = (await json(ctx, `/tx/${note.spends.txid}/outspend/${note.spends.vout}`)) || { spent: false };
    if (!f.ended && os.spent && String(os.txid).toLowerCase() !== String(note.txid).toLowerCase() && os.status && os.status.confirmed){
      if (!HEX64.test(String(os.txid)) || !(await spenderInBlock(ctx, os.txid, note.spends))) throw new Error('a spender not corroborated');
      f.ended = { by: 'spender', txid: os.txid, height: Number(os.status.block_height) };
    }
    if (!os.spent || !(os.status && os.status.confirmed)){
      if (note.kind === 'join'){
        const t = await json(ctx, `/tx/${note.spends.txid}`);
        const o = t && Array.isArray(t.vout) ? t.vout[note.spends.vout] : null;
        if (o && Number.isSafeInteger(o.value)){ f.coinFree = true; f.coinAtoms = BigInt(o.value); }
      } else f.coinFree = true;
    }
  }
  if (!f.ended && note.pay && !(pay && pay.confirmed)){
    for (const c of note.payIns){
      const o = (await json(ctx, `/tx/${c.txid}/outspend/${c.vout}`)) || { spent: false };
      if (o.spent && String(o.txid).toLowerCase() !== String(note.pay).toLowerCase() && o.status && o.status.confirmed){
        if (!HEX64.test(String(o.txid)) || !(await spenderInBlock(ctx, o.txid, c))) throw new Error('a spender not corroborated');
        f.ended = { by: 'spender', txid: o.txid, height: Number(o.status.block_height) };
        break;
      }
    }
  }
  return f;
}
// Whether transaction `txid` spends `coin` and is in a block, read from the transaction itself.
async function spenderInBlock(ctx, txid, coin){
  const t = await json(ctx, `/tx/${txid}`);
  if (!t) return false;
  const spends = Array.isArray(t.vin) && t.vin.some((v) => v && v.txid === coin.txid && Number(v.vout) === Number(coin.vout));
  const inBlock = !!(t.status && t.status.confirmed && (HEX64.test(String(t.status.block_hash)) || Number.isInteger(t.status.block_height)));
  return spends && inBlock;
}
// Whether `txid` (in a block) creates a record of this key: a join of this wallet that went through.
async function makesRecord(ctx, txid){
  try { return (ctx.lwk.findDelegationRecords(await text(ctx, `/tx/${txid}/hex`), ctx.stakerPublicKey()) || []).length > 0; }
  catch { return false; }
}
// R7: a payment to the staking address in the mempool that no note names and that spends only this
// wallet's coins (`ctx.spendsOnlyOwn(txid)`: every input is the wallet's, down to a block), whose
// coin there no record spends yet: another device's join, or this one's before a reinstall. It is
// taken for a noted join (its coins are in its bytes). One that spends anyone else's coin never is.
async function heldPayments(ctx, named, tip, { cachedPage = null, bestEffort = false } = {}){
  if (typeof ctx.spendsOnlyOwn !== 'function') return [];
  const spk = ctx.stakerScript();
  let txs = cachedPage;
  if (!txs){
    try {
      txs = (await rawHistoryPage(ctx, `/scripthash/${await explorerScriptHash(spk)}/txs`)).txs;
    } catch (e) {
      if (bestEffort) return [];
      throw e;
    }
  }
  const out = [];
  for (const t of txs){
    if ((t.status && t.status.confirmed) || named.has(t.txid)) continue;
    const vout = (t.vout || []).findIndex((o) => o && o.scriptpubkey === spk);
    if (vout < 0 || !Array.isArray(t.vin) || !t.vin.length || t.vin.some((v) => !v || v.is_coinbase || !HEX64.test(String(v.txid)))) continue;
    // A confidential amount there cannot fund a record: passed by, and the reading goes on.
    if (!Number.isSafeInteger(t.vout[vout].value)) continue;
    // Whether it spends only this wallet's coins: true, false, or null when the wallet cannot tell
    // yet (it has not read that transaction): then nothing is concluded.
    let own = null;
    try { own = await ctx.spendsOnlyOwn(t.txid, t); } catch (e) { if (bestEffort) continue; throw e; }
    if (own == null){ if (bestEffort) continue; throw new Error('a payment to the staking address this wallet has not read yet'); }
    if (!own) continue;
    let os = { spent: false };
    try { os = (await json(ctx, `/tx/${t.txid}/outspend/${vout}`)) || { spent: false }; } catch (e) { if (bestEffort) continue; throw e; }
    if (os.spent) continue;
    out.push({ txid: null, kind: 'join', signer: null, at: Number(tip), expiry: null, spends: { txid: t.txid, vout },
               pay: t.txid, payIns: t.vin.map((v) => ({ txid: v.txid, vout: Number(v.vout) })), held: true,
               facts: { rec: null, pay: t.status || { confirmed: false }, coinFree: true, coinAtoms: BigInt(t.vout[vout].value), ended: null } });
  }
  return out;
}

// Where this wallet stands with pools: the rule's R4, the first row that fits, read from the
// chain, the mempool the explorer shows, and the notes.
//   row 1  'unknown'  a lookup did not answer: nothing is concluded
//   row 2  a move ('waiting', waiting.kind 'move') or a leave ('leaving') of this wallet in the mempool
//   row 3  'in-pool', `unseen`: a move or leave was noted, its note is live, the network shows it nowhere
//   row 4  'in-pool': a record of this wallet is in a block (`record`)
//   row 5  'waiting': a join's record is in the mempool (`waiting`)
//   rows 6 to 9  'rejoin': a live join family (`family`) whose record the network shows nowhere:
//          6 where the statements rule binds and its last block has passed; 7 its payment in a
//          block; 8 its payment in the mempool; 9 nothing of it shown
//   row 10 'none': no live family, not in a pool
// Also: `tip`; `answer` (the sentence a send's answer added, until a reading at a later block);
// `withdrawn` (once-sentences this reading withdrew, also kept for takeWithdrawn).
export async function stakingState(ctx){
  const settled = { withdrawn: [], unsaved: false };
  let r;
  try { r = await readStakingState(ctx, settled); } catch { r = { state: 'unknown', row: 1 }; }
  if (settled.withdrawn.length) r = { ...r, withdrawn: [...settled.withdrawn] };
  return settled.unsaved ? { ...r, unsaved: true } : r;
}
// A write the reading makes for itself (its notes' endings, its once-sentences): when storage refuses
// it, the row the reading found still stands, the host says once that it could not save, and the next
// reading writes again. (A note that cannot be written before a SEND still stops the send: R1.)
function keep(settled, f){ try { f(); } catch { settled.unsaved = true; } }
async function readStakingState(ctx, settled){
  const tip = await chainTip(ctx);
  const found = await findWhereItStands(ctx, { needWaiting: true });
  const live = found.live ? found.live.record : null;
  const mempoolSpend = found.live ? found.live.mempoolSpend : null;
  // Every note, read again: what ends it, and what undoes an ending.
  const facts = new Map();
  for (const n of readNotes(ctx)) facts.set(n.txid, await readNote(ctx, n));
  const read = readNotes(ctx);
  let notes = read.filter((n) => facts.has(n.txid)).map((n) => {
    const e = facts.get(n.txid).ended;
    const { ended, ...rest } = n;
    return e ? { ...rest, ended: e } : rest;
  });
  // Written only when a reading changed them.
  if (JSON.stringify(notes) !== JSON.stringify(read)) keep(settled, () => writeNotes(ctx, notes));
  // Families: an ending undone takes back the family's once-sentence; a join family ended with none
  // of its records in a block (its coins went to another payment of this wallet) says it once; an
  // ended family is pruned RECORD_MAX_EXPIRY_BLOCKS after the block that ended its last note.
  const fams = familiesOf(notes);
  for (const f of fams){
    const given = givenFor(ctx).includes(f.id);
    if (!f.notes.every((n) => n.ended)){
      if (given) keep(settled, () => { withdrawNotice(ctx, f.id, settled); setGiven(ctx, f.id, false); });
      continue;
    }
    if (Number(tip) >= Math.max(...f.notes.map((n) => n.ended.height)) + RECORD_MAX_EXPIRY_BLOCKS){
      const gone = new Set(f.notes.map((n) => n.txid));
      notes = notes.filter((n) => !gone.has(n.txid));
      keep(settled, () => { writeNotes(ctx, notes); setGiven(ctx, f.id, false); });
      continue;
    }
    if (f.kind === 'join' && !given && !f.notes.some((n) => n.ended.by === 'record')){
      let joined = false;
      for (const n of f.notes) if (await makesRecord(ctx, n.ended.txid)){ joined = true; break; }
      keep(settled, () => { if (!joined) addNotice(ctx, { kind: 'used', txid: f.id }); setGiven(ctx, f.id, true); });
    }
  }
  const named = new Set(notes.flatMap((n) => [n.txid, n.pay].filter(Boolean)));
  const heldPays = await heldPayments(ctx, named, tip, { cachedPage: found.p2wpkhFirstPage, bestEffort: live != null });
  const all = [...notes, ...heldPays];
  const factOf = (n) => n.facts || facts.get(n.txid);
  const liveFams = familiesOf(all).filter((f) => f.notes.some((n) => !n.ended));
  const joinFamilies = liveFams.filter((f) => f.kind === 'join');
  const stepFamilies = liveFams.filter((f) => f.kind === 'step');
  let answer = null;
  keep(settled, () => { answer = answerSentence(ctx, tip); });
  const base = { tip, joinFamilies, stepFamilies, answer };
  await readyEarlier(ctx, settled);

  // Row 2: a move or a leave of this wallet in the mempool.
  if (live && mempoolSpend && !mempoolSpend.record){
    const leavingRec = { ...live, leaving: mempoolSpend.txid };
    return { ...base, state: 'leaving', row: 2, record: leavingRec, waiting: { kind: 'leave', txid: mempoolSpend.txid, signer: live.signer } };
  }
  if (live && mempoolSpend && mempoolSpend.record){
    const pendingMove = await waitingOf(ctx, mempoolSpend.record, 'move');
    return { ...base, state: 'waiting', row: 2, record: null, waiting: pendingMove };
  }
  // Row 3: a move or a leave noted, live, and shown nowhere, beside the membership it spends.
  if (live){
    const unseen = stepFamilies.map((f) => f.notes[0]).find((n) => !n.ended && !factOf(n).rec && ck(n.spends) === `${live.txid}:${Number(live.vout)}`);
    if (unseen) return { ...base, state: 'in-pool', row: 3, record: live,
      waiting: { kind: unseen.kind, txid: unseen.txid, signer: unseen.signer, unseen: true } };
    return { ...base, state: 'in-pool', row: 4, record: live, waiting: null };
  }
  // Row 5: a join's record in the mempool.
  if (found.waiting.length){
    const pendingJoin = await waitingOf(ctx, found.waiting[0]);
    return { ...base, state: 'waiting', row: 5, record: null, waiting: pendingJoin };
  }
  // Rows 6 to 9: the newest live join family.
  // (`families`: every live join family, newest first; a join again spends a coin of each.)
  if (joinFamilies.length){
    const families = joinFamilies.map((f) => familyView(ctx, f, factOf, tip));
    const family = families[0];
    return { ...base, state: 'rejoin', row: family.row, record: null, waiting: null, family, families };
  }
  return { ...base, state: 'none', row: 10, record: null, waiting: null };
}
// A live join family as the page shows it and a join again is planned from it: its row (6 to 9),
// its pool, every transaction it names, and `source`, what a join again spends (R3): `coin`, the
// family's record coin, when its payment can be read or it had none; otherwise `payIns`, the coins
// of the noted payment.
function familyView(ctx, fam, factOf, tip){
  const live = fam.notes.filter((n) => !n.ended);
  const pays = fam.notes.filter((n) => n.pay).map((n) => factOf(n).pay).filter(Boolean);
  const records = fam.notes.filter((n) => n.txid);
  const last = Math.max(...records.map((n) => noteLastHeight(n)), -1);
  let row = 9;
  if (pays.some((p) => p && p.confirmed)) row = 7;
  else if (pays.length) row = 8;
  if (records.length && records.every((n) => n.expiry != null) && Number(tip) >= last && ruleBindsAt(ctx, last + 1)) row = 6;
  let source = null;
  for (const n of live){
    const f = factOf(n);
    if ((!n.pay || f.pay) && f.coinFree && f.coinAtoms != null){
      source = { coin: { txid: n.spends.txid, vout: Number(n.spends.vout), atoms: f.coinAtoms, confirmed: n.pay ? !!f.pay.confirmed : true } };
      break;
    }
  }
  // The noted payment: a live note's (an ended one's coins may be spent already), else any.
  if (!source){ const p = live.find((n) => n.pay) || fam.notes.find((n) => n.pay); if (p) source = { payIns: p.payIns.map((c) => ({ ...c })) }; }
  const signer = (fam.notes.find((n) => n.signer) || {}).signer || null;
  return { id: fam.id, row, signer, source, notes: fam.notes.map(({ facts, ...n }) => n),
           txids: [...new Set(fam.notes.flatMap((n) => [n.txid, n.pay].filter(Boolean)))] };
}
// The last height a noted record can be mined in: its statement's expiry, or a statement's window
// from when it was sent when it carries none.
export function noteLastHeight(note){
  return note.expiry != null ? Number(note.expiry) : Number(note.at) + STATEMENT_BLOCKS;
}
// Whether nodes drop a record whose statement has expired at `height`: only where this network's
// rule height is known and reached (`ctx.statementRuleHeight`).
function ruleBindsAt(ctx, height){
  const rule = ctx.statementRuleHeight;
  return rule != null && Number(rule) <= Number(height);
}
// The sentence a send's answer added, while the chain is at the tip it was said at.
function answerSentence(ctx, tip){
  const a = readStore(ctx, answerKey(ctx), null);
  if (!a) return null;
  if (Number(a.tip) === Number(tip) && typeof a.text === 'string') return a.text;
  writeStore(ctx, answerKey(ctx), null);
  return null;
}
// The families whose present ending has been looked at for its once-sentence (said, or found to be
// a join of this wallet that went through): an ending is said once, and again only after it was undone.
const givenKey = (ctx) => `${NOTICE_KEY}.given.${requireStakerKey(ctx)}`;
function givenFor(ctx){ const g = readStore(ctx, givenKey(ctx), []); return Array.isArray(g) ? g : []; }
function setGiven(ctx, txid, on){
  const g = givenFor(ctx).filter((t) => t !== txid);
  if (on) g.push(txid);
  writeStore(ctx, givenKey(ctx), g.length ? g : null);
}
// A join an earlier version kept: discarded for good once its record is seen mined, kept unsaid
// while it waits, ready to be said once the chain does not know it.
async function readyEarlier(ctx, settled){
  const list = readStore(ctx, noticeKey(ctx), []);
  if (!Array.isArray(list) || !list.some((n) => n && n.kind === 'earlier' && !n.ready)) return;
  const next = [];
  for (const n of list){
    if (!n || n.kind !== 'earlier' || n.ready || !n.txid){ if (n) next.push(n.kind === 'earlier' ? { ...n, ready: true } : n); continue; }
    const st = await txState(ctx, n.txid);
    if (st && st.confirmed) continue;
    next.push(st ? n : { ...n, ready: true });
  }
  keep(settled, () => writeStore(ctx, noticeKey(ctx), next.length ? next : null));
}
// A waiting record as the page shows it: its pool, the expiry read from the
// record itself, and whether it joins (spends a coin of the staking address)
// or moves (spends a record).
async function waitingOf(ctx, r, forceKind = null){
  const hr = await ctx.esplora(`/tx/${r.txid}/hex`);
  let expiry = null;
  if (hr.status !== 404){
    if (!hr.ok) throw new Error(`explorer /tx/${r.txid}/hex: HTTP ${hr.status}`);
    expiry = statementExpiryIn((await hr.text()).trim(), r.vout);
  }
  let kind = forceKind;
  if (!kind){
    const tx = await txJson(ctx, r.txid);
    const spk = ctx.stakerScript();
    const join = !tx || !Array.isArray(tx.vin) || !tx.vin.length || tx.vin.some((v) => v && v.prevout && v.prevout.scriptpubkey === spk);
    kind = join ? 'join' : 'move';
  }
  return { txid: r.txid, signer: r.signer, atoms: r.atoms != null ? BigInt(r.atoms) : null, expiry, kind };
}

// The expiry height signed into a record transaction's statement
// (OP_RETURN "SEQREC" <record output> <expiry> <signature>), or null when it
// carries none or cannot be read.
const STATEMENT_PREFIX = '6a06' + '534551524543';
export function statementExpiryIn(hex, vout = null){
  let outputs; try { outputs = parseTx(hex).outputs; } catch { return null; }
  for (const o of outputs){
    if (!o.script.startsWith(STATEMENT_PREFIX)) continue;
    const pushes = scriptPushes(o.script.slice(STATEMENT_PREFIX.length));
    if (!pushes || pushes.length !== 3 || pushes[2] == null || pushes[2].length !== 64) continue;
    const recVout = scriptNum(pushes[0]);
    if (vout != null && recVout !== Number(vout)) continue;
    const expiry = scriptNum(pushes[1]);
    if (expiry != null && expiry > 0) return expiry;
  }
  return null;
}
// The data pushed by a script made only of pushes (an OP_n reads as its number's
// minimal encoding), or null when it holds anything else.
function scriptPushes(hex){
  const b = hexBytes(hex), out = [];
  let i = 0;
  while (i < b.length){
    const op = b[i++];
    if (op === 0x00) out.push(new Uint8Array(0));
    else if (op >= 0x01 && op <= 0x4b){ if (i + op > b.length) return null; out.push(b.slice(i, i + op)); i += op; }
    else if (op === 0x4c){ const n = b[i++]; if (n == null || i + n > b.length) return null; out.push(b.slice(i, i + n)); i += n; }
    else if (op >= 0x51 && op <= 0x60) out.push(Uint8Array.of(op - 0x50));
    else return null;
  }
  return out;
}
// A script number (little-endian, sign in the top bit of its last byte), up to four bytes.
function scriptNum(bytes){
  if (!bytes || bytes.length > 4) return null;
  if (!bytes.length) return 0;
  let v = 0;
  for (let k = bytes.length - 1; k >= 0; k--) v = v * 256 + (k === bytes.length - 1 ? bytes[k] & 0x7f : bytes[k]);
  return (bytes[bytes.length - 1] & 0x80) ? -v : v;
}

// ---------------------------------------------------------------- moving and leaving

function spendRecipe(ctx, deleg, tip){
  return {
    mnemonic: ctx.mnemonic(),
    recordTxid: deleg.txid, recordVout: deleg.vout,
    recordValue: deleg.atoms.toString(),
    currentSigner: deleg.signer,
    locktime: tip,
    tipHeight: tip,
    ...(ctx.recordsV2Height != null ? { recordsV2Height: ctx.recordsV2Height } : {}),
  };
}

// The record a step was planned on is still the live one, unchanged.
const sameRecord = (plan, deleg) => !!deleg && !!deleg.confirmed && !deleg.leaving && !deleg.moving
  && deleg.txid === plan.record.txid && Number(deleg.vout) === Number(plan.record.vout) && BigInt(deleg.atoms) === plan.record.atoms;
const recordOf = (deleg) => ({ txid: deleg.txid, vout: Number(deleg.vout), atoms: BigInt(deleg.atoms), signer: deleg.signer });

// Re-point the record at another pool: one transaction spending the old record
// and creating the new one. Consensus allows one live record per staking key,
// so two separate transactions could be mined in an order a block refuses.
// Planned without signing: the fee is priced at the shared size (VBYTES.move),
// the most it can be, and is what the move pays, so the review's "kept with the
// pool" is what is kept. A move that would leave the record unable to pay for
// the next one is refused before anything is signed.
export function planMove(ctx, deleg, target){
  requireRates(ctx);
  target = String(target || '').trim().toLowerCase();
  if (deleg.signer === target) throw new Error('you are already delegating to that pool');
  if (!deleg.confirmed) throw new Error('your last delegation change has not confirmed yet; wait for it');
  const fee = moveFee(ctx), kept = BigInt(deleg.atoms) - fee;
  if (kept < minRecordAtoms(ctx)) refuseUnaffordableMove();
  return { kind: 'move', record: recordOf(deleg), target, fee, kept };
}
// The planned move, signed now, on the record it was planned on.
export async function executeMove(ctx, plan, deleg){
  requireRates(ctx);
  if (!sameRecord(plan, deleg)) stepChanged('record');
  await checkGenesis(ctx);
  // The new record carries a statement made at the tip it is built against.
  const built = await signedForNextBlock(ctx, (tip) => ctx.lwk.buildDelegationSpendTx(
    { ...spendRecipe(ctx, deleg, tip), rotateTo: plan.target, feeAtoms: plan.fee.toString(),
      expiryHeight: statementExpiry(ctx, tip) }, ctx.network));
  noStatementRefused(built);
  const vsize = measuredVsize(ctx, built.rawHex);
  if (plan.fee < floorFeeAtoms(ctx, vsize)) stepChanged('fee');
  return { ...built, feeAtoms: plan.fee, vsize };
}
export async function buildMove(ctx, deleg, target){
  return executeMove(ctx, planMove(ctx, deleg, target), deleg);
}

// Reclaim the record to `address` (an unblinded address of the wallet). The
// review shows the fee at the shared size (VBYTES.leave), or what the record
// holds above the coin that comes back when that is less, never under the
// network's minimum; on Confirm it pays the fee for the size built, which is
// at most that.
export function planLeave(ctx, deleg){
  requireRates(ctx);
  if (!deleg.confirmed) throw new Error('your last delegation change has not confirmed yet; wait for it');
  const atoms = BigInt(deleg.atoms);
  const cap = atoms - returnFloorAtoms(ctx);           // the most the fee may take
  if (cap < floorFeeAtoms(ctx, VBYTES.leave)) refuseUnaffordableLeave();
  const estimate = feeFor(ctx, 'leave');
  const fee = estimate < cap ? estimate : cap;
  return { kind: 'leave', record: recordOf(deleg), fee, back: atoms - fee };
}
export async function executeLeave(ctx, plan, deleg, address){
  requireRates(ctx);
  if (!sameRecord(plan, deleg)) stepChanged('record');
  const cap = plan.record.atoms - returnFloorAtoms(ctx);
  return feeAtMostShown(ctx, plan.fee < cap ? plan.fee : cap, (fee) => signedForNextBlock(ctx, (tip) =>
    ctx.lwk.buildDelegationSpendTx({ ...spendRecipe(ctx, deleg, tip), reclaimAddress: address, feeAtoms: fee.toString() }, ctx.network)),
    (floor) => floor > cap);
}
export async function buildLeave(ctx, deleg, address){
  return executeLeave(ctx, planLeave(ctx, deleg), deleg, address);
}

// Joins of this wallet still waiting for the network, other than `except`: the
// unconfirmed transactions in the staking key's history that create a record of
// its key, followed to any unspent mempool move tip. A leave says so before it
// is signed, since such a join, once the record left is gone, puts the wallet
// in its pool. Any lookup that does not answer, or a first page saturated by
// 50 or more unconfirmed transactions, throws.
export async function waitingRecords(ctx, { except } = {}){
  const mine = String(requireStakerKey(ctx)).toLowerCase(), spk = ctx.stakerScript();
  if (!spk){
    const e = new Error('no wallet');
    e.code = 'NO_WALLET';
    throw e;
  }
  const { txs, unconfirmed } = await rawHistoryPage(ctx, `/scripthash/${await explorerScriptHash(spk)}/txs`);
  if (unconfirmed >= 50) throw new Error('waiting history saturated');
  const out = [];
  for (const t of txs){
    if (blockHeightOf(t) != null || t.txid === except) continue;
    if (!spendsFromScript(t, spk)) continue;
    for (const rec of await recordsInTx(ctx, t, mine)){
      const tipRec = await unspentWaitingTip(ctx, mine, rec);
      if (!tipRec || tipRec.txid === except) continue;
      if (out.some((o) => o.txid === tipRec.txid && Number(o.vout) === Number(tipRec.vout))) continue;
      const hex = await text(ctx, `/tx/${tipRec.txid}/hex`);
      out.push({ txid: tipRec.txid, vout: tipRec.vout, signer: tipRec.signer, atoms: BigInt(tipRec.atoms),
                 expiry: statementExpiryIn(hex, tipRec.vout), kind: 'join' });
    }
  }
  return out;
}

// ---------------------------------------------------------------- unbonding

// Where a bonded stake stands, read from the chain each time (never sticky: a
// Bitcoin reorg can take any of it back). `entry` is one of the wallet's
// stored stakes ({ pubkey, csv, atoms, txid, time, unbond?, claim? }).
//
//   state: 'unknown'      the bond is not on chain nor in the mempool
//          'pending'      the bond is not confirmed yet
//          'bonded'       locked until block `maturesAt`
//          'unbondable'   its lock has passed: it can be unbonded
//          'unbonding'    unbonded; claimable once the chain tip is anchored at
//                         Bitcoin block `claimableAt` (null while the unbond is
//                         unconfirmed or its anchor unread)
//          'claimable'    the unbonding output can be claimed
//          'claiming'     the claim is broadcast, not yet confirmed
//          'claimed'      the claim is confirmed: the coins are back in the wallet
//          'left'         the stake was spent some other way
export async function stakeState(ctx, entry, tip){
  const tx = await json(ctx, `/tx/${entry.txid}`);
  if (!tx) return { state: 'unknown' };
  const script = ctx.lwk.sequentiaStakeScript(entry.pubkey, entry.csv);
  const vout = (tx.vout || []).findIndex(o => o.scriptpubkey === script);
  if (vout < 0) return { state: 'unknown' };
  const value = String(tx.vout[vout].value);
  const stake = { txid: entry.txid, vout, value, script };
  if (!tx.status || !tx.status.confirmed) return { state: 'pending', stake };

  const spent = await json(ctx, `/tx/${entry.txid}/outspend/${vout}`);
  if (!spent || !spent.spent){
    if (isTimeCsv(entry.csv)){
      // A time lock (BIP68): a spend is valid in the next block once the
      // tip's median time is at least the median time of the block before
      // the bond's, plus the lock.
      const bondBlock = await json(ctx, `/block/${tx.status.block_hash}`);
      const before = bondBlock && bondBlock.previousblockhash ? await json(ctx, `/block/${bondBlock.previousblockhash}`) : null;
      const tipHash = await text(ctx, '/blocks/tip/hash');
      const tipBlock = await json(ctx, `/block/${tipHash}`);
      if (!before || before.mediantime == null || !tipBlock || tipBlock.mediantime == null) return { state: 'bonded', stake, maturesAtTime: null };
      const maturesAtTime = Number(before.mediantime) + csvSeconds(entry.csv);
      return { state: Number(tipBlock.mediantime) >= maturesAtTime ? 'unbondable' : 'bonded', stake, maturesAtTime, tipTime: Number(tipBlock.mediantime) };
    }
    // A spend locked to the bond's relative height enters a block at least
    // `csv` blocks after the bond's own.
    const maturesAt = tx.status.block_height + Number(entry.csv);
    return { state: tip + 1 >= maturesAt ? 'unbondable' : 'bonded', stake, maturesAt };
  }

  const unbondScript = ctx.lwk.sequentiaUnbondScript(entry.pubkey);
  const ub = await json(ctx, `/tx/${spent.txid}`);
  if (!ub) return { state: 'unbonding', stake, claimableAt: null };
  const out0 = (ub.vout || [])[0];
  if (!out0 || out0.scriptpubkey !== unbondScript) return { state: 'left', stake, spender: spent.txid };
  const unbonding = { txid: spent.txid, vout: 0, value: String(out0.value) };
  if (!ub.status || !ub.status.confirmed) return { state: 'unbonding', stake, unbonding, claimableAt: null };

  const claimed = await json(ctx, `/tx/${spent.txid}/outspend/0`);
  if (claimed && claimed.spent){
    const confirmed = !!(claimed.status && claimed.status.confirmed);
    return { state: confirmed ? 'claimed' : 'claiming', stake, unbonding, claim: claimed.txid };
  }
  // The claim is valid once the anchor it is judged against is at least the
  // unbond's own anchor plus the depth. The node judges a claim in its mempool
  // against the tip's anchor, and a block against its own, so the tip's
  // anchor is the one to wait for: Bitcoin's own tip runs a little ahead.
  let anchor = null, spendAnchor = null;
  try { anchor = await ctx.anchorHeightOf(ub.status.block_hash); } catch {}
  try { spendAnchor = await ctx.spendAnchorHeight(); } catch {}
  if (anchor == null || !(anchor >= 0)) return { state: 'unbonding', stake, unbonding, claimableAt: null };
  const claimableAt = Number(anchor) + Number(ctx.unbondDepth);
  const ready = spendAnchor != null && Number(spendAnchor) >= claimableAt;
  return { state: ready ? 'claimable' : 'unbonding', stake, unbonding, claimableAt, spendAnchor };
}

// Unbonding, step 1: the stake into its unbonding output. The fee comes out of
// the stake and may not exceed the chain's cap of 1% of it. Planned at the
// shared size (VBYTES.unbond); on Confirm it pays the fee for the size built,
// never more than shown.
const sameStake = (plan, s) => !!s && !!s.stake && s.stake.txid === plan.stake.txid && Number(s.stake.vout) === Number(plan.stake.vout);
export function planUnbond(ctx, s){
  requireRates(ctx);
  if (s.state !== 'unbondable') throw new Error('this stake cannot be unbonded yet');
  let fee = feeFor(ctx, 'unbond');
  const cap = BigInt(ctx.lwk.unbondFeeCap(s.stake.value));
  if (fee > cap) fee = cap;
  return { kind: 'unbond', stake: { txid: s.stake.txid, vout: Number(s.stake.vout) }, amount: BigInt(s.stake.value), fee };
}
export async function executeUnbond(ctx, plan, s){
  requireRates(ctx);
  if (!s || s.state !== 'unbondable' || !sameStake(plan, s)) stepChanged('stake');
  return feeAtMostShown(ctx, plan.fee, (fee) => signedForNextBlock(ctx, (tip) => ctx.lwk.buildUnbondTx({
    mnemonic: ctx.mnemonic(),
    stakes: [{ txid: s.stake.txid, vout: s.stake.vout, value: s.stake.value, script: s.stake.script }],
    feeAtoms: fee.toString(),
    locktime: tip, tipHeight: tip,
    ...(ctx.recordsV2Height != null ? { recordsV2Height: ctx.recordsV2Height } : {}),
  }, ctx.network)));
}
export async function buildUnbond(ctx, s){
  return executeUnbond(ctx, planUnbond(ctx, s), s);
}

// Unbonding, step 2: the unbonding output to `address`, an unblinded address
// of the wallet. Planned and paid as the unbond is.
export function planClaim(ctx, s){
  requireRates(ctx);
  if (s.state !== 'claimable') throw new Error('this stake cannot be claimed yet');
  const fee = feeFor(ctx, 'claim');
  return { kind: 'claim', unbonding: { txid: s.unbonding.txid, vout: Number(s.unbonding.vout) },
           amount: BigInt(s.unbonding.value), fee, back: BigInt(s.unbonding.value) - fee };
}
export async function executeClaim(ctx, plan, s, address){
  requireRates(ctx);
  if (!s || s.state !== 'claimable' || !s.unbonding || s.unbonding.txid !== plan.unbonding.txid
      || Number(s.unbonding.vout) !== plan.unbonding.vout) stepChanged('stake');
  return feeAtMostShown(ctx, plan.fee, (fee) => signedForNextBlock(ctx, (tip) => ctx.lwk.buildUnbondClaimTx({
    mnemonic: ctx.mnemonic(),
    unbonding: [s.unbonding],
    address,
    feeAtoms: fee.toString(),
    locktime: tip, tipHeight: tip,
    ...(ctx.recordsV2Height != null ? { recordsV2Height: ctx.recordsV2Height } : {}),
  }, ctx.network)));
}
export async function buildClaim(ctx, s, address){
  return executeClaim(ctx, planClaim(ctx, s), s, address);
}

// Record a built unbond or claim on its stake entry, then broadcast it. The
// coins never leave the staking key's scripts until the claim pays the wallet,
// so what is stored is a note for the page, not reclaim material: the state is
// always re-read from the chain.
export async function broadcastStep(ctx, entryTxid, step, built){
  const stakes = readStore(ctx, ctx.stakesKey, []);
  const e = stakes.find(x => x.txid === entryTxid);
  if (e){ e[step] = { txid: built.txid, time: now(ctx) }; writeStore(ctx, ctx.stakesKey, stakes); }
  return ctx.broadcast(built.rawHex);
}

export const __test__ = { spendRecipe, buildCreate, sha256, familiesOf, membershipFrom, findWhereItStands, parseDelegationAnswer, parseScripthashUtxos };
