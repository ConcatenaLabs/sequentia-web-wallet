// The page's own recent broadcasts, put back into the wollet after a scan that has not
// returned them yet.
//
// A full scan's Update is computed from what the explorer showed when the scan started. If
// the page broadcast a transaction after that, applying the Update forgets it: its inputs
// read as unspent again and the next build spends them twice. So the page keeps what it
// broadcast in the last hour and applies each one again after every scan.
//
// Only the ones the wollet does not hold. The kit's applyTransaction writes every wallet
// output of the transaction it is given into the unspent set, whether or not another
// transaction the wollet holds spends it, and marks it unconfirmed. Given again a
// transaction the scan has already returned, it brings back as spendable a change output
// that something other than this page has spent since: a board of the leaf wallet (same
// keys), another device, a covenant. That coin then counts in the balance and the headline,
// and every send that picks it is refused as already spent, until the hour is over.
export const OWN_TX_MAX_AGE_MS = 60 * 60_000

// The wallet's own coins a transaction the wallet holds spends, as "txid:vout" (its inputs that are
// this wallet's; the kit lists no other). Empty when it cannot say.
export function walletInputs (t) {
  try {
    return t.inputs().map((i) => i.get()).filter(Boolean).map((o) => { const p = o.outpoint(); return p.txid().toString() + ':' + p.vout() })
  } catch { return [] }
}
// The wallet's coins the transaction `txid` spends, read from the wallet when it holds it.
export function heldInputs (wollet, txid) {
  try { const t = wollet.transactions().find((x) => x.txid().toString() === txid); return t ? walletInputs(t) : null } catch { return null }
}

// ring: [{ hex, at, ins? }]; pruned in place of entries older than maxAgeMs. `ins`: the wallet's coins
// the send spends, kept from when the wallet held it (heldInputs). An entry whose coin a scan shows
// spent by ANOTHER transaction is dropped at once: that send can never be mined, and applying it again
// would count a coin twice. toTx(hex) -> a kit Transaction. Answers the txids applied.
export function reapplyUnseen (wollet, ring, toTx, now = Date.now(), maxAgeMs = OWN_TX_MAX_AGE_MS) {
  const cutoff = now - maxAgeMs
  for (let i = ring.length - 1; i >= 0; i--) if (ring[i].at < cutoff) ring.splice(i, 1)
  let held = null
  const spentBy = new Map()
  try {
    const txs = wollet.transactions()
    held = new Set(txs.map((t) => t.txid().toString()))
    for (const t of txs) { const id = t.txid().toString(); for (const k of walletInputs(t)) spentBy.set(k, id) }
  } catch {}
  const applied = []
  for (let i = 0; i < ring.length; i++) {
    const e = ring[i]
    try {
      const tx = toTx(e.hex)
      const id = tx.txid().toString()
      if (held && held.has(id)) { if (!e.ins) { const ins = heldInputs(wollet, id); if (ins) e.ins = ins } continue }
      if ((e.ins || []).some((k) => spentBy.has(k) && spentBy.get(k) !== id)) { ring.splice(i--, 1); continue }
      wollet.applyTransaction(tx)
      applied.push(id)
    } catch {}
  }
  return applied
}
