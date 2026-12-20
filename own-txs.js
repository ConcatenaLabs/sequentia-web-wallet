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

function hexBytes (hex) {
  const s = String(hex ?? '')
  if (s.length % 2 || !/^[0-9a-f]*$/i.test(s)) throw new Error('invalid transaction hex')
  const out = new Uint8Array(s.length / 2)
  for (let i = 0; i < out.length; i++) out[i] = parseInt(s.slice(i * 2, i * 2 + 2), 16)
  return out
}
function toHex (b) {
  let s = ''
  for (let i = 0; i < b.length; i++) s += b[i].toString(16).padStart(2, '0')
  return s
}
function revToHex (b) {
  let s = ''
  for (let i = b.length - 1; i >= 0; i--) s += b[i].toString(16).padStart(2, '0')
  return s
}

// Parse a Sequentia / Elements transaction from its hex. Shared with restricted-trade.js so every
// reader in the wallet follows the node's wire format (including Sequentia's 1-byte issuance
// denomination after amount and inflation keys, and peg-in input flags).
// -> { version, flags, locktime, inputs: [{ txid (display), vout, sequence, issuance, pegin, isPegin, witness: [hex] }],
//      outputs: [{ asset (display) | null, value (BigInt) | null, script (hex), nonce, surjection?, rangeproof? }],
//      bodyEnd, noWit }
export function parseElementsTx (hex) {
  const b = hexBytes(hex)
  let p = 0
  const need = (n) => { if (p + n > b.length) throw new Error('the transaction is cut short'); const s = b.subarray(p, p + n); p += n; return s }
  const u32 = () => { const s = need(4); return (s[0] | (s[1] << 8) | (s[2] << 16) | (s[3] << 24)) >>> 0 }
  const varint = () => {
    const f = need(1)[0]
    if (f < 0xfd) return f
    if (f === 0xfd) { const s = need(2); return s[0] | (s[1] << 8) }
    if (f === 0xfe) return u32()
    const lo = u32(); const hi = u32(); return hi * 2 ** 32 + lo
  }
  const vbytes = () => need(varint())
  const conf = (explicitLen, prefixes) => {
    const t = need(1)[0]
    if (t === 0) return { kind: 'null', bytes: new Uint8Array(0) }
    if (t === 1) return { kind: 'explicit', bytes: need(explicitLen) }
    if (prefixes.includes(t)) return { kind: 'commitment', bytes: need(32) }
    throw new Error('an unknown confidential prefix ' + t)
  }
  const start = p
  const version = u32()
  const flags = need(1)[0]
  if (flags & ~1) throw new Error('unknown transaction flags ' + flags)
  const afterFlags = p
  const nin = varint()
  const inputs = []
  for (let i = 0; i < nin; i++) {
    const h = need(32); let vout = u32()
    let issuance = false, pegin = false
    if (vout !== 0xffffffff) {
      issuance = !!(vout & 0x80000000)
      pegin = !!(vout & 0x40000000)
      vout = vout & 0x3fffffff
    }
    vbytes()
    const sequence = u32()
    // An issuance: blinding nonce, entropy (64 B), amount, inflation keys, and Sequentia's denomination byte.
    if (issuance) { need(64); conf(8, [8, 9]); conf(8, [8, 9]); need(1) }
    inputs.push({ txid: revToHex(h), vout, sequence, issuance, pegin, isPegin: pegin, witness: [] })
  }
  const nout = varint()
  const outputs = []
  for (let i = 0; i < nout; i++) {
    const a = conf(32, [10, 11]); const v = conf(8, [8, 9]); const n = conf(32, [2, 3])
    const script = toHex(vbytes())
    let value = null
    if (v.kind === 'explicit') { value = 0n; for (const x of v.bytes) value = (value << 8n) | BigInt(x) }
    outputs.push({
      asset: a.kind === 'explicit' ? revToHex(a.bytes) : null,
      value,
      script,
      nonce: n.kind === 'null' ? null : toHex(n.bytes),
    })
  }
  const locktime = u32()
  const bodyEnd = p
  if (flags & 1) {
    for (const i of inputs) {
      vbytes(); vbytes()
      const n = varint(); for (let k = 0; k < n; k++) i.witness.push(toHex(vbytes()))
      const m = varint(); for (let k = 0; k < m; k++) vbytes()
    }
    for (const o of outputs) { o.surjection = vbytes().length; o.rangeproof = vbytes().length }
  }
  if (p !== b.length) throw new Error('the transaction has bytes past its end')
  // The transaction without its witness (flags 0), for computing txid.
  const noWit = new Uint8Array(bodyEnd - start)
  noWit.set(b.subarray(start, afterFlags - 1), 0)
  noWit[afterFlags - 1 - start] = 0
  noWit.set(b.subarray(afterFlags, bodyEnd), afterFlags - start)
  return { version, flags, locktime, inputs, outputs, bodyEnd, noWit }
}

// A transaction read from its own bytes (an Elements transaction: the kit's Transaction lists neither
// its inputs nor its outputs). -> { ins, outs }: `ins` the coins it spends, as "txid:vout"; `outs`
// [{ asset, value, script }]: the asset id and the value when they are in the clear (else null), and
// the output's script in hex ('' for the fee output). Null when the bytes cannot be read.
export function readTxBytes (hex) {
  try {
    const t = parseElementsTx(hex)
    if (t.inputs.length < 1 || t.inputs.length > 10000 || t.outputs.length > 10000) return null
    const ins = t.inputs.filter((i) => i.vout !== 0xffffffff).map((i) => `${i.txid}:${i.vout}`)
    const outs = t.outputs.map((o) => ({ asset: o.asset, value: o.value, script: o.script }))
    return { ins, outs }
  } catch { return null }
}
// The coins a transaction spends, as "txid:vout" (readTxBytes). Null when the bytes cannot be read.
export function txInputs (hex) { const t = readTxBytes(hex); return t ? t.ins : null }

// The wallet's own coins a transaction the wallet holds spends, as "txid:vout" (its inputs that are
// this wallet's; the kit lists no other). Empty when it cannot say.
export function walletInputs (t) {
  try {
    return t.inputs().map((i) => i.get()).filter(Boolean).map((o) => { const p = o.outpoint(); return p.txid().toString() + ':' + p.vout() })
  } catch { return [] }
}
// What the wallet holds, for replayPlan: each transaction's id, its block height (null in no block)
// and the wallet's coins it spends. A wallet that cannot be read throws: an empty answer would read
// as a wallet that holds nothing, and the replay would apply over what it does hold.
export function heldView (wollet) {
  const txs = wollet.transactions()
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
//
// The rule, in one pass. Left out first: a send the wallet holds, a second copy of a send, and a send
// one of whose coins a transaction the wallet holds spends. Then the remaining sends are read from
// the NEWEST to the oldest. A send is applied when none of its coins is spent by a send already
// applied, and every send of the replay whose output it spends can be applied by this same test: it
// is then applied with them. A send that fails is left out, and with it everything built on it. So
// of two sends of the replay that spend a coin in common, the newer one is applied together with the
// sends it is built on, and the older one is left out unless the newer one is. Proved by enumeration
// (replay-plan-enumeration.test.mjs).
// -> one { id, apply, why, by, byHeight } for each entry, in order:
//   'held'   the wallet holds it already (the scan returned it): nothing to apply.
//   'copy'   the same send as an earlier entry: decided once, there.
//   'spent'  another transaction the wallet holds, in a block or not, spends one of its coins:
//            not applied (applied, the kit would count that coin's value twice). `by` names it,
//            `byHeight` is its block height or null.
//   'replay' a send of the replay that is applied spends one of its coins: not applied. `by` names it.
//   'parent' a send of the replay it is built on cannot be applied: not applied either. `by` names it.
//   'apply'  applied. A send whose coins cannot be read from its bytes is applied, as before.
export function replayPlan (held, entries) {
  const lc = (s) => String(s).toLowerCase()
  const heldIds = new Set(held.map((h) => lc(h.id)))
  const spenders = new Map() // coin -> the transactions the wallet holds that spend it
  for (const h of held) for (const c of h.ins || []) { const k = lc(c); if (!spenders.has(k)) spenders.set(k, []); spenders.get(k).push(h) }
  const firstAt = new Map()
  entries.forEach((e, i) => { if (!firstAt.has(lc(e.id))) firstAt.set(lc(e.id), i) })
  const fixed = entries.map((e, i) => {
    const id = lc(e.id)
    if (firstAt.get(id) !== i) return { id: e.id, apply: false, why: 'copy', by: e.id }
    if (heldIds.has(id)) return { id: e.id, apply: false, why: 'held' }
    // Every input is read: a spender in a block, when one is, is the one named.
    const others = (e.ins || []).flatMap((c) => (spenders.get(lc(c)) || []).filter((h) => lc(h.id) !== id))
    if (!others.length) return null
    const by = others.find((h) => h.height != null) || others[0]
    return { id: e.id, apply: false, why: 'spent', by: by.id, byHeight: by.height ?? null }
  })
  const ins = entries.map((e) => (e.ins || []).map(lc))
  // The sends of the replay a send is built on (it spends one of their outputs).
  const parentsOf = (i) => [...new Set(ins[i].map((c) => c.split(':')[0]).filter((t) => firstAt.has(t)).map((t) => firstAt.get(t)))]
  const applied = new Set(), left = new Map(), claimedBy = new Map()
  // Whether send i can be applied now, with the sends it is built on (gathered in `group`, their
  // coins in `coins`): null when it can, else why not. Nothing is applied until the whole group passes.
  const fits = (i, group, coins) => {
    if (applied.has(i) || group.has(i)) return null
    if (fixed[i] && fixed[i].why === 'held') return null
    if (fixed[i]) return { why: 'out' }
    group.add(i)
    for (const c of ins[i]) {
      if (claimedBy.has(c)) return { why: 'replay', by: claimedBy.get(c) }
      if (coins.has(c)) return { why: 'replay', by: entries[[...group].find((g) => g !== i && ins[g].includes(c)) ?? i].id }
      coins.add(c)
    }
    for (const j of parentsOf(i)) if (fits(j, group, coins)) return { why: 'parent', by: entries[j].id }
    return null
  }
  for (let i = entries.length - 1; i >= 0; i--) {
    if (fixed[i] || applied.has(i)) continue
    const group = new Set(), coins = new Set()
    const no = fits(i, group, coins)
    if (!no) for (const g of group) { applied.add(g); for (const c of ins[g]) claimedBy.set(c, entries[g].id) }
    else left.set(i, no)
  }
  return entries.map((e, i) => {
    if (fixed[i]) return fixed[i]
    if (applied.has(i)) return { id: e.id, apply: true, why: 'apply' }
    const no = left.get(i)
    // A parent that failed with this send can still be applied later on its own: name one that is not.
    // When every parent stands, this send conflicts with what stands (it spends a coin one of them
    // spends): name the send that spends it, as for any coin spent by an applied send.
    if (no.why === 'parent') {
      const out = parentsOf(i).find((j) => !applied.has(j) && !(fixed[j] && fixed[j].why === 'held'))
      if (out != null) return { id: e.id, apply: false, why: 'parent', by: entries[out].id }
      const c = ins[i].find((x) => claimedBy.has(x))
      return c ? { id: e.id, apply: false, why: 'replay', by: claimedBy.get(c) } : { id: e.id, apply: false, why: 'parent', by: null }
    }
    return { id: e.id, apply: false, why: no.why, by: no.by ?? null }
  })
}

// The replay read against the wallet: { entries, plan } (entries: { id, ins, hex }). The ring is
// pruned in place of entries older than maxAgeMs; an entry whose bytes the kit cannot read is left out.
export function replayNow (wollet, ring, toTx, now = Date.now(), maxAgeMs = OWN_TX_MAX_AGE_MS) {
  // A send is kept for less than its hour: one sent exactly an hour ago is dropped (as the page's
  // cache counts it, index.html replayCached).
  const cutoff = now - maxAgeMs
  for (let i = ring.length - 1; i >= 0; i--) if (ring[i].at <= cutoff) ring.splice(i, 1)
  const entries = []
  for (const e of ring) { try { entries.push({ id: toTx(e.hex).txid().toString(), ins: txInputs(e.hex), hex: e.hex }) } catch {} }
  return { entries, plan: replayPlan(heldView(wollet), entries) }
}

// After a scan: the replay's sends applied as replayPlan says. Answers the txids applied.
// `onApplied(txid, change)`: the wallet's own net change for each send it applies (applyTransaction's
// balance, per asset, fee included), as the wallet recognises its outputs.
export function reapplyUnseen (wollet, ring, toTx, now = Date.now(), maxAgeMs = OWN_TX_MAX_AGE_MS, onApplied = null) {
  const { entries, plan } = replayNow(wollet, ring, toTx, now, maxAgeMs)
  const applied = []
  plan.forEach((p, i) => {
    if (!p.apply) return
    try {
      const b = wollet.applyTransaction(toTx(entries[i].hex)); applied.push(p.id)
      if (onApplied) try { onApplied(p.id, b && b.toJSON ? b.toJSON() : null) } catch {}
    } catch {}
  })
  return applied
}

// What a send moves, for its row: from its bytes (`hex`) and the wallet's own net change for it
// (`change`: asset id -> signed amount, fee included, as applyTransaction or the signed set's
// details give it; null when the wallet has not given it). -> { readable: false } when the bytes
// cannot be read; else { readable: true, known, self, out, in, fee }: `known` false when the change
// is not there or has no entry (the wallet recognised nothing of the transaction, which says nothing
// about what it pays), `fee` then the fee output when in the clear; else `fee` the fee THIS WALLET
// paid or null, `out` what leaves the wallet per asset beyond that fee, `in` what comes into it, and
// `self` when nothing leaves beyond it and nothing comes in.
// The fee output is this wallet's only when the wallet's entry for the fee asset is at most minus the
// fee: only then is it taken out of that entry and shown as the row's fee. Otherwise someone else paid
// it (a trade whose other side pays the fee, a claim, a refund, a site's transaction) and every entry
// is shown as the wallet counts it, with no fee of this wallet's. An entry of exactly minus the fee
// that someone else paid cannot be told from a payment to oneself: both read as only the fee leaving.
export function rowFigures (hex, change) {
  const t = readTxBytes(hex)
  if (!t) return { readable: false }
  const f = t.outs.find((o) => !o.script)
  const feeOut = f && f.asset && f.value != null ? { hex: f.asset, atoms: String(f.value) } : null
  if (!change || typeof change !== 'object' || !Object.keys(change).length) return { readable: true, known: false, fee: feeOut }
  const feeKey = feeOut && Object.keys(change).find((a) => a.toLowerCase() === feeOut.hex.toLowerCase())
  const fee = feeKey != null && BigInt(change[feeKey]) <= -BigInt(feeOut.atoms) ? feeOut : null
  const out = [], inn = []
  for (const [a, v] of Object.entries(change)) {
    let net = BigInt(v)
    if (fee && a === feeKey) net += BigInt(fee.atoms)
    if (net < 0n) out.push({ hex: a, atoms: String(-net) })
    else if (net > 0n) inn.push({ hex: a, atoms: String(net) })
  }
  return { readable: true, known: true, self: !out.length && !inn.length, out, in: inn, fee }
}

// The wallet's net change kept for a send of the replay (`store`: txid -> change), from its signed
// set when the page makes it and from applyTransaction when the page or the replay applies it. A
// change with no entry never replaces one with entries: an apply on a wallet that does not know the
// send's coins can answer empty, and that is the wallet knowing less, not the send moving nothing.
export function storeChange (store, id, change) {
  if (!id || !change || typeof change !== 'object') return
  if (!Object.keys(change).length && store.has(id)) return
  store.set(id, change)
}

// Coins the wallet counts twice: counted unspent although a transaction it holds spends them (SWK
// #118: when a transaction leaves the wallet, the kit puts its inputs back among the unspent coins
// even when another transaction it holds spends them), or spent by two transactions it holds, whose
// outputs it then counts both. The page then reads the wallet again from empty. Empty when it
// cannot say.
export function doubleCounted (wollet) {
  try { return countedTwice(wollet) } catch { return [] }
}
// The same, throwing when the wallet cannot be read (doubleCountCauses: an unreadable wallet is not a
// wallet with no coin counted twice).
function countedTwice (wollet) {
  // Each of the wallet's coins with the transactions it holds that spend it.
  const by = new Map()
  for (const t of wollet.transactions()) {
    const id = t.txid().toString()
    for (const k of walletInputs(t)) { if (!by.has(k)) by.set(k, new Set()); by.get(k).add(id) }
  }
  if (!by.size) return []
  const unspent = wollet.utxos().map((u) => { const p = u.outpoint(); return p.txid().toString() + ':' + p.vout() }).filter((k) => by.has(k))
  // A coin two held transactions both spend counts the outputs of both (a scan with no update keeps
  // a send another one replaced, SWK #119): counted twice as surely as a coin spent and unspent.
  const twice = [...by].filter(([, ids]) => ids.size > 1).map(([k]) => k)
  return [...new Set([...unspent, ...twice])]
}

// The coins the wallet counts twice (doubleCounted), each with what spends it now, as one string:
// "coin|ids", the ids (sorted) of the transactions the wallet holds and of the replay's sends that
// spend that coin. The page reads the wallet again from empty for a cause no complete read from empty
// has left behind (index.html, the sync): a new spender of the same coin is a new cause.
// Throws when the wallet cannot be read: the sync then skips its guard step and keeps the guard.
export function doubleCountCauses (wollet, ring = [], toTx = null) {
  const twice = countedTwice(wollet)
  if (!twice.length) return []
  const held = heldView(wollet)
  const sends = []
  for (const e of ring) { try { sends.push({ id: toTx(e.hex).txid().toString(), ins: txInputs(e.hex) || [] }) } catch {} }
  return twice.map((k) => k + '|' + [...new Set([...held.filter((h) => h.ins.includes(k)).map((h) => h.id), ...sends.filter((s) => s.ins.includes(k)).map((s) => s.id)])].sort().join(','))
}
