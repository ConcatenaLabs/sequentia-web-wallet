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

// The same for a Bitcoin transaction (testnet4): no Elements flag byte, a segwit marker only when
// it has witnesses, no issuance. Null when the bytes cannot be read.
export function btcTxInputs (hex) {
  try {
    const b = String(hex)
    let p = 8
    const byte = () => { const v = parseInt(b.substr(p, 2), 16); if (Number.isNaN(v)) throw new Error('short'); p += 2; return v }
    const skip = (n) => { if (p + 2 * n > b.length) throw new Error('short'); p += 2 * n }
    const varint = () => { const f = byte(); if (f < 0xfd) return f; let n = 0; const len = f === 0xfd ? 2 : f === 0xfe ? 4 : 8; for (let i = 0; i < len; i++) n += byte() * 2 ** (8 * i); return n }
    if (b.substr(8, 4) === '0001') p += 4 // the segwit marker and flag
    const n = varint()
    if (n < 1 || n > 10000) return null
    const out = []
    for (let i = 0; i < n; i++) {
      const id = b.substr(p, 64); skip(32)
      if (!/^[0-9a-f]{64}$/i.test(id)) return null
      let vout = 0; for (let k = 0; k < 4; k++) vout += byte() * 2 ** (8 * k)
      skip(varint()); skip(4)
      if (vout === 0xffffffff) continue
      out.push(id.match(/../g).reverse().join('').toLowerCase() + ':' + vout)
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
// The wallet's coins the transaction `txid` spends, read from the wallet when it holds it.
export function heldInputs (wollet, txid) {
  try { const t = wollet.transactions().find((x) => x.txid().toString() === txid); return t ? walletInputs(t) : null } catch { return null }
}

// Which sends of the ring leave it, read against what the wallet holds, before anything is applied
// again. -> { ids, held, gone: Map(txid -> { why, by, final }) }. An entry already in a block stays.
// - 'beaten' (final): a coin of it is spent by another transaction the wallet holds that is in a
//   block, or that is not a send of the ring (another device's): fact (2). `by` names that spender.
// - 'replaced' (not final): of two sends of the ring that spend a coin in common, the later one (a
//   speed-up that replaces, a new version of the payment) is applied; the earlier leaves the replay
//   so that both are not counted, and waits for a block to say which one counts.
// - 'parent': a send the wallet does not hold that spends an output of one that left (a speed-up
//   child), and so on; final when that one's leaving is. `by` names it.
// The coins a send spends are its `ins`, read from its bytes (insOf) and kept on the entry.
function judge (wollet, ring, toTx, insOf) {
  let held = null
  const spentBy = new Map() // coin -> the transactions the wallet holds that spend it
  const confirmed = new Set()
  try {
    const txs = wollet.transactions()
    held = new Set(txs.map((t) => t.txid().toString()))
    for (const t of txs) {
      const id = t.txid().toString()
      try { if (t.height() != null) confirmed.add(id) } catch {}
      for (const k of walletInputs(t)) { if (!spentBy.has(k)) spentBy.set(k, new Set()); spentBy.get(k).add(id) }
    }
  } catch {}
  const ids = ring.map((e) => { try { return toTx(e.hex).txid().toString() } catch { return null } })
  const ringIds = new Set(ids.filter(Boolean))
  // (Its bytes say which coins it spends; failing that, the wallet does, while it holds it.)
  ring.forEach((e, i) => { if (!e.ins || !e.ins.length) { const ins = insOf(e.hex) || (ids[i] && held && held.has(ids[i]) ? heldInputs(wollet, ids[i]) : null); if (ins && ins.length) e.ins = ins } })
  const gone = new Map()
  for (let i = 0; i < ring.length; i++) {
    if (!ids[i] || confirmed.has(ids[i])) continue
    let by = null
    for (const k of ring[i].ins || []) {
      for (const x of spentBy.get(k) || []) if (x !== ids[i] && (confirmed.has(x) || !ringIds.has(x))) { by = x; break }
      if (by) break
    }
    if (by) { gone.set(ids[i], { why: 'beaten', by, final: true }); continue }
    const mine = new Set(ring[i].ins || [])
    const later = ring.findIndex((f, j) => j > i && ids[j] && ids[j] !== ids[i] && !confirmed.has(ids[j]) && (f.ins || []).some((k) => mine.has(k)))
    if (later >= 0) gone.set(ids[i], { why: 'replaced', by: ids[later], final: false })
  }
  for (let grew = true; grew;) {
    grew = false
    for (let i = 0; i < ring.length; i++) {
      if (!ids[i] || gone.has(ids[i]) || confirmed.has(ids[i]) || (held && held.has(ids[i]))) continue
      const k = (ring[i].ins || []).find((x) => gone.has(x.split(':')[0]))
      if (k) { const p = k.split(':')[0]; gone.set(ids[i], { why: 'parent', by: p, final: gone.get(p).final }); grew = true }
    }
  }
  return { ids, held, gone }
}

// Removes in place the sends of the ring that leave it (judge above says which and why) and answers
// them as [{ txid, by, why, final }]. An entry that cannot be read is left; it never throws.
export function dropBeaten (wollet, ring, toTx, { insOf = txInputs } = {}) {
  try {
    const { ids, gone } = judge(wollet, ring, toTx, insOf)
    const out = []
    for (let i = ring.length - 1; i >= 0; i--) if (ids[i] && gone.has(ids[i])) { out.unshift({ txid: ids[i], ...gone.get(ids[i]) }); ring.splice(i, 1) }
    return out
  } catch { return [] }
}

// ring: [{ hex, at, ins }]; pruned in place of entries older than maxAgeMs. Every send that leaves
// the replay goes first (dropBeaten); only then is every send the wallet does not hold applied
// again. toTx(hex) -> a kit Transaction. Answers the txids applied; `dropped` (when given) collects
// { txid, by, why, final } for each send that left.
export function reapplyUnseen (wollet, ring, toTx, now = Date.now(), maxAgeMs = OWN_TX_MAX_AGE_MS, { insOf = txInputs, dropped = [] } = {}) {
  const cutoff = now - maxAgeMs
  for (let i = ring.length - 1; i >= 0; i--) if (ring[i].at < cutoff) ring.splice(i, 1)
  if (!ring.length) return []
  dropped.push(...dropBeaten(wollet, ring, toTx, { insOf }))
  let held = null
  try { held = new Set(wollet.transactions().map((t) => t.txid().toString())) } catch {}
  const applied = []
  for (const e of ring) {
    let tx, id
    try { tx = toTx(e.hex); id = tx.txid().toString() } catch { continue }
    if (held && held.has(id)) continue
    try { wollet.applyTransaction(tx); applied.push(id) } catch {}
  }
  return applied
}

// Coins the wallet counts as unspent although a transaction it holds spends them. The kit does
// this when a scan removes a transaction the explorer no longer shows (one that was beaten): it
// makes that transaction's inputs unspent again, even when another transaction it holds spends
// them. The balance is then wrong until the wallet is read again from empty. Empty when it cannot say.
export function doubleCounted (wollet) {
  try {
    const spent = new Set()
    for (const t of wollet.transactions()) for (const k of walletInputs(t)) spent.add(k)
    if (!spent.size) return []
    return wollet.utxos().map((u) => { const p = u.outpoint(); return p.txid().toString() + ':' + p.vout() }).filter((k) => spent.has(k))
  } catch { return [] }
}

// What the answer to a send posted again says. It only ever revives: taken, or already there, the
// send is out ('live'); anything else ('waiting') ends nothing and frees nothing. A node's refusal is
// no proof that a send will not confirm: "bad-txns-inputs-missingorspent" is one string for a coin
// spent, a parent that node does not know, and a send already in a block; a fee floor, a full
// mempool or a chain limit is one node's policy, not the network's. Only a block, or another
// transaction spending one of its coins, ends a send.
// This network's explorer passes on the last line of the node's error with HTTP 400, and answers a
// transaction the node already has with 200 and its txid; an electrs explorer answers 400
// "sendrawtransaction RPC error: {"code":…,"message":"…"}". -> { kind: 'live' } or
// { kind: 'waiting', words }: `words` the node's own words when the answer carries them, else null.
const NODE_WORDS = /^(?:bad-|txn-|bip125-|non-mandatory-|mandatory-|min relay fee|mempool min fee|insufficient fee|rejecting replacement|too many potential replacements|replacement-adds-unconfirmed|missing-inputs|missingorspent|dust|tx-size|scriptpubkey|multi-op-return|non-final|non-BIP68-final|too-long-mempool-chain|absurdly-high-fee|max-fee-exceeded|Fee exceeds maximum|TX decode failed|asset-|fee-)/i
const THERE = /already in (?:the )?(?:block ?chain|mempool|utxo set)|txn-already-(?:in-mempool|known)|^broadcast accepted/i
export function repostAnswer (status, text) {
  const t = String(text || '').trim()
  if (status >= 200 && status < 300) return { kind: 'live' }
  const json = t.match(/RPC error:?\s*(\{[\s\S]*\})\s*$/)
  let words = t.split('\n').filter(Boolean).pop() || ''
  if (json) { try { words = String(JSON.parse(json[1]).message || '') } catch {} }
  words = words.replace(/^sendrawtransaction RPC error:?\s*(?:-?\d+:\s*)?/i, '').trim()
  if (status >= 400 && status < 500 && THERE.test(words)) return { kind: 'live' }
  return { kind: 'waiting', words: status >= 400 && status < 500 && NODE_WORDS.test(words) ? words.slice(0, 200) : null }
}

// Fact (2) as the explorer gives it: another transaction that spends one of the coins `ins`
// ("txid:vout") of the transaction `txid`. read(path) -> the explorer's parsed JSON for `path` (null
// when there is none; a request that fails throws). The explorer answers /tx/<id>/outspend/<n> with
// {"spent":false} for an output of any id at all, so only `spent: true` naming another txid counts.
// -> { by, final } (final once that spender is in a block; before, it is only being replaced), or
// null when no coin of it is spent by another transaction.
export async function spentElsewhere (read, txid, ins) {
  for (const k of ins || []) {
    const [id, n] = String(k).split(':')
    const sp = await read(`/tx/${id}/outspend/${n}`)
    if (sp && sp.spent === true && sp.txid && String(sp.txid) !== String(txid)) return { by: String(sp.txid), final: !!(sp.status && sp.status.confirmed === true) }
  }
  return null
}
