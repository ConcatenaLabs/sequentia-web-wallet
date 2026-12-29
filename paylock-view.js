// ---------------------------------------------------------------------------
// paylock-view.js: the payment lock in the page. The review the user confirms, the swaps under
// way, and the two calls the cross-chain wizards make before their hash-locked handshake.
// ---------------------------------------------------------------------------

import { createPayLock, PayLockUnsupported, describe, ended } from './paylock.js';

const big = (v) => BigInt(v == null ? 0 : v);

// What the user confirms, and what happens after. The confirmation is final: from it on the
// seller has the asset locked for this buyer.
export function reviewRows(role, terms, { fmtAtoms, assetMeta }){
  const m = assetMeta(terms.asset);
  const asset = fmtAtoms(big(terms.atoms), m.precision) + ' ' + m.ticker, sats = fmtAtoms(big(terms.price_sat), 8) + ' BTC';
  return role === 'buyer'
    ? { title: 'Buy ' + m.ticker + ' with BTC', button: 'Confirm: pay ' + sats, kv: [
        ['You pay', sats + ' + the Bitcoin network fee'],
        ['You receive', asset + ', less a small network fee'],
        ['This is final', 'Once you confirm, the seller locks the asset for you and the swap can\'t be cancelled.'],
        ['Keep this page open', 'for a minute or two, until your payment is sent. If it closes before that, nothing was paid: open the wallet again within half an hour and it goes on by itself.'],
        ['Then', 'you can close it. The asset arrives after one Bitcoin block, about 10 minutes.'],
      ] }
    : { title: 'Sell ' + m.ticker + ' for BTC', button: 'Confirm: sell ' + asset, kv: [
        ['You sell', asset + ' + a small network fee'],
        ['You receive', sats + ', less the Bitcoin network fee'],
        ['This is final', 'Once you confirm, your asset is locked for the buyer and the swap can\'t be cancelled.'],
        ['When it is paid', 'after one Bitcoin block, about 10 minutes. The bitcoin moves to your balance when the wallet is open.'],
        ['If the buyer doesn\'t pay', 'your asset comes back in about two hours. Open the wallet then.'],
      ] };
}

// ctx: what createPayLock needs, plus
//   host()        where the swaps under way are drawn (an element, or null)
//   el, fmtAtoms, assetMeta, modalRows, toast, logTrade
export function mountPayLock(ctx){
  const engine = createPayLock({ ...ctx, onChange: (s) => { draw(); if (ended(s)) settle(s); } });
  const explorer = (txid, bitcoin) => (bitcoin ? '/testnet4/tx/' : '/explorer/tx/') + txid;

  function settle(s){
    const m = ctx.assetMeta(s.terms.asset), buyer = s.role === 'buyer';
    const title = { done: (buyer ? 'Bought ' : 'Sold ') + m.ticker + (buyer ? ' with BTC' : ' for BTC'),
      refunded: 'Sale of ' + m.ticker + ' not paid: asset returned', cancelled: 'Purchase of ' + m.ticker + ' not made: nothing paid',
      lost: 'Purchase of ' + m.ticker + ': paid after the deadline' }[s.status];
    try {
      ctx.logTrade({ id: 'paylock:' + s.id, title, status: s.status, pair: m.ticker + '/BTC', side: buyer ? 'buy' : 'sell',
        size: ctx.fmtAtoms(big(s.terms.atoms), m.precision), sizeTicker: m.ticker, rail: 'chain',
        txid: s.claim_txid || s.refund_txid || (s.lock && s.lock.txid) || null });
    } catch {}
    try { ctx.toast(describe(s).text); } catch {}
  }

  function draw(){
    const host = ctx.host && ctx.host(); if (!host) return;
    const { el } = ctx, list = engine.active();
    host.textContent = '';
    host.classList.toggle('hide', !list.length);
    for (const s of list){
      const m = ctx.assetMeta(s.terms.asset), d = describe(s), buyer = s.role === 'buyer';
      const card = el('div', 'card'); card.style.marginBottom = '12px';
      const asset = ctx.fmtAtoms(big(s.terms.atoms), m.precision) + ' ' + m.ticker, sats = ctx.fmtAtoms(big(s.terms.price_sat), 8) + ' BTC';
      card.appendChild(el('label', 'lbl', buyer ? `Buying ${asset} for ${sats}` : `Selling ${asset} for ${sats}`));
      card.appendChild(el('div', 'status', d.text));
      card.appendChild(el('p', 'sub', d.keepOpen
        ? 'Keep this page open until your payment is sent.'
        : buyer ? 'You can close the wallet. For extra safety, open it again within an hour to check that the asset arrived.'
          : 'You can close the wallet. Open it again later to bring in the bitcoin, or your asset if nobody pays.'));
      const links = el('p', 'sub');
      const link = (label, txid, bitcoin) => { if (!txid) return; const a = el('a', '', label); a.href = explorer(txid, bitcoin); a.target = '_blank'; a.rel = 'noopener'; a.style.marginRight = '12px'; links.appendChild(a); };
      link('Asset lock', s.lock && s.lock.txid); link('Bitcoin payment', buyer ? s.status !== 'agreed' && s.payment && s.payment.txid : s.paid_by, true);
      if (links.childNodes.length) card.appendChild(links);
      host.appendChild(card);
    }
  }

  const confirm = (role) => (terms) => new Promise((resolve) => {
    const r = reviewRows(role, terms, ctx);
    const { m, ok } = ctx.modalRows({ title: r.title, kv: r.kv });
    ok.textContent = r.button;
    const end = (v) => { try { m.remove(); } catch {} resolve(v); };
    ok.onclick = () => end(true);
    const no = m.querySelector && m.querySelector('button.ghost'); if (no) no.onclick = () => end(false);
  });

  // Offers the payment lock to the maker behind an open courier session. Answers
  //   { started }           the swap is under way, and goes on by itself
  //   { declined }          the user said no; nothing was committed
  //   { unsupported, reply} the maker trades the hash-locked way; `reply` is its answer, if any
  // and throws when this maker cannot trade: nothing was committed, so the next can be tried.
  function take(role, { session, asset, atoms, sats }){
    return new Promise((resolve, reject) => {
      let started = false;
      engine[role === 'buyer' ? 'buy' : 'sell']({ session, asset, atoms: big(atoms), sats: big(sats), confirm: confirm(role),
        onStart: () => { started = true; resolve({ started: true }); } })
        .then((s) => { if (!s) resolve({ declined: true }); }, (e) => {
          if (e instanceof PayLockUnsupported) return resolve({ unsupported: true, reply: e.reply });
          if (!started) return reject(e);
          if (e.name !== 'Halted') try { ctx.toast(e.message); } catch {}
        })
        .finally(() => { if (started) try { session.close(); } catch {} draw(); });
    });
  }

  draw();
  engine.resume();
  return {
    ready: () => (engine.available() ? engine.ready() : Promise.resolve(false)),
    takeBuy: (o) => take('buyer', o), takeSell: (o) => take('seller', o),
    mustStayOpen: () => engine.active().some((s) => describe(s).keepOpen),
    stop: engine.stop, engine, draw,
  };
}
