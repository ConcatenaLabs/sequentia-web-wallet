// The wallet's UTXOs, and joining the Bitcoin ones into one ("consolidating").
//
// Every payment received, and the change of every payment made, is a UTXO of its own. A payment that
// spends many of them is larger and costs more, and a swap on the chain takes a few at most
// (paylock-host.js MOST_COINS). Consolidating is one transaction from the wallet to itself.
//
// Ambra has the same: app/lib/src/data/utxos.dart and ambra_core/src/btc_confirmed.rs. Keep the
// words and the choice of UTXOs equal in both.

// The most UTXOs one consolidation spends: about 27 kvB, well under the 100 kvB nodes relay.
export const MOST_JOINED = 400;
const DUST = 294n;

export const UTXO_WORDS = Object.freeze({
  card: 'Your UTXOs',
  cardText: 'Your balance is made of separate pieces, called UTXOs: one for each payment you received, and one for the change of each payment you made. See them all, with their addresses, and join your BTC ones into one.',
  open: 'Show my UTXOs',
  title: 'Your UTXOs',
  why: 'A UTXO is a piece of your balance: each payment you receive adds one, and so does the change of each payment you make. The more of them a payment uses, the higher its network fee, and a BTC swap on the chain can use at most 7. Consolidating joins them into one: your wallet sends them to itself in one transaction.',
  reading: 'Reading your UTXOs…',
  notRead: 'Your Bitcoin UTXOs could not be read just now. Check your connection and try again in a minute.',
  bitcoin: 'Bitcoin',
  none: 'None on the chain.',
  count: (n) => n + (n === 1 ? ' UTXO' : ' UTXOs'),
  receiving: (i) => 'Receiving address ' + (i + 1),
  change: (i) => 'Change address ' + (i + 1),
  own: 'Your address',
  blinded: 'Blinded address',
  waiting: 'waiting for confirmation',
  inArk: (amount) => 'You also hold ' + amount + ' BTC in the Ark, as VTXOs. They are not listed here and need no consolidating.',
  button: 'Consolidate UTXOs',
  one: 'Nothing to consolidate: you need at least two confirmed UTXOs.',
  small: 'Nothing to consolidate: these UTXOs are worth less than the network fee to join them.',
  swap: 'A swap is about to pay with your BTC. You can consolidate once its payment is sent.',
  review: (n) => 'Consolidate ' + n + ' UTXOs into one',
  joined: 'You consolidate',
  to: 'To a new address of yours',
  fee: 'Network fee',
  after: 'You will have',
  afterOne: (amount) => amount + ' BTC in one UTXO',
  stays: 'The BTC stays in your wallet: only the network fee is paid. You can use it after one Bitcoin confirmation, usually about ten minutes.',
  linked: 'On the public Bitcoin chain, these addresses will be seen to belong to the same wallet.',
  leftWaiting: (n) => `${UTXO_WORDS.count(n)} still waiting for confirmation`,
  leftSmall: (n) => `${UTXO_WORDS.count(n)} worth less than the network fee to spend`,
  leftMore: (n) => `${UTXO_WORDS.count(n)} over the most one transaction joins: consolidate again afterwards`,
  leftOut: 'Left out',
  sending: 'Sending…',
  failed: (why) => 'Not sent: ' + why,
  sent: (n) => 'Sent. Your ' + n + ' UTXOs become one with the next Bitcoin confirmation. You can close this.',
});

/**
 * Which of `utxos` ({ value: bigint, confirmed }) a consolidation spends, and what it leaves.
 * `size(n)` is the vbytes of a transaction of n inputs and one output, `rate` sat/vB.
 * Returns { join, fee, out, waiting, small, more } or { refused: 'one' | 'small', … }.
 */
export function planConsolidation(utxos, { rate, size, most = MOST_JOINED }) {
  const sure = utxos.filter((u) => u.confirmed);
  const waiting = utxos.length - sure.length;
  const each = BigInt(Math.ceil((size(2) - size(1)) * rate));
  const worth = sure.filter((u) => u.value > each).sort((a, b) => (a.value < b.value ? 1 : a.value > b.value ? -1 : 0));
  const join = worth.slice(0, most), rest = { waiting, small: sure.length - worth.length, more: worth.length - join.length };
  if (sure.length < 2) return { refused: 'one', ...rest };
  const fee = BigInt(Math.ceil(size(join.length) * rate));
  const out = join.reduce((s, u) => s + u.value, 0n) - fee;
  if (join.length < 2 || out <= DUST) return { refused: 'small', ...rest };
  return { join, fee, out, ...rest };
}

/** What a plan leaves out, in words; '' when nothing. */
export const leftText = ({ waiting, small, more }) => [waiting && UTXO_WORDS.leftWaiting(waiting), small && UTXO_WORDS.leftSmall(small),
  more && UTXO_WORDS.leftMore(more)].filter(Boolean).join('; ');

/** The signed transaction of a plan, all of it to `address`. */
export function signConsolidation(btc, plan, address, network) {
  const tx = new btc.Transaction();
  // Replaceable, so one that waits too long can be sent again with a higher fee.
  for (const u of plan.join) tx.addInput({ txid: u.txid, index: u.vout, sequence: 0xfffffffd, witnessUtxo: { script: u.script, amount: u.value } });
  tx.addOutputAddress(address, plan.out, network);
  const seen = new Set();
  for (const u of plan.join) { const k = [...u.priv].join(','); if (!seen.has(k)) { seen.add(k); tx.sign(u.priv); } }
  tx.finalize();
  return { hex: tx.hex, txid: tx.id, vsize: tx.vsize };
}

/**
 * The view. ctx: el, fmtAtoms(atoms, precision), short(address), link(href, text), modalRows,
 * btcUtxos() -> [{ txid, vout, value, address, script, priv, confirmed, internal, index }] (throws),
 * otherUtxos() -> [{ ticker, precision, list: [{ txid, vout, value, address, confirmed }] }],
 * arkSats(), swapPaying() -> bool, rate(), size(n), newAddress(), sign(plan, address),
 * send(hex) -> txid, sent(txid, fee), why(error) -> text.
 */
export function openUtxos(ctx) {
  const { el } = ctx, W = UTXO_WORDS;
  const m = el('div', 'modal utxos'), c = el('div', 'card'); m.appendChild(c);
  c.appendChild(el('label', 'lbl', W.title));
  c.appendChild(el('p', 'sub', W.why));
  const body = el('div'), st = el('div', 'status'), row = el('div', 'row'); row.style.marginTop = '14px';
  body.style.cssText = 'max-height:44vh;overflow:auto;padding-right:6px';     // the list scrolls, the button stays in view
  const go = el('button', 'primary', W.button), close = el('button', 'ghost', 'Close');
  go.disabled = true; close.onclick = () => m.remove();
  row.appendChild(go); row.appendChild(close); c.appendChild(body); c.appendChild(st); c.appendChild(row);
  document.body.appendChild(m);

  const line = (u, precision, ticker, explorer) => {
    const d = el('div', 'kv utxo');
    const k = el('span', 'k'); k.appendChild(ctx.link(explorer + u.txid, ctx.short(u.address || u.txid)));
    k.title = (u.address ? u.address + '\n' : '') + u.txid + ':' + u.vout;
    k.appendChild(el('div', 'sub', (u.label || W.own) + (u.confirmed ? '' : ' · ' + W.waiting)));
    d.appendChild(k); d.appendChild(el('span', 'v', ctx.fmtAtoms(u.value, precision) + ' ' + ticker));
    return d;
  };
  const group = (name, list, precision, ticker, explorer, open) => {
    const d = el('details'); d.open = open; d.style.marginTop = '10px';
    d.appendChild(el('summary', null, name + ' · ' + W.count(list.length) + ' · ' + ctx.fmtAtoms(list.reduce((s, u) => s + u.value, 0n), precision) + ' ' + ticker));
    for (const u of [...list].sort((a, b) => (a.value < b.value ? 1 : a.value > b.value ? -1 : 0))) d.appendChild(line(u, precision, ticker, explorer));
    if (!list.length) d.appendChild(el('p', 'sub', W.none));
    body.appendChild(d);
  };

  const load = async () => {
    body.textContent = ''; go.disabled = true; st.className = 'status'; st.textContent = W.reading;
    let btc = null;
    try { btc = await ctx.btcUtxos(); } catch { btc = null; }
    st.textContent = '';
    if (btc) group(W.bitcoin, btc.map((u) => ({ ...u, label: u.internal ? W.change(u.index) : W.receiving(u.index) })), 8, 'BTC', '/testnet4/tx/', true);
    const ark = ctx.arkSats();
    if (ark > 0n) body.appendChild(el('p', 'sub', W.inArk(ctx.fmtAtoms(ark, 8))));
    for (const a of ctx.otherUtxos()) group(a.ticker, a.list, a.precision, a.ticker, '/explorer/tx/', false);
    if (!btc) { st.className = 'status err'; st.textContent = W.notRead; return; }
    const plan = planConsolidation(btc, { rate: ctx.rate(), size: ctx.size });
    if (ctx.swapPaying()) st.textContent = W.swap;
    else if (plan.refused) st.textContent = btc.length ? W[plan.refused] : '';
    else go.disabled = false;
    go.onclick = () => review(plan);
  };

  const review = (plan) => {
    const amount = (n) => ctx.fmtAtoms(n, 8) + ' BTC', n = plan.join.length, to = ctx.newAddress();
    const kv = [[W.joined, W.count(n) + ' · ' + amount(plan.out + plan.fee)], [W.to, ctx.short(to)], [W.fee, amount(plan.fee)],
      [W.after, W.afterOne(ctx.fmtAtoms(plan.out, 8))]];
    const left = leftText(plan);
    if (left) kv.push([W.leftOut, left]);
    const r = ctx.modalRows({ title: W.review(n), kv, plain: true });
    const act = r.ok.parentElement;
    act.parentElement.insertBefore(el('p', 'sub', W.stays), act);
    act.parentElement.insertBefore(el('p', 'sub', W.linked), act);
    r.ok.textContent = W.button;
    r.ok.onclick = async () => {
      if (ctx.swapPaying()) { r.st.className = 'status err'; r.st.textContent = W.swap; return; }
      r.ok.disabled = true; r.st.className = 'status'; r.st.textContent = W.sending;
      let txid;
      try { txid = await ctx.send(ctx.sign(plan, to).hex); }
      catch (e) { r.st.className = 'status err'; r.st.textContent = W.failed(ctx.why(e)); r.ok.disabled = false; return; }
      r.ok.classList.add('hide');
      const no = r.m.querySelector('button.ghost'); if (no) no.textContent = 'Close';
      r.st.className = 'status ok'; r.st.textContent = W.sent(n);
      ctx.sent(txid, plan.fee);
      m.remove();
    };
  };
  load();
  return m;
}
