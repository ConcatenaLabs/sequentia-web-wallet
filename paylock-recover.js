// ---------------------------------------------------------------------------
// paylock-recover.js: a payment-lock sale under way, found again from the recovery phrase alone.
//
// The record of a sale (paylock.js) lives in this browser. Without it a wallet cannot rebuild the
// lock's refund, which needs the buyer's key. So before the lock is sent, sell() hands the services
// the refund, already signed (protect): they send it when it is due and nobody paid, and the asset
// is back in the wallet whatever became of this browser. Nothing is written on the chain for it.
//
// A wallet opened from its phrase then looks at its own history (find). Each output it paid to a
// taproot script may be such a lock, and says by itself which one it is:
//
//   spent by the buyer's claim   the claim shows the whole of the terms but the seller's keys, and
//                                those come from the phrase: the bitcoin is found with no help
//   not spent yet                the services keep a note this wallet sealed to itself, with the
//                                terms and the keys' index: the sale goes on as if never lost
//   spent by a refund            the asset is home already: nothing to do
//
// Only the first of these and the last hold when no service answers: until the buyer claims or the
// refund is sent, an unpaid sale rests on the services that took it (one is enough).
// ---------------------------------------------------------------------------

import { readTxBytes } from './own-txs.js';

export const SALE_KEY_PATH = "m/1017'/10'/0'";
const SALE_KEY_INFO = 'sequentia/paylock-sale/v1';

const subtle = () => globalThis.crypto.subtle;
const hexOf = (a) => [...new Uint8Array(a)].map((b) => b.toString(16).padStart(2, '0')).join('');
const bytesOf = (h) => Uint8Array.from(String(h).match(/../g) || [], (b) => parseInt(b, 16));
const text = (s) => new TextEncoder().encode(s);

// The key this wallet seals its notes to, from the root of its own key tree (an HDKey).
export async function saleKey(root){
  const child = root.derive(SALE_KEY_PATH);
  if (!child.privateKey) throw new Error('the note key needs the private key tree');
  const base = await subtle().importKey('raw', child.privateKey, 'HKDF', false, ['deriveKey']);
  return subtle().deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(0), info: text(SALE_KEY_INFO) }, base,
    { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}
// What a sale is, sealed: AES-256-GCM under a random nonce, bound to its lock ("txid:vout").
export async function sealSale(key, lock, { index, terms }){
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const body = await subtle().encrypt({ name: 'AES-GCM', iv, additionalData: text(lock) }, key, text(JSON.stringify({ index, terms })));
  return hexOf(iv) + hexOf(body);
}
export async function openSale(key, lock, note){
  try {
    const b = bytesOf(note);
    const plain = await subtle().decrypt({ name: 'AES-GCM', iv: b.subarray(0, 12), additionalData: text(lock) }, key, b.subarray(12));
    const v = JSON.parse(new TextDecoder().decode(plain));
    return Number.isSafeInteger(v.index) && v.terms && typeof v.terms === 'object' ? v : null;
  } catch { return null; }
}

// The claim leaf (SWK's PayLockTerms::claim_leaf), wherever it stands in a transaction's bytes:
// <buyer> CHECKSIGVERIFY INSPECTBTCPAYMENT DROP DUP <F> GREATERTHAN VERIFY <D> LESSTHANOREQUAL
// VERIFY <field> INSPECTBTCTX 0 EQUALVERIFY <script hash> EQUALVERIFY <price> GREATERTHANOREQUAL64.
// What it reads is a candidate: the caller rebuilds the lock's script from it.
const NUM = '(01..|02.{4}|03.{6}|04.{8})';
const LEAF = new RegExp(`20([0-9a-f]{64})ad..7576${NUM}a069${NUM}a169....008820([0-9a-f]{64})8808([0-9a-f]{16})`, 'g');
const le = (h) => BigInt('0x' + (h.match(/../g) || []).reverse().join(''));
export function claimLeaves(txHex){
  const out = [];
  for (const m of String(txHex).toLowerCase().matchAll(LEAF)){
    if (m.index % 2) continue;
    out.push({ buyer: m[1], floor: Number(le(m[2].slice(2))), deadline: Number(le(m[3].slice(2))), program: m[4], price_sat: Number(le(m[5])) });
  }
  return out;
}
// The hash a P2WSH address of this receiving key holds: wsh(and_v(v:pk(K),older(1))).
export async function receiveProgram(receiveKey){
  return hexOf(await subtle().digest('SHA-256', bytesOf('21' + receiveKey + 'ad51b2')));
}

// ctx:
//   wasm, btcNetwork, signer()      as for paylock.js
//   btc { paymentsTo, outspend }    seq { outspend, txHex, txStatus, blockTime(txid) }
//   root()                          the wallet's key tree
//   services                        [{ url, token? }], and ask(service, method, path) of paylock.js
//   ownSpends()                     [{ txid, hex() }]: the wallet's transactions that spent its coins
//   known()                         Set of "txid:vout": the locks its records hold
//   checked                         { has(txid), add(txid) }: transactions that need no other look
//   now(), log(...)
export function createRecovery(C){
  const now = () => (C.now ? C.now() : Date.now()), log = (...a) => { if (C.log) C.log(...a); };
  // A lock's keys carry the second it was agreed in (paylock.js freshIndex): a few minutes before
  // its block. Nearest first, then an hour ahead for a clock that was wrong, then a day either way.
  function* indexes(at){
    for (let i = at; i > at - 7200; i--) yield i;
    for (let i = at + 1; i < at + 3600; i++) yield i;
    for (let i = at - 7200; i > at - 86400; i--) yield i;
    for (let i = at + 3600; i < at + 86400; i++) yield i;
  }
  async function indexOf(program, blockTime){
    let n = 0;
    for (const i of indexes(blockTime)){
      const k = C.signer().payLockKeys(i);
      if (await receiveProgram(k.receiveKey) === program) return i;
      if (++n % 200 === 0) await new Promise((r) => setTimeout(r, 0));     // the page stays usable
    }
    return null;
  }
  // The record of a sale at `index` on `terms`, if they make this very lock with this wallet's keys.
  function record(lock, index, terms, spk){
    const k = C.signer().payLockKeys(index);
    if (terms.seller !== k.seller || terms.receive_key !== k.receiveKey) return null;
    if (C.wasm.payLockScripts(JSON.stringify(terms), C.btcNetwork).scriptPubkey !== spk) return null;
    return { id: k.buyer.slice(0, 16), role: 'seller', index, terms, lock, meta: {}, created: index * 1000, status: 'locking', found: true };
  }
  // Whether the payment of a claimed sale was moved to the wallet already.
  async function collected(terms){
    const { receiveAddress, receiveScriptPubkey } = C.wasm.payLockScripts(JSON.stringify(terms), C.btcNetwork);
    const paid = (await C.btc.paymentsTo(receiveAddress, receiveScriptPubkey)).filter((p) => p.confirmed);
    for (const p of paid){ const o = await C.btc.outspend(p.txid, p.vout); if (!(o.known && o.spent && o.confirmed)) return false; }
    return paid.length > 0;
  }
  async function fromClaim(lock, out, spender, lockTxid){
    const at = await C.seq.blockTime(lockTxid);
    for (const leaf of claimLeaves(await C.seq.txHex(spender))){
      const index = await indexOf(leaf.program, at);
      if (index == null) continue;
      const k = C.signer().payLockKeys(index);
      const terms = { asset: out.asset, atoms: Number(out.value), price_sat: leaf.price_sat, buyer: leaf.buyer, seller: k.seller,
        receive_key: k.receiveKey, floor: leaf.floor, deadline: leaf.deadline, refund_at: leaf.deadline };
      const r = record(lock, index, terms, out.script);
      if (r) return r;
    }
    return null;
  }
  // -> { rec } | { none: true } every service answered and none has it | {} not known yet
  async function fromServices(lock, out){
    const name = `${lock.txid}:${lock.vout}`;
    let missing = 0;
    for (const v of C.services){
      let j; try { j = await C.ask(v, 'GET', '/refunds/' + name); }
      catch (e){ if (/no such sale/.test(String(e && e.message))) missing++; continue; }
      const s = j.note && await openSale(await saleKey(C.root()), name, j.note);
      const rec = s && record(lock, s.index, s.terms, out.script);
      if (rec) return { rec: { ...rec, refund_ids: j.refund_txids || [] } };
      missing++;                                     // not this wallet's note
    }
    return missing === C.services.length ? { none: true } : {};
  }
  // The sales this wallet made and holds no record of, that are not at their end.
  async function find(){
    const out = [], known = C.known();
    for (const spend of await C.ownSpends()){
      const { txid } = spend;
      if (C.checked.has(txid)) continue;
      try {
        const hex = spend.hex(), t = readTxBytes(hex);
        if (!t) continue;
        const st = await C.seq.txStatus(txid);
        let open = !st.confirmed;
        for (let vout = 0; vout < t.outs.length; vout++){
          const o = t.outs[vout];
          if (!/^5120[0-9a-f]{64}$/.test(o.script || '') || o.value == null || !o.asset || known.has(txid + ':' + vout)) continue;
          const lock = { txid, vout, hex }, sp = await C.seq.outspend(txid, vout);
          if (sp.spent && sp.confirmed){
            const rec = await fromClaim(lock, o, sp.txid, txid);
            if (rec && !(await collected(rec.terms))){ out.push(rec); open = true; }
            continue;
          }
          const r = await fromServices(lock, o);
          if (r.rec){ out.push(r.rec); open = true; }
          // Another kind of taproot payment, or a sale no service took. It can still be claimed, and
          // the claim then tells what it was: looked at again until a week has passed.
          else if (!r.none || now() / 1000 - await C.seq.blockTime(txid) < 7 * 86400) open = true;
        }
        if (!open) C.checked.add(txid);
      } catch (e){ log('looking for sales in', txid, e && e.message); }       // read again next time
    }
    return out;
  }
  return { find };
}
