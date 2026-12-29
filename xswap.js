// ---------------------------------------------------------------------------
// SeqDEX CROSS-CHAIN (BTC <-> SEQ-asset) swap wizard (Phase 6d-2).
//
// A self-contained module — a sibling of swap.js (same-chain) and btc.js (the
// Bitcoin testnet4 layer) — wired once by the main wallet via initXswap(ctx).
// It lifts a resting cross offer over the SeqOB order-book COURIER: a sealed,
// relay-opaque message channel to the maker (xcourier.js). Every value transfer
// is a client-side HTLC settlement here, so no courier message is ever trusted
// with funds. (An earlier build could also drive a stateful RFQ daemon over REST
// `/v1/xchain/*`; that rail is retired and its client code is gone.)
//
// Direction: the taker BUYS a SEQ asset,
// paying BTC. The taker is the INITIATOR and locks the BTC leg first, so the
// BTC-leg-first ordering rule and the anchor-shortened SEQ confirmation hold.
//
// A 7-step stepper mirrors XchainSwapState
//   QUOTED -> PENDING_BTC_LOCK -> SEQ_LOCKED -> SEQ_CLAIMED -> BTC_CLAIMED
// with REFUNDED/FAILED as terminal off-ramps:
//   1. Quote      GetXchainQuote{seq_asset,seq_amount} -> amounts, maker
//                 pubkeys, T_btc > T_seq, expiry (+ live countdown).
//   2. Lock BTC   generateSwapSecret() -> s,H; Signer.htlcKeypair() -> the
//                 taker's SEQ-claim key; a btc.js HD key -> the taker's
//                 BTC-refund key; build the BTC-leg HTLC redeemScript via the
//                 binding (claim=maker w/ s, refund=taker after T_btc); fund the
//                 P2SH on the Bitcoin chain via btc.js; confirm.
//   3. Announce   the funded BTC leg goes to the maker over the courier session;
//                 the maker verifies it, waits for its own anchor to reach that
//                 leg's height, locks the asset leg and announces it back.
//   4. Anchor     MANDATORY gate: the asset leg's OWN block must anchor >= the
//                 BTC-leg height, with a healthy anchorstatus. No auto-advance.
//   5. Claim SEQ  buildSeqHtlcClaimTx(spend, redeem_script, claim_secret, s) ->
//                 broadcast via the wallet's Sequentia esplora. Reveals s.
//   6. Done       the maker reads s off that claim ON-CHAIN and sweeps the BTC
//                 itself; there is no daemon and nothing left to poll.
//   7. Refund     off-ramp: after T_btc, refund the BTC leg via btc.js (the
//                 ELSE/CLTV branch) — a Bitcoin tx, not the SEQ binding.
//
// Swap state (secret, legs, timeouts) is persisted to localStorage so
// a page reload can still claim or refund — essential for a time-sensitive
// cross-chain swap.
//
// Project UI rules honoured here (same as swap.js):
//  • SEQ equal standing — the SEQ asset is shown by its `assetMeta` ticker, no
//    privileged "native" hero; BTC is the parent-chain leg, labelled as such.
//  • Reference currency — amounts carry an `≈ <ref>` hint where priced.
//  • Anchor-aware finality — the anchor gate + success copy state that the Sequentia
//    block follows its Bitcoin anchor (a Bitcoin reorg drops the anchored block, though
//    valid transactions return to the mempool and can be mined again; never "instant/irreversible").
//
// THE BTC-LEG WRINKLE (see also the verify harness): in production the BTC leg
// is a real Bitcoin testnet4 tx built/funded/refunded by btc.js. For headless
// regtest verification the parent "BTC" chain is an Elements-mode regtest node
// whose tx serialization btc.js (a Bitcoin signer) cannot speak, so the harness
// injects a `btcLeg` funder/refunder shim via ctx that funds the SAME HTLC P2SH
// on the parent node by RPC. The HTLC redeemScript is built by the wizard's
// binding path in BOTH cases, so the daemon's byte-for-byte script check passes
// identically. The browser path uses C.btcLeg (wired from btc.js in index.html).
// ---------------------------------------------------------------------------

import * as xc from './xcourier.js';       // cross-chain courier transport (order book)
import { secp256k1 } from './btc.js';      // session key for the swap's reattach credential
import * as seqob from './seqob.js';        // order-book relay client (fetchBook, base, Crypter)
import { T4_WAIT } from './btc-wait.js';   // the one wording for a wait on testnet4 blocks
import { blockFinality, checkLockChainFinality } from './swap-lock-finality.js';

let C = null;            // the injected app context (see index.html initXswapTab)
let XMARKETS = [];       // [{ btc_asset, seq_asset, name, seq_reserve, btc_reserve, price_seq_per_btc }]
let LAST_XQUOTE = null;  // the live quote for the selected market+amount
let SWAP = null;         // the persisted in-flight swap (see loadSwap/saveSwap)
let COUNTDOWN = null;    // setInterval handle for the quote-expiry countdown
let XSESSION = null;     // live courier CourierSession while a swap auto-drives (null after reload)

// Transport: the order-book COURIER (SeqOB relay), and nothing else. It discovers
// resting cross offers and carries the HTLC handshake as opaque sealed messages;
// every value transfer is a client-side HTLC settlement, so no courier message is
// ever trusted with funds.

const LS_KEY = 'swk.sequentia.xswap';   // localStorage key for the in-flight swap

// Stepper states — the FULL proto enum names the grpc-gateway emits.
const ST = {
  QUOTED:     'QUOTED',                            // local-only (pre-propose)
  PENDING:    'XCHAIN_SWAP_STATE_PENDING_BTC_LOCK',
  SEQ_LOCKED: 'XCHAIN_SWAP_STATE_SEQ_LOCKED',
  SEQ_CLAIMED:'XCHAIN_SWAP_STATE_SEQ_CLAIMED',
  BTC_CLAIMED:'XCHAIN_SWAP_STATE_BTC_CLAIMED',
  REFUNDED:   'XCHAIN_SWAP_STATE_REFUNDED',
  FAILED:     'XCHAIN_SWAP_STATE_FAILED',
};

// NOTE: there is no HTTP transport here any more. This wizard used to be able to
// fall back to the legacy RFQ daemon (`/v1/xchain/*`), which is RETIRED: the
// daemon still binds :9945 but nothing routes to it, so every one of those calls
// was a request that could only hang or 404 — a rail a trade could enter and
// never leave. The order-book COURIER (SeqOB relay, opaque sealed messages) is
// the only transport, and when it is unreachable the wizard says so and disables
// Place rather than routing onto a dead rail.

// The gateway emits camelCase but accepts snake_case on input; read a field by
// EITHER form so the wizard is robust to the marshaler. uint64/int64 come back
// as JSON strings, uint32 as numbers (see the API notes).
function pick(obj, ...names){
  if (!obj) return undefined;
  for (const n of names){ if (obj[n] !== undefined) return obj[n]; }
  return undefined;
}
const big = v => BigInt(v == null ? 0 : v);
const num = v => (v == null ? 0 : Number(v));

// ProportionalBtc (CEIL) — the BTC (sats) a partial FORWARD taker locks for `take` asset atoms out of a
// whole offer of `whole` atoms priced at `wholeBtc` sats. Mirrors the Go ProportionalBtc
// (daemon xdriver_subasset.go): CEIL, so a partial NEVER underpays the maker's advertised ratio, and a
// WHOLE take (take >= whole) returns wholeBtc EXACTLY — byte-identical to the pre-partial whole-HTLC lift.
// The Go maker recomputes the SAME value and binds our funded BTC leg to it (xdriver.go:790-791), so both
// sides agree bit-for-bit. BigInt is arbitrary-precision, so this matches the daemon's 128-bit mulDiv64.
function proportionalBtcCeil(wholeBtc, take, whole){
  wholeBtc = big(wholeBtc); take = big(take); whole = big(whole);
  if (whole <= 0n || take >= whole) return wholeBtc;
  const prod = wholeBtc * take;
  const q = prod / whole;
  return (prod % whole !== 0n) ? q + 1n : q;
}

// --- Minimum-slice DUST GUARD (byte-for-byte mirror of the Go daemon xminslice.go) --------------------
// A PARTIAL take prices a slice of a resting offer down to a proportional BTC leg + an asset leg of the
// taken atoms. A slice that prices to a FEW sats (or a few atoms) is unsettleable: after the HTLC spend
// fee, the (Amount - Fee) claim/refund output is sub-dust and cannot relay or be economically claimed, so
// the leg strands and atomicity breaks. The Go drivers fail CLOSED below a safe minimum on BOTH sides,
// BEFORE any coin moves (xdriver.go:390-397). We mirror the SAME thresholds + fee basis here so a sub-dust
// slice is refused PRE-LOCK — the only thing standing between an honest maker's post-lock 'amount_too_small'
// reject and an unrefundable sub-dust HTLC. Constants are identical to xminslice.go.
const BTC_DUST_LIMIT = 546n;          // Bitcoin's canonical P2SH dust value (btcDustLimit)
const LEG_SPEND_FEE_FLOOR = 1000n;    // the drivers' SpendFeeSats default; a smaller fee floors up to it
const DEFAULT_SPEND_FEE_SATS = 1000n; // the driver default the maker/CLI use (xdriver.go:342-343)
// MinSafeBtcLegSats: the smallest BTC leg (sats) a partial may create = dust + 2x the per-spend fee, so the
// (Amount - Fee) output of BOTH a claim AND a refund still clears dust. At the 1000-sat default: 546+2000=2546.
function minSafeBtcLegSats(spendFeeSats){
  let fee = big(spendFeeSats); if (fee < LEG_SPEND_FEE_FLOOR) fee = LEG_SPEND_FEE_FLOOR;
  return BTC_DUST_LIMIT + 2n * fee;
}
// minSafeAssetLeg: the smallest asset leg (atoms) a partial may create. The native spend fee is converted to
// the asset's OWN atoms through the open-fee-market exchange rate (ceil(fee*1e8/rate), exactly as the SEQ-leg
// claim fee — a valuable asset pays fewer atoms), then 1 atom of dust + 2x that fee. Without a published rate
// it falls back to the flat native target (mirrors xminslice.go's SeqFeeRate `ok` fallback). C.feeRateFor
// THROWS when the asset is unpriced, so a throw is treated exactly as "no rate".
function minSafeAssetLeg(assetHex, spendFeeSats){
  let fee = big(spendFeeSats); if (fee < LEG_SPEND_FEE_FLOOR) fee = LEG_SPEND_FEE_FLOOR;
  let rate = 0n;
  try { if (C && C.feeRateFor) rate = big(C.feeRateFor(assetHex)); } catch { rate = 0n; }
  if (rate > 0n){
    const scale = big((C && C.EXCHANGE_RATE_SCALE) || 100000000);
    fee = (fee * scale + rate - 1n) / rate;   // ceil(fee*1e8/rate)
    if (fee === 0n) fee = 1n;
  }
  return 1n + 2n * fee;
}
// A reason string when a PARTIAL slice's BTC leg is sub-dust-after-fee (null when safe OR a whole take, which
// locks the whole offer and is never a partial dust slice). Mirrors minSafeBtcErr.
function minSafeBtcReason(takeSeq, whole, btcLeg, spendFeeSats){
  if (big(takeSeq) >= big(whole)) return null;
  const m = minSafeBtcLegSats(spendFeeSats);
  if (big(btcLeg) < m) return `this amount prices to a ${btcLeg}-sat Bitcoin leg, below the safe minimum ${m} (dust + fee) - take a larger amount`;
  return null;
}
// A reason string when a PARTIAL slice's asset leg is sub-dust-after-fee (null when safe OR a whole take).
// Mirrors minSafeAssetErr.
function minSafeAssetReason(assetHex, takeSeq, whole, assetLeg, spendFeeSats){
  if (big(takeSeq) >= big(whole)) return null;
  const m = minSafeAssetLeg(assetHex, spendFeeSats);
  if (big(assetLeg) < m) return `this amount leaves a ${assetLeg}-atom asset leg, below the safe minimum ${m} (dust + fee) - take a larger amount`;
  return null;
}

// Normalize a market entry (camel or snake) to the snake_case the module uses.
function normMarket(m){
  return {
    btc_asset:        pick(m, 'btc_asset', 'btcAsset') || '',
    seq_asset:        pick(m, 'seq_asset', 'seqAsset'),
    name:             pick(m, 'name') || 'BTC / Sequentia asset',
    seq_reserve:      big(pick(m, 'seq_reserve', 'seqReserve')),
    btc_reserve:      big(pick(m, 'btc_reserve', 'btcReserve')),
    price_seq_per_btc: num(pick(m, 'price_seq_per_btc', 'priceSeqPerBtc')),
  };
}
// Normalize a seq_leg (camel or snake).
function normSeqLeg(l){
  if (!l) return null;
  return {
    txid:          pick(l, 'txid'),
    vout:          num(pick(l, 'vout')),
    block_hash:    pick(l, 'block_hash', 'blockHash'),
    anchor_height: Number(pick(l, 'anchor_height', 'anchorHeight') ?? -1),
    redeem_script: pick(l, 'redeem_script', 'redeemScript'),
    amount:        big(pick(l, 'amount')),
    asset_id:      pick(l, 'asset_id', 'assetId'),
  };
}

// ---- localStorage persistence (essential for a time-sensitive swap) ----
// We persist everything needed to resume a claim OR a refund across reloads:
// the secret + keys, both legs, the timeouts, the maker pubkeys and the state.
function saveSwap(){
  try {
    if (!SWAP){ localStorage.removeItem(LS_KEY); return; }
    // Per-stage timestamp (task 21a): stamped in the one save funnel every state transition
    // goes through, so the stepper can say how long the current stage has been running.
    if (SWAP.stage_state !== SWAP.state || !SWAP.stage_since_ms){ SWAP.stage_state = SWAP.state; SWAP.stage_since_ms = Date.now(); }
    if (!SWAP.started_ms) SWAP.started_ms = Date.now();
    // BigInt isn't JSON-serializable; store amounts as decimal strings.
    const ser = JSON.parse(JSON.stringify(SWAP, (k, v) => typeof v === 'bigint' ? v.toString() : v));
    localStorage.setItem(LS_KEY, JSON.stringify(ser));
  } catch (e){ /* best-effort; a quota/serialization error must not break the UI */ }
}
function loadSwap(){
  try {
    const raw = localStorage.getItem(LS_KEY);
    if (!raw) { SWAP = null; return; }
    const s = JSON.parse(raw);
    // Re-hydrate the amount fields we treat as BigInt.
    if (s.btc_amount != null) s.btc_amount = big(s.btc_amount);
    if (s.seq_amount != null) s.seq_amount = big(s.seq_amount);
    if (s.fee_btc != null)    s.fee_btc = big(s.fee_btc);
    if (s.seq_leg)            s.seq_leg.amount = big(s.seq_leg.amount);
    if (s.btc_leg)            s.btc_leg.amount = big(s.btc_leg.amount);
    SWAP = s;
  } catch (e){ SWAP = null; }
}
function clearSwap(){ SWAP = null; saveSwap(); }

// ---- parked refund-only records --------------------------------------------
// A swap that can no longer complete (BTC locked, no asset leg, courier gone) is REFUND-ONLY:
// all it needs is one CLTV refund broadcast at T_btc. Holding the single in-flight slot hostage
// for that — sometimes a day of testnet4 blocks — wedged the whole cross-buy rail, violating
// spec §2 ("a canceled order never blocks the next order" in spirit: this one holds value, but
// its only remaining action is mechanical). Parking moves the FULL record (keys, redeem script,
// timeouts) into a keyed list, a background sweeper broadcasts the refund the moment the
// timelock opens, and the slot frees immediately.
const PARK_KEY = LS_KEY + '.parked';
function listParkedRaw(){ try { return JSON.parse(localStorage.getItem(PARK_KEY) || '[]'); } catch { return []; } }
function saveParked(list){ try { localStorage.setItem(PARK_KEY, JSON.stringify(list)); } catch {} }
export function listParked(){ return listParkedRaw(); }
// Park is offered ONLY for a record with nothing claimable: BTC committed, no asset leg. A swap
// holding a maker's asset leg keeps its live stepper (claim beats refund; never park a claim).
function parkEligible(){
  return !!(SWAP && SWAP.btc_leg && SWAP.btc_leg.txid && !SWAP.seq_leg
    && (SWAP.state === ST.PENDING || SWAP.state === ST.FAILED));
}
function onPark(){
  loadSwap();
  if (!parkEligible()) return;
  const ser = JSON.parse(JSON.stringify(SWAP, (k, v) => typeof v === 'bigint' ? v.toString() : v));
  const list = listParkedRaw();
  if (!list.some(p => p && p.btc_leg && p.btc_leg.txid === ser.btc_leg.txid)) list.push(ser);
  saveParked(list);
  // Verify the written copy really carries the reclaim material BEFORE dropping the live slot.
  const back = listParkedRaw().find(p => p && p.btc_leg && p.btc_leg.txid === ser.btc_leg.txid);
  if (!(back && back.btc_redeem_script && back.btc_locktime && (back.btc_refund_secret || back.btc_refund_pub))){
    try { C.toast && C.toast('Could not park this trade safely - keeping it active.'); } catch {}
    return;
  }
  clearSwap(); renderStepper();
  try { C.toast && C.toast('Parked. The BTC refunds itself at block ' + back.btc_locktime + '; you can trade again now.'); } catch {}
  if (C.onExit) C.onExit();
}
// Sweep the parked list: refund what has matured, drop what is done, keep (and retry) the rest.
// Armed from renderXswap on a slow timer; every failure is retried on a later pass.
let _parkTick = null;
export async function resumeParkedRefunds(){
  const list = listParkedRaw();
  if (!list.length) return;
  let tip = -1;
  try { tip = await btcTipHeight(); } catch {}
  if (!(tip > 0)) return;
  const keep = [];
  for (const p of list){
    try {
      if (!p || !p.btc_leg || !p.btc_leg.txid) continue;            // malformed: drop
      if (p.btc_refund_txid) continue;                              // already refunded: drop
      if (tip < Number(p.btc_locktime)){ keep.push(p); continue; }  // not mature yet
      let vout = p.btc_leg.vout;
      if (vout == null){
        const f = await C.btcLeg.findFunding(p.btc_leg.txid, p.btc_redeem_script);
        if (!f || f.vout == null){ keep.push(p); continue; }
        vout = f.vout; p.btc_leg.vout = vout;
      }
      const txid = await C.btcLeg.refund({
        txid: p.btc_leg.txid, vout, amount: big(p.btc_leg.amount),
        redeem_script: p.btc_redeem_script, locktime: p.btc_locktime,
        refund_secret: p.btc_refund_secret, refund_pub: p.btc_refund_pub,
      });
      p.btc_refund_txid = txid;
      try { C.logTrade && C.logTrade({ id: 'xpark:' + p.btc_leg.txid, title: 'Buy refunded (parked)', detail: 'BTC refunded: ' + txid }); } catch {}
      try { C.toast && C.toast('Parked BTC leg refunded: ' + String(txid).slice(0, 18) + '…'); } catch {}
    } catch (e){ keep.push(p); }   // transient (mempool, fee, network): retry next pass
  }
  saveParked(keep);
}
function armParkSweeper(){
  if (_parkTick || typeof setInterval !== 'function') return;
  _parkTick = setInterval(() => { resumeParkedRefunds().catch(() => {}); }, 60000);
  if (_parkTick && _parkTick.unref) _parkTick.unref();
  resumeParkedRefunds().catch(() => {});
}

// Bounce a terminal START failure back to the composer WITH its reason. onExit() re-renders the composer
// and hides #xswapErr (it lives inside the cross wrap), so the explanation must also land on the
// composer's own #swErr — set AFTER onExit so the composer re-render doesn't wipe it.
function bounceToComposer(msg){
  SWAP = null; renderStepper();
  if (C.onExit) C.onExit();
  // The composer repaints and quotes again on exit, which clears #swErr at once: a message written
  // there vanished before it could be read. The notice stays until it is closed.
  if (msg) { if (C.notice) C.notice(msg); else { const e = document.getElementById('swErr'); if (e) e.textContent = msg; } }
}

export function initXswap(ctx){
  C = ctx;
  // Point the order-book client at the relay (same base swap.js uses; both import
  // the one seqob.js module instance, so this is idempotent).
  if (C.SEQOB && seqob.setSeqobBase) seqob.setSeqobBase(C.SEQOB);
  const { $ } = C;
  // Only the in-flight-swap controls are wired: the quote FORM is gone with the
  // RFQ rail (the composer is the single entry point), so there is no quote or
  // propose button left to bind.
  if ($ && $('btnXClaim') && !$('btnXClaim')._wired){
    $('btnXClaim')._wired = true;
    $('btnXClaim').onclick   = onClaimSeq;
    $('btnXRefund')  && ($('btnXRefund').onclick  = onRefundBtc);
    $('btnXAbandon') && ($('btnXAbandon').onclick = onAbandon);
  }
  armParkSweeper();   // parked refund-only records keep refunding even with no swap in flight
}

// ---------------------------------------------------------------------------
// Composer bridge (Phase 6d-3): the symmetric Pay->Receive composer in swap.js
// is the single entry point. It discovers BTC<->asset markets and gets a quote
// through these thin exports, then hands the priced quote to openFromComposer(),
// which seeds LAST_XQUOTE and shows the live wizard stepper. All the proven
// internals (lock/propose/anchor gate/claim/poll, localStorage resume) are reused
// untouched — only the quote FORM is bypassed (the composer replaces it).
// ---------------------------------------------------------------------------
// Composer market/quote entrypoints — courier (order book) only; the exported
// names are stable (swap.js/index.html call them).
export async function fetchXmarkets(){ return fetchXmarketsCourier(); }
export async function fetchXquote(seqAsset, seqAtoms){ return fetchXquoteCourier(seqAsset, seqAtoms); }

// ---- courier (order-book) discovery ----
// A forward cross offer: a resting CrossChainTerms offer to SELL a Sequentia
// asset for BTC (direction BTC_TO_ASSET = 0; protojson omits the field at 0).
// The taker of such an offer pays BTC and receives the asset — this wizard's job.
function xcSettlement(o){ return o.cross_chain || o.crossChain; }
// A resting cross offer is a PLAIN INTENT: the courier mints the HTLC terms (maker keys,
// locktimes, exact fee) PER-LIFT via the session (openCourierSession -> Terms/SeqLegLocked), so the
// resting offer carries NO cross_chain metadata (that field is only populated on a live leg). We
// therefore recognize a cross offer by its parent-BTC leg, NOT by cross_chain: offer_asset/
// want_asset === 'BTC' (the literal string = the parent chain; a hex id = a same-chain asset pair).
// want_asset==='BTC' -> the maker sells the asset for BTC = a taker BUYS (forward). offer_asset===
// 'BTC' -> the maker offers BTC for the asset = a taker SELLS (reverse). Legacy offers that DID carry
// cross_chain still resolve — that leg's asset is 'BTC' too. Signature (_verified) still gates: the
// courier key derives from maker_pubkey, so an unverified offer could let a relay MITM the channel.
function isForwardCrossOffer(o){
  if (!o || o._verified === false) return false;
  return pick(o, 'want_asset', 'wantAsset') === 'BTC';
}
async function seqobGet(path){
  const r = await fetch(seqob.seqobBase() + path, { cache: 'no-store' });
  if (!r.ok) throw new Error('order-book relay ' + r.status);
  return r.json();
}
// List BTC/asset markets that have at least one resting forward offer. Each entry
// carries a representative price (from the best offer) so the composer can convert
// a BTC-typed amount; amounts/keys/locktimes for a specific swap come per-lift.
async function fetchXmarketsCourier(){
  const out = [];
  try {
    const j = await seqobGet('/v1/markets');
    const markets = pick(j, 'markets', 'Markets') || [];
    for (const m of markets){
      const pair = pick(m, 'pair') || {};
      const base = pick(pair, 'base_asset', 'baseAsset');
      const quote = pick(pair, 'quote_asset', 'quoteAsset');
      if (!base || quote !== 'BTC') continue;
      try {
        const bk = await seqob.fetchBook(base, 'BTC');
        const fwd = (bk.offers || []).filter(isForwardCrossOffer);
        if (!fwd.length) continue;
        const best = bestForwardOffer(fwd, 1n);
        out.push({
          btc_asset: '', seq_asset: base, name: 'BTC / ' + C.assetMeta(base).ticker,
          seq_reserve: best.ba, btc_reserve: best.wa,
          price_seq_per_btc: best.wa > 0n ? Number(best.ba) / Number(best.wa) : 0,
        });
      } catch { /* skip a market whose book is unreadable */ }
    }
  } catch (e){ /* no relay / no markets → empty picker */ }
  XMARKETS = out;
  return XMARKETS;
}
// From forward offers, choose the smallest whose size covers `wantAtoms`, else the
// largest available (an order book fills against resting size). Returns {o,ba,wa}.
function bestForwardOffer(fwd, wantAtoms){
  const withAmt = fwd.map(o => ({
    o,
    ba: big(pick(o, 'base_amount', 'baseAmount')),
    wa: big(pick(o, 'want_amount', 'wantAmount')),
    v: !!o._verified,
  })).filter(x => x.ba > 0n && x.wa > 0n);
  // Price = BTC(wa) per asset(ba); a BUYER wants the LOWEST. Compare a vs b as wa_a/ba_a ? wa_b/ba_b
  // via the integer cross-product wa_a*ba_b ? wa_b*ba_a (no float). Among offers that COVER the wanted
  // size, cheapest first, tiebreak smallest (least overshoot on a whole-HTLC lift). Selecting by size
  // alone (the old behaviour) routed takers to a materially worse-priced offer.
  const priceCmp = (a, b) => { const l = a.wa * b.ba, r = b.wa * a.ba; return l < r ? -1 : l > r ? 1 : (a.ba < b.ba ? -1 : a.ba > b.ba ? 1 : 0); };
  const covering = withAmt.filter(x => x.ba >= wantAtoms).sort(priceCmp);
  if (covering.length) return covering[0];
  // Nothing covers the full size: take the largest available (fills against resting size), cheapest tiebreak.
  return withAmt.sort((a, b) => (a.ba > b.ba ? -1 : a.ba < b.ba ? 1 : priceCmp(a, b)))[0];
}
// A cross offer whose direction is ASSET_TO_BTC (taker SELLS the asset for BTC).
function isReverseCrossOffer(o){
  if (!o || o._verified === false) return false;
  return pick(o, 'offer_asset', 'offerAsset') === 'BTC';   // maker offers BTC for the asset = taker SELLS
}

// The cross-chain ORDER BOOK for one BTC<->seqAsset pair, split by taker direction
// so the composer can render it exactly like the same-chain book:
//   forward = taker BUYS the asset paying BTC  (maker offer direction 0)
//   reverse = taker SELLS the asset for BTC    (maker offer direction 1)
// Only signature-verified offers are returned (see isForwardCrossOffer). An empty
// side means no resting cross liquidity for that direction yet.
export async function fetchXbook(seqAsset){
  let unreachable = false;
  // T7: distinguish "no such cross market yet" (4xx = genuinely empty) from an unreachable relay
  // (network/5xx). The caller uses `unreachable` to offer a retry instead of inviting a first maker.
  // The relay keys markets by EXACT base/quote order, so — exactly like the same-chain book's
  // applyOffersToBook — we fetch BOTH orientations and merge: cross-HTLC offers rest on seqAsset/BTC,
  // while an SBTC silent-peg covenant advertises offer_asset=BTC and rests on BTC/seqAsset. Dedup by
  // maker:offer_id. Classification (forward/reverse) reads offer_asset/want_asset, so it is orientation-
  // independent; a covenant offer carries `covenant` and the take path routes it to a lift + peg-out.
  const grab = async (base, quote) => {
    try { const bk = await seqob.fetchBook(base, quote); return bk.offers || []; }
    catch (e){ if (!/HTTP\s*4\d\d/.test((e && e.message) || '')) unreachable = true; return []; }
  };
  const both = [...(await grab(seqAsset, 'BTC')), ...(await grab('BTC', seqAsset))];
  const seen = new Set(), offers = [];
  for (const o of both){
    const id = (pick(o, 'maker_pubkey', 'makerPubkey') || '') + ':' + (pick(o, 'offer_id', 'offerId') || '');
    if (seen.has(id)) continue; seen.add(id);
    offers.push(o);
  }
  return { forward: offers.filter(isForwardCrossOffer), reverse: offers.filter(isReverseCrossOffer), unreachable };
}
// A BTC-book offer that actually settles via a COVENANT (the SBTC silent peg), not an HTLC. The take
// path branches on this: lift the covenant (receiving SBTC), then peg the SBTC out to real BTC.
export function isPeggedCovenantOffer(o){ return !!(o && (o.covenant || o.Covenant)); }

// A courier quote is the chosen resting offer's size (whole-HTLC — cross lifts do
// not partial-fill). The maker keys, locktimes and exact fee are minted per-lift
// over the courier (in openFromComposer), so they are blank here.
async function fetchXquoteCourier(seqAsset, seqAtoms){
  const bk = await seqob.fetchBook(seqAsset, 'BTC');
  const fwd = (bk.offers || []).filter(isForwardCrossOffer);
  if (!fwd.length) throw new Error('No cross-chain offers to buy this asset yet. Check back, or post your own.');
  const best = bestForwardOffer(fwd, seqAtoms);
  if (!best) throw new Error('No usable cross-chain offer for this asset.');
  const price = best.wa > 0n ? Number(best.ba) / Number(best.wa) : 0;
  const market = XMARKETS.find(m => m.seq_asset === seqAsset) ||
    { btc_asset: '', seq_asset: seqAsset, name: 'BTC / ' + C.assetMeta(seqAsset).ticker, price_seq_per_btc: price };
  // T4 retry-down-the-book: rank the OTHER forward offers (same whole-HTLC preference) as PRE-LOCK
  // fallbacks, so if best's maker is unreachable the wizard tries the next resting offer instead of
  // dead-ending. Bounded to a few, and to offers no more than PRICE_TOL worse than best in BTC-per-asset
  // (want/base) — never silently route the taker to a materially worse price. The confirm-lock modal
  // still shows the actual terms before anything is spent, and each is taken whole (its own size).
  const oid = (o) => pick(o, 'offer_id', 'offerId');
  const bestBtcPerAsset = best.ba > 0n ? Number(best.wa) / Number(best.ba) : Infinity;
  const RETRY_MAX = 3, PRICE_TOL = 0.02;
  const candidates = [];
  let pool = fwd.filter(o => oid(o) !== oid(best.o));
  while (candidates.length < RETRY_MAX && pool.length){
    const c = bestForwardOffer(pool, seqAtoms);
    if (!c) break;
    pool = pool.filter(o => oid(o) !== oid(c.o));
    const cBtcPerAsset = c.ba > 0n ? Number(c.wa) / Number(c.ba) : Infinity;
    if (bestBtcPerAsset > 0 && isFinite(bestBtcPerAsset) && cBtcPerAsset > bestBtcPerAsset * (1 + PRICE_TOL)) continue;   // too pricey; skip, keep scanning
    candidates.push({ offer: c.o, seq_amount: c.ba, btc_amount: c.wa,
      price_seq_per_btc: c.wa > 0n ? Number(c.ba) / Number(c.wa) : 0 });
  }
  return {
    market, offer: best.o, courier: true, quote_id: 'courier',
    seq_amount: best.ba, btc_amount: best.wa, fee_btc: 0n,
    price_seq_per_btc: price, candidates,
    maker_btc_claim_pub: '', maker_seq_refund_pub: '', btc_locktime: 0, seq_locktime: 0, expires_at_unix: 0,
  };
}

// Seed the wizard with a composer-supplied quote and show the lock step. The
// stepper host (#xStepper) + the lock review modal (onLockBtc) take over from here.
// Hex for the persisted session key. Kept local so this module does not depend on the courier's
// internals for something it has to write to storage.
function bytesToHexLocal(b){ return Array.from(b).map(x => x.toString(16).padStart(2,'0')).join(''); }
function hexToBytesLocal(h){ const a = new Uint8Array(h.length/2); for (let i=0;i<a.length;i++) a[i]=parseInt(h.substr(i*2,2),16); return a; }

export function openFromComposer(q){
  LAST_XQUOTE = q;
  if (!XMARKETS.length && q && q.market) XMARKETS = [q.market];
  if (!q || !(q.courier || q.offer)){
    // No resting offer behind this quote means there is nothing to lift. The RFQ
    // rail that used to accept a quote-only object is retired, so say so plainly
    // rather than opening a wizard that can never complete.
    const e = C.$('xswapErr'); if (e) e.textContent = 'Could not load the order book right now - nothing was spent. Try again shortly.';
    return;
  }
  // Order-book courier: open a session, confirm the maker's terms once, then
  // auto-drive lock -> announce -> anchor gate -> claim.
  runForwardCourier(q);
}

// ---------------------------------------------------------------------------
// Courier forward driver (order book): start once, then it settles itself.
// Reuses the client-side settlement verbatim (lockBtcLeg / verifyLeg /
// verifyAnchor / claimSeq); only the transport is the SeqOB courier instead of
// the RFQ HTTP calls. Mirrors the Go RunMakerForward peer's handshake.
// ---------------------------------------------------------------------------
async function runForwardCourier(q){
  const { $ } = C;
  if ($('xswapErr')) $('xswapErr').textContent = '';
  if (!C.btcLeg){ if ($('xswapErr')) $('xswapErr').textContent = 'BTC leg unavailable in this build.'; return; }
  let offer = q.offer;              // rebound to the actually-taken offer if a fallback wins (T4)
  const sm = C.assetMeta(q.market.seq_asset);

  // In-memory progress SWAP so the stepper renders during the pre-lock phase; it
  // is NOT persisted until real BTC is committed (so a reload before lock just
  // returns to the composer, nothing to recover).
  SWAP = {
    state: ST.QUOTED, courier: true, created: Date.now(),
    market: { btc_asset: q.market.btc_asset, seq_asset: q.market.seq_asset, name: q.market.name },
    offer_id: offer.offer_id || offer.offerId,
    maker_pubkey: offer.maker_pubkey || offer.makerPubkey,
    seq_amount: q.seq_amount, btc_amount: q.btc_amount, fee_btc: 0n, hash_hex: '', asking: !!C.paylock,
  };
  renderStepper();
  setStepStatus('terms', 'Contacting the maker over the order-book relay…', true);

  let session = null;
  try {
    // PRE-LOCK retry (T4 retry-down-the-book): try the quoted offer, then the price-bounded fallbacks —
    // each is open-a-courier-session + confirm-the-maker's-terms, FAIL-FAST so a dead maker can't hang
    // the taker. The first offer whose terms verify wins and proceeds to the single lock below. This
    // ENTIRE loop commits NO funds: nothing is spent until lockBtcLeg, which is reached exactly once,
    // AFTER the loop — so trying the next resting offer on an unreachable/misquoting maker is always
    // fund-safe (there is no path that retries after a lock). Each fallback is taken whole (its own size),
    // and confirmLockModal below shows the ACTUAL chosen terms before any BTC moves.
    const PRELOCK_TERMS_MS = 30000;   // a co-sign-ready maker answers in seconds; 30s ⇒ move on, don't hang 2 min
    // The size the composer asked to take: the primary quote is already capped to it (requoteCross's courier
    // cap). Each PRE-LOCK fallback is a DIFFERENT resting offer, so CLAMP its take to the SAME requested slice
    // (min(requestedSlice, candidate.base)) — never the whole candidate offer. Without this, a fallback taken
    // whole overshoots the user's request when the primary maker times out. fundBtc is recomputed in-loop from
    // the maker's verified whole-offer terms (ceil-proportional to this take), so we carry it here for parity.
    const reqSlice = big(q.seq_amount);
    const attempts = [{ offer, seq_amount: reqSlice, btc_amount: big(q.btc_amount) }].concat(
      (q.candidates || []).map(c => {
        const cBase = big(pick(c.offer, 'base_amount', 'baseAmount')) || big(c.seq_amount);
        const cWant = big(pick(c.offer, 'want_amount', 'wantAmount')) || big(c.btc_amount);
        const take = (reqSlice > 0n && reqSlice < cBase) ? reqSlice : cBase;   // min(requestedSlice, candidate.base)
        return { offer: c.offer, seq_amount: take, btc_amount: proportionalBtcCeil(cWant, take, cBase) };
      }));
    let fq = null, lastErr = null;
    for (let i = 0; i < attempts.length; i++){
      const at = attempts[i], atOffer = at.offer, atSeq = big(at.seq_amount);
      // The maker's Terms carry the WHOLE offer's ratio; `atSeq` is the SLICE the composer asked us to
      // take (== the whole offer for a whole-HTLC lift). Read the whole-offer amounts from the SIGNED
      // offer we chose (a forward offer sells the asset for BTC: base = whole asset atoms, want = whole
      // BTC sats) so we can validate the maker quoted its ADVERTISED ratio, then price OUR slice against it.
      const oSeq = big(pick(atOffer, 'base_amount', 'baseAmount'));
      const oBtc = big(pick(atOffer, 'want_amount', 'wantAmount'));
      let s = null;
      try {
        if (i > 0) setStepStatus('terms', `That maker didn’t respond; trying the next resting offer (${i}/${attempts.length - 1})…`, true);
        // PERSIST THE SESSION KEY WITH THE SWAP. It is what authenticates a reattach, and a cross swap
        // commits real BTC before it is done talking to the maker — so losing this key to a reload or a
        // dropped socket is what turned every interruption into "can no longer complete with the maker"
        // and a wait for the CLTV refund. Generated here (not inside the courier) so it can be recorded.
        const sessPriv = (secp256k1.utils && secp256k1.utils.randomSecretKey)
          ? secp256k1.utils.randomSecretKey() : crypto.getRandomValues(new Uint8Array(32));
        const open = () => (C.openCourierSession || xc.openCourierSession)(atOffer, atSeq, '', { sessPriv });
        // Another offer may still be tried: only the last one is worth waiting for.
        s = i < attempts.length - 1 ? await open() : await xc.openWhenFree(open);
        if (SWAP){
          SWAP.sess_priv = bytesToHexLocal(sessPriv);
          SWAP.session_id = s.sessionId;
          SWAP.relay_url = atOffer.relayUrl || atOffer._relay || null;
        }
        XSESSION = s;
        // The payment lock first, where the page offers it and the maker speaks it: the maker locks
        // the asset, and this wallet pays with an ordinary Bitcoin payment (paylock.js). A maker
        // without it has answered the same request with its hash-locked terms: those are used below.
        let hashTerms = null;
        if (oSeq > 0n && oBtc > 0n && C.paylock && await C.paylock.ready()){
          const slice = (atSeq > 0n && atSeq < oSeq) ? atSeq : oSeq, pays = proportionalBtcCeil(oBtc, slice, oSeq);
          const dust = minSafeBtcReason(slice, oSeq, pays, DEFAULT_SPEND_FEE_SATS)
            || minSafeAssetReason(q.market.seq_asset, slice, oSeq, slice, DEFAULT_SPEND_FEE_SATS);
          if (dust) throw await abortAmountTooSmall(s, dust);
          const r = await C.paylock.takeBuy({ session: s, asset: q.market.seq_asset, atoms: slice, sats: pays });
          if (!r.unsupported){
            if (r.declined) s.close();
            SWAP = null; renderStepper(); if (C.onExit) C.onExit();
            return;
          }
          hashTerms = r.reply;
        }
        if (SWAP.asking){ delete SWAP.asking; renderStepper(); }
        if (!hashTerms) await s.send({ type: xc.XcType.TermsRequest });
        setStepStatus('terms', i > 0 ? 'Waiting for the next maker’s terms…' : 'Waiting for the maker’s terms…', true);
        const terms = hashTerms || await s.recv(xc.XcType.Terms, PRELOCK_TERMS_MS);

        // The maker quotes the WHOLE offer in its terms (mirrors the Go maker, xdriver.go:739-748).
        const tSeq = big(pick(terms, 'seq_amount', 'seqAmount'));
        const tBtc = big(pick(terms, 'btc_amount', 'btcAmount'));
        const tFee = big(pick(terms, 'fee_btc', 'feeBtc') || 0);
        const bl = Number(pick(terms, 'btc_locktime', 'btcLocktime'));
        const sl = Number(pick(terms, 'seq_locktime', 'seqLocktime'));
        const makerBtcClaimPub = pick(terms, 'maker_btc_claim_pub', 'makerBtcClaimPub');
        const makerSeqRefundPub = pick(terms, 'maker_refund_pub', 'makerRefundPub');
        // 1) TERMS NAME THE SLICE BEING TRADED, NOT THE WHOLE RESTING OFFER.
        //
        //    This demanded terms equal to the whole offer, on the reading that a maker quotes its
        //    advertisement and the taker slices it afterwards. The maker quotes the SLICE — it is what
        //    this session actually settles, and it is what every other participant reads (the Go taker
        //    binds to the slice, and so does the LSP's bridge). So a partial cross take died right here
        //    on "the maker quoted 0.00006 BTC, not the offered 0.00079152 BTC" while both ends had
        //    computed the identical proportional price.
        //
        //    Verifying against the slice loses nothing: takeSeq and its price are derived from OUR OWN
        //    copy of the signed offer (oSeq/oBtc), never from the terms, so a maker still cannot quote a
        //    worse ratio than the one it signed — only fail to match it. A whole take reduces to
        //    tBtc === oBtc exactly as before.
        if (oSeq <= 0n || oBtc <= 0n)
          throw await abortTerms(s, 'the offer is missing its advertised amounts');
        const wantSeq = (atSeq > 0n && atSeq < oSeq) ? atSeq : oSeq;
        const wantBtc = proportionalBtcCeil(oBtc, wantSeq, oSeq);
        if (tSeq !== wantSeq)
          throw await abortTerms(s, `the maker quoted ${C.fmtAtoms(tSeq, sm.precision)} ${sm.ticker}, not the ${C.fmtAtoms(wantSeq, sm.precision)} ${sm.ticker} we asked to take`);
        if (tBtc !== wantBtc)
          throw await abortTerms(s, `the maker quoted ${C.fmtAtoms(tBtc,8)} BTC, not the ${C.fmtAtoms(wantBtc,8)} BTC that slice prices to at the signed ratio`);
        if (!makerBtcClaimPub || !makerSeqRefundPub)
          throw await abortTerms(s, 'the maker’s terms were missing a key');
        // Each timeout is a height on ITS OWN chain: T_btc on Bitcoin testnet4, T_seq on Sequentia.
        // This compared the two (T_btc > T_seq), which held only while Sequentia's height was below
        // testnet4's; Sequentia makes a block a minute and testnet4 one in ten, so once it passed,
        // every on-chain BTC take was refused here as "No maker completed the handshake". Check each
        // against its own tip, as the Go taker does (xdriver.go RunTakerForward): T_btc ahead of the
        // testnet4 tip by at most MAX_BTC_LOCK_DELTA, T_seq leaving MIN_SEQ_CLAIM_WINDOW to claim in.
        {
          const [btcTip, seqTip] = await Promise.all([btcTipHeight(), seqTipHeight()]);
          const seqNow = seqTip >= 0 ? seqTip : (() => { try { return C.wollet.tip().height(); } catch { return -1; } })();
          if (btcTip < 0 || seqNow < 0)
            throw await abortTerms(s, 'could not read the chain tips to check the maker’s timeouts');
          if (!(bl > btcTip && bl <= btcTip + MAX_BTC_LOCK_DELTA))
            throw await abortTerms(s, `the maker’s Bitcoin timeout (block ${bl}) is not within ${MAX_BTC_LOCK_DELTA} blocks of the testnet4 tip ${btcTip}`);
          if (!(sl >= seqNow + MIN_SEQ_CLAIM_WINDOW))
            throw await abortTerms(s, `the maker’s Sequentia timeout (block ${sl}) leaves less than ${MIN_SEQ_CLAIM_WINDOW} blocks after the tip ${seqNow} to claim in`);
        }
        // 2) The slice we take: takeSeq = the composer-requested amount (== the whole offer for a whole
        //    take). Refuse an over-ask (> the offer) or a non-positive slice BEFORE any BTC moves. Price the
        //    slice at the SIGNED offer's OWN ratio, CEIL (the maker never underpaid) — the SAME value the
        //    maker recomputes and binds our BTC leg against (xdriver.go:373-381, 790-791). A whole take
        //    (takeSeq == tSeq) reduces to fundBtc == tBtc, byte-identical to the pre-partial lift.
        const takeSeq = wantSeq;   // the slice the terms just bound to
        if (takeSeq <= 0n)
          throw await abortTerms(s, 'nothing to take (zero amount)');
        if (takeSeq > tSeq)
          throw await abortTerms(s, `you asked for ${C.fmtAtoms(takeSeq, sm.precision)} ${sm.ticker}, more than the offer's ${C.fmtAtoms(tSeq, sm.precision)} ${sm.ticker}`);
        const fundBtc = proportionalBtcCeil(tBtc, takeSeq, tSeq);
        if (fundBtc <= 0n)
          throw await abortTerms(s, 'the slice prices to zero BTC (too small to take)');
        // MIN-SLICE DUST GUARD (mirror xminslice.go / xdriver.go:390-397): fail CLOSED, PRE-LOCK, when this
        // partial's BTC leg (fundBtc, ours to fund) or the asset it will CLAIM (takeSeq atoms) is sub-dust
        // AFTER the HTLC spend fee — an honest maker rejects it post-lock with 'amount_too_small', but by then
        // our BTC HTLC is an unrefundable sub-dust output. Nothing is spent until lockBtcLeg below, so aborting
        // here (session.fail + move on / bounce to the composer) strands nothing. A whole take is exempt.
        // Measure the slice against the WHOLE signed offer (oSeq), not against the terms: the terms now
        // name the slice, so comparing take-vs-terms would read every take as a whole one and skip the
        // guard entirely — exactly for the small partials it exists to catch.
        const _dustBtc = minSafeBtcReason(takeSeq, oSeq, fundBtc, DEFAULT_SPEND_FEE_SATS);
        if (_dustBtc) throw await abortAmountTooSmall(s, _dustBtc);
        const _dustAsset = minSafeAssetReason(q.market.seq_asset, takeSeq, oSeq, takeSeq, DEFAULT_SPEND_FEE_SATS);
        if (_dustAsset) throw await abortAmountTooSmall(s, _dustAsset);
        // Fee sanity vs the ACTUAL BTC we lock (the slice), never the whole offer: reject a maker fee
        // above ~1% of the slice + 1000 sats (defends against a punitive fee once the session is open).
        if (tFee > (fundBtc / 100n) + 1000n)
          throw await abortTerms(s, `the maker fee ${C.fmtAtoms(tFee,8)} BTC is too high`);

        // Pre-lock handshake succeeded: bind the wizard to THIS offer + the priced SLICE, then lock.
        session = s; offer = atOffer;
        SWAP.offer_id = atOffer.offer_id || atOffer.offerId;
        SWAP.maker_pubkey = atOffer.maker_pubkey || atOffer.makerPubkey;
        SWAP.seq_amount = takeSeq; SWAP.btc_amount = fundBtc;
        fq = {
          market: q.market, quote_id: 'courier',
          seq_amount: takeSeq, btc_amount: fundBtc, fee_btc: tFee,
          maker_btc_claim_pub: makerBtcClaimPub, maker_seq_refund_pub: makerSeqRefundPub,
          btc_locktime: bl, seq_locktime: sl,
        };
        SWAP.fee_btc = tFee; SWAP.btc_locktime = bl; SWAP.seq_locktime = sl; renderStepper();
        break;
      } catch (e){
        lastErr = e; try { s && s.close(); } catch {}   // pre-lock only — nothing spent; fall to the next offer
        if (e && e.noFunds) break;                      // no other offer changes what this wallet holds
      }
    }
    if (!fq){
      const tried = attempts.length > 1 ? ` (tried ${attempts.length} resting offers)` : '';
      const _m = lastErr && lastErr.noFunds ? lastErr.message : /lift in progress|another lift is in flight/i.test(String(lastErr && lastErr.message))
        ? 'This offer is taken by another trade until it settles, usually after one Bitcoin block. Nothing was spent - try again then.'
        : 'No maker completed the handshake' + tried + ': ' + ((lastErr && lastErr.message) || 'no response') + ' Nothing was spent - try again in a moment.';
      if ($('xswapErr')) $('xswapErr').textContent = _m;
      bounceToComposer(_m);
      return;
    }

    // One confirmation before real BTC moves (never blind-lock), then auto-drive.
    const okConfirm = await confirmLockModal(fq, sm);
    if (!okConfirm){
      await session.fail('cancelled', 'taker cancelled before locking'); session.close();
      SWAP = null; renderStepper(); if (C.onExit) C.onExit();
      return;
    }

    // Lock at 0-conf and announce IMMEDIATELY. The old flow blocked here on a 25-minute
    // single-confirmation wait and only then sent BtcLegFunded — but the maker verifies the leg
    // itself under its own -min-btc-conf policy (the fleet runs 0) and waits 2h for the announce,
    // so gating the announce on our own conf bought nothing and let one slow testnet4 block kill a
    // healthy swap (and left the courier WS idle long enough for any proxy to cut it). A background
    // watcher fills in the mined height, which the anchor gate still strictly requires before claim.
    setStepStatus('lock', `Locking your ${C.fmtAtoms(fq.btc_amount,8)} BTC…`, true);
    // Pass the courier identity so lockBtcLeg persists it in the PENDING stub before broadcast —
    // a reload at any later point then resumes on the courier path (see the stub in lockBtcLeg).
    await lockBtcLeg(fq, { courier: true, zeroConf: true, offer_id: offer.offer_id || offer.offerId, maker_pubkey: offer.maker_pubkey || offer.makerPubkey });
    SWAP.courier = true;                  // re-assert in memory (lockBtcLeg already persisted these)
    SWAP.offer_id = offer.offer_id || offer.offerId;
    SWAP.maker_pubkey = offer.maker_pubkey || offer.makerPubkey;
    saveSwap(); renderStepper();
    startBtcConfWatcher();                // fills btc_leg.height once the block lands (never gates)

    setStepStatus('lock', 'BTC lock broadcast. Sending the leg to the maker…', true);
    await session.send({
      type: xc.XcType.BtcLegFunded,
      hash_h: SWAP.hash_hex,
      taker_seq_claim_pub: SWAP.seq_claim_pub,
      taker_btc_refund_pub: SWAP.btc_refund_pub,
      // The slice we're taking (the maker reads seq_amount to lock EXACTLY this, and binds our funded leg
      // to ProportionalBtc(offer, seq_amount) — xdriver.go:782-791). Sent as JSON NUMBERS to match the Go
      // uint64 fields: json.Unmarshal REJECTS a quoted string into uint64, so a String() here would make
      // the maker skip the frame and time out. This is the same Number() convention as leg.amount below.
      seq_amount: Number(SWAP.seq_amount),   // == takeSeq
      btc_amount: Number(SWAP.btc_amount),   // == fundBtc (the proportional BTC we locked = the funded leg amount)
      leg: {
        txid: SWAP.btc_leg.txid, vout: SWAP.btc_leg.vout, amount: Number(SWAP.btc_leg.amount),
        redeem_script: SWAP.btc_redeem_script, locktime: SWAP.btc_locktime, height: Number(SWAP.btc_leg.height),
      },
    });

    // Wait for the maker's asset lock with a RE-ARMED window, not a one-shot 15-minute budget: the
    // maker may legitimately sit out its own anchor precondition (the Go reference taker re-arms the
    // same wait, xdriver.go recvXcTypeWhile), so the only honest deadline is the timelocks themselves.
    const stopSeqNarr = startSeqLockNarrative(sm);
    let locked;
    try { locked = await recvSeqLegLockedRearmed(session); }
    finally { stopSeqNarr(); }
    if (!locked.leg) throw new Error('the maker sent no Sequentia leg');
    SWAP.seq_leg = normCourierSeqLeg(locked.leg);
    SWAP.state = ST.SEQ_LOCKED; saveSwap(); renderStepper();

    // SLICE-vs-SLICE bind (mirrors the Go taker, xdriver.go:499): the maker must lock EXACTLY the slice we
    // funded (takeSeq = SWAP.seq_amount). verifyLeg below is the fund-safety FLOOR (asset + amount >=
    // takeSeq + HTLC-script match); this strict equality is the protocol bind, refusing an over- OR
    // under-delivery BEFORE the irreversible secret reveal. A whole take is unchanged (the maker locks the
    // whole offer, which equals takeSeq). Never reveal the secret on a mismatch — the BTC stays refundable.
    if (big(SWAP.seq_leg.amount) !== big(SWAP.seq_amount)){
      SWAP.state = ST.FAILED;
      SWAP.detail = `the maker locked ${C.fmtAtoms(SWAP.seq_leg.amount, sm.precision)} ${sm.ticker}, not the ${C.fmtAtoms(SWAP.seq_amount, sm.precision)} ${sm.ticker} you funded`;
      saveSwap();
      await session.fail('seq_leg_mismatch', 'amount differs from the taken slice'); renderStepper();
      if ($('xswapErr')) $('xswapErr').textContent = 'Stopped before revealing your secret: ' + SWAP.detail + '. Your BTC is refundable after ' + btcRefundText(SWAP.btc_locktime) + '.';
      return;
    }

    // Value gate + anchor gate (reused). Never reveal the secret on a bad leg.
    const lg = verifyLeg();
    if (!lg.ok){ SWAP.state = ST.FAILED; SWAP.detail = lg.reason; saveSwap();
      await session.fail('seq_leg_invalid', lg.reason); renderStepper();
      if ($('xswapErr')) $('xswapErr').textContent = 'Stopped before revealing your secret: ' + lg.reason + ' Your BTC is refundable after ' + btcRefundText(SWAP.btc_locktime) + '.';
      return;
    }
    setStepStatus('anchor', 'Checking the asset leg is anchored to a Bitcoin block at or above your lock…', true);
    let gate = await verifyAnchorFull();
    if (!gate.ok && gate.unconfirmed){
      // The leg's block hasn't confirmed/anchored yet (or a transient read error occurred) — wait and retry.
      // Bails to refund near T_btc, or immediately if the leg is terminally unsafe (under-anchored or non-final).
      // The secret stays unrevealed throughout.
      gate = await awaitAnchor();
    }
    if (!gate.ok){
      if (gate.unsafe) SWAP.state = ST.FAILED;
      SWAP.detail = gate.reason; saveSwap();
      if (gate.finalityRefused) { try { await session.fail('seq_leg_not_final', gate.reason); } catch {} }
      renderStepper();
      if ($('xswapErr')) $('xswapErr').textContent = (gate.timedout
        ? 'Anchor did not confirm before your refund window: ' + gate.reason
        : gate.finalityRefused
          ? 'Stopped before revealing your secret: ' + gate.reason
          : 'Anchor check did not pass: ' + gate.reason + ' Your secret was NOT revealed; refund your BTC after ' + btcRefundText(SWAP.btc_locktime) + '.');
      return;
    }

    setStepStatus('claim', `Anchor verified. Claiming your ${sm.ticker}…`, true);
    const claimTxid = await claimSeq();                 // reveals the secret; state -> SEQ_CLAIMED
    setStepStatus('done', '', false);
    renderStepper();
    C.toast && C.toast('Swap complete - ' + sm.ticker + ' claimed.',
      { href: '/explorer/tx/' + claimTxid, label: String(claimTxid).slice(0, 18) + '…' });
    session.close();
  } catch (e){
    if (session) { try { session.close(); } catch {} }
    if (SWAP && SWAP.btc_leg && SWAP.btc_leg.txid){
      // BTC is committed and persisted — the swap is recoverable (claim on resume
      // if the asset was locked, else refund after T_btc). Kick the recovery path
      // shortly instead of waiting for a reload: it scans the chain for the maker's
      // leg and reattaches the courier session (bounded retries) all by itself.
      renderStepper();
      if ($('xswapErr')) $('xswapErr').textContent = describeForwardFailure(e);
      setTimeout(() => { try { resumeCourierStranded(); } catch {} }, 5000);
    } else {
      // Nothing spent yet — back to the composer with an explanation.
      const _m = 'Could not start the swap: ' + C.prettyErr(e) + ' - nothing was spent.';
      if ($('xswapErr')) $('xswapErr').textContent = _m;
      bounceToComposer(_m);
    }
  } finally {
    XSESSION = null;
  }
}
// Seal a terms-mismatch abort into a thrown Error (the caller catches it).
// RELEASE THE MAKER'S LIFT, AND WAIT FOR IT TO GO.
//
// session.fail is what tells the maker to free its single in-flight slot; the socket
// close only tells the relay. These fired it WITHOUT awaiting and then threw, so the
// caller closed the session before the frame could flush. The maker stayed "busy" for
// its whole timeout, and the next take on that offer — ours, retrying — was refused
// with "another lift is in flight (whole-HTLC, one at a time)". A taker that walks
// away from a handshake it aborted must not wedge the offer behind it.
async function abortTerms(session, why){
  try { await session.fail('terms_mismatch', why); } catch {}
  return new Error('Terms didn’t match the offer: ' + why + ' - nothing was spent.');
}
// Seal an amount-too-small (min-slice dust) abort — the SAME code the Go maker uses (xdriver.go:391),
// so a sub-dust slice is refused pre-lock exactly as the daemon would post-lock, but with nothing spent.
async function abortAmountTooSmall(session, why){
  try { await session.fail('amount_too_small', why); } catch {}
  return new Error(why + ' - nothing was spent.');
}
function normCourierSeqLeg(l){
  if (!l) return null;
  return {
    txid: pick(l, 'txid'),
    vout: num(pick(l, 'vout')),
    block_hash: pick(l, 'block_hash', 'blockHash'),
    anchor_height: Number(pick(l, 'anchor_height', 'anchorHeight') ?? -1),
    redeem_script: pick(l, 'redeem_script', 'redeemScript'),
    amount: big(pick(l, 'amount')),
    asset_id: pick(l, 'asset', 'asset_id', 'assetId'),
  };
}
function describeForwardFailure(e){
  const T = SWAP && SWAP.btc_locktime;
  const base = 'The swap didn’t complete: ' + C.prettyErr(e);
  if (SWAP && SWAP.seq_claim_txid) return base + ' - but your asset was already claimed.';
  return base + (T ? ` Your BTC is refundable after ${btcRefundText(T)} (use “Refund BTC leg”).` : '');
}
// One confirmation modal with the maker's real per-lift terms; resolves true/false.
function confirmLockModal(fq, sm){
  return new Promise((resolve) => {
    const kv = [
      ['Network', '⚠ Bitcoin: you lock BTC in a cross-chain HTLC (parent chain)'],
      ['You lock', C.fmtAtoms(fq.btc_amount, 8) + ' BTC'],
      ['You receive', C.fmtAtoms(fq.seq_amount, sm.precision) + ' ' + sm.ticker],
      ['Maker fee', C.fmtAtoms(fq.fee_btc, 8) + ' BTC'],
      ['BTC refund after', 'block ' + fq.btc_locktime + ' (if the maker stalls, you reclaim the BTC)'],
      ['Then, automatically', 'the maker locks the asset and the wallet claims it for you.'],
      // The confirmation-wait class, stated BEFORE commit (task 21c) — same as the mixed rails' Speed row.
      ['Speed', T4_WAIT],
    ];
    const { m, ok } = C.modalRows({ title: 'Confirm cross-chain swap', kv });
    if (ok) ok.textContent = 'Lock BTC & swap';
    let done = false;
    const finish = (v) => { if (done) return; done = true; try { m.remove(); } catch {} resolve(v); };
    if (ok) ok.onclick = () => finish(true);
    const cancel = m.querySelector && m.querySelector('button.ghost');
    if (cancel) cancel.onclick = () => finish(false);
  });
}
// True when a cross-chain swap is persisted and not terminal — the composer uses
// this to resume the stepper instead of showing the composer on tab entry.
export function hasInFlight(){
  loadSwap();
  if (!SWAP) return false;
  // A FAILED swap that STILL holds a funded, un-refunded BTC leg is NOT free to overwrite:
  // its btc_leg + redeem script + refund key are the ONLY way to reclaim the locked BTC after
  // T_btc. Treat it as in-flight so the stepper (with its Refund off-ramp) stays up and a new
  // swap can't clobber it. A FAILED swap with nothing locked is genuinely done (clearable).
  const lockedUnrefunded = !!(SWAP.btc_leg && SWAP.btc_leg.txid)
    && SWAP.state !== ST.REFUNDED && SWAP.state !== ST.BTC_CLAIMED;
  if (SWAP.state === ST.FAILED) return lockedUnrefunded;
  return SWAP.state !== ST.BTC_CLAIMED && SWAP.state !== ST.REFUNDED;
}

function selMarket(){
  const sel = C.$('xMarket'); if (!sel || !XMARKETS.length) return null;
  return XMARKETS[sel.selectedIndex] || XMARKETS[0];
}
// Never return null: the shared attachRefHint values this immediately at attach
// time (before markets load) and assetMeta(null) would throw — '' is safe.
function amountAsset(){ const m = selMarket(); return m ? m.seq_asset : ''; }
function updateAmtLabel(){
  const m = selMarket(), lbl = C.$('xAmtLbl'); if (!lbl) return;
  if (!m){ lbl.textContent = 'Amount to buy'; return; }
  lbl.textContent = 'Amount to buy (' + C.assetMeta(m.seq_asset).ticker + ')';
}

function resetQuote(){
  LAST_XQUOTE = null;
  if (COUNTDOWN){ clearInterval(COUNTDOWN); COUNTDOWN = null; }
  const e = C.$('xswapErr'); if (e) e.textContent = '';
}

// ---- markets ----
// Resume hook: a courier forward BUY persisted at SEQ_LOCKED (asset locked, not yet claimed).
// After a reload the courier WS session is gone, so runForwardCourier won't re-run — but the
// claim is purely on-chain and session-independent. Re-run the anchor WAIT + claim in the
// background so a reloaded wallet completes the swap once the anchor catches up, instead of
// stranding it at the stale-snapshot failure. Idempotent: guarded against re-entry, and a
// double claim just rebroadcasts the same preimage tx (same txid). Never waits on a mismatched
// leg (verifyLeg gates first).
let _resumeClaiming = false;
async function resumeAnchorClaim(){
  if (_resumeClaiming) return;
  if (!SWAP || !SWAP.courier || SWAP.state !== ST.SEQ_LOCKED) return;
  if (!SWAP.seq_leg || SWAP.seq_claim_txid) return;
  const lg = verifyLeg(); if (!lg.ok) return;
  _resumeClaiming = true;
  try {
    let gate = await verifyAnchorFull();
    if (!gate.ok && gate.unconfirmed) gate = await awaitAnchor();
    if (!gate.ok) {
      if (gate.unsafe) { SWAP.state = ST.FAILED; SWAP.detail = gate.reason; saveSwap(); }
      renderStepper();
      return;
    }   // unsafe (anchored before lock / non-final) or timed out near T_btc; stepper shows refund guidance
    const txid = await claimSeq();
    renderStepper();
    C.toast && C.toast('Swap complete - asset claimed.',
      { href: '/explorer/tx/' + txid, label: String(txid).slice(0, 18) + '…' });
  } catch { /* transient; the manual Claim button + next resume retry */ }
  finally { _resumeClaiming = false; }
}

// Resume hook: a courier forward BUY persisted at PENDING with a CONFIRMED BTC leg but NO asset leg —
// the reload cut the WS session between the BTC lock and the maker's SeqLegLocked. There is NO
// re-announce path: the courier maker mints FRESH per-session keys (xdriver.go RunMakerForward), so a
// reconnecting taker's leg (encoding the OLD maker key) is rejected btc_leg_invalid. Recovery is purely
// on-chain and session-independent:
//   TIER 2 (fund-optimal): the maker MAY have locked the asset before the cut. Its HTLC is a plain
//     P2SH we reconstruct from persisted terms and FIND by address on the Sequentia esplora — no maker
//     needed. Found -> promote to SEQ_LOCKED and let resumeAnchorClaim finish it.
//   TIER 1 (honest): no asset locked -> the swap cannot complete; the BTC is safe and refunds at T_btc.
//     Say so plainly (SWAP.stranded) instead of a stepper that implies the maker is still "locking now".
let _resumeStranded = false;
let _strandedRetryTimer = null;
const REATTACH_MAX = 8;   // bounded, not one-shot: a transient blip must not spend the only try
async function resumeCourierStranded(){
  if (_resumeStranded) return;
  if (!SWAP || !SWAP.courier || SWAP.state !== ST.PENDING) return;
  const leg = SWAP.btc_leg;
  // An ANNOUNCED outpoint is enough to run recovery: the 0-conf courier flow hands the maker the
  // outpoint at broadcast, so the maker may lock the asset while our funding is still unmined. The
  // claim path stays safe regardless — verifyAnchor refuses until the lock has a mined height, and
  // startBtcConfWatcher/resumeFunding fill that in.
  if (!(leg && leg.txid && leg.vout != null)) return;   // no outpoint yet -> resumeFunding owns it
  if (SWAP.seq_leg) return;                             // already have the asset leg
  if (!(Number(leg.height) > 0)) startBtcConfWatcher();
  // Need the full terms to rebuild the maker's asset HTLC. A pre-handshake stub (locked BTC but never
  // reached Terms) lacks them — it is refund-only, handled by the honest branch below.
  const haveTerms = !!(SWAP.hash_hex && SWAP.seq_claim_pub && SWAP.maker_seq_refund_pub && SWAP.seq_locktime);
  _resumeStranded = true;
  try {
    if (haveTerms && C.seqLeg && C.seqLeg.htlcAddress && C.wasm && C.wasm.buildSeqHtlcRedeemScript){
      const redeem = C.wasm.buildSeqHtlcRedeemScript(SWAP.hash_hex, SWAP.seq_claim_pub, SWAP.maker_seq_refund_pub, SWAP.seq_locktime);
      let addr = null;
      try { addr = C.seqLeg.htlcAddress(redeem); } catch {}
      const want = SWAP.market && SWAP.market.seq_asset;
      if (addr){
        let utxos = [];
        try {
          const base = (C.SEQ_ESPLORA || '');
          utxos = await fetch(base + '/address/' + addr + '/utxo', { signal: AbortSignal.timeout(8000) }).then(r => r.ok ? r.json() : []);
        } catch { /* esplora unreachable -> retry next reload; stays PENDING + refundable */ }
        // The maker's asset HTLC: an explicit (unblinded) output of the agreed asset, >= the agreed size.
        const hit = (utxos || []).find(u => {
          try { return (!want || u.asset === want) && BigInt(String(u.value || 0)) >= BigInt(String(SWAP.seq_amount || 0)); }
          catch { return false; }
        });
        if (hit){
          SWAP.seq_leg = normCourierSeqLeg({ txid: hit.txid, vout: hit.vout, amount: String(hit.value),
            asset: hit.asset || want, redeem_script: redeem,
            block_hash: (hit.status && hit.status.block_hash) || '', anchor_height: -1 });
          SWAP.state = ST.SEQ_LOCKED; SWAP.stranded = false; saveSwap(); renderStepper();
          await resumeAnchorClaim();     // verifyLeg + verifyAnchor + claimSeq (session-independent)
          return;
        }
      }
    }
    // TRY TO REJOIN THE SESSION BEFORE WRITING THE SWAP OFF.
    //
    // Reaching here only means the maker has not locked the asset YET. If our socket died -- a reload,
    // a relay restart, a blip -- the maker is still sitting in that session waiting to hear from us,
    // and the relay will let us back in on a signature from the session key we persisted at open.
    //
    // Without this, every interruption after the BTC lock was terminal: the user was told the swap
    // "can no longer complete" and had to wait out the CLTV for a refund, while the counterparty was
    // right there. The maker and relay have supported reattach the whole time.
    // Migrate the old one-shot latch: it recorded exactly one spent attempt.
    if (SWAP.reattachTried && !(Number(SWAP.reattachAttempts) > 0)){
      SWAP.reattachAttempts = 1; delete SWAP.reattachTried; saveSwap();
    }
    if (SWAP.session_id && SWAP.sess_priv && SWAP.maker_pubkey && (Number(SWAP.reattachAttempts) || 0) < REATTACH_MAX){
      SWAP.reattachAttempts = (Number(SWAP.reattachAttempts) || 0) + 1; saveSwap();
      try {
        const s2 = await xc.reattachCourierSession(SWAP.relay_url, SWAP.session_id,
          hexToBytesLocal(SWAP.sess_priv), SWAP.maker_pubkey);
        XSESSION = s2;
        // Re-announce the funded leg when the maker never answered it: the maker is either still
        // parked in its BtcLegFunded recv (the original announce died with our socket — this
        // un-sticks it) or it already answered, in which case its SeqLegLocked is queued in the
        // relay inbox for delivery below and this duplicate is simply never read.
        try {
          await s2.send({
            type: xc.XcType.BtcLegFunded,
            hash_h: SWAP.hash_hex,
            taker_seq_claim_pub: SWAP.seq_claim_pub,
            taker_btc_refund_pub: SWAP.btc_refund_pub,
            seq_amount: Number(SWAP.seq_amount),
            btc_amount: Number(SWAP.btc_amount),
            leg: {
              txid: SWAP.btc_leg.txid, vout: SWAP.btc_leg.vout, amount: Number(SWAP.btc_leg.amount),
              redeem_script: SWAP.btc_redeem_script, locktime: SWAP.btc_locktime, height: Number(SWAP.btc_leg.height) || 0,
            },
          });
        } catch { /* the recv below decides whether the session is actually dead */ }
        setStepStatus('seq', 'Reconnected to the maker · waiting for it to lock the asset…', true);
        const locked = await recvSeqLegLockedRearmed(s2);
        if (locked && locked.leg){
          SWAP.seq_leg = normCourierSeqLeg(locked.leg);
          SWAP.state = ST.SEQ_LOCKED; SWAP.stranded = false; saveSwap(); renderStepper();
          await resumeAnchorClaim();
          return;
        }
      } catch (e){
        try { console.warn('[xswap] reattach failed:', e && e.message); } catch {}
      }
    }
    // Not recovered on this pass. The verdict below used to fire HERE, unconditionally — writing off
    // a swap whose timelocks were still hours open and whose maker was often still reachable. Only
    // say "can no longer complete" once the refund window is actually imminent; until then keep the
    // record live, say what is happening, and retry (scan + bounded reattach) on a timer.
    const btcTip = await btcTipHeight();
    const marginGone = (btcTip >= 0 && SWAP.btc_locktime && btcTip >= (Number(SWAP.btc_locktime) - 6));
    if (!marginGone){
      // The anchor first: a maker waiting on it is reachable, and blaming it sends the user looking
      // in the wrong place.
      const why = await anchorWait().catch(() => null);
      SWAP.detail = why || ('Connection to the maker was interrupted; retrying. Your BTC stays refundable at ' + btcRefundText(SWAP.btc_locktime) + ' either way.');
      saveSwap(); renderStepper();
      if (C.$('xswapErr')) C.$('xswapErr').textContent = why
        ? why + ' The wallet keeps checking; your BTC is safe and refunds at ' + btcRefundText(SWAP.btc_locktime) + ' if the swap cannot complete.'
        : 'Could not reach the maker just now. The wallet keeps retrying in the background; your BTC is safe and refunds at ' + btcRefundText(SWAP.btc_locktime) + ' if the swap cannot complete.';
      if (!_strandedRetryTimer){
        _strandedRetryTimer = setTimeout(() => { _strandedRetryTimer = null; resumeCourierStranded(); }, 90000);
      }
      return;
    }
    // Refund window imminent: no asset leg on-chain and no session to hear one on. Say so plainly
    // and point at the refund. The BTC HTLC stays reclaimable after T_btc.
    SWAP.stranded = true;
    SWAP.detail = 'Interrupted after your Bitcoin was locked; the maker did not lock the asset.';
    saveSwap(); renderStepper();
    if (C.$('xswapErr')) C.$('xswapErr').textContent =
      'This swap was interrupted after your Bitcoin was locked and can no longer complete with the maker. Your BTC is safe and refunds at ' + btcRefundText(SWAP.btc_locktime) + '.';
  } catch { /* transient (esplora/tip); a later reload retries the recovery */ }
  finally { _resumeStranded = false; }
}

export async function renderXswap(){
  const { $ } = C;
  if (!C.wollet) return;
  loadSwap();
  const status = $('xswapStatus');
  if (status){ status.className = 'status'; status.innerHTML = '<span class="spin"></span>Loading cross-chain markets…'; }
  try {
    await fetchXmarkets();               // order-book courier discovery
    if (status) status.textContent = '';
    populateMarketSelect();
    renderMarketList();
    updateAmtLabel();
  } catch (e) {
    if (status){ status.className = 'status err'; status.textContent = 'Could not load cross-chain markets: ' + (e?.message ?? e); }
    XMARKETS = [];
    populateMarketSelect();
    renderMarketList();
  }
  // If a swap is in flight (persisted), show its stepper; otherwise the quote form.
  renderStepper();
  // A reloaded forward buy stuck at the anchor gate finishes on its own (session-independent).
  resumeAnchorClaim();
  // A BTC funding interrupted between broadcast and confirmation: recover the outpoint (or clear a stub
  // that never broadcast) so the wizard never strands the user or lies about what was spent. AWAIT it
  // so the leg is confirmed BEFORE the stranded-courier recovery reads its height (else that recovery
  // sees an unconfirmed leg and defers a whole reload).
  await resumeFunding();
  // A courier swap cut between the BTC lock and the maker's asset lock: recover the asset on-chain if
  // the maker locked it, else honestly mark it refund-only (no re-announce path exists — fresh keys).
  await resumeCourierStranded();
}

function marketLabel(m){
  // "BTC / <SEQ ticker>" — BTC is the parent-chain leg; the SEQ asset is shown
  // by its registry ticker (equal standing, no privileged name).
  return 'BTC / ' + C.assetMeta(m.seq_asset).ticker;
}
function populateMarketSelect(){
  const { $, el } = C;
  const sel = $('xMarket'); if (!sel) return;
  const prev = sel.value; sel.innerHTML = '';
  if (!XMARKETS.length){ const o = el('option'); o.value=''; o.textContent='No cross-chain markets'; sel.appendChild(o); return; }
  XMARKETS.forEach((m, idx) => { const o = el('option'); o.value = String(idx); o.textContent = marketLabel(m); sel.appendChild(o); });
  if (prev && [...sel.options].some(o => o.value === prev)) sel.value = prev;
}
function renderMarketList(){
  const { $, el } = C;
  const list = $('xMarketList'); if (!list) return;
  list.innerHTML = '';
  if (!XMARKETS.length){ list.appendChild(el('div','muted','No cross-chain markets on this provider.')); return; }
  for (const m of XMARKETS){
    const row = el('div','asset-row');
    row.appendChild(el('span','tk', marketLabel(m)));
    const mid = el('div','grow');
    const sm = C.assetMeta(m.seq_asset);
    mid.appendChild(el('div','sub',
      `maker reserve ${C.fmtAtoms(m.seq_reserve, sm.precision)} ${sm.ticker} · price ${m.price_seq_per_btc} ${sm.ticker}-atoms per BTC-atom`));
    row.appendChild(mid);
    list.appendChild(row);
  }
}

// (The old RFQ quote FORM lived here: onQuote/showQuote/startCountdown, all of
// which POSTed to the retired /v1/xchain/quote. The composer is the single entry
// point now, and its quote comes from the order book.)

// ---- step 2: lock the BTC leg ----
// Build the swap secret + the taker's two keys, the BTC-leg HTLC redeemScript
// (via the binding — byte-identical to the daemon's recompute), then FUND its
// P2SH on the Bitcoin chain via btc.js (or the injected harness shim) and wait
// for the agreed confirmations. Captures {txid,vout,height,redeem_script}.
async function lockBtcLeg(q, courierCtx){
  const { wasm } = C;
  // 1) secret s + H, and the taker's keys.
  const sec = wasm.generateSwapSecret();                 // {secret_hex, hash_hex}
  const seqKp = C.signer.htlcKeypair();                  // {public_key, secret_hex} at m/3/0 — SEQ claim key
  const btcRefund = C.btcLeg.refundKey();                // {public_key, secret_hex (or wif/priv)} — BTC refund key from btc.js
  // 2) the BTC-leg HTLC redeemScript: claim=maker (with s), refund=taker after T_btc.
  const redeem = wasm.buildSeqHtlcRedeemScript(sec.hash_hex, q.maker_btc_claim_pub, btcRefund.public_key, q.btc_locktime);
  // 3) fund the P2SH on the Bitcoin chain, wait for >= minconf, capture the outpoint.
  // FUND-SAFETY: persist the full refund material (secret, refund key, redeem script, locktime, amounts)
  // BEFORE broadcasting the BTC HTLC. C.btcLeg.fund broadcasts and then BLOCKS for a confirmation; a
  // crash/reload in that window must still leave the locked BTC recoverable + refundable. So we save a
  // stub now (btc_leg=null), record the funding txid the instant it broadcasts (onBroadcast), then fill
  // in the vout/height once it confirms. resumeFunding() recovers an interrupted funding on reload.
  SWAP = {
    state: ST.PENDING,
    created: Date.now(),
    market: { btc_asset: q.market.btc_asset, seq_asset: q.market.seq_asset, name: q.market.name },
    quote_id: q.quote_id,
    secret_hex: sec.secret_hex,
    hash_hex: sec.hash_hex,
    seq_claim_pub: seqKp.public_key,
    seq_claim_secret: seqKp.secret_hex,
    btc_refund_pub: btcRefund.public_key,
    btc_refund_secret: btcRefund.secret_hex,
    btc_redeem_script: redeem,
    btc_locktime: q.btc_locktime,
    seq_locktime: q.seq_locktime,
    seq_amount: q.seq_amount,
    btc_amount: q.btc_amount,
    fee_btc: q.fee_btc,
    maker_btc_claim_pub: q.maker_btc_claim_pub,
    maker_seq_refund_pub: q.maker_seq_refund_pub,
    btc_leg: null,
    // Stamp the courier identity into the stub itself (not just after lockBtcLeg returns), so a reload
    // DURING the ~20min BTC confirmation wait below resumes on the courier path instead of the RFQ
    // propose path. Funds were always refundable either way; this only fixes the resume route.
    courier: !!(courierCtx && courierCtx.courier),
    offer_id: courierCtx && courierCtx.offer_id,
    maker_pubkey: courierCtx && courierCtx.maker_pubkey,
  };
  saveSwap();  // <- persisted BEFORE the broadcast, so an interrupted funding is never stranded
  // courierCtx.zeroConf: hand the outpoint over at broadcast instead of blocking ~25 min for a
  // confirmation the counterparty never asked for. The cross-maker fleet runs -min-btc-conf 0 and
  // waits 2h for the announce; gating the announce on our own conf is what made slow testnet4
  // blocks kill healthy swaps. Fund-safety is unchanged: refund material is persisted above, and
  // the anchor gate refuses to claim until the lock has a real mined height (verifyAnchor).
  const funded = await C.btcLeg.fund(redeem, q.btc_amount, (txid) => {
    // broadcast landed: capture the outpoint reference NOW, before any confirmation wait.
    SWAP.btc_leg = { txid, vout: null, height: null, amount: big(q.btc_amount), asset_id: '', redeem_script: redeem };
    saveSwap();
  }, (courierCtx && courierCtx.zeroConf) ? { waitConf: false } : undefined);  // -> {txid, vout, height, amount, asset_id}
  SWAP.btc_leg = {
    txid: funded.txid, vout: funded.vout, height: funded.height,
    amount: big(funded.amount), asset_id: funded.asset_id || '', redeem_script: redeem,
  };
  saveSwap();
  return SWAP;
}
async function onLockBtc(){
  const { $ } = C;
  $('xswapErr').textContent = '';
  const q = LAST_XQUOTE;
  if (!q){ $('xswapErr').textContent = 'get a quote first'; return; }
  if (!C.btcLeg){ $('xswapErr').textContent = 'BTC leg unavailable in this build'; return; }
  const sm = C.assetMeta(q.market.seq_asset);
  // Structured review (never blind-sign): this LOCKS real BTC on the parent chain.
  const kv = [
    ['Network', '⚠ Bitcoin: locking BTC in a cross-chain HTLC (parent chain, not a Sequentia asset)'],
    ['You lock', C.fmtAtoms(q.btc_amount, 8) + ' BTC'],
    ['You will receive', C.fmtAtoms(q.seq_amount, sm.precision) + ' ' + sm.ticker],
    ['Maker fee', C.fmtAtoms(q.fee_btc, 8) + ' BTC'],
    ['BTC refund after', 'block ' + q.btc_locktime + ' (if the maker stalls, you reclaim the BTC)'],
    ['Atomicity', 'The BTC is claimable by the maker only with your secret; you can refund it after the timeout.'],
    // The confirmation-wait class, stated BEFORE commit (task 21c) — same as the mixed rails' Speed row.
    ['Speed', T4_WAIT],
  ];
  const { m: modal, ok, st } = C.modalRows({ title: 'Lock the BTC leg', kv });
  ok.onclick = async () => {
    ok.disabled = true; st.className = 'status'; st.innerHTML = '<span class="spin"></span>Locking BTC leg…';
    try {
      await lockBtcLeg(q);
      modal.remove();
      resetQuote();
      renderStepper();
      C.toast && C.toast('BTC leg locked - propose the swap to the maker next.');
    } catch (e){
      if (SWAP && SWAP.btc_leg && SWAP.btc_leg.txid){
        // The BTC leg already funded (persisted) before the error — do NOT re-enable the button: a retry
        // would overwrite SWAP and STRAND the funded HTLC. Close to the stepper, which shows the
        // recoverable/refundable swap under Active trades.
        modal.remove(); renderStepper();
        C.toast && C.toast('BTC leg funded, but the next step failed - resume or refund it under Active trades.');
      } else {
        st.className = 'status err'; st.textContent = 'Failed: ' + C.prettyErr(e); ok.disabled = false;
      }
    }
  };
}

// (The old RFQ "propose" step lived here. On the courier the maker locks its
// asset leg by itself and announces it over the session, so there is nothing to
// POST and nothing to click.)

// ---- step 4: anchor-ordering verification (FIRST-CLASS, MANDATORY GATE) ----
// We REQUIRE the asset leg's OWN Bitcoin anchor >= btc_leg.height before allowing the SEQ
// claim: the Sequentia block anchors to a Bitcoin block at or after the one your BTC lock
// confirmed in, so a Bitcoin reorg drops the anchored Sequentia block too (valid transactions
// still return to the mempool and can be mined again; anchor alignment lowers the risk of one
// side surviving without the other, without eliminating reorg risk). We read the anchor of the
// leg's OWN block (seq_leg.block_hash) from a full node (fetchLegAnchorEvidence) — the FIXED
// safety quantity, not the rising chain tip and not the maker's self-reported number.
// Value-binding gate: the maker's locked Sequentia leg must match what we agreed to
// buy (asset + at least the agreed amount). Without it, a malicious maker locks dust
// or a substituted asset; we claim it, leak the preimage, and they sweep our full BTC.
function verifyLeg(){
  if (!SWAP || !SWAP.seq_leg) return { ok:false, reason:'no Sequentia leg yet' };
  const want = SWAP.market && SWAP.market.seq_asset;
  if (want && SWAP.seq_leg.asset_id !== want)
    return { ok:false, reason:`maker locked ${C.assetMeta(SWAP.seq_leg.asset_id).ticker}, not the agreed ${C.assetMeta(want).ticker} - do not claim; refund your BTC` };
  try {
    if (SWAP.seq_amount != null && BigInt(String(SWAP.seq_leg.amount)) < BigInt(String(SWAP.seq_amount)))
      return { ok:false, reason:'maker locked less than agreed - do not claim; refund your BTC' };
  } catch { return { ok:false, reason:'unreadable leg amount - do not claim' }; }
  // SCRIPT-BINDING gate (as critical as the asset/amount gate): recompute the EXPECTED Sequentia HTLC
  // and require the maker's leg matches it byte-for-byte. The leg MUST be hashlocked to OUR H and
  // claimable by OUR seq_claim_pub (refund to the maker after seq_locktime). Without this a maker can
  // lock the agreed asset+amount under a script only THEY can spend (still hashlocked to our H);
  // asset/amount pass, but claimSeq would build+broadcast our claim tx revealing the preimage on a leg
  // we can never spend — and the maker reads s and sweeps our BTC. Same primitive/arg order as the BTC
  // leg (lockBtcLeg): (hash, CLAIM pubkey, REFUND pubkey, locktime); here claim=us, refund=maker.
  try {
    const expected = C.wasm.buildSeqHtlcRedeemScript(SWAP.hash_hex, SWAP.seq_claim_pub, SWAP.maker_seq_refund_pub, SWAP.seq_locktime);
    const got = String(SWAP.seq_leg.redeem_script || '');
    if (!expected || String(expected).toLowerCase() !== got.toLowerCase())
      return { ok:false, reason:'the maker locked a Sequentia output your key cannot claim (HTLC script mismatch) - do NOT claim; refund your BTC after ' + btcRefundText(SWAP.btc_locktime) };
  } catch { return { ok:false, reason:'could not verify the Sequentia leg script - do not claim; refund your BTC' }; }
  return { ok:true };
}
// verifyAnchor(legAnchor): gate on the SWAP LEG'S OWN Bitcoin anchor — the anchor of the Sequentia
// block that CONTAINS the maker's HTLC (seq_leg.block_hash), read from a full node — NOT the chain
// tip. A block's anchor is FIXED: it never rises as the chain advances, so the tip climbing past
// your lock does NOT make the leg safe. Requiring a_seg >= bh ensures a Bitcoin reorg that drops
// your BTC lock's block also drops the anchored Sequentia block (valid transactions still return
// to the mempool and can be mined again, so anchor alignment lowers rather than eliminates reorg
// risk):
//   legAnchor < 0        -> the leg's block isn't confirmed/anchored yet (transient — WAIT for it).
//   0 <= legAnchor < bh  -> the leg's block is anchored BEFORE your BTC lock and is FIXED there:
//                           a Bitcoin reorg could drop your BTC lock's block without dropping the
//                           Sequentia block, so DO NOT claim — refund. Waiting cannot fix this.
//   legAnchor >= bh      -> anchor alignment satisfied (still gated on quorum certification).
// (A wrong-asset/short-amount leg is rejected earlier and terminally by verifyLeg.)
function verifyAnchor(legAnchor){
  if (!SWAP || !SWAP.seq_leg) return { ok: false, reason: 'no Sequentia leg yet' };
  const a = Number(legAnchor);
  const bh = Number(SWAP.btc_leg.height);
  // FUND-SAFETY: the ordering check is "asset-leg anchor >= OUR BTC lock's mined height". Since the
  // courier flow announces the leg at broadcast (0-conf, the maker's own policy decides), our height
  // is 0 until the block lands — and a >= 0 would read an UNCONFIRMED lock as deeply buried and wave
  // any anchor through. Never claim against an unmined lock; wait for the conf watcher to fill it in.
  if (!(bh > 0))
    return { ok: false, anchor_height: a, btc_height: bh, unconfirmed: true, reason: 'your own BTC lock has not confirmed yet; the anchor ordering can only be checked against its mined height' };
  if (!Number.isFinite(a) || a < 0)
    return { ok: false, anchor_height: a, btc_height: bh, unconfirmed: true, reason: 'the maker’s Sequentia leg is not yet confirmed and anchored to Bitcoin' };
  if (!(a >= bh))
    return { ok: false, anchor_height: a, btc_height: bh, unsafe: true, reason: `the asset leg's block is anchored at Bitcoin height ${a}, BEFORE your BTC lock (${bh}); a Bitcoin reorg could drop your BTC lock's block without dropping this Sequentia block, so it is NOT safe to claim · refund your BTC after ${btcRefundText(SWAP.btc_locktime)}` };
  return { ok: true, anchor_height: a, btc_height: bh };
}

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

// The SWAP LEG'S own Bitcoin-anchor height: the anchor of the Sequentia block that holds the maker's
// HTLC (seq_leg.block_hash), read from a full node via the LSP's /anchor?block=<hash>. This is the
// FIXED safety quantity (a block's anchor never rises) and it is keyed to the leg's OWN block, so the
// maker cannot inflate it by self-reporting a higher number. Returned alongside it are the node's
// live anchorstatus and the leg block's quorum certification, the other two conjuncts of the claim
// gate. anchor is -1 while the leg's block is not yet confirmed (or on any read error), so the
// caller WAITS for confirmation rather than proceeding on an unknown anchor.
async function fetchLegAnchorEvidence(){
  try {
    const leg = SWAP && SWAP.seq_leg;
    // Prefer the leg's own txid (always present) so the lookup works even if the maker sent the leg
    // before it confirmed into a block; fall back to a known block_hash.
    const q = leg && leg.txid ? ('tx=' + encodeURIComponent(leg.txid))
            : (leg && leg.block_hash ? ('block=' + encodeURIComponent(leg.block_hash)) : null);
    if (!q) return { anchor: -1, statusOk: false, certified: null };
    const base = (typeof location !== 'undefined' ? location.origin : '') + '/lsp';
    const r = await fetch(base + '/anchor?' + q, { signal: AbortSignal.timeout(6000) });
    const j = await r.json();
    // anchor_height comes back NULL while the node does not know the leg's tx yet
    // (the LSP answers {ok:true, anchor_height:null} for an unknown/unconfirmed
    // one). Number(null) is 0 — and 0 IS finite, so the old guard let a null
    // through as anchor 0. Anchor 0 reads as "confirmed, but anchored BELOW your
    // BTC lock", which is the TERMINAL unsafe verdict: a leg that had simply not
    // confirmed yet was condemned, and awaitAnchor gave up on the spot instead of
    // waiting one more block. An absent anchor means UNKNOWN, so map it to -1 and
    // take the WAIT path.
    if (j && j.on_active_chain === false)
      return { anchor: -1, statusOk: false, certified: null };
    const rawAnchor = (j && j.anchor_height != null) ? Number(j.anchor_height) : NaN;
    if (j && j.ok && Number.isFinite(rawAnchor))
      return {
        anchor: rawAnchor,
        // Live anchor_status ("ok") is separate from pos_anchor_status
        // (the explorer header's anchorstatus, which must be "standing").
        statusOk: j.anchor_status === 'ok',
        certified: blockFinality(j),
      };
  } catch {}
  return { anchor: -1, statusOk: false, certified: null };   // unconfirmed/unreadable -> caller waits
}

async function fetchSeqTxHex(txid){
  if (C && C.seqLeg && typeof C.seqLeg.txHex === 'function') return C.seqLeg.txHex(txid);
  if (C && typeof C.fetchTxHex === 'function') return C.fetchTxHex(txid);
  const base = (C && C.SEQ_ESPLORA) || (typeof location !== 'undefined' ? (location.origin + '/api') : '/api');
  const r = await fetch(base + '/tx/' + encodeURIComponent(txid) + '/hex', { signal: AbortSignal.timeout(6000) });
  if (!r.ok) return null;
  const txt = (await r.text()).trim();
  return txt || null;
}

function parseFiniteAnchorHeight(v){
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v))) return Number(v);
  return null;
}

async function fetchSeqTxAnchor(txid){
  if (C && typeof C.fetchTxAnchor === 'function') return C.fetchTxAnchor(txid);
  if (C && C.seqLeg && typeof C.seqLeg.txStatus === 'function' && typeof C.anchorHeightOf === 'function'){
    let st = null; try { st = await C.seqLeg.txStatus(txid); } catch { st = null; }
    if (!st || typeof st !== 'object' || st.statusKnown === false || typeof st.confirmed !== 'boolean') {
      return { confirmed: false, anchorHeight: null, statusKnown: false };
    }
    if (!st.confirmed) return { confirmed: false, anchorHeight: null, statusKnown: true };
    const bh = st.block_hash || st.blockhash || null;
    if (!bh) return { confirmed: true, anchorHeight: null, statusKnown: false };
    let ah = null; try { ah = parseFiniteAnchorHeight(await C.anchorHeightOf(bh)); } catch { ah = null; }
    if (ah == null) return { confirmed: true, anchorHeight: null, statusKnown: false };
    return { confirmed: true, anchorHeight: ah, statusKnown: true };
  }
  const base = (typeof location !== 'undefined' ? location.origin : '') + '/lsp';
  const r = await fetch(base + '/anchor?tx=' + encodeURIComponent(txid), { signal: AbortSignal.timeout(6000) });
  if (!r.ok) return { confirmed: false, anchorHeight: null, statusKnown: false };
  const j = await r.json();
  if (!j || !j.ok) return { confirmed: false, anchorHeight: null, statusKnown: false };
  if (j.on_active_chain === false) return { confirmed: false, anchorHeight: null, statusKnown: false };
  const raw = parseFiniteAnchorHeight(j.anchor_height);
  if (raw != null) return { confirmed: true, anchorHeight: raw, statusKnown: true };
  if (j.confirmed === false && j.in_mempool === true) return { confirmed: false, anchorHeight: null, statusKnown: true };
  return { confirmed: false, anchorHeight: null, statusKnown: false };
}

// verifyAnchorFull is the CLAIM gate, and it is the JS twin of the daemon's
// VerifySeqLegSafe — all FOUR conjuncts:
//   1. the leg block's own anchor >= our BTC-leg height   (verifyAnchor; TERMINAL when it fails)
//   2. the node's anchorstatus is "ok"                    (transient; wait it out)
//   3. the leg's block passes its PoS finality rule
//   4. the lock tx and its unanchored ancestor chain are final (nLockTime === 0, nSequence >= 0xfffffffe)
//      — TERMINAL policy refusal on unsafe: true, transient retry on unreadable: true.
async function verifyAnchorFull(){
  const ev = await fetchLegAnchorEvidence();
  const gate = verifyAnchor(ev.anchor);
  if (!gate.ok) return gate;   // ordering/unconfirmed verdicts are unchanged
  if (!ev.statusOk)
    return { ok: false, anchor_height: ev.anchor, btc_height: gate.btc_height, unconfirmed: true,
      reason: 'your Sequentia node’s Bitcoin-anchor status is not healthy right now, so the leg’s anchoring cannot be trusted yet' };
  if (ev.certified === false)
    return { ok: false, anchor_height: ev.anchor, btc_height: gate.btc_height, unconfirmed: true,
      reason: 'the block holding the asset leg is not yet final on Sequentia' };
  const fin = await checkLockChainFinality(SWAP && SWAP.seq_leg && SWAP.seq_leg.txid, {
    safeAnchorHeight: gate.btc_height,
    fetchTxHex: fetchSeqTxHex,
    fetchTxAnchor: fetchSeqTxAnchor,
  });
  if (!fin.ok) {
    if (fin.unsafe) {
      return {
        ok: false,
        anchor_height: ev.anchor,
        btc_height: gate.btc_height,
        unsafe: true,
        finalityRefused: true,
        reason: `counterparty lock failed finality verification (${fin.reason}); do NOT claim · refund your BTC after ${btcRefundText(SWAP.btc_locktime)}`,
      };
    }
    return {
      ok: false,
      anchor_height: ev.anchor,
      btc_height: gate.btc_height,
      unconfirmed: true,
      unreadable: true,
      reason: `could not read the counterparty’s lock transaction yet (${fin.reason})`,
    };
  }
  return gate;
}

// The Bitcoin (testnet4) tip height — used only to decide when the refund window is close.
// The Bitcoin refund height is a testnet4 block, while the page shows Sequentia's height, which is
// tens of thousands higher: "refunds at block 157545" under "Synced to block 181712" read as a refund
// long overdue (23/10/2026). Say which chain, where testnet4 is now and about how long that is.
let _lastBtcTip = -1;
function btcRefundText(T){
  const t = Number(T);
  if (!(t > 0)) return 'the Bitcoin refund height';
  if (!(_lastBtcTip > 0)) return 'Bitcoin (testnet4) block ' + t;
  const left = t - _lastBtcTip;
  if (left <= 0) return 'Bitcoin (testnet4) block ' + t + ', which testnet4 has reached';
  const h = Math.round(left * 10 / 60);
  const span = h < 1 ? 'under an hour' : h < 48 ? 'about ' + h + ' h' : 'about ' + Math.round(h / 24) + ' days';
  return 'Bitcoin (testnet4) block ' + t + ' (testnet4 is at ' + _lastBtcTip + ', ' + left + ' blocks away: '
    + span + ' at ten minutes a block, though testnet4 blocks come irregularly)';
}
async function btcTipHeight(){
  try {
    const base = (typeof location !== 'undefined' ? location.origin : '') + '/testnet4/api';
    const r = await fetch(base + '/blocks/tip/height', { signal: AbortSignal.timeout(6000) });
    const t = r.ok ? (await r.text()).trim() : '';
    if (/^\d+$/.test(t)) return (_lastBtcTip = Number(t));   // an error page or an empty answer is not height 0
  } catch {}
  return -1;
}

// The Sequentia tip height, from the LSP's /anchor (no params) -> {height: info.blocks}. Used to refuse
// revealing the preimage once the Sequentia chain is within SEQ_REFUND_MARGIN of the maker's SEQ refund
// height (seq_locktime): beyond that the maker can refund the SEQ leg, so claiming would RACE that refund
// — if the maker's refund confirms first, our claim is orphaned but s is already public, and the maker
// claims our BTC with s. Refusing to claim (routing to refund) is the only safe move there.
const SEQ_REFUND_MARGIN = 3;   // Sequentia blocks of safety before T_seq
// The bounds a maker's timeouts must meet, each on its own chain (the Go taker's defaults).
const MAX_BTC_LOCK_DELTA = 400;    // T_btc no further than this many testnet4 blocks past the tip
const MIN_SEQ_CLAIM_WINDOW = 120;  // T_seq at least this many Sequentia blocks past the tip
// Why the maker has not locked the asset yet, when Sequentia's Bitcoin anchor is the reason: the
// maker locks only once Sequentia anchors a Bitcoin block at or after this swap's BTC lock, and
// Sequentia anchors no block another testnet4 chain contests. 21/10/2026: testnet4 ran two equal
// branches from 157183, the anchor stayed at 157182 for hours, and the swap said "Could not reach
// the maker" while the maker waited on the anchor. Null when the anchor is not behind the lock.
function anchorWaitText({ anchor, lockHeight, contestedFrom }){
  if (!(anchor > 0) || !(lockHeight > 0) || anchor >= lockHeight) return null;
  if (contestedFrom != null && contestedFrom <= lockHeight && anchor < contestedFrom)
    return 'The maker locks the asset once Sequentia anchors a Bitcoin block after your lock. Bitcoin testnet4 has split into '
      + 'competing chains from block ' + contestedFrom + ', and Sequentia anchors no block another chain contests, so its anchor '
      + 'stays at ' + anchor + '. The swap goes on once one chain wins: the hold-up is testnet4, not the maker.';
  return 'The maker locks the asset once Sequentia anchors a Bitcoin block after your lock: Sequentia anchors block '
    + anchor + ', your lock is at ' + lockHeight + '.';
}
// The same, read live: Sequentia's anchor from the LSP, testnet4's competing chains from the explorer.
async function anchorWait(){
  const origin = typeof location !== 'undefined' ? location.origin : '';
  const get = (u) => fetch(origin + u, { signal: AbortSignal.timeout(6000) }).then(r => r.ok ? r.json() : null).catch(() => null);
  const [a, f, tip] = await Promise.all([get('/lsp/anchor'), get('/testnet4/forks'), btcTipHeight()]);
  const mined = Number(SWAP && SWAP.btc_leg && SWAP.btc_leg.height) || 0;
  const contestedFrom = f && f.contested_from != null ? Number(f.contested_from) : null;
  return anchorWaitText({ anchor: Number(a && a.anchor_height) || 0, lockHeight: mined > 0 ? mined : tip, contestedFrom });
}
async function seqTipHeight(){
  try {
    const base = (typeof location !== 'undefined' ? location.origin : '') + '/lsp';
    const r = await fetch(base + '/anchor', { signal: AbortSignal.timeout(6000) });
    const j = await r.json();
    if (j && j.ok && Number.isFinite(Number(j.height))) return Number(j.height);
  } catch {}
  return -1;
}

// The anchor gate WAITS only for the maker's asset block to CONFIRM and expose its own Bitcoin
// anchor — NOT for the chain tip to advance. A block's anchor is fixed, so the tip is irrelevant to
// it: once the leg confirms, its anchor is fixed. a_seg >= bh -> claim.
// a_seg < bh -> the leg's block is anchored before your BTC lock (a Bitcoin reorg could drop your
// BTC lock's block without dropping the Sequentia block), so it is TERMINALLY unsafe (waiting
// cannot help) -> refund. Bail to a refund near T_btc if the block never confirms. The secret is
// never revealed while waiting. (Does NOT persist a claim-enabling value — claimSeq re-reads the
// leg's live anchor from the node at claim time, so a stale/spoofed number can't pre-authorize it.)
async function awaitAnchor(){
  const MARGIN = 6;   // stop waiting when the BTC tip is within this many blocks of T_btc
  for (;;){
    if (!SWAP || SWAP.state === ST.FAILED || SWAP.state === ST.REFUNDED)
      return { ok: false, reason: 'swap no longer active' };
    const gate = await verifyAnchorFull();
    if (gate.ok) return gate;
    if (gate.unsafe) return gate;   // confirmed but anchored BEFORE your lock — fixed; refund, don't wait
    const btcTip = await btcTipHeight();
    if (btcTip >= 0 && SWAP.btc_locktime && btcTip >= (Number(SWAP.btc_locktime) - MARGIN))
      return { ok: false, timedout: true, anchor_height: gate.anchor_height, btc_height: gate.btc_height,
        reason: `the maker's asset block did not confirm and anchor at/above your BTC-lock height (${gate.btc_height}) before your refund window; refund the BTC leg after ${btcRefundText(SWAP.btc_locktime)}` };
    // Don't keep waiting once the Sequentia tip nears the maker's SEQ refund window: even if the leg
    // later anchors, claiming past this point races the maker's refund. Stop and route to a BTC refund.
    if (SWAP.seq_locktime){
      const seqTip = await seqTipHeight();
      if (seqTip >= 0 && seqTip >= (Number(SWAP.seq_locktime) - SEQ_REFUND_MARGIN))
        return { ok: false, timedout: true, anchor_height: gate.anchor_height, btc_height: gate.btc_height,
          reason: `the maker's asset leg did not become claimable before its own Sequentia refund window (tip ${seqTip} ≥ T_seq ${SWAP.seq_locktime} − ${SEQ_REFUND_MARGIN}); refund the BTC leg after ${btcRefundText(SWAP.btc_locktime)}` };
    }
    setStepStatus('anchor', gate.unreadable
      ? 'Could not read the counterparty’s asset lock yet — retrying automatically…'
      : (Number(gate.btc_height) > 0
        ? `Waiting for the maker's asset block to confirm and anchor to Bitcoin (needs anchor ≥ your BTC height ${gate.btc_height})…`
        : `Waiting for your BTC lock to mine (the anchor ordering is checked against its mined height)…`), true);
    await sleep((C && Number(C.anchorPollMs) > 0) ? Number(C.anchorPollMs) : 20000);
  }
}

// ---- step 5: claim the Sequentia leg (reveals the preimage) ----
// Build the claim with the 6c-2 binding (IF/redeem branch, revealing s) and
// broadcast via the wallet's Sequentia esplora. The destination is a fresh
// wallet address' (unconfidential) scriptPubKey; the claim fee is an explicit
// Elements fee output (C.seqClaimFee atoms, default 100000 — the taker CLI's
// ClaimSEQLeg fee).
async function claimSeq(){
  if (!SWAP || !SWAP.seq_leg) throw new Error('no Sequentia leg to claim');
  const gate = await verifyAnchorFull();   // re-read the LEG'S OWN anchor + node health from the node at the moment of claim
  if (!gate.ok) throw new Error('anchor gate not satisfied: ' + gate.reason);   // belt-and-suspenders; the UI also gates the button
  const lg = verifyLeg();
  if (!lg.ok) throw new Error('leg mismatch: ' + lg.reason);   // never reveal the preimage on a mismatched leg
  // T_seq guard: once the Sequentia tip nears the maker's SEQ refund height, claiming RACES that refund
  // (if the refund confirms first, s is public but our claim is orphaned and the maker takes our BTC).
  // Refuse — the safe move is to let the BTC leg refund. Re-read live, at the moment of claim.
  if (SWAP.seq_locktime){
    const seqTip = await seqTipHeight();
    if (seqTip >= 0 && seqTip >= (Number(SWAP.seq_locktime) - SEQ_REFUND_MARGIN))
      throw new Error(`too close to the maker's Sequentia refund window (tip ${seqTip} ≥ T_seq ${SWAP.seq_locktime} − ${SEQ_REFUND_MARGIN}); do NOT reveal the secret · let your BTC refund after ${btcRefundText(SWAP.btc_locktime)}`);
  }
  const { wasm } = C;
  // Destination SPK: a fresh wallet address, unconfidential (explicit output).
  const destSpk = takerDestSpkHex();
  // Claim fee paid IN THE CLAIMED ASSET (the HTLC holds only the asset, no native tSEQ):
  // convert the native policy fee to the asset via its published rate. A flat 100000 atoms
  // of a valuable asset is a huge native-equivalent fee the node rejects ("Fee exceeds
  // maximum ... maxfeerate") — a valuable asset needs only ~1 atom.
  const claimAsset = SWAP.seq_leg.asset_id;
  let fee = 1, feeSized = false;
  try {
    const rate = Number(C.feeRateFor(claimAsset));   // tSEQ is priced from the feed like every other asset — no SEQ=1 privilege
    if (isFinite(rate) && rate > 0){
      const nativeFeeSats = Math.ceil(C.DEFAULT_FEERATE * 350 / 1000);   // ~policy fee (tSEQ-sats), ~350-vB claim
      fee = Math.max(1, Math.ceil(nativeFeeSats * C.EXCHANGE_RATE_SCALE / rate));
      feeSized = true;
    }
  } catch {}
  // NEVER reveal the secret with a fee we could not size from a LIVE rate. The old fallback of fee=1 is
  // below the per-asset producer fee floor for a low-value asset, so the claim would sit UNMINED in the
  // mempool while its preimage is already public; once the Sequentia tip reaches T_seq the maker refunds
  // the asset leg and sweeps the taker's BTC with that secret — the taker loses BOTH legs. Refuse: the
  // secret stays hidden and the leg stays claimable, so resumeAnchorClaim retries once the feed is back.
  if (!feeSized){
    const tk = (C.assetMeta(claimAsset) || {}).ticker || 'this asset';
    throw new Error(`The Sequentia fee rate for ${tk} is unavailable right now, so the claim fee cannot be sized safely · your secret was NOT revealed. This retries automatically; your BTC stays refundable after ${btcRefundText(SWAP.btc_locktime)}.`);
  }
  { const amt = Number(SWAP.seq_leg.amount); if (fee > Math.floor(amt/2)) fee = Math.max(1, Math.floor(amt/2)); }
  const spend = {
    txid: SWAP.seq_leg.txid,
    vout: SWAP.seq_leg.vout,
    amount: Number(SWAP.seq_leg.amount),
    asset_id: SWAP.seq_leg.asset_id,
    dest_spk: destSpk,
    fee,
  };
  const claimHex = wasm.buildSeqHtlcClaimTx(spend, SWAP.seq_leg.redeem_script, SWAP.seq_claim_secret, SWAP.secret_hex);
  const txid = await broadcastSeqTx(claimHex);
  SWAP.seq_claim_txid = txid;
  SWAP.seq_claim_hex = claimHex;
  SWAP.state = ST.SEQ_CLAIMED;     // local optimism; the daemon will confirm via poll
  saveSwap();
  return txid;
}
// The taker's fresh receive-address scriptPubKey, unconfidential, as hex.
function takerDestSpkHex(){
  const a = C.wollet.address(C.addrIndex == null ? undefined : C.addrIndex).address();
  const unconf = a.toUnconfidential ? a.toUnconfidential() : a;
  const bytes = unconf.scriptPubkey().bytes();
  return [...bytes].map(b => b.toString(16).padStart(2,'0')).join('');
}
// Broadcast a raw signed Elements tx hex on the wallet's Sequentia chain.
// Prefers the esplora client's broadcastTx(Transaction); falls back to a direct
// esplora `/tx` POST (the swap settles regardless of who relays the tx).
async function broadcastSeqTx(rawHex){
  if (C.broadcastSeqTx) return C.broadcastSeqTx(rawHex);   // harness/override hook
  // Spend-tracking (post-broadcast only): cross-flow claims spend wollet FEE inputs too, and a
  // wollet left ignorant of them re-selects those coins in the very next build (seen live: a
  // claim's fee input killed the following funding with bad-txns-inputs-missingorspent).
  const track = () => { try {
    if (!(C.wasm && C.wasm.Transaction)) return;
    const tx = new C.wasm.Transaction(rawHex);
    try { C.wollet && C.wollet.applyTransaction(tx); } catch {}
    try { C.noteOwnTx && C.noteOwnTx(tx); } catch {}
  } catch {} };
  if (C.wasm.Transaction && C.client && C.client.broadcastTx){
    try {
      const exec = async () => {
        const tx = new C.wasm.Transaction(rawHex);
        const t = await C.client.broadcastTx(tx);
        track();
        return t;
      };
      const txid = C.withWollet ? await C.withWollet(exec) : await exec();   // exclusive vs scans
      return txid && txid.toString ? txid.toString() : String(txid);
    } catch (e){ /* fall through to the esplora POST */ }
  }
  const base = C.SEQ_ESPLORA || (typeof location !== 'undefined' ? (location.origin + '/api') : '');
  const r = await fetch(base + '/tx', { method: 'POST', body: rawHex });
  const txt = (await r.text()).trim();
  if (!r.ok) throw new Error(txt || ('HTTP ' + r.status));
  if (!/^[0-9a-fA-F]{64}$/.test(txt)) throw new Error('unexpected broadcast response: ' + txt.slice(0,80));
  if (C.withWollet) C.withWollet(track); else track();
  return txt;
}
async function onClaimSeq(){
  const { $ } = C;
  $('xswapErr').textContent = '';
  const gate = await verifyAnchorFull();
  if (!gate.ok){ $('xswapErr').textContent = gate.unconfirmed
    ? 'not yet claimable: ' + gate.reason + ' (this clears once the maker’s asset block confirms · the wallet retries automatically).'
    : 'cannot claim: ' + gate.reason; return; }
  const leg = verifyLeg();
  if (!leg.ok){ $('xswapErr').textContent = 'cannot claim: ' + leg.reason; return; }
  const sm = C.assetMeta(SWAP.seq_leg.asset_id);
  const kv = [
    ['Network', 'Sequentia (testnet): claiming the Sequentia leg reveals your secret on-chain'],
    ['You receive', C.fmtAtoms(SWAP.seq_leg.amount, sm.precision) + ' ' + sm.ticker],
    ['Anchor verified', `Sequentia anchor_height ${gate.anchor_height} ≥ your BTC-leg height ${gate.btc_height}`],
    ['Effect', 'Revealing the secret lets the maker claim your BTC, completing the atomic swap.'],
  ];
  const { m: modal, ok, st } = C.modalRows({ title: 'Claim the Sequentia leg', kv });
  ok.onclick = async () => {
    ok.disabled = true; st.className = 'status'; st.innerHTML = '<span class="spin"></span>Claiming Sequentia leg…';
    try {
      const txid = await claimSeq();
      modal.remove();
      renderStepper();
      C.toast && C.toast('Asset claimed:', {href:'/explorer/tx/'+txid, label:String(txid).slice(0,18)+'…'});
    } catch (e){ st.className = 'status err'; st.textContent = 'Failed: ' + C.prettyErr(e); ok.disabled = false; }
  };
}

// (The old RFQ poll lived here — GetXchainSwap on a setInterval. On the courier
// the taker is done the moment it claims the asset leg: the maker reads the
// preimage off that claim on-chain and sweeps the BTC itself, with no daemon in
// between and nothing left to poll for.)

// ---- step 7: refund off-ramp (BTC leg, after T_btc — a Bitcoin tx via btc.js) ----
async function onRefundBtc(){
  const { $ } = C;
  $('xswapErr').textContent = '';
  if (!SWAP || !SWAP.btc_leg || SWAP.btc_leg.vout == null){ $('xswapErr').textContent = 'The BTC funding is still confirming · refund is available once it confirms.'; return; }
  if (!C.btcLeg || !C.btcLeg.refund){ $('xswapErr').textContent = 'BTC refund unavailable in this build'; return; }
  const kv = [
    ['Network', '⚠ Bitcoin: refunding YOUR locked BTC leg (parent chain) via the CLTV branch'],
    ['Refund amount', C.fmtAtoms(SWAP.btc_leg.amount, 8) + ' BTC (minus the refund tx fee)'],
    ['Valid after', btcRefundText(SWAP.btc_locktime)],
    ['Note', 'Only do this if the maker stalled / the quote expired and the Sequentia leg was never safely claimable.'],
  ];
  const { m: modal, ok, st } = C.modalRows({ title: 'Refund the BTC leg', kv });
  ok.onclick = async () => {
    ok.disabled = true; st.className = 'status'; st.innerHTML = '<span class="spin"></span>Refunding BTC leg…';
    try {
      // Defence in depth: a refund tx is non-final until the tip reaches btc_locktime — reject a premature
      // click with a clear message instead of a raw network "non-final" broadcast error.
      const tip = Number(await btcTipHeight().catch(() => 0)) || 0;
      if (tip && tip < Number(SWAP.btc_locktime)){
        st.className = 'status err';
        st.textContent = `Not yet · the refund unlocks at Bitcoin block ${SWAP.btc_locktime}, about ${Number(SWAP.btc_locktime) - tip} block(s) away.`;
        ok.disabled = false; return;
      }
      const txid = await C.btcLeg.refund({
        txid: SWAP.btc_leg.txid, vout: SWAP.btc_leg.vout, amount: SWAP.btc_leg.amount,
        redeem_script: SWAP.btc_redeem_script, locktime: SWAP.btc_locktime,
        refund_secret: SWAP.btc_refund_secret, refund_pub: SWAP.btc_refund_pub,
      });
      SWAP.state = ST.REFUNDED; SWAP.btc_refund_txid = txid; SWAP.detail = 'BTC leg refunded by the taker'; saveSwap();
      modal.remove(); renderStepper();
      C.toast && C.toast(`BTC leg refunded: ${String(txid).slice(0,18)}…`);
    } catch (e){ st.className = 'status err'; st.textContent = 'Failed: ' + C.prettyErr(e); ok.disabled = false; }
  };
}

// FUND-SAFETY resume: a BTC funding interrupted between broadcast and confirmation. If the funding txid
// was captured (onBroadcast), recover the vout on-chain (findFunding) so the leg is fully usable +
// refundable. If no txid was recorded, the broadcast never completed (nothing spent) — clear the stub so
// the user isn't stranded on a dead stepper. Never claims "nothing spent" once a txid exists.
async function resumeFunding(){
  if (!SWAP || SWAP.state !== ST.PENDING) return;
  const leg = SWAP.btc_leg;
  // Two shapes need the same repair: an interrupted legacy funding (vout null) and a 0-conf
  // courier announce (vout known, height 0 until the block lands). Either way the mined height is
  // the missing fact — verifyAnchor refuses to claim without it — so look it up and fill it in.
  if (leg && leg.txid && (leg.vout == null || !(Number(leg.height) > 0))){
    try {
      const f = await C.btcLeg.findFunding(leg.txid, SWAP.btc_redeem_script);
      // Only advance the leg to usable once it is CONFIRMED with a real height. Recording an
      // unconfirmed leg as height 0 let a later anchor-ordering check ("SEQ leg anchored at/above
      // the BTC leg") pass against height 0 — treating an unconfirmed leg as deeply buried. If it
      // is found but unconfirmed, leave it as-is so the next pass retries; it stays refundable.
      if (f && f.confirmed && f.height > 0){
        SWAP.btc_leg = { ...leg, vout: (leg.vout != null ? leg.vout : f.vout), height: f.height, amount: big(f.value || leg.amount) };
        saveSwap(); renderStepper();
      } else {
        startBtcConfWatcher();   // keep polling in the background instead of waiting for a reload
      }
    } catch { /* not indexed yet — the leg is still refundable after T_btc; a later reload retries */ }
  } else if (!leg){
    // F-FS2: "no leg" does NOT prove "nothing funded". fund() persists btc_leg via onBroadcast the instant
    // it broadcasts, so btc_leg is null here only if fund() threw BEFORE that — which includes the node
    // ACCEPTING the tx but the response being lost. btc_redeem_script + btc_amount were persisted before the
    // broadcast (the saveSwap above the fund), so scan the HTLC address: if a funding output exists, ADOPT
    // it (vout/height/amount fill on the next pass via the branch above) rather than discarding the reclaim
    // material of a leg that is actually locked on-chain. Only clear when nothing is on-chain.
    let recovered = false;
    if (SWAP.btc_redeem_script){
      try {
        const f = await C.btcLeg.findFundingByAddress(SWAP.btc_redeem_script);
        if (f && f.txid){
          SWAP.btc_leg = { txid: f.txid, vout: null, height: null, amount: big(SWAP.btc_amount || 0), asset_id: '', redeem_script: SWAP.btc_redeem_script };
          saveSwap(); renderStepper(); recovered = true;
        }
      } catch { /* not indexed yet — keep the record; a later reload retries the scan (still refundable) */ }
    }
    if (!recovered){ clearSwap(); renderStepper(); }   // truly never funded — safe to drop (no BTC locked)
  }
}
// CLTV-gate a refund button: a refund tx sets nLockTime and is non-final (network-rejected) until the
// tip reaches it. Disable with a live countdown until then; enable once mature. Fail OPEN if the tip is
// unreadable (the on-chain spend still rejects a premature refund, so the user is never truly blocked).
async function gateRefundByCltv(btn, locktime){
  try {
    const tip = Number(await btcTipHeight().catch(() => 0)) || 0;
    if (!btn.isConnected) return;
    const remain = Number(locktime) - tip;
    if (!tip || remain <= 0){ btn.disabled = false; btn.title = 'Reclaim your locked BTC (the refund timelock has matured).'; }
    else { btn.disabled = true; btn.title = `Refund unlocks at Bitcoin block ${locktime}, about ${remain} more block${remain === 1 ? '' : 's'} away (~${remain * 10} min).`; }
  } catch { if (btn.isConnected){ btn.disabled = false; btn.title = 'Reclaim your locked BTC once the timelock (block ' + locktime + ') matures.'; } }
}

// Abandon/clear a terminal or stuck swap from local storage (after BTC_CLAIMED /
// REFUNDED / FAILED, or to start over). Does not touch on-chain funds. With no
// swap left, hand control back to the composer (the single swap entry point).
function onAbandon(){
  loadSwap();
  // NEVER discard a swap that still holds locked BTC: clearSwap() deletes the ONLY reclaim
  // material (redeem script + refund key + outpoint), permanently stranding the BTC. If a leg
  // is funded and not yet refunded/claimed, the record is kept.
  const lockedUnrefunded = !!(SWAP && SWAP.btc_leg && SWAP.btc_leg.txid)
    && !isForwardComplete() && SWAP.state !== ST.REFUNDED && SWAP.state !== ST.BTC_CLAIMED;
  if (lockedUnrefunded){
    // Abandoning a trade whose only remaining action is the BTC refund means parking it: the
    // record moves to the parked list, the sweeper refunds it at T_btc, and the slot frees now.
    // Refusing instead left the trade active for the rest of the timelock and blocked every
    // other buy with BTC, with nothing on screen but a toast.
    if (parkEligible()){ onPark(); return; }
    // The maker's asset leg is on-chain, or already claimed: the trade finishes rather than
    // refunds, so it stays.
    const why = SWAP.state === ST.SEQ_CLAIMED
      ? 'This trade cannot be abandoned: you have already received the asset, and it clears once the maker takes the BTC.'
      : 'This trade cannot be abandoned: the maker has locked the asset for you, and claiming it is what finishes the trade. If it cannot be claimed, your BTC refunds at ' + btcRefundText(SWAP.btc_locktime) + ' with “Refund BTC leg”.';
    try { if (C.$ && C.$('xswapErr')) C.$('xswapErr').textContent = why; } catch {}
    try { C.toast && C.toast(why); } catch {}
    return;
  }
  clearSwap(); renderStepper();
  if (C.onExit) C.onExit();
}

// ---- stepper rendering ----
// A forward buy is COMPLETE at BTC_CLAIMED, or — for a COURIER buy, where the maker claims the BTC
// off-chain and there is no further taker step — at SEQ_CLAIMED. Used to render a clean terminal (no
// stray Refund button, "Clear" not "Abandon").
function isForwardComplete(){ return !!(SWAP && (SWAP.state === ST.BTC_CLAIMED || (SWAP.courier && SWAP.state === ST.SEQ_CLAIMED))); }
function badge(state){
  if (SWAP && SWAP.courier && state === ST.SEQ_CLAIMED) return ['Complete', 'b-in'];   // courier forward: SEQ claimed IS done
  // Map a state to a small badge label + class.
  const map = {
    [ST.QUOTED]:      ['Quoted', 'b-out'],
    [ST.PENDING]:     ['BTC locked', 'b-out'],
    [ST.SEQ_LOCKED]:  ['Sequentia locked', 'b-out'],
    [ST.SEQ_CLAIMED]: ['Sequentia claimed', 'b-in'],
    [ST.BTC_CLAIMED]: ['Complete', 'b-in'],
    [ST.REFUNDED]:    ['Refunded', 'b-out'],
    [ST.FAILED]:      ['Failed', 'b-out'],
  };
  return map[state] || ['-', 'b-out'];
}
function setStepStatus(_step, msg, spin){
  const el = C.$('xStepStatus'); if (!el) return;
  el.className = 'status'; el.innerHTML = (spin ? '<span class="spin"></span>' : '') + msg;
}
// Task 21a — stage narrative for the stepper header: typical duration per state (honest
// testnet4 figures; PENDING is the 1-Bitcoin-confirmation wait) + elapsed since the stamp
// saveSwap writes on each transition. Refreshed on re-render (each transition), so the
// figure is a floor, not a live ticker — the conf-wait line below is the live one.
function fmtDurX(ms){ const s = Math.max(0, Math.round(Number(ms)/1000)); if (s < 90) return s + 's'; const m = Math.round(s/60); if (m < 90) return m + 'm'; return (Math.round(m/6)/10) + 'h'; }
function stageLine(){
  if (!SWAP) return '';
  const typical = { [ST.QUOTED]: 1, [ST.PENDING]: 20, [ST.SEQ_LOCKED]: 3, [ST.SEQ_CLAIMED]: 2 }[SWAP.state];
  let out = '';
  if (typical) out += ' · usually ~' + typical + 'm';
  if (SWAP.stage_since_ms > 0) out += ' · ' + fmtDurX(Date.now() - SWAP.stage_since_ms) + ' elapsed';
  return out;
}
// Task 21a — block-aware conf-wait line: "… waiting for 1 Bitcoin confirmation · last block
// N min ago · M min elapsed". When unreadable, the block-age clause is simply omitted
// (elapsed-only) — never a fabricated figure.
//
// The age is measured from when THIS wallet last OBSERVED the tip height change, not from the
// miner's header timestamp: testnet4 miners date headers up to ~2h in the FUTURE (the 20-minute
// min-difficulty rule rewards it), so wall-clock minus header time is routinely negative and the
// old Math.max(0, …) clamp printed a constant "0 min ago" for the whole wait. Until a change has
// been observed (the first read is a baseline, not an arrival), fall back to the header timestamp
// only when it computes to a sane [0, 180]-minute age; otherwise say nothing.
const _tipWatch = { height: -1, sinceMs: 0, seenChange: false };
async function btcLastBlockAgeMin(){
  try {
    const base = (typeof location !== 'undefined' ? location.origin : '') + '/testnet4/api';
    const r = await fetch(base + '/blocks/tip/height', { signal: AbortSignal.timeout(6000) });
    if (r.ok){
      const h = Number((await r.text()).trim());
      if (Number.isFinite(h) && h > 0){
        if (_tipWatch.height >= 0 && h > _tipWatch.height){ _tipWatch.sinceMs = Date.now(); _tipWatch.seenChange = true; }
        else if (_tipWatch.height < 0){ _tipWatch.sinceMs = Date.now(); }
        if (h > _tipWatch.height) _tipWatch.height = h;
      }
    }
    if (_tipWatch.seenChange) return Math.max(0, Math.round((Date.now() - _tipWatch.sinceMs) / 60000));
    const r2 = await fetch(base + '/blocks', { signal: AbortSignal.timeout(6000) });
    if (!r2.ok) return null;
    const arr = await r2.json();
    const ts = Array.isArray(arr) && arr[0] && Number(arr[0].timestamp);
    if (!(ts > 0)) return null;
    const min = Math.round((Date.now() / 1000 - ts) / 60);
    return (min >= 0 && min <= 180) ? (min || 0) : null;   // || 0 normalises Math.round's -0
  } catch { return null; }
}
// Background confirmation watcher for a 0-conf-announced BTC lock: fills btc_leg.vout/height the
// moment the funding tx mines, so the anchor gate (which strictly requires a mined height) can pass.
// It NEVER gates or aborts the swap — running out of budget only stops the polling; the resume path
// (resumeFunding on reload) picks the height up later. Idempotent per funding txid.
let _confWatchTxid = null;
function startBtcConfWatcher(){
  const leg = SWAP && SWAP.btc_leg;
  if (!leg || !leg.txid || Number(leg.height) > 0) return;
  if (_confWatchTxid === leg.txid) return;
  _confWatchTxid = leg.txid;
  const txid = leg.txid, redeem = SWAP.btc_redeem_script;
  (async () => {
    // ~3h at 20s: the maker waits 2h for the announce and the relay session lives 3h, so the
    // watcher outlasts both. Each iteration re-checks the swap still owns this funding.
    for (let i = 0; i < 540; i++){
      await sleep(20000);
      if (!SWAP || !SWAP.btc_leg || SWAP.btc_leg.txid !== txid) break;
      if (Number(SWAP.btc_leg.height) > 0) break;
      try {
        const f = await C.btcLeg.findFunding(txid, redeem);
        if (f && f.confirmed && f.height > 0){
          SWAP.btc_leg = { ...SWAP.btc_leg, vout: (SWAP.btc_leg.vout != null ? SWAP.btc_leg.vout : f.vout), height: f.height };
          saveSwap(); renderStepper();
          break;
        }
      } catch { /* transient esplora read; keep polling */ }
    }
    if (_confWatchTxid === txid) _confWatchTxid = null;
  })();
}
// Live narrative while waiting for the maker's asset lock: names the maker's step, states our own
// lock's conf status honestly (broadcast vs mined), and carries the block-age/elapsed clauses.
function startSeqLockNarrative(sm){
  const t0 = Date.now();
  const paint = async () => {
    if (!SWAP || SWAP.seq_leg) return;
    const mined = Number(SWAP.btc_leg && SWAP.btc_leg.height) > 0;
    const age = await btcLastBlockAgeMin();
    const mins = Math.round((Date.now() - t0) / 60000);
    // After a few minutes, say whether the anchor is what the maker waits for.
    const why = mins >= 3 ? await anchorWait().catch(() => null) : null;
    if (!SWAP || SWAP.seq_leg) return;
    setStepStatus('seq', 'Maker is locking ' + C.fmtAtoms(SWAP.seq_amount, sm.precision) + ' ' + sm.ticker + ' on Sequentia…'
      + (mined ? ' · your BTC lock is mined' : ' · your BTC lock is broadcast (the maker sees it in the mempool)')
      + (age != null ? ' · last Bitcoin block ' + age + ' min ago' : '')
      + (mins > 0 ? ' · ' + mins + ' min elapsed' : '')
      + (why ? ' · ' + why : ''), true);
  };
  paint();
  const timer = setInterval(paint, 30000);
  return () => clearInterval(timer);
}
// Receive SeqLegLocked in re-armed 15-minute windows bounded ONLY by the timelocks (mirrors the Go
// taker's recvXcTypeWhile): a window that expires while both T_btc and T_seq still leave margin is
// re-armed, not fatal. A non-timeout error (socket close, relay refusal) is terminal for THIS
// session — the bounded reattach in resumeCourierStranded is the recovery path.
async function recvSeqLegLockedRearmed(sess){
  const WINDOW_MS = 15 * 60 * 1000;
  for (;;){
    try { return await sess.recv(xc.XcType.SeqLegLocked, WINDOW_MS); }
    catch (e){
      if (!/timed out/i.test(String(e && e.message))) throw e;
      const btcTip = await btcTipHeight();
      if (btcTip >= 0 && SWAP && SWAP.btc_locktime && btcTip >= (Number(SWAP.btc_locktime) - 6)) throw e;
      if (SWAP && SWAP.seq_locktime){
        const seqTip = await seqTipHeight();
        if (seqTip >= 0 && seqTip >= (Number(SWAP.seq_locktime) - SEQ_REFUND_MARGIN)) throw e;
      }
      if (!SWAP || SWAP.state !== ST.PENDING) throw e;
    }
  }
}
// Render the wizard body for the current SWAP (or the quote form if none).
function renderStepper(){
  const { $, el } = C;
  const wrap = $('xStepper'); const form = $('xQuoteForm');
  if (!wrap) return;
  if (!SWAP){
    // No in-flight swap: show the quote form, hide the stepper.
    if (form) form.classList.remove('hide');
    wrap.classList.add('hide'); wrap.innerHTML = '';
    return;
  }
  if (form) form.classList.add('hide');
  wrap.classList.remove('hide');
  wrap.innerHTML = '';
  // Which way this trade settles is not known until the maker answers: no steps to show yet.
  if (SWAP.asking){ const c = el('div', 'card'); c.appendChild(el('div', 'status', 'Contacting the seller…')); wrap.appendChild(c); return; }

  const sm = C.assetMeta(SWAP.market.seq_asset);
  const [blabel, bcls] = badge(SWAP.state);

  // W6: once the buy finishes, drop a receipt into the shared completed-trade history so it shows in
  // the Active-trades card as a record, not just live status. logTrade dedups by id, so re-renders of
  // the terminal view log exactly once.
  if (isForwardComplete() && C.logTrade){
    // Enriched receipt (P5.1): cross-chain BUY — BTC paid, asset claimed. base = asset, quote = BTC.
    const xbSeqU = (() => { try { return Number(big(SWAP.seq_amount || 0)) / Math.pow(10, sm.precision || 0); } catch { return null; } })();
    const xbBtcU = (() => { try { return Number(big(SWAP.btc_amount || 0)) / 1e8; } catch { return null; } })();
    C.logTrade({ id: 'xbuy:' + (SWAP.offer_id || SWAP.session_id || SWAP.seq_claim_txid || ''),
      title: 'Bought ' + C.fmtAtoms(SWAP.seq_amount || 0, sm.precision) + ' ' + sm.ticker + ' with BTC (cross-chain)',
      status: 'complete', txid: SWAP.seq_claim_txid || null, rail: 'cross',
      pair: (sm.ticker || 'asset') + '/BTC', side: 'buy', size: xbSeqU, sizeTicker: sm.ticker || null,
      price: (xbBtcU != null && xbSeqU > 0) ? xbBtcU / xbSeqU : null,
      // Task 21b: genuine settlement -> settle card (logTrade dedups by id, so exactly once).
      card: true, elapsed_ms: (SWAP.started_ms > 0) ? (Date.now() - SWAP.started_ms) : null });
  }

  // Header card: market + overall badge + amounts + the secret/timeouts.
  const head = el('div','card');
  const hr = el('div','row');
  hr.appendChild(el('label','lbl', 'Cross-chain swap'));
  const b = el('span','badge ' + bcls, blabel); b.style.marginLeft = 'auto'; hr.appendChild(b);
  head.appendChild(hr);
  head.appendChild(kvRow('Buying', C.fmtAtoms(SWAP.seq_amount, sm.precision) + ' ' + sm.ticker));
  head.appendChild(kvRow('Paying', C.fmtAtoms(SWAP.btc_amount, 8) + ' BTC'));
  head.appendChild(kvRow('Timeouts', `T_btc=${SWAP.btc_locktime} · T_seq=${SWAP.seq_locktime}`));
  head.appendChild(kvRow('Hashlock H', short(SWAP.hash_hex)));
  // Per-stage progress narrative (task 21a); only while the swap is still running.
  if (!isForwardComplete() && SWAP.state !== ST.REFUNDED && SWAP.state !== ST.FAILED)
    head.appendChild(kvRow('This stage', blabel + stageLine()));
  wrap.appendChild(head);

  // Step cards.
  wrap.appendChild(stepLockCard());
  wrap.appendChild(stepProposeCard());
  wrap.appendChild(stepAnchorCard());
  wrap.appendChild(stepClaimCard());
  wrap.appendChild(stepDoneCard());

  // Per-stepper status line + controls.
  const ctl = el('div','card');
  ctl.appendChild(el('div','status',''));   // becomes xStepStatus below via id
  const stat = ctl.firstChild; stat.id = 'xStepStatus';
  const row = el('div','row'); row.style.marginTop = '6px';
  // Refund off-ramp is offered whenever the BTC leg is locked and the swap
  // hasn't completed — the user decides; the copy notes it's only valid after T_btc.
  // Refund off-ramp: only once the BTC leg has a CONFIRMED outpoint (txid+vout), only while the swap is
  // NOT complete/refunded, and only ENABLED after the CLTV maturity (gateRefundByCltv). A courier
  // forward at SEQ_CLAIMED is already complete — no refund on a finished swap.
  if (SWAP.btc_leg && SWAP.btc_leg.vout != null && !isForwardComplete() && SWAP.state !== ST.REFUNDED){
    const rb = el('button','danger','Refund BTC leg'); rb.id = 'btnXRefund'; rb.onclick = onRefundBtc;
    rb.disabled = true; rb.title = 'Checking the refund timelock…';
    row.appendChild(rb);
    gateRefundByCltv(rb, SWAP.btc_locktime);
  }
  // "Clear" (safe to discard) only when nothing is locked; while BTC is locked+unrefunded it's
  // "Abandon" and onAbandon refuses — the record holds the reclaim keys. A FAILED swap with a
  // locked leg therefore keeps its refund surface instead of offering a fund-destroying Clear.
  const _lockedNow = !!(SWAP.btc_leg && SWAP.btc_leg.txid) && !isForwardComplete()
    && SWAP.state !== ST.REFUNDED && SWAP.state !== ST.BTC_CLAIMED;
  const ab = el('button','ghost', (!_lockedNow && (isForwardComplete() || SWAP.state === ST.REFUNDED || SWAP.state === ST.FAILED)) ? 'Clear' : 'Abandon');
  ab.id = 'btnXAbandon'; ab.onclick = onAbandon; row.appendChild(ab);
  // A refund-only record (BTC locked, no asset leg) can be PARKED: the reclaim material moves to
  // the parked list, a sweeper refunds it at T_btc, and the trade slot frees now instead of being
  // held hostage for the rest of the timelock (the wedge that blocked all cross buys for a day).
  if (parkEligible()){
    const pk = el('button','ghost', 'Park · refund runs itself');
    pk.id = 'btnXPark'; pk.title = 'Free the trade slot now; the BTC leg refunds automatically at ' + btcRefundText(SWAP.btc_locktime) + '.';
    pk.onclick = onPark; row.appendChild(pk);
  }
  ctl.appendChild(row);
  wrap.appendChild(ctl);

}

function kvRow(k, v){
  const d = C.el('div','kv'); d.appendChild(C.el('span','k',k)); d.appendChild(C.el('span','v',v)); return d;
}
// Like kvRow but the value is shown in full (monospace, wrapping), selectable, and
// click-to-copy. Used for ids the user must act on (e.g. a swap_id to refund), where
// truncation would force manual transcription. The wallet is served over plain HTTP,
// a non-secure context where navigator.clipboard is unavailable, so fall back to the
// textarea + execCommand trick (same as index.html's btnCopy).
function kvRowCopy(k, value){
  const d = C.el('div','kv'); d.appendChild(C.el('span','k',k));
  const v = C.el('span','v'); v.textContent = value || '-';
  v.style.cssText = 'font-family:ui-monospace,SFMono-Regular,Menlo,monospace;word-break:break-all;cursor:pointer;user-select:all';
  v.title = 'Click to copy';
  const fb = C.el('span','',''); fb.style.cssText = 'margin-left:6px;color:#3fb950;font-size:.8em;opacity:0;transition:opacity .15s';
  v.onclick = async () => {
    if (!value) return; let ok = false;
    try{ if (navigator.clipboard?.writeText){ await navigator.clipboard.writeText(value); ok = true; } }catch{}
    if (!ok){ const ta = document.createElement('textarea'); ta.value = value;
      ta.style.cssText = 'position:fixed;top:0;left:0;opacity:0'; document.body.appendChild(ta);
      ta.focus(); ta.select(); try{ ok = document.execCommand('copy'); }catch{} document.body.removeChild(ta); }
    fb.textContent = ok ? 'Copied!' : 'Copy failed'; fb.style.opacity = '1';
    setTimeout(()=>{ fb.style.opacity = '0'; }, 1200);
  };
  d.appendChild(v); d.appendChild(fb); return d;
}
function short(s){ return s ? (String(s).slice(0,10) + '…' + String(s).slice(-6)) : '-'; }
function txLink(txid, parent){
  if (!txid) return '-';
  const href = parent ? ('/testnet4/tx/' + txid) : ('/explorer/tx/' + txid);
  return `<a href="${href}" target="_blank" rel="noopener">${short(txid)}</a>`;
}

function stepCard(n, title, done, active, bodyNodes){
  const c = C.el('div','card');
  const hr = C.el('div','row');
  hr.appendChild(C.el('label','lbl', `${n}. ${title}`));
  const [lbl, cls] = done ? ['Done','b-in'] : active ? ['Now','b-out'] : ['Pending','b-out'];
  const b = C.el('span','badge ' + cls, lbl); b.style.marginLeft = 'auto'; hr.appendChild(b);
  c.appendChild(hr);
  for (const node of bodyNodes) if (node) c.appendChild(node);
  return c;
}

function stepLockCard(){
  const done = !!(SWAP.btc_leg && SWAP.btc_leg.txid && SWAP.btc_leg.vout != null);
  const body = [
    C.el('div','sub','You locked BTC in an HTLC claimable by the maker with your secret, refundable by you after T_btc.'),
    SWAP.btc_leg && SWAP.btc_leg.txid ? kvRowHtml('BTC lock tx', txLink(SWAP.btc_leg.txid, true)) : null,
    SWAP.btc_leg && SWAP.btc_leg.height ? kvRow('Confirmed at height', String(SWAP.btc_leg.height)) : null,
  ];
  return stepCard(1, 'Lock BTC leg', done, !done, body);
}
function stepProposeCard(){
  const done = !!(SWAP.seq_leg && SWAP.seq_leg.txid);
  // A stranded courier swap (BTC locked, maker session gone, no asset leg, no re-announce path) is NOT
  // "active" — showing "Now" implied the maker was still locking. It is refund-only; render it as such.
  const active = !done && !SWAP.stranded && !!(SWAP.btc_leg && SWAP.btc_leg.txid && SWAP.btc_leg.vout != null) && SWAP.state !== ST.FAILED;
  const body = SWAP.stranded
    ? [ C.el('div','sub','This swap was interrupted after your Bitcoin lock and can no longer complete with the maker.') ]
    : [ C.el('div','sub','The maker verifies your BTC leg, then locks the Sequentia leg in an anchored Sequentia block.') ];
  if (SWAP.seq_leg && SWAP.seq_leg.txid) body.push(kvRowHtml('Sequentia lock tx', txLink(SWAP.seq_leg.txid, false)));
  if (SWAP.stranded) body.push(errLine('Your BTC is safe and refunds at ' + btcRefundText(SWAP.btc_locktime) + '.'));
  if (SWAP.state === ST.FAILED) body.push(errLine(SWAP.detail || 'propose failed'));
  // The maker locks its asset leg by itself and announces it over the session, so
  // this step advances on its own — there is nothing for the user to press.
  return stepCard(2, 'Maker locks the asset', done, active, body);
}
function stepAnchorCard(){
  const have = !!(SWAP.seq_leg && SWAP.seq_leg.txid);
  // Display-only gate: use the maker's reported leg anchor so the card/button aren't dead (verifyAnchor
  // now needs an explicit anchor; a no-arg call is NaN -> always "unconfirmed"). The REAL safety gate
  // re-reads the leg's own on-chain anchor + the node's anchor health via verifyAnchorFull() at claim time (claimSeq/onClaimSeq).
  const gate = have ? verifyAnchor(Number(SWAP && SWAP.seq_leg && SWAP.seq_leg.anchor_height)) : { ok:false };
  const done = have && gate.ok;
  const body = [
    C.el('div','sub','Mandatory anchor gate (the Sequentia value-add): the Sequentia leg must be bound to a Bitcoin block at or after your BTC lock.'),
  ];
  if (have){
    body.push(kvRow('Sequentia anchor_height', String(SWAP.seq_leg.anchor_height)));
    body.push(kvRow('Your BTC-leg height', String(SWAP.btc_leg.height)));
    if (gate.ok){
      body.push(okLine(`Anchor verified: anchor_height ${gate.anchor_height} ≥ your BTC-leg height ${gate.btc_height} - the Sequentia block anchors at or after your BTC lock (lowering reorg mismatch risk; valid transactions still return to the mempool if a block is reorganised).`));
    } else {
      body.push(errLine('Anchor NOT verified: ' + (gate.reason || 'ordering not satisfied') + ' - do NOT claim; refund the BTC leg after T_btc instead.'));
    }
  }
  return stepCard(3, 'Verify anchor ordering', done, have && !done, body);
}
function stepClaimCard(){
  const have = !!(SWAP.seq_leg && SWAP.seq_leg.txid);
  // Display-only gate: use the maker's reported leg anchor so the card/button aren't dead (verifyAnchor
  // now needs an explicit anchor; a no-arg call is NaN -> always "unconfirmed"). The REAL safety gate
  // re-reads the leg's own on-chain anchor + the node's anchor health via verifyAnchorFull() at claim time (claimSeq/onClaimSeq).
  const gate = have ? verifyAnchor(Number(SWAP && SWAP.seq_leg && SWAP.seq_leg.anchor_height)) : { ok:false };
  const claimed = !!(SWAP.seq_claim_txid) || SWAP.state === ST.SEQ_CLAIMED || SWAP.state === ST.BTC_CLAIMED;
  const active = have && gate.ok && !claimed;
  const body = [ C.el('div','sub','Claim the Sequentia leg with your secret. This reveals the secret on-chain so the maker can claim your BTC - completing the atomic swap.') ];
  if (SWAP.seq_claim_txid) body.push(kvRowHtml('Sequentia claim tx', txLink(SWAP.seq_claim_txid, false)));
  const c = stepCard(4, 'Claim Sequentia leg', claimed, active, body);
  // Courier swaps claim automatically while the session is live; a manual button
  // appears only when resuming after a reload (XSESSION lost) so the user can
  // still complete the claim. The RFQ path always shows the button.
  if (active && (!SWAP.courier || !XSESSION)){
    const btn = C.el('button','primary', SWAP.courier ? 'Claim your asset' : 'Claim Sequentia leg');
    btn.id = 'btnXClaim'; btn.onclick = onClaimSeq;
    btn.style.marginTop = '10px'; c.appendChild(btn);
  } else if (have && !gate.ok && !claimed){
    c.appendChild(C.el('div','warn','Claiming is blocked until the anchor gate passes.'));
  }
  return c;
}
function stepDoneCard(){
  // For a courier swap the taker's side is complete once it has claimed the
  // asset (SEQ_CLAIMED): the maker then claims the BTC leg off-chain, which the
  // wallet does not poll for. The RFQ path waits for the on-chain BTC_CLAIMED.
  const done = SWAP.state === ST.BTC_CLAIMED || (SWAP.courier && SWAP.state === ST.SEQ_CLAIMED);
  const body = [ C.el('div','sub', SWAP.courier
    ? 'You have your asset. The maker uses your revealed secret to claim the BTC, which finishes their side.'
    : 'The maker uses your revealed secret to claim the BTC, and the swap is complete.') ];
  if (SWAP.btc_claim_txid) body.push(kvRowHtml('BTC claim tx (maker)', txLink(SWAP.btc_claim_txid, true)));
  if (SWAP.preimage) body.push(kvRow('Preimage revealed', short(SWAP.preimage)));
  if (SWAP.state === ST.REFUNDED){ body.push(okLine('Refunded: ' + (SWAP.detail || 'the BTC leg was refunded to you.'))); }
  if (done) body.push(okLine(SWAP.courier ? 'Swap complete - your asset is claimed and settled.' : 'Swap complete - both legs settled, linked by your secret.'));
  return stepCard(5, 'Done', done, !done && SWAP.state === ST.SEQ_CLAIMED, body);
}

function kvRowHtml(k, html){
  const d = C.el('div','kv'); d.appendChild(C.el('span','k',k));
  const v = C.el('span','v'); v.innerHTML = html; d.appendChild(v); return d;
}
function okLine(t){ const d = C.el('div','status ok'); d.textContent = t; return d; }
function errLine(t){ const d = C.el('div','status err'); d.textContent = t; return d; }

// Test-only exports: let a headless harness drive the REAL wizard pipeline
// (quote -> lockBTC -> propose -> verifyAnchor -> claimSEQ -> poll) without a
// browser/DOM. Unused by the browser app (which imports initXswap/renderXswap).
export const __test__ = {
  pick, normMarket, normSeqLeg,
  lockBtcLeg, verifyAnchor, verifyAnchorFull, awaitAnchor, resumeAnchorClaim, fetchLegAnchorEvidence, fetchSeqTxAnchor, verifyLeg, claimSeq,
  takerDestSpkHex, broadcastSeqTx, startCountdown: () => {},
  // courier internals
  isForwardCrossOffer, bestForwardOffer, normCourierSeqLeg, fetchXquoteCourier, fetchXmarketsCourier,
  proportionalBtcCeil, runForwardCourier,
  // state accessors for the harness
  getSwap: () => SWAP, setSwap: (s) => { SWAP = s; saveSwap(); },
  setQuote: (q) => { LAST_XQUOTE = q; }, getQuote: () => LAST_XQUOTE,
  setMarkets: (m) => { XMARKETS = m.map(normMarket); },
  loadSwap, saveSwap, clearSwap, ST,
  onAbandon, listParked,
};
