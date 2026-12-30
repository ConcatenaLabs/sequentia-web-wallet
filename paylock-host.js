// ---------------------------------------------------------------------------
// paylock-host.js: what paylock.js needs of a wallet, over two Esplora servers, the wallet's own
// bitcoin and SWK. No DOM and no page globals, so the regtest proof runs this same file.
// ---------------------------------------------------------------------------

import { btc } from './btc.js';
import { parseElementsTx } from './own-txs.js';
import { explorerScriptHash } from './explorer-script-hash.js';
import { finishNonReplaceablePset } from './swap-lock-finality.js';
import { LS_KEY } from './paylock.js';

const hexOf = (a) => [...a].map((b) => b.toString(16).padStart(2, '0')).join('');
const bytesOf = (h) => Uint8Array.from(String(h).match(/../g) || [], (b) => parseInt(b, 16));
const TXID = /^[0-9a-f]{64}$/;

// One Esplora server. `known: false` is only said on its own word (a 404), never on a failure to
// read, which throws: the callers retry a failure and act on an answer.
export function esplora(base, fetchFn = (...a) => fetch(...a)){
  const get = async (path) => {
    const r = await fetchFn(base + path, { cache: 'no-store', signal: AbortSignal.timeout(15000) });
    if (r.status === 404) return null;
    if (!r.ok) throw new Error(`the explorer answered ${r.status}`);
    return r;
  };
  const must = async (path) => { const r = await get(path); if (!r) throw new Error('the explorer does not know ' + path); return r; };
  const text = async (path) => (await (await must(path)).text()).trim();
  const json = async (path) => (await must(path)).json();
  const api = {
    json, text,
    async tipHeight(){ const n = Number(await text('/blocks/tip/height')); if (!Number.isSafeInteger(n) || n <= 0) throw new Error('the tip height is unreadable'); return n; },
    blockHash: (h) => text('/block-height/' + h),
    async header(h){ return text(`/block/${await text('/block-height/' + h)}/header`); },
    blockTxids: (hash) => json(`/block/${hash}/txids`),
    txHex: (txid) => text(`/tx/${txid}/hex`),
    async tx(txid){ const r = await get('/tx/' + txid); return r ? r.json() : null; },
    async outspend(txid, vout){
      const r = await get(`/tx/${txid}/outspend/${vout}`);
      if (!r) return { known: false, spent: false };
      const o = await r.json();
      return { known: true, spent: o.spent === true, txid: o.txid || null, confirmed: !!(o.status && o.status.confirmed) };
    },
    async utxosOf(spkHex){ return json(`/scripthash/${await explorerScriptHash(spkHex)}/utxo`); },
    async broadcast(hex){
      const r = await fetchFn(base + '/tx', { method: 'POST', body: hex, signal: AbortSignal.timeout(20000) });
      const t = (await r.text()).trim();
      if (r.ok && TXID.test(t)) return t;
      throw new Error(t || `the explorer answered ${r.status}`);
    },
  };
  return api;
}
// A transaction the node already has counts as sent.
const already = (e) => /already[- ]in[- ](mempool|block ?chain)|already known|outputs already in utxo set/i.test(String(e && e.message));

// The rate that gets into the next block, from the server's estimates, read at most once a minute;
// 0 when it gives none.
export function feeEstimate(base, fetchFn){
  const x = esplora(base, fetchFn);
  let at = 0, rate = 0;
  return async () => {
    if (Date.now() - at > 60000){
      try { const e = await x.json('/fee-estimates'); rate = Number(e['1'] || e['2'] || 0) || 0; } catch {}
      at = Date.now();
    }
    return rate;
  };
}

// The Bitcoin side. `wallet`:
//   gather()        [{ txid, vout, value, script, priv, confirmed }], the wallet's coins
//   changeAddress() a fresh address of its own; usedChange() once it is used
//   feeRate()       sat/vB for the next block, or a promise of it
// A payment heavier than SWK's MAX_OWN_PAYMENT_BYTES (400 without its witness) is refused: with change,
// one of more than seven of the wallet's coins.
const MOST_COINS = 7;
const tooMany = () => Object.assign(new Error('Your BTC is split into too many pieces (UTXOs) for one swap. Swap a smaller amount, or send all your BTC to your own address to join them and swap after one confirmation.'), { noFunds: true });
const nameOf = (u) => u.txid + ':' + u.vout;
// `busy` maps the UTXOs set aside for this wallet's other purchases to when they are free again (ms), or
// to 0 while the purchase is open.
const setAside = (until) => Object.assign(new Error(until
  ? 'You did not pay for an earlier swap in time, so sellers do not accept the same BTC again until ' + new Date(until).toLocaleString([], { weekday: 'long', hour: '2-digit', minute: '2-digit' }) + '. You can swap with other BTC.'
  : 'Your BTC is set aside for a swap that is still open. Try again when it ends, or swap a smaller amount.'), { noFunds: true });
export function bitcoinSide(base, wallet, network = btc.TEST_NETWORK, fetchFn){
  const x = esplora(base, fetchFn);
  const held = new Set();             // coins of a payment signed and not yet sent
  const vbytes = (nin, spks) => Math.ceil(10.75 + 68 * nin + spks.reduce((s, k) => s + 9 + k.length, 0));
  const spkOf = (address) => btc.OutScript.encode(btc.Address(network).decode(address));
  const big = (a, b) => (a.value < b.value ? 1 : a.value > b.value ? -1 : 0);
  // The wallet's confirmed UTXOs a purchase may spend, the largest first.
  const usable = async (busy = new Map()) => (await wallet.gather()).filter((u) => u.confirmed && !held.has(nameOf(u)) && !busy.has(nameOf(u))).sort(big);
  // Why the usable ones do not pay for `sats`: other purchases hold the rest, or there is no more.
  const short = async (sats, busy, otherwise) => {
    const all = (await wallet.gather()).filter((u) => u.confirmed && busy && busy.has(nameOf(u)));
    if (!all.length || all.concat(await usable(busy)).reduce((s, u) => s + u.value, 0n) < sats) return otherwise;
    const times = all.map((u) => busy.get(nameOf(u)));
    return setAside(times.includes(0) ? 0 : Math.max(...times));
  };
  return {
    tipHeight: x.tipHeight, blockHash: x.blockHash, header: x.header, blockTxids: x.blockTxids, txHex: x.txHex, outspend: x.outspend,
    feeRate: async () => Math.max(1, Number(await wallet.feeRate()) || 1),
    newSpk(){ return hexOf(spkOf(wallet.changeAddress())); },
    async txStatus(txid){
      const t = await x.tx(txid);
      if (!t) return { known: false, confirmed: false };
      const st = t.status || {};
      return { known: true, confirmed: !!st.confirmed, height: st.block_height, block_hash: st.block_hash };
    },
    async paymentsTo(_address, spkHex){
      const seen = new Map();
      for (const t of await x.json(`/scripthash/${await explorerScriptHash(spkHex)}/txs`))
        (t.vout || []).forEach((o, vout) => {
          if (o.scriptpubkey === spkHex) seen.set(t.txid + ':' + vout, { txid: t.txid, vout, value: o.value,
            confirmed: !!(t.status && t.status.confirmed), height: t.status && t.status.block_height });
        });
      return [...seen.values()];
    },
    async broadcast(hex){
      try { return await x.broadcast(hex); }
      catch (e){ if (already(e)) return btc.Transaction.fromRaw(bytesOf(hex), { allowUnknownOutputs: true, allowUnknownInputs: true }).id; throw e; }
    },
    async ensure(sats, busy){
      const coins = await usable(busy);
      const rate = await this.feeRate(); let sum = 0n, n = 0;
      // One P2WSH output (43 vB) and the wallet's inputs: what the payment weighs without change.
      for (const u of coins){ sum += u.value; n++; if (sum >= sats + BigInt(Math.ceil((10.75 + 68 * n + 43) * rate))){ if (n > MOST_COINS) throw tooMany(); return; } }
      throw await short(sats, busy, Object.assign(new Error('Your confirmed BTC does not cover this amount and the network fee. Bitcoin you received a moment ago can be used after its first confirmation.'), { noFunds: true }));
    },
    // Picks the UTXOs that will pay `sats` and signs, with the key of each, that they are set aside for
    // one lock. `notice(txid, vout, script)` is what to sign and `signature(message, script, signed)`
    // reads the answer: a transaction that spends nothing real, so it can move no bitcoin. The UTXOs are
    // held until release(), called once the swap's record names them.
    async setAside({ sats, busy, notice, signature }){
      const coins = await usable(busy), rate = await this.feeRate();
      const need = (n, r) => sats + BigInt(Math.ceil((10.75 + 68 * n + 43 + 31) * r));
      const sel = []; let sum = 0n;
      // Half as much again for the fee, which may rise before the payment is signed.
      for (const u of coins){ if (sel.length === MOST_COINS || (sel.length && sum >= need(sel.length, rate * 1.5))) break; sel.push(u); sum += u.value; }
      if (sum < sats) throw await short(sats, busy, coins.length > MOST_COINS ? tooMany() : new Error('not enough confirmed BTC for the amount and the network fee'));
      for (const u of sel) held.add(nameOf(u));
      const release = () => { for (const u of sel) held.delete(nameOf(u)); };
      try {
        const signed = sel.map((u) => {
          const script = hexOf(u.script), { message, tx } = notice(u.txid, u.vout, script);
          const t = btc.Transaction.fromRaw(bytesOf(tx), { allowUnknownOutputs: true });
          t.updateInput(0, { witnessUtxo: { script: u.script, amount: 0n } });
          t.sign(u.priv); t.finalize();
          return { txid: u.txid, vout: u.vout, sig: signature(message, script, t.hex) };
        });
        return { coins: signed, release };
      } catch (e){ release(); throw e; }
    },
    // Builds and signs the buyer's payment and hands back what signs its cancel. The payment
    // signals replacement, so the cancel can take it back while it waits.
    // It spends the UTXOs set aside for it (`aside`), or others when they are gone or the fee outgrew them:
    // the seller has locked by then.
    async build({ address, sats, lockTime, aside, busy }){
      const rate = await this.feeRate(), to = spkOf(address), change = wallet.changeAddress(), changeSpk = spkOf(change);
      const fee = (n, withChange) => BigInt(Math.ceil(vbytes(n, withChange ? [to, changeSpk] : [to]) * rate));
      const mine = new Set((aside || []).map(nameOf));
      const free = await usable(busy), own = free.filter((u) => mine.has(nameOf(u)));
      const choose = (coins) => {
        const sel = []; let sum = 0n;
        for (const u of coins){ sel.push(u); sum += u.value; if (sum >= sats + fee(sel.length, true)) break; }
        return { sel, sum };
      };
      let { sel, sum } = choose(own);
      if (sum < sats + fee(sel.length, false)) ({ sel, sum } = choose(free));
      if (sum < sats + fee(sel.length, false)) throw new Error('not enough confirmed BTC for the amount and the network fee');
      if (sel.length > MOST_COINS) throw tooMany();
      let left = sum - sats - fee(sel.length, true);
      if (left < 294n) left = 0n;                      // dust is not worth an output
      const opts = { lockTime, allowUnknownOutputs: true };
      const add = (tx) => { for (const u of sel) tx.addInput({ txid: u.txid, index: u.vout, sequence: 0xfffffffd, witnessUtxo: { script: u.script, amount: u.value } }); return tx; };
      const sign = (tx) => {
        const keys = new Map(sel.map((u) => [hexOf(u.priv), u.priv]));
        for (const k of keys.values()) tx.sign(k);
        tx.finalize(); return tx;
      };
      const tx = add(new btc.Transaction(opts));
      tx.addOutput({ script: to, amount: sats });
      if (left > 0n){ tx.addOutput({ script: changeSpk, amount: left }); }
      sign(tx);
      const names = sel.map((u) => u.txid + ':' + u.vout);
      for (const n of names) held.add(n);
      if (left > 0n && wallet.usedChange) wallet.usedChange();
      return { hex: tx.hex, txid: tx.id, sats_fee: sum - sats - left,
        inputs: sel.map((u) => ({ txid: u.txid, vout: u.vout, value: u.value })),
        release: () => { for (const n of names) held.delete(n); },
        // SWK sets the cancel's outputs and fee; the inputs are the payment's own.
        signCancel: (unsigned) => {
          // Its lock time is SWK's too: Bitcoin takes it from nobody before the deadline is near.
          const { outputs, lockTime: from } = btc.RawTx.decode(bytesOf(unsigned));
          const c = add(new btc.Transaction({ lockTime: from, allowUnknownOutputs: true }));
          for (const o of outputs) c.addOutput({ script: o.script, amount: o.amount });
          sign(c);
          return { hex: c.hex, txid: c.id };
        } };
    },
  };
}

// The Sequentia side. `wallet`:
//   lwk            { Address, AssetId, Pset, OutPoint }
//   network(), wollet(), signer()
//   exclusive(fn)  runs fn with no other use of the wollet
//   ownSpk()       this wallet's scriptPubKey, unblinded, hex
//   feeRateOf(asset) the fee market's rate (atoms per reference unit, scaled 1e8); throws when unpriced
//   feeRate        reference units per 1000 vB
//   policy()       the policy asset's id
//   onSent(tx, hex) after this wallet's own lock is broadcast
//   anchorOf(blockHash) optional, when the explorer's status carries no anchor
export function sequentiaSide(base, wallet, fetchFn){
  const x = esplora(base, fetchFn);
  let genesis = null;
  const anchorIn = async (st) => {
    if (st.bitcoin_anchor && Number.isSafeInteger(st.bitcoin_anchor.height)) return st.bitcoin_anchor.height;
    if (st.block_hash && wallet.anchorOf) return wallet.anchorOf(st.block_hash);
    return null;
  };
  const lockTxs = new Map();
  return {
    txHex: x.txHex, outspend: x.outspend, ownSpk: () => wallet.ownSpk(),
    async genesis(){ return genesis || (genesis = await x.blockHash(0)); },
    async txStatus(txid){
      const t = await x.tx(txid);
      if (!t) return { known: false, confirmed: false };
      const st = t.status || {};
      return { known: true, confirmed: !!st.confirmed, anchor_height: st.confirmed ? await anchorIn(st) : null };
    },
    async blockTime(txid){ const t = await x.tx(txid); return (t && t.status && t.status.block_time) || Math.floor(Date.now() / 1000); },
    async tipAnchor(){
      const hash = await x.text('/blocks/tip/hash'), b = await x.json('/block/' + hash);
      return anchorIn({ ...b, block_hash: hash });
    },
    async findLock(spk){ return (await x.utxosOf(spk)).map((u) => ({ txid: u.txid, vout: u.vout || 0 })); },
    // A fee in atoms of `asset`, at the wallet's rate. Unpriced, it throws: a claim whose fee no
    // producer takes is never mined, and the seller would refund.
    feeAtoms(asset, vsize){
      const rate = BigInt(wallet.feeRateOf(asset));
      const ref = BigInt(Math.ceil(wallet.feeRate * vsize / 1000));
      return (ref * 100000000n + rate - 1n) / rate;
    },
    // The seller's lock: the agreed amount in the clear, final, from coins a buyer accepts.
    // `refused(txids)` names the funding transactions a buyer would refuse.
    async buildLock({ spk, asset, atoms, refused }){
      const { Address, AssetId, Pset } = wallet.lwk;
      const address = btc.Address(btc.TEST_NETWORK).encode(btc.OutScript.decode(bytesOf(spk)));
      return wallet.exclusive(async () => {
        const wollet = wallet.wollet(), bad = new Set();
        for (let round = 0; round < 10; round++){
          const coins = wollet.utxos().filter((u) => !bad.has(u.outpoint().txid().toString()));
          if (!coins.length) break;
          let pset = null, err = null;
          // The fee in the asset sold, so a seller needs no other; else in the policy asset.
          for (const feeIn of [...new Set([asset, wallet.policy()])]){
            try {
              let b = wallet.network().txBuilder().addExplicitRecipient(new Address(address), atoms, new AssetId(asset))
                .setWalletUtxos(coins.map((u) => u.outpoint()));
              const rate = BigInt(wallet.feeRateOf(feeIn));
              b = feeIn === wallet.policy() ? b.feeRate(Math.max(1, Math.ceil(wallet.feeRate * 1e8 / Number(rate)))) : b.feeRate(wallet.feeRate).feeAsset(new AssetId(feeIn), rate);
              pset = finishNonReplaceablePset(b, wollet, Pset); break;
            } catch (e){ err = err || e; }
          }
          if (!pset){
            if (bad.size) throw new Error('What you received in the last hour or so cannot back this sale yet: try again a little later.');
            throw err;
          }
          const tx = wollet.finalize(wallet.signer().sign(pset)).extractTx();
          const hex = tx.toString(), txid = tx.txid().toString();
          const parsed = parseElementsTx(hex);
          const parents = [...new Set(parsed.inputs.map((i) => i.txid))];
          const no = await refused(parents);
          if (no.size){ for (const t of no) bad.add(t); continue; }
          const vout = parsed.outputs.findIndex((o) => o.script === spk);
          if (vout < 0) throw new Error('the signed transaction does not hold the lock');
          lockTxs.set(hex, tx);
          return { hex, txid, vout, inputs: parents };
        }
        throw new Error('no UTXOs a buyer would accept');
      });
    },
    async broadcast(hex){
      const own = lockTxs.get(hex);
      try {
        const id = await x.broadcast(hex);
        if (own){ lockTxs.delete(hex); try { wallet.onSent && wallet.onSent(own, hex); } catch {} }
        return id;
      } catch (e){ if (already(e)) return null; throw e; }
    },
  };
}

// The wallet's transactions that spent its coins, with their bytes: where its locks are found.
export function ownSpends(wollet){
  const out = [];
  for (const t of wollet.transactions()){
    let spends = false; try { spends = Object.values(t.balance().toJSON()).some((v) => BigInt(v) < 0n); } catch {}
    if (spends) out.push({ txid: t.txid().toString(), hex: () => t.tx().toString() });
  }
  return out;
}

// The records, in the browser's storage. A write that does not read back throws.
export function browserStore(storage = localStorage, key = LS_KEY){
  return {
    load(){ try { return JSON.parse(storage.getItem(key) || '[]'); } catch { return []; } },
    save(list){
      const s = JSON.stringify(list);
      storage.setItem(key, s);
      if (storage.getItem(key) !== s) throw new Error('this browser did not store the swap');
    },
  };
}

// One driver per swap across the tabs of a browser: two could each sign a payment.
const holding = new Set();
export async function exclusively(id, fn, locks = (typeof navigator !== 'undefined' && navigator.locks) || null){
  if (locks && locks.request) return locks.request('swk-paylock-' + id, { ifAvailable: true }, (l) => (l ? fn() : undefined));
  if (holding.has(id)) return undefined;
  holding.add(id);
  try { return await fn(); } finally { holding.delete(id); }
}
