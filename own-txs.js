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
//
// Nor one whose coin another transaction the wallet holds spends (another device's payment, or a
// faster version of the same one): applied over it, the kit counts both transactions' change, and
// the balance shows coins the wallet does not have. replayPlan says which are applied, from what
// the wallet holds now and the broadcasts' bytes, at every sync, with nothing remembered between.
export const OWN_TX_MAX_AGE_MS = 60 * 60_000

// The coins a transaction spends, as "txid:vout", read from its own bytes (an Elements transaction:
// the kit's Transaction lists no inputs). Null when the bytes cannot be read.
export function txInputs (hex) {
  try {
    const b = String(hex)
    let p = 8 // version
    const byte = () => { const v = parseInt(b.substr(p, 2), 16); if (Number.isNaN(v)) throw new Error('short'); p += 2; return v }
    const skip = (n) => { if (p + 2 * n > b.length) throw new Error('short'); p += 2 * n }
    const varint = () => { const f = byte(); if (f < 0xfd) return f; let n = 0; const len = f === 0xfd ? 2 : f === 0xfe ? 4 : 8; for (let i = 0; i < len; i++) n += byte() * 2 ** (8 * i); return n }
    const value = () => { const f = byte(); if (f === 0) return; if (f === 1) return skip(8); if (f === 8 || f === 9) return skip(32); throw new Error('value') }
    p += 2 // the witness flag
    const n = varint()
    if (n < 1 || n > 10000) return null
    const out = []
    for (let i = 0; i < n; i++) {
      const id = b.substr(p, 64); skip(32)
      if (!/^[0-9a-f]{64}$/i.test(id)) return null
      let vout = 0; for (let k = 0; k < 4; k++) vout += byte() * 2 ** (8 * k)
      skip(varint()) // scriptSig
      skip(4) // sequence
      if (vout === 0xffffffff) continue // a coinbase spends nothing
      // An issuance: blinding nonce, entropy, amount, inflation keys, and Sequentia's denomination byte.
      if (vout & 0x80000000) { skip(64); value(); value(); skip(1) }
      out.push(id.match(/../g).reverse().join('').toLowerCase() + ':' + (vout & 0x3fffffff))
    }
    return out
  } catch { return null }
}

// The wallet's own coins a transaction the wallet holds spends, as "txid:vout" (its inputs that are
// this wallet's; the kit lists no other). Empty when it cannot say.
export function walletInputs (t) {
  try {
    return t.inputs().map((i) => i.get()).filter(Boolean).map((o) => { const p = o.outpoint(); return p.txid().toString() + ':' + p.vout() })
  } catch { return [] }
}
// What the wallet holds, for replayPlan: each transaction's id, its block height (null in no block)
// and the wallet's coins it spends. Empty when it cannot say.
export function heldView (wollet) {
  let txs = []
  try { txs = wollet.transactions() } catch { return [] }
  const out = []
  for (const t of txs) {
    let id = null; try { id = t.txid().toString() } catch { continue }
    let height = null; try { height = t.height() ?? null } catch {}
    out.push({ id, height, ins: walletInputs(t) })
  }
  return out
}

// Which of the replay's sends the wallet applies now, read from two things only: what the wallet
// holds now (`held`, from the scan: heldView) and the replay's own bytes (`entries`, in the order
// they were sent: { id, ins } with `ins` from txInputs). Nothing is remembered from one sync to the
// next: the same inputs give the same answer, and a spender that leaves the scan, or a block a
// reorganisation takes back, changes the answer at the next sync by itself.
// -> one { id, apply, why, by, byHeight } for each entry, in order:
//   'held'   the wallet holds it already (the scan returned it): nothing to apply.
//   'spent'  another transaction the wallet holds, in a block or not, spends one of its coins:
//            not applied (applied, the kit would count that coin's value twice). `by` names it,
//            `byHeight` is its block height or null.
//   'replay' a later send of the replay, applied now, spends one of its coins (a faster version of
//            the same payment): not applied. `by` names it.
//   'parent' it spends an output of a send of the replay that is not applied now: not applied
//            either. `by` names that send.
//   'apply'  applied. A send whose coins cannot be read from its bytes is applied, as before.
export function replayPlan (held, entries) {
  const lc = (s) => String(s).toLowerCase()
  const heldIds = new Set(held.map((h) => lc(h.id)))
  const spenders = new Map() // coin -> the transactions the wallet holds that spend it
  for (const h of held) for (const c of h.ins || []) { const k = lc(c); if (!spenders.has(k)) spenders.set(k, []); spenders.get(k).push(h) }
  const plan = entries.map((e) => {
    const id = lc(e.id)
    if (heldIds.has(id)) return { id: e.id, apply: false, why: 'held' }
    // Every input is read: a spender in a block, when one is, is the one named.
    const others = (e.ins || []).flatMap((c) => (spenders.get(lc(c)) || []).filter((h) => lc(h.id) !== id))
    if (!others.length) return { id: e.id, apply: true, why: 'apply' }
    const by = others.find((h) => h.height != null) || others[0]
    return { id: e.id, apply: false, why: 'spent', by: by.id, byHeight: by.height ?? null }
  })
  // Of two sends of the replay that spend a coin in common, the later one is applied.
  const claimed = new Map()
  for (let j = entries.length - 1; j >= 0; j--) {
    if (!plan[j].apply) continue
    const ins = (entries[j].ins || []).map(lc)
    const by = ins.map((c) => claimed.get(c)).find(Boolean)
    if (by) { plan[j] = { id: entries[j].id, apply: false, why: 'replay', by }; continue }
    for (const c of ins) claimed.set(c, entries[j].id)
  }
  // A send that spends an output of one not applied now is not applied either, and so on.
  const notApplied = () => new Set(plan.filter((p) => !p.apply && p.why !== 'held').map((p) => lc(p.id)))
  for (let changed = true; changed;) {
    changed = false
    const out = notApplied()
    entries.forEach((e, i) => {
      if (!plan[i].apply) return
      const parent = (e.ins || []).map((c) => lc(c).split(':')[0]).find((t) => out.has(t))
      if (parent) { plan[i] = { id: e.id, apply: false, why: 'parent', by: entries.find((x) => lc(x.id) === parent).id }; changed = true }
    })
  }
  return plan
}

// The replay read against the wallet: { entries, plan } (entries: { id, ins, hex }). The ring is
// pruned in place of entries older than maxAgeMs; an entry whose bytes the kit cannot read is left out.
export function replayNow (wollet, ring, toTx, now = Date.now(), maxAgeMs = OWN_TX_MAX_AGE_MS) {
  const cutoff = now - maxAgeMs
  for (let i = ring.length - 1; i >= 0; i--) if (ring[i].at < cutoff) ring.splice(i, 1)
  const entries = []
  for (const e of ring) { try { entries.push({ id: toTx(e.hex).txid().toString(), ins: txInputs(e.hex), hex: e.hex }) } catch {} }
  return { entries, plan: replayPlan(heldView(wollet), entries) }
}

// After a scan: the replay's sends applied as replayPlan says. Answers the txids applied.
export function reapplyUnseen (wollet, ring, toTx, now = Date.now(), maxAgeMs = OWN_TX_MAX_AGE_MS) {
  const { entries, plan } = replayNow(wollet, ring, toTx, now, maxAgeMs)
  const applied = []
  plan.forEach((p, i) => {
    if (!p.apply) return
    try { wollet.applyTransaction(toTx(entries[i].hex)); applied.push(p.id) } catch {}
  })
  return applied
}

// Coins the wallet counts as unspent although a transaction it holds spends them (SWK #118: when a
// transaction leaves the wallet, the kit puts its inputs back among the unspent coins even when
// another transaction it holds spends them). The page then reads the wallet again from empty.
// Empty when it cannot say.
export function doubleCounted (wollet) {
  try {
    const spent = new Set()
    for (const t of wollet.transactions()) for (const k of walletInputs(t)) spent.add(k)
    if (!spent.size) return []
    return wollet.utxos().map((u) => { const p = u.outpoint(); return p.txid().toString() + ':' + p.vout() }).filter((k) => spent.has(k))
  } catch { return [] }
}
