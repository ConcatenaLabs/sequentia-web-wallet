// ---------------------------------------------------------------------------
// paylock.js: an asset traded for on-chain bitcoin with the payment lock, the taker's side.
//
// The seller locks the asset in a taproot output. The buyer takes it with proof that Bitcoin
// mined an ordinary payment to the seller; if nobody pays by a Bitcoin height D, the seller
// takes the asset back 60 Sequentia blocks later. There is no secret and no Bitcoin script on
// the buyer's side. The rule is in the node's doc/sequentia/bitcoin-payment-proof.md, section 8;
// the messages are those of SeqDEX's internal/seqob/client/xdriver_paylock.go.
//
//   the taker buys                               the taker sells
//   -> terms_request{pay_lock:{buyer}}           -> terms_request{pay_lock:{seller, receive_key}}
//   <- pay_lock_terms{terms}                     <- pay_lock_terms{terms}
//   the user confirms                            the user confirms
//   -> pay_lock_accept
//   <- pay_lock_locked{txid, vout}               -> pay_lock_locked{txid, vout}
//   the wallet checks the lock, then pays        the maker checks the lock, then pays
//
// What keeps it safe:
//  - No signed payment leaves the wallet before the lock passes every check.
//  - Every step that moves value is written to storage before it is taken, and a write that
//    fails stops the swap before the step.
//  - After the confirmation no message is needed: a lost page resumes from its record, and
//    finds the lock on chain by the script the terms make.
//  - The completion services hold no key. A claim pays this wallet whoever completes it, and
//    the wallet completes it by itself too whenever it is open. The payment's cancel stays in
//    the wallet: a service run by someone who also sells could use it when the price moves.
//
// No DOM, no wasm at import time, no globals: everything comes through the context, so the
// whole module runs under node against real chains.
// ---------------------------------------------------------------------------

import { XcType } from './xcourier.js';
import { saleKey, sealSale } from './paylock-recover.js';

export const LS_KEY = 'swk.sequentia.paylock';

// Bitcoin blocks before D: later than PAY_MARGIN the wallet no longer pays (a payment that
// confirms after D buys nothing); from CANCEL_MARGIN it takes an unconfirmed payment back.
export const PAY_MARGIN = 3;
// How long the review waits for an answer. The maker keeps the slice for this taker three minutes.
export const CONFIRM_MS = 150_000;
export const CANCEL_MARGIN = 2;
// How far above Bitcoin's tip a maker's deadline may be: it bounds how long a lock can hold.
export const MAX_DEADLINE = 24;
// A payment this deep is no longer watched by its seller.
export const PAID_CONFS = 6;
// A claim's virtual size with the heaviest proof the fees are priced for, and a collect's.
const CLAIM_VSIZE = 750, COLLECT_VSIZE = 125;
const CLAIM_FEE_HEADROOM = 2;
// A refund's fees, as multiples of the going one: it is signed hours before it is sent.
const REFUND_FEES = [2n, 10n];

// Where a swap stands. Each is written before the step it names.
export const PL = Object.freeze({
  AGREED: 'agreed',        // confirmed by the user, nothing committed by this wallet
  LOCKING: 'locking',      // seller: the lock is signed, and sent or about to be
  PAYING: 'paying',        // buyer: the payment is signed, and sent or about to be
  PAID: 'paid',            // the payment is out (buyer) or confirmed (seller)
  DONE: 'done',            // buyer: the asset is here; seller: the bitcoin is
  REFUNDED: 'refunded',    // seller: the asset is home
  CANCELLED: 'cancelled',  // buyer: nothing was paid, or the payment was taken back
  LOST: 'lost',            // buyer: the payment confirmed after the deadline
});
const ENDED = new Set([PL.DONE, PL.REFUNDED, PL.CANCELLED, PL.LOST]);
export const ended = (s) => ENDED.has(s && s.status);

// The maker does not speak the payment lock. Nothing is committed: trade the hash-locked way.
export class PayLockUnsupported extends Error {
  constructor(reply){ super('the maker does not support the payment lock'); this.name = 'PayLockUnsupported'; this.reply = reply || null; }
}

// How long after its deadline sellers refuse the UTXOs of a purchase nobody paid (their own setting: a
// day unless they changed it).
const ASIDE_AFTER = 24 * 3600 * 1000;

// Why the seller did not lock, for the user. `said` is the courier's error, which names the maker's code.
function refusedWhy(said){
  const code = (/peer failed the lift: (\w+)/.exec(String(said)) || [])[1];
  return ({
    utxo_busy: 'The seller sees this BTC set aside for another swap that is still open. Try again when that swap ends, or swap with other BTC. Nothing was spent.',
    utxo_unpaid: 'An earlier swap with this BTC was not paid in time, so sellers do not accept it again for a day. You can swap with other BTC. Nothing was spent.',
    utxo_unknown: 'Many swaps are going unpaid right now, and the seller could not tell where this BTC came from. Try again later, or swap with BTC you have held for longer. Nothing was spent.',
    utxo_spent: 'The seller does not see this BTC as available. If you have just received or moved it, wait for one confirmation and try again. Nothing was spent.',
  })[code] || null;
}

class Halted extends Error { constructor(){ super('stopped: the swap goes on from its record'); this.name = 'Halted'; } }

const HEX64 = /^[0-9a-f]{64}$/;
const isTxid = (t) => typeof t === 'string' && HEX64.test(t);
const same = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();

// Compares the maker's terms with the trade the user asked for and with this side's own keys.
// Returns why they are refused, or null. The script itself is rebuilt from the terms.
export function termsRefusal(t, want, tip){
  if (!t || typeof t !== 'object') return 'no terms';
  for (const k of ['atoms', 'price_sat', 'floor', 'deadline', 'refund_at'])
    if (!Number.isSafeInteger(t[k]) || t[k] <= 0) return `the terms' ${k} is not a usable number`;
  if (!same(t.asset, want.asset) || BigInt(t.atoms) !== BigInt(want.atoms) || BigInt(t.price_sat) !== BigInt(want.sats))
    return 'the terms are not those of the offer';
  if (t.fee_pot) return 'the terms carry a fee pot, which this wallet does not use';
  for (const k of ['buyer', 'seller', 'receive_key'])
    if (want[k] && t[k] !== want[k]) return 'the terms do not name this wallet\'s keys';
  if (t.buyer === t.seller) return 'the terms name one key for both sides';
  if (t.refund_at !== t.deadline) return 'the refund must open at the deadline';
  if (t.floor >= tip) return `the floor ${t.floor} is not below Bitcoin's tip ${tip}`;
  if (t.deadline <= tip + PAY_MARGIN) return `the deadline ${t.deadline} leaves no time to pay from Bitcoin's tip ${tip}`;
  if (t.deadline > tip + MAX_DEADLINE) return `the deadline ${t.deadline} is more than ${MAX_DEADLINE} blocks above Bitcoin's tip ${tip}`;
  return null;
}

// ctx:
//   wasm      { payLockScripts, payLockCheck, payLockCheckPayment, payLockTopFee, payLockCancel,
//               payLockNotice, payLockNoticeSignature,
//               payLockComplete, Transaction }
//   signer()  the SWK signer (payLockKeys, payLockSignClaim, payLockSignRefund, payLockCollect)
//   btcNetwork 'testnet' | 'regtest' | 'bitcoin'
//   services  [{ url, token? }]: completion services, best run by different operators
//   btc       { tipHeight(), blockHash(h), header(h), blockTxids(hash), txHex(txid),
//               txStatus(txid) -> { known, confirmed, height, block_hash },
//               paymentsTo(address, spkHex) -> [{ txid, vout, value, confirmed, height }],
//               outspend(txid, vout) -> { known, spent, confirmed, txid },
//               ensure(sats, busy) throws, with { noFunds: true }, when the confirmed coins cannot pay that,
//               setAside({ sats, busy, notice, signature }) -> { coins: [{ txid, vout, sig }], release() },
//               build({ address, sats, lockTime, aside, busy }) -> { hex, txid, inputs: [{ txid, vout, value }], sats_fee, release(), signCancel(unsignedHex) -> { hex, txid } },
//               feeRate() (or a promise of it), newSpk(), broadcast(hex) }
//   seq       { txStatus(txid) -> { known, confirmed, anchor_height }, tipAnchor(), findLock(spkHex) -> [{ txid, vout }],
//               txHex(txid), outspend(txid, vout) -> { known, spent, confirmed, txid }, genesis(),
//               ownSpk(), feeAtoms(asset, vsize), buildLock({ spk, asset, atoms, refused }) -> { hex, txid, vout, inputs: [txid] },
//               broadcast(hex) }
//   root()    the wallet's key tree: the note a sale leaves with the services is sealed to a key of it
//   store     { load() -> [records], save(records) }  save must throw when it did not write
//   exclusive(id, fn) runs fn unless another tab drives this swap, and then answers undefined
//   walletId() the open wallet: a swap is driven only while its own wallet is open
//   onChange(record), log(...), now(), sleep(ms), fetch
export function createPayLock(ctx){
  const C = { fetch: (...a) => fetch(...a), now: () => Date.now(), log: () => {}, onChange: () => {},
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)), pollMs: 10000,
    exclusive: (_id, fn) => fn(), walletId: () => '', ...ctx };
  const running = new Set();     // ids of the swaps this page drives
  let stopped = false;
  // The page is closing, or another wallet is open: leave the swap as its record says.
  const halted = (s) => stopped || s.wallet !== C.walletId();

  // ---- records -------------------------------------------------------------
  const all = () => C.store.load() || [];
  function save(s, status){
    if (status && s.status !== status){ s.status = status; s.since = C.now(); }
    const list = all().filter((r) => r.id !== s.id);
    // Ended swaps are kept a while for the record; the oldest go first.
    const over = list.filter(ended).length - 19;
    let drop = Math.max(0, over);
    const kept = list.filter((r) => !(ended(r) && drop-- > 0));
    if (!ended(s)) delete s.read;
    C.store.save([...kept, JSON.parse(JSON.stringify(s))]);
    try { C.onChange(s); } catch {}
  }
  const note = (s, text) => { if (s.note !== text){ s.note = text; try { save(s); } catch {} } };

  // The UTXOs set aside for this wallet's purchases, and until when sellers refuse them for another: 0
  // while the purchase is open, a day after the deadline of one that locked an asset and was not paid
  // (what its cancel returned, too).
  function asideNow(except){
    const busy = new Map();
    for (const r of all()){
      if (r.role !== 'buyer' || r.id === except || !(r.aside || []).length) continue;
      const until = ended(r) ? r.aside_until || -1 : 0;
      if (until && until <= C.now()) continue;
      for (const u of r.aside) busy.set(u.txid + ':' + u.vout, until);
      if (until && r.payment) busy.set(r.payment.cancel_txid + ':0', until);
    }
    return busy;
  }
  // A purchase given up after the seller locked: its UTXOs wait.
  async function giveUp(s){
    if (s.lock && s.aside){
      let left = 6; try { left = Math.max(0, s.terms.deadline - await C.btc.tipHeight()); } catch {}
      s.aside_until = C.now() + left * 600000 + ASIDE_AFTER;
    }
    save(s, PL.CANCELLED);
  }

  // One index, one lock: a receiving key used twice is two sales paid once. The seconds of the
  // clock never repeat on one device, and a second device would have to start in the same second.
  function freshIndex(){
    const last = all().reduce((m, r) => Math.max(m, r.index || 0), 0);
    return Math.max(Math.floor(C.now() / 1000), last + 1) & 0x7fffffff;
  }

  // ---- the services --------------------------------------------------------
  async function ask(svc, method, path, body, ms = 15000){
    const headers = { ...(body ? { 'content-type': 'application/json' } : {}), ...(svc.token ? { authorization: 'Bearer ' + svc.token } : {}) };
    const r = await C.fetch(String(svc.url).replace(/\/$/, '') + path,
      { method, headers, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(ms) });
    let j = null; try { j = await r.json(); } catch {}
    if (!r.ok || !j) throw new Error((j && j.error) || `the completion service answered ${r.status}`);
    return j;
  }
  // Whether every service answers now. Asked before a trade is offered this way: a buyer does not
  // pay, and a seller does not lock, without them.
  async function ready(){
    if (!C.services.length) return false;
    const up = await Promise.all(C.services.map(async (v) => {
      try {
        const r = await C.fetch(String(v.url).replace(/\/$/, '') + '/jobs/none', { headers: v.token ? { authorization: 'Bearer ' + v.token } : {}, signal: AbortSignal.timeout(5000) });
        return (await r.json()).error === 'no such job';
      } catch { return false; }
    }));
    return up.every(Boolean);
  }
  const lockName = (s) => `${s.lock.txid}:${s.lock.vout}`;

  // ---- the buyer's checks --------------------------------------------------
  // Why the wallet must not pay yet; empty when it may. Every service must find the lock
  // payable, and what takes no node of one's own the wallet checks for itself.
  async function lockReasons(s){
    if (!C.services.length) return ['no completion service is configured'];
    const T = JSON.stringify(s.terms);
    const answers = await Promise.allSettled(C.services.map((v) => ask(v, 'POST', '/check-lock', { terms: s.terms, lock: lockName(s) })));
    const why = [];
    for (const a of answers){
      if (a.status !== 'fulfilled'){ why.push('a completion service did not answer: ' + (a.reason && a.reason.message)); continue; }
      const v = a.value;
      if (v.payable !== true) why.push(...((v.reasons && v.reasons.length) ? v.reasons : ['a completion service does not find the lock payable']));
    }
    if (why.length) return [...new Set(why)];
    const [tip, st, raw] = await Promise.all([C.btc.tipHeight(), C.seq.txStatus(s.lock.txid), C.seq.txHex(s.lock.txid)]);
    if (!st || !st.confirmed || !Number.isSafeInteger(st.anchor_height)) return ['your explorer does not show the lock in a block yet'];
    if (!raw || new C.wasm.Transaction(raw).txid().toString() !== s.lock.txid) return ['your explorer returned another transaction for the lock'];
    why.push(...C.wasm.payLockCheck(T, raw, s.lock.vout, st.anchor_height, tip));
    for (const a of answers){
      const v = a.value;
      if (v.lock_anchor !== st.anchor_height) why.push('the explorer and a completion service disagree on the lock\'s anchor');
      if (!same(await C.btc.blockHash(v.lock_anchor), v.anchor_hash)) why.push('the lock\'s anchor is not on Bitcoin\'s chain in your explorer');
    }
    return [...new Set(why)];
  }

  // The lock, from the maker's message or from the chain: the script the terms make is this
  // swap's own, so an output paying it with the agreed amount is the lock whoever tells of it.
  async function findLock(s){
    const T = JSON.stringify(s.terms);
    const spk = C.wasm.payLockScripts(T, C.btcNetwork).scriptPubkey;
    for (const u of await C.seq.findLock(spk)){
      const st = await C.seq.txStatus(u.txid);
      if (!st || !st.confirmed) continue;
      const raw = await C.seq.txHex(u.txid);
      const tip = await C.btc.tipHeight();
      // Only what the transaction itself says: the rest is asked again before paying.
      const why = C.wasm.payLockCheck(T, raw, u.vout, st.anchor_height, tip).filter((w) => /in the clear|leaves|no such output|replacement/.test(w));
      if (!why.length) return { txid: u.txid, vout: u.vout };
    }
    return null;
  }

  // Two drivers of one purchase could each sign a payment: one per swap, in this page and across
  // its tabs.
  async function own(id, fn){
    if (running.has(id)) return undefined;
    running.add(id);
    try { return await C.exclusive(id, fn); } finally { running.delete(id); }
  }

  // ---- agreeing (both directions) ------------------------------------------
  // The courier's half: asks for the payment lock, checks the maker's terms, lets the user
  // confirm. Returns the record, or null when the user said no.
  async function agree({ role, session, asset, atoms, sats, meta, confirm, termsMs = 30000 }){
    // Before the seller is asked for anything: once it locks, it has nothing back for two hours. The
    // claim and the refund pay their fee in the asset itself: one no producer takes trades another way.
    try { await C.seq.feeAtoms(asset, CLAIM_VSIZE); } catch (e){ C.log('paylock: no fee in this asset:', e && e.message); throw new PayLockUnsupported(); }
    if (role === 'buyer') await C.btc.ensure(BigInt(sats), asideNow());
    const index = freshIndex();
    const k = C.signer().payLockKeys(index);
    const mine = role === 'buyer' ? { buyer: k.buyer } : { seller: k.seller, receive_key: k.receiveKey };
    await session.send({ type: XcType.TermsRequest, pay_lock: mine,
      seq_amount: Number(atoms), btc_amount: Number(sats) });    // the price this offer makes, for a maker that has signed it again since
    let m;
    try { m = await session.recv([XcType.PayLockTerms, XcType.Terms, XcType.BtcLegLocked], termsMs); }
    catch (e){
      // A maker that only buys the hash-locked way refuses a request without its keys.
      if (/bad_pubkey/.test(String(e && e.message))) throw new PayLockUnsupported();
      throw e;
    }
    if (m.type !== XcType.PayLockTerms) throw new PayLockUnsupported(m);
    const terms = m.pay_lock && m.pay_lock.terms;
    const bad = termsRefusal(terms, { asset, atoms, sats, ...mine }, await C.btc.tipHeight());
    if (bad){ await session.fail('bad_terms', bad); throw new Error('Terms didn\'t match the offer: ' + bad); }
    const T = JSON.stringify(terms);
    C.wasm.payLockScripts(T, C.btcNetwork);          // throws on terms that make no lock
    const said = confirm ? await confirm(terms, CONFIRM_MS) : true;
    if (said !== true) await session.fail('cancelled', said === 'late' ? 'the taker took too long' : 'taker cancelled before committing');
    if (said === 'late') throw new Error('The swap was not confirmed in time.');
    if (!said) return null;
    // Asking the user took time: the deadline must still leave room.
    if (terms.deadline <= (await C.btc.tipHeight()) + PAY_MARGIN){
      await session.fail('bad_terms', 'the deadline is too close'); throw new Error('The offer\'s deadline passed while you were deciding - nothing was spent.');
    }
    const s = { id: k.buyer.slice(0, 16), wallet: C.walletId(), role, index, terms, meta: meta || {}, created: C.now() };
    if (role === 'buyer' && m.pay_lock.notice === true) s.asked = true;
    return s;
  }

  // ---- buying --------------------------------------------------------------
  // Runs a purchase from the open courier session to its end. Throws PayLockUnsupported before
  // anything is committed when the maker does not speak it.
  async function buy(opts){
    const { session } = opts;
    const s = await agree({ ...opts, role: 'buyer' });
    if (!s) return null;
    return own(s.id, async () => {
      const coins = await tellCoins(s, session);
      await session.send({ type: XcType.PayLockAccept, pay_lock: coins ? { coins } : {} });
      opts.onStart && opts.onStart(s);
      await awaitLock(s, session);
      return drive(s, session);
    });
  }

  // Writes the purchase down. A seller that asks is told, before it locks, which UTXOs will pay, each
  // signed by its key: one UTXO holds one lock at a time.
  async function tellCoins(s, session){
    if (!s.asked){ save(s, PL.AGREED); return null; }
    delete s.asked;
    let got;
    try {
      const T = JSON.stringify(s.terms);
      if (!session.maker) throw new Error('the offer names no maker key');
      got = await C.btc.setAside({ sats: BigInt(s.terms.price_sat), busy: asideNow(s.id),
        notice: (txid, vout, script) => C.wasm.payLockNotice(T, txid, vout, script, session.maker),
        signature: (message, script, signed) => C.wasm.payLockNoticeSignature(message, script, signed) });
    } catch (e){ await session.fail('cancelled', 'the buyer has no bitcoin to pay with'); throw e; }
    s.aside = got.coins.map((u) => ({ txid: u.txid, vout: u.vout }));
    try { save(s, PL.AGREED); } finally { got.release(); }
    return got.coins;
  }

  async function awaitLock(s, session){
    let told = null, dead = !session;
    if (session) session.recv(XcType.PayLockLocked, 45 * 60000).then((m) => { told = m.pay_lock || {}; }, (e) => {
      dead = true; if (/peer failed/.test(String(e && e.message))) s.refused = String(e.message);
    });
    while (!s.lock){
      if (halted(s)) throw new Halted();
      if (told && isTxid(told.txid) && Number.isSafeInteger(told.vout || 0)) s.lock = { txid: told.txid, vout: told.vout || 0 };
      else {
        try { s.lock = await findLock(s) || undefined; } catch {}
        if (!s.lock && s.refused){
          s.refused_why = refusedWhy(s.refused); save(s, PL.CANCELLED);      // the card says it: the review has closed by now
          throw new Error(s.refused_why || 'The maker could not lock the asset - nothing was spent.');
        }
        if (!s.lock && await tooLate(s)){ save(s, PL.CANCELLED); throw new Error('The maker never locked the asset - nothing was spent.'); }
        note(s, dead ? 'Looking for the seller\'s lock on the chain' : 'Waiting for the seller to lock the asset');
      }
      if (!s.lock) await C.sleep(Math.min(C.pollMs, 3000));
    }
    save(s);
  }
  async function tooLate(s){
    try { return (await C.btc.tipHeight()) + PAY_MARGIN >= s.terms.deadline; } catch { return false; }
  }

  // Takes a purchase from wherever its record stands to its end.
  async function drive(s, session){
    if (s.status === PL.AGREED) await pay(s, session);
    if (s.status === PL.PAYING) await handOver(s);
    if (session && s.claims){ try { await session.send({ type: XcType.PayLockClaims, pay_lock: { claims: s.claims } }); } catch {} }
    while (!ended(s)){
      if (halted(s)) return s;
      try { await watchPurchase(s); } catch (e){ C.log('paylock', s.id, e && e.message); }
      if (!ended(s)) await C.sleep(C.pollMs);
    }
    return s;
  }

  // Waits until the lock is safe, then signs and writes down the payment. Whatever fails on the way
  // (an explorer, a service, coins not confirmed yet) is tried again while there is time to pay:
  // the seller has already locked the asset for this purchase.
  async function pay(s, session){
    for (;;){
      if (halted(s)) throw new Halted();
      let why, text = 'Checking the seller\'s lock. This takes about a minute';
      try { why = await lockReasons(s); } catch (e){ why = [String((e && e.message) || e)]; }
      if (!why.length){
        try { return await prepare(s); }
        catch (e){
          if (e instanceof Halted) throw e;
          why = [String((e && e.message) || e)];
          text = 'Preparing your payment: ' + why[0] + '. Trying again';
        }
      }
      s.why = why[0];              // for whoever wants the detail; the page says it plainly
      C.log('paylock', s.id, 'not paid yet:', why[0]);
      if (await tooLate(s)){
        await giveUp(s);
        if (session) await session.fail('lock_refused', 'the buyer did not pay');
        throw new Error('The purchase was not made: ' + why.join('; ') + '. Nothing was spent.');
      }
      note(s, text);
      await C.sleep(Math.min(C.pollMs, 5000));
    }
  }

  async function prepare(s){
    const T = JSON.stringify(s.terms), signer = C.signer();
    const [genesis, lockTx] = await Promise.all([C.seq.genesis(), C.seq.txHex(s.lock.txid)]);
    const to = C.seq.ownSpk();
    const sign = (fee) => signer.payLockSignClaim(s.index, T, lockTx, s.lock.vout, to, BigInt(fee), false, genesis);
    const cap = BigInt(s.terms.atoms) / 2n;
    let fee = BigInt(C.seq.feeAtoms(s.terms.asset, CLAIM_VSIZE * CLAIM_FEE_HEADROOM)); if (fee > cap) fee = cap; if (fee < 1n) fee = 1n;
    const going = sign(fee);
    const top = C.wasm.payLockTopFee(going, BigInt(s.terms.atoms));
    const claims = top > fee && top <= cap ? [going, sign(top)] : [going];
    // nLockTime at the floor: no reorganization can mine the payment where it opens nothing.
    const { receiveAddress } = C.wasm.payLockScripts(T, C.btcNetwork);
    const p = await C.btc.build({ address: receiveAddress, sats: BigInt(s.terms.price_sat), lockTime: s.terms.floor, aside: s.aside, busy: asideNow(s.id) });
    try {
      C.wasm.payLockCheckPayment(T, p.hex);
      const values = BigUint64Array.from(p.inputs.map((i) => BigInt(i.value)));
      // Three times the payment's fee, so it is mined in the blocks left to it.
      const back = p.signCancel(C.wasm.payLockCancel(p.hex, values, C.btc.newSpk(), BigInt(p.sats_fee) * 3n, s.terms.deadline));
      // Signing took time, and a payment sent cannot be taken back once mined: look again.
      const why = await lockReasons(s);
      if (why.length) throw new Error('the lock stopped being payable: ' + why.join('; '));
      if (await tooLate(s)) throw new Error('too close to the deadline to pay');
      if (halted(s)) throw new Halted();
      s.claims = claims;
      s.claim_ids = claims.map((c) => new C.wasm.Transaction(c).txid().toString());
      s.payment = { txid: p.txid, hex: p.hex, cancel: back.hex, cancel_txid: back.txid,
        inputs: p.inputs.map((i) => ({ txid: i.txid, vout: i.vout })) };
      save(s, PL.PAYING);
    } catch (e){
      try { p.release && p.release(); } catch {}
      delete s.payment; delete s.claims; delete s.claim_ids; s.status = PL.AGREED;
      throw e;
    }
  }

  // Gives the services the claims, the payment and its cancel, and sends the payment. Bitcoin takes
  // the cancel from nobody before two blocks below the deadline, so a service cannot undo a payment
  // that has time left; from there it takes back one that did not confirm, this page closed or not. From here on it may be
  // out, whatever an error says. It waits for one service: without any, only this page would
  // complete the claim.
  async function handOver(s){
    const body = { terms: s.terms, lock: lockName(s), claims: s.claims, payment_hex: s.payment.hex, cancel: s.payment.cancel };
    for (;;){
      if (halted(s)) throw new Halted();
      if (await tooLate(s)){
        if (!s.handed){ await giveUp(s); throw new Error('Too close to the deadline to pay - nothing was spent.'); }
        break;       // a service may have it and have sent it: the watch below takes it back in time
      }
      if (!s.handed){ s.handed = true; save(s); }
      const got = await Promise.allSettled(C.services.map((v) => ask(v, 'POST', '/jobs', body)));
      const ids = got.map((g) => (g.status === 'fulfilled' ? g.value.id : null));
      if (ids.some(Boolean)){ s.jobs = ids; break; }
      s.why = (got[0] && got[0].reason && got[0].reason.message) || 'no answer';
      note(s, 'Reaching the service that completes the swap');
      await C.sleep(Math.min(C.pollMs, 5000));
    }
    save(s, PL.PAID);
    if (!s.jobs) return;
    note(s, 'Payment sent. Waiting for a Bitcoin block');
    try { await C.btc.broadcast(s.payment.hex); } catch (e){ C.log('paylock: the service sends the payment too:', e && e.message); }
  }

  async function watchPurchase(s){
    let spent = await C.seq.outspend(s.lock.txid, s.lock.vout);
    // A claim of this wallet's in a block is the lock's spend, whatever is said of the output.
    if (!(spent.spent && spent.confirmed)) for (const txid of s.claim_ids)
      if ((await C.seq.txStatus(txid)).confirmed) spent = { known: true, spent: true, confirmed: true, txid };
    if (spent.known && spent.spent && spent.confirmed){
      if (s.claim_ids.includes(spent.txid)){
        s.claim_txid = spent.txid;
        note(s, 'The asset arrived. Waiting for it to be final');
        if (await claimFinal(s)) save(s, PL.DONE);
        return;
      }
      s.refund_txid = spent.txid;
      const st = await C.btc.txStatus(s.payment.txid);
      if (st.confirmed) save(s, PL.LOST); else await giveUp(s);
      return;
    }
    const [st, tip] = await Promise.all([C.btc.txStatus(s.payment.txid), C.btc.tipHeight()]);
    if (st.confirmed){
      s.paid_height = st.height;
      if (st.height > s.terms.deadline){ note(s, 'The payment confirmed after the deadline'); return; }
      note(s, 'Paid. Collecting the asset');
      await completeOurselves(s, st);
      return;
    }
    // Another transaction took one of its coins for good (the cancel, or a send of this wallet's
    // from another device): the payment can no longer happen.
    for (const i of s.payment.inputs){
      const o = await C.btc.outspend(i.txid, i.vout);
      if (o.known && o.spent && o.confirmed && o.txid !== s.payment.txid){
        if (o.txid === s.payment.cancel_txid) s.returned = o.txid;
        return giveUp(s);
      }
    }
    if (tip >= s.terms.deadline - CANCEL_MARGIN){
      // Unconfirmed with two blocks left: take it back. Whichever of the two Bitcoin mines decides.
      note(s, 'The payment did not confirm in time. Taking it back');
      if (!(await C.btc.txStatus(s.payment.cancel_txid)).known){
        try { await C.btc.broadcast(s.payment.cancel); } catch (e){ C.log('paylock cancel:', e && e.message); }
      }
      return;
    }
    if (!st.known && s.jobs && !(await tooLate(s))){ try { await C.btc.broadcast(s.payment.hex); } catch {} }
  }

  // Final: a service's node says so, or the payment is too deep for Bitcoin to undo.
  async function claimFinal(s){
    const st = await C.btc.txStatus(s.payment.txid);
    if (st.confirmed && (await C.btc.tipHeight()) - st.height + 1 >= PAID_CONFS) return true;
    for (let i = 0; i < C.services.length; i++){
      if (!s.jobs || !s.jobs[i]) continue;
      try { if ((await ask(C.services[i], 'GET', '/jobs/' + s.jobs[i])).state === 'final') return true; } catch {}
    }
    return false;
  }

  // What the services do, from this page: the claim with its proof, once a Sequentia block is
  // anchored at the payment's block or above. A second copy of one claim is one claim.
  async function completeOurselves(s, st){
    const [anchor, lock] = await Promise.all([C.seq.tipAnchor(), C.seq.txStatus(s.lock.txid)]);
    if (!(anchor >= st.height) || !lock.confirmed) return;
    const heights = []; for (let h = st.height; h <= anchor; h++) heights.push(h);
    if (heights.length > 50) return;                    // the services link what a page need not fetch
    const headers = await Promise.all(heights.map((h) => C.btc.header(h)));
    const txids = await C.btc.blockTxids(st.block_hash);
    const coinbase = await C.btc.txHex(txids[0]);
    const source = JSON.stringify({ height: st.height, header: headers[0], txids, coinbase, payment: s.payment.hex,
      links: headers.slice(1), coinAnchor: lock.anchor_height });
    try { await C.seq.broadcast(C.wasm.payLockComplete(JSON.stringify(s.terms), s.claims[0], source)); }
    catch (e){ C.log('paylock: completing the claim:', e && e.message); }
  }

  // ---- selling -------------------------------------------------------------
  async function sell(opts){
    const { session } = opts;
    const s = await agree({ ...opts, role: 'seller' });
    if (!s) return null;
    return own(s.id, async () => {
      try { await lockAsset(s); }
      catch (e){ await session.fail('lock_failed', 'the seller could not lock the asset'); throw e; }
      opts.onStart && opts.onStart(s);
      try { await C.seq.broadcast(s.lock.hex); } catch (e){ C.log('paylock: sending the lock:', e && e.message); }
      try { await session.send({ type: XcType.PayLockLocked, pay_lock: { txid: s.lock.txid, vout: s.lock.vout } }); } catch {}
      return watchUntilEnd(s);
    });
  }

  async function lockAsset(s){
    const { scriptPubkey } = C.wasm.payLockScripts(JSON.stringify(s.terms), C.btcNetwork);
    const refused = async (txids) => {
      const r = await ask(C.services[0] || {}, 'POST', '/check-funding', { txids, asset: s.terms.asset });
      return new Set(Object.keys(r.refused || {}));
    };
    const l = await C.seq.buildLock({ spk: scriptPubkey, asset: s.terms.asset, atoms: BigInt(s.terms.atoms), refused });
    s.lock = { txid: l.txid, vout: l.vout, hex: l.hex };
    await protect(s);
    save(s, PL.LOCKING);      // before it is sent: with the record alone the wallet refunds it
    note(s, 'Locking your asset');
  }

  // Hands the services the signed refund and a note only this wallet reads, before the lock is sent:
  // with them the asset comes home, and the sale is found again, from the recovery phrase alone
  // (paylock-recover.js). One service is enough; without any, nothing is locked.
  async function protect(s){
    const T = JSON.stringify(s.terms), signer = C.signer(), genesis = await C.seq.genesis(), to = C.seq.ownSpk();
    const cap = BigInt(s.terms.atoms) / 2n, going = BigInt(C.seq.feeAtoms(s.terms.asset, CLAIM_VSIZE));
    const fees = [...new Set(REFUND_FEES.map((n) => { const f = going * n; return f > cap ? cap : f < 1n ? 1n : f; }))];
    const refunds = fees.map((fee) => signer.payLockSignRefund(s.index, T, s.lock.hex, s.lock.vout, to, fee, false, genesis));
    const sealed = await sealSale(await saleKey(C.root()), lockName(s), { index: s.index, terms: s.terms });
    const got = await Promise.allSettled(C.services.map((v) => ask(v, 'POST', '/refunds',
      { terms: s.terms, lock: lockName(s), lock_tx: s.lock.hex, refunds, note: sealed })));
    if (!got.some((g) => g.status === 'fulfilled' && g.value.id)){
      const e = got.find((g) => g.status === 'rejected');
      throw new Error('no completion service took the refund: ' + ((e && e.reason && e.reason.message) || 'no answer'));
    }
    s.refund_ids = refunds.map((h) => new C.wasm.Transaction(h).txid().toString());
    s.refunds = refunds;
  }

  async function watchUntilEnd(s){
    while (!ended(s)){
      if (halted(s)) return s;
      try { await watchSale(s); } catch (e){ C.log('paylock', s.id, e && e.message); }
      if (!ended(s)) await C.sleep(C.pollMs);
    }
    return s;
  }

  async function watchSale(s){
    const T = JSON.stringify(s.terms);
    const { receiveAddress, receiveScriptPubkey } = C.wasm.payLockScripts(T, C.btcNetwork);
    const [paid, tip] = await Promise.all([C.btc.paymentsTo(receiveAddress, receiveScriptPubkey), C.btc.tipHeight()]);
    const good = paid.filter((p) => p.confirmed && BigInt(p.value) >= BigInt(s.terms.price_sat));
    const inTime = good.filter((p) => p.height > s.terms.floor && p.height <= s.terms.deadline).sort((a, b) => a.height - b.height)[0];
    // Whatever else confirmed at the address is this wallet's too.
    for (const p of paid.filter((x) => x.confirmed)) await collect(s, T, p);
    if (inTime){
      if (s.paid_by !== inTime.txid){ s.paid_by = inTime.txid; s.paid_height = inTime.height; save(s, PL.PAID); }
      const confs = tip - inTime.height + 1;
      const c = s.collected && s.collected[inTime.txid + ':' + inTime.vout];
      const home = c && (await C.btc.txStatus(c)).confirmed;
      note(s, home ? 'The bitcoin is in your wallet' : 'Paid. Moving the bitcoin to your wallet');
      if (home && confs >= PAID_CONFS) save(s, PL.DONE);
      return;
    }
    if (s.paid_by){ delete s.paid_by; delete s.paid_height; save(s, PL.LOCKING); note(s, 'The payment left Bitcoin\'s chain'); }
    if (tip < s.terms.deadline){
      const st = await C.seq.txStatus(s.lock.txid);
      if (!st.known) await C.seq.broadcast(s.lock.hex);     // a reorganization may have dropped it
      note(s, st.confirmed ? 'Asset locked. Waiting for the buyer\'s payment to confirm' : 'Locking your asset');
      return;
    }
    const spent = await C.seq.outspend(s.lock.txid, s.lock.vout);
    // Sent by this page, by a service, or by this wallet on another device.
    if (spent.known && spent.spent && spent.confirmed && (spent.txid === s.refund_txid || (s.refund_ids || []).includes(spent.txid))){
      s.refund_txid = spent.txid; delete s.refunds; return save(s, PL.REFUNDED);
    }
    if (spent.known && spent.spent) return;
    note(s, 'Nobody paid. Your asset comes back about an hour after the deadline');
    for (const hex of s.refunds || []){
      try { await C.seq.broadcast(hex); return; } catch (e){ C.log('paylock: the refund is not due yet:', e && e.message); }
    }
    const cap = BigInt(s.terms.atoms) / 2n;
    let fee = BigInt(C.seq.feeAtoms(s.terms.asset, CLAIM_VSIZE)); if (fee > cap) fee = cap; if (fee < 1n) fee = 1n;
    const hex = C.signer().payLockSignRefund(s.index, T, s.lock.hex, s.lock.vout, C.seq.ownSpk(), fee, false, await C.seq.genesis());
    // Written first: the refund's id is how the wallet knows it from a claim.
    s.refund_txid = new C.wasm.Transaction(hex).txid().toString(); save(s);
    try { await C.seq.broadcast(hex); } catch (e){ C.log('paylock: the refund is not due yet:', e && e.message); }
  }

  // Moves a confirmed payment out of the lock's receiving script, which ordinary sends cannot
  // spend, to an ordinary address.
  async function collect(s, T, p){
    const name = p.txid + ':' + p.vout;
    const o = await C.btc.outspend(p.txid, p.vout);
    if (!o.known || (o.spent && (!s.collected || o.confirmed || s.collected[name]))) return;
    const sat = BigInt(p.value);
    let fee = BigInt(Math.ceil(COLLECT_VSIZE * Number(await C.btc.feeRate()))); if (fee > sat / 2n) fee = sat / 2n;
    const txid = await C.btc.broadcast(C.signer().payLockCollect(s.index, T, p.txid, p.vout, sat, C.btc.newSpk(), fee));
    s.collected = { ...(s.collected || {}), [name]: txid };
    save(s);
  }

  // ---- after a reload ------------------------------------------------------
  // Drives every swap whose record is not at its end. Safe to call at any time.
  function resume(){
    for (const { id, wallet, status } of all()){
      if (ENDED.has(status) || running.has(id) || wallet !== C.walletId()) continue;
      own(id, async () => {
        const s = all().find((r) => r.id === id);        // as it stands now that this page holds it
        if (!s || ended(s)) return;
        if (s.role === 'seller') return watchUntilEnd(s);
        if (!s.lock) await awaitLock(s, null);
        return drive(s, null);
      }).catch((e) => C.log('paylock resume', id, e && e.message));
    }
  }

  // A sale found again from the phrase (paylock-recover.js) goes on like any other.
  function adopt(rec){
    if (all().some((r) => r.id === rec.id)) return false;
    save({ ...rec, wallet: C.walletId() });
    resume();
    return true;
  }

  // An ended swap stays on the page until the user has read it.
  const mine = () => all().filter((s) => s.wallet === C.walletId());
  function dismiss(id){ const s = mine().find((r) => r.id === id); if (s && ended(s)){ s.read = true; try { save(s); } catch {} } }

  return { buy, sell, resume, ready, dismiss, adopt, ask, shown: () => mine().filter((s) => !(ended(s) && s.read)).sort((a, b) => b.created - a.created), list: all, active: () => all().filter((s) => !ended(s) && s.wallet === C.walletId()), stop: () => { stopped = true; },
    available: () => !!(C.services.length && C.wasm.payLockScripts && C.wasm.payLockComplete),
    _test: { lockReasons, findLock, watchSale, watchPurchase, handOver, pay, save } };
}

// What a swap is doing, for the wallet's pages: a headline, and whether the page may close.
export function describe(s){
  const buyer = s.role === 'buyer';
  switch (s.status){
    case PL.AGREED: return { text: s.note || 'Waiting for the seller to lock the asset', keepOpen: true };
    case PL.PAYING: return { text: s.note || 'Sending your payment', keepOpen: true };
    case PL.LOCKING: return { text: s.note || 'Locking your asset', keepOpen: false };
    case PL.PAID: return { text: s.note || (buyer ? 'Payment sent' : 'Paid'), keepOpen: false };
    case PL.DONE: return { text: buyer ? 'Swap complete: the asset is in your wallet' : 'Swap complete: the bitcoin is in your wallet', keepOpen: false, end: true };
    case PL.REFUNDED: return { text: 'Nobody paid: your asset is back in your wallet', keepOpen: false, end: true };
    case PL.CANCELLED: return { text: s.returned ? 'The payment did not confirm in time, so your wallet took it back. Only the network fee was spent' : s.refused_why || 'The swap did not go through. Nothing was paid', keepOpen: false, end: true };
    case PL.LOST: return { text: 'The payment confirmed after the deadline, so it did not buy the asset. Only the seller can return it', keepOpen: false, end: true };
    default: return { text: s.note || '', keepOpen: false };
  }
}
