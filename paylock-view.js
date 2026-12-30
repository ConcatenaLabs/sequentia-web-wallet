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
    ? { title: 'Buy ' + m.ticker + ' with BTC', button: 'Confirm: pay ' + sats,
        kv: [['You pay', sats], ['Bitcoin network fee', 'on top'], ['You receive', asset], ['Sequentia network fee', 'deducted, very small']],
        notes: ['Once you confirm, the seller locks the asset for you and the swap can\'t be cancelled.',
          'Keep this page open for a minute or two, until your payment is sent. If it closes before that, nothing was paid: open the wallet again within half an hour and the swap goes on by itself.',
          'The asset arrives after one Bitcoin block, usually about 10 minutes.'] }
    : { title: 'Sell ' + m.ticker + ' for BTC', button: 'Confirm: sell ' + asset,
        kv: [['You sell', asset], ['Sequentia network fee', 'on top, very small'], ['You receive', sats], ['Bitcoin network fee', 'deducted']],
        notes: ['Once you confirm, your asset is locked for the buyer and the swap can\'t be cancelled.',
          'You are paid after one Bitcoin block, usually about 10 minutes. The bitcoin moves to your balance while the wallet is open.',
          'If the buyer doesn\'t pay, your asset comes back in about two hours. Open the wallet then.'] };
}

// ctx: what createPayLock needs, plus
//   host()        where the swaps under way are drawn (an element, or null)
//   el, fmtAtoms, assetMeta, modalRows, toast, logTrade
//   started()     a swap was just confirmed: the composer is cleared, so it is not placed twice
//   changed()     balances moved
export function mountPayLock(ctx){
  const engine = createPayLock({ ...ctx, onChange: (s) => { draw(); if (ended(s) && !told.has(s.id)){ told.add(s.id); settle(s); } } });
  let said = '';                                                         // the last ending shown
  const told = new Set(engine.list().filter(ended).map((s) => s.id));     // said once each, when it ends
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
    said = describe(s).text;
    try { ctx.toast(said); } catch {}
    try { ctx.changed && ctx.changed(); } catch {}
  }

  function draw(){
    const host = ctx.host && ctx.host(); if (!host) return;
    const { el } = ctx, list = engine.shown();
    host.textContent = '';
    host.classList.toggle('hide', !list.length);
    for (const s of list){
      const m = ctx.assetMeta(s.terms.asset), d = describe(s), buyer = s.role === 'buyer';
      const card = el('div', 'card'); card.style.marginBottom = '12px';
      const asset = ctx.fmtAtoms(big(s.terms.atoms), m.precision) + ' ' + m.ticker, sats = ctx.fmtAtoms(big(s.terms.price_sat), 8) + ' BTC';
      card.appendChild(el('label', 'lbl', buyer ? `Buying ${asset} for ${sats}` : `Selling ${asset} for ${sats}`));
      card.appendChild(el('div', 'status', d.text));
      if (s.found && !d.end) card.appendChild(el('p', 'sub', 'Found again from your recovery phrase.'));
      if (!d.end) card.appendChild(el('p', 'sub', d.keepOpen
        ? 'Keep this page open until your payment is sent.'
        : buyer ? (s.claim_txid ? 'You can close the wallet.' : 'You can close the wallet. For extra safety, open it again within an hour to check that the asset arrived.')
          : s.collected ? 'You can close the wallet.' : 'You can close the wallet. Open it again later to bring in the bitcoin, or your asset if nobody pays.'));
      const links = el('p', 'sub');
      const link = (label, txid, bitcoin) => { if (!txid) return; const a = el('a', '', label); a.href = explorer(txid, bitcoin); a.target = '_blank'; a.rel = 'noopener'; a.style.marginRight = '12px'; links.appendChild(a); };
      link('Asset lock', s.lock && s.lock.txid); link('Bitcoin payment', buyer ? !['agreed', 'cancelled'].includes(s.status) && s.payment && s.payment.txid : s.paid_by, true);
      link('Bitcoin returned', s.returned, true);
      link('Asset received', s.status === 'done' && s.claim_txid); link('Asset returned', s.status === 'refunded' && s.refund_txid);
      if (links.childNodes.length) card.appendChild(links);
      if (d.end){ const b = el('button', 'ghost', 'Dismiss'); b.onclick = () => { engine.dismiss(s.id); draw(); }; card.appendChild(b); }
      host.appendChild(card);
    }
  }

  // true, false, or 'late' when nobody answered while the price was held.
  const confirm = (role) => (terms, ms) => new Promise((resolve) => {
    const r = reviewRows(role, terms, ctx);
    const { m, ok } = ctx.modalRows({ title: r.title, kv: r.kv });
    ok.textContent = r.button;
    for (const n of r.notes) ok.parentNode.parentNode.insertBefore(ctx.el('p', 'sub', n), ok.parentNode);
    const left = ctx.el('p', 'sub pl-left'), till = Date.now() + ms;
    const tick = () => { const s = Math.max(0, Math.ceil((till - Date.now()) / 1000)); left.textContent = `This price is held for you for ${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}.`; if (!s || !m.isConnected) end(s ? false : 'late'); };
    ok.parentNode.parentNode.insertBefore(left, ok.parentNode);
    const timer = setInterval(tick, 1000);
    const end = (v) => { clearInterval(timer); try { m.remove(); } catch {} resolve(v); };
    tick();
    // The second click of a double click lands on what the review covered: for half a second it
    // stays over the page, already answered.
    ok.onclick = () => { ok.disabled = true; m.style.opacity = '0'; clearInterval(timer); setTimeout(() => m.remove(), 500); resolve(true); };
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
        onStart: () => {
          started = true; resolve({ started: true });
          try { ctx.started && ctx.started(); } catch {}
          draw();
          const host = ctx.host && ctx.host(); if (host && host.scrollIntoView) host.scrollIntoView({ block: 'center' });
        } })
        .then((s) => { if (!s) resolve({ declined: true }); }, (e) => {
          if (e instanceof PayLockUnsupported) return resolve({ unsupported: true, reply: e.reply });
          if (!started) return reject(e);
          if (e.name !== 'Halted' && e.message !== said) try { ctx.toast(e.message); } catch {}
        })
        .finally(() => { if (started) try { session.close(); } catch {} draw(); });
    });
  }

  draw();
  engine.resume();
  return {
    ready: () => (engine.available() ? engine.ready() : Promise.resolve(false)),
    takeBuy: (o) => take('buyer', o), takeSell: (o) => take('seller', o),
    // Sales of this wallet with no record here: from the phrase, on this device or another.
    async recover(finder, still = () => true){ let n = 0; const list = await finder.find(); if (still()) for (const r of list) if (engine.adopt(r)) n++; if (n) draw(); return n; },
    mustStayOpen: () => engine.active().some((s) => describe(s).keepOpen),
    stop: engine.stop, engine, draw, sides: { btc: ctx.btc, seq: ctx.seq },
  };
}
