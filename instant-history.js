// History's rows for what the wallet pays and is paid in seconds, and for its trades.
//
// The chain's history comes from the wollet. A payment made or received in the operator's tree,
// and a trade of the Trade tab's composer, has no transaction of the wallet's own on the chain, so
// the page writes each one down as it happens, per wallet:
//   - a payment received: what the leaf wallet's mailbox accepted (leaves.js `leafArrived`), one
//     row per coin, kept once by its leaf id;
//   - a payment sent: to a receive code (`payCode`) or to an address out of the tree (`offboard`),
//     written down when it is asked and the same row updated with how it ended;
//   - a trade: the composer's own record (user-trade.js), read where it is kept, never copied.
// A coin a trade brought in arrives in the mailbox too: it is the trade's, so it is left out of the
// received rows. Display only: nothing is paid or chosen from this log.
import { offboardStage } from './default-arca.js'

export const INSTANT_HIST_KEY = 'swk.instantHist'   // + '.' + the wallet's tag
const KEEP = 200
// A coin that arrived within this long of a trade whose received amount it equals is the trade's.
const TRADE_REACH_MS = 6 * 60 * 60 * 1000

const big = (v) => { try { return BigInt(v ?? 0) } catch { return 0n } }
const key = (tag) => INSTANT_HIST_KEY + '.' + (tag || 'default')

export function instantLog (store, tag) {
  try { const v = JSON.parse(store.getItem(key(tag)) || '[]'); return Array.isArray(v) ? v : [] } catch { return [] }
}
function save (store, tag, list) {
  try { store.setItem(key(tag), JSON.stringify(list.slice(-KEEP))) } catch {}
}

// A coin the mailbox accepted. Boards (the wallet's own coins from the chain, which the chain's
// history already shows) are not payments; claims and transfers are.
export function noteArrival (store, tag, coin, at = Date.now()) {
  if (!coin || !/^[0-9a-f]{64}$/.test(String(coin.asset || '')) || !(big(coin.value) > 0n)) return false
  if (coin.kind === 'board') return false
  const list = instantLog(store, tag)
  if (coin.leaf_id && list.some((r) => r.leaf === coin.leaf_id)) return false
  list.push({ kind: 'in', at, leaf: coin.leaf_id || null, legs: [{ asset: coin.asset, atoms: String(big(coin.value)) }] })
  save(store, tag, list)
  return true
}

// A payment the page asks for is one row from that moment, known by the payment's own id `pay`
// (pending-sends.js), and its `stage` says how it stands: 'sending'; 'not_made' (nothing left the
// wallet); 'unknown' (the page cannot tell whether it went: it closed while the library was asked,
// or no answer came); then, once it is made, noteSent's. `before`, of a payment to an address: the
// ids of the library's offboards when it was asked, so that its own can be told from them later.
export function noteAsked (store, tag, { pay, asset, atoms, address = null, before = null }, at = Date.now()) {
  if (!pay || !asset || !(big(atoms) > 0n)) return false
  const list = instantLog(store, tag)
  let row = list.find((r) => r && r.pay === pay)
  // Made already: asked once, never drawn as sending again.
  if (row && (row.offboard || !row.stage)) return false
  if (!row) list.push(row = { kind: 'out', at: Number(at) || Date.now(), pay, legs: [{ asset, atoms: String(big(atoms)) }] })
  row.stage = 'sending'
  if (address) row.address = String(address)
  if (Array.isArray(before)) row.before = before.map(String)
  save(store, tag, list)
  return true
}

// A payment asked and not made: `stage` 'not_made' or 'unknown'. Only a row still sending or unknown
// takes it: one made stays made.
export function noteEnded (store, tag, pay, stage) {
  const list = instantLog(store, tag)
  const row = list.find((r) => r && pay && r.pay === pay)
  if (!row || row.offboard || (row.stage !== 'sending' && row.stage !== 'unknown')) return false
  row.stage = stage === 'not_made' ? 'not_made' : 'unknown'
  save(store, tag, list)
  return true
}

// A payment that was not asked after all (its review is shown again): no row of its own.
export function dropAsked (store, tag, pay) {
  save(store, tag, instantLog(store, tag).filter((r) => !(r && pay && r.pay === pay && r.stage === 'sending')))
}

// The payments still written as sending that nothing is making any more (no record of them waits,
// `open`: the ids that do): whether they went is not known.
export function orphanSends (store, tag, open) {
  return instantLog(store, tag).filter((r) => r && r.pay && r.stage === 'sending' && !open.has(r.pay)).map((r) => r.pay)
}

// A payment this wallet made: `asset`, `atoms`, its `fee` ({asset, atoms}) when it paid one, and
// whether it waits for the operator's next settlement (`later`). A payment to an address out of the
// tree also keeps the library's id for it (`offboard`) and its address, and where it stands
// (`stage`, default-arca.js offboardStage), so History and Balance say what became of it. With
// `pay`, the row written when it was asked becomes this one. `already`: the library answered that
// this payment was on its way before this ask.
export function noteSent (store, tag, { asset, atoms, fee = null, later = false, offboard = null, address = null, pay = null, already = false }, at = Date.now()) {
  if (!asset || !(big(atoms) > 0n)) return false
  let list = instantLog(store, tag)
  let asked = pay ? list.find((r) => r && r.pay === pay) : null
  const id = offboard ? String(offboard) : null
  if (id && list.some((r) => r !== asked && r && r.offboard === id)) {
    // Written down already: this ask adds nothing.
    if (asked) save(store, tag, list.filter((r) => r !== asked))
    return false
  }
  if (already) {
    // The earlier ask it is may be one whose end the page did not see: that row is this payment.
    const earlier = list.find((r) => r && r !== asked && !r.offboard && r.stage === 'unknown' && r.address === String(address) &&
      r.legs[0].asset === asset && r.legs[0].atoms === String(big(atoms)))
    if (earlier) { list = list.filter((r) => r !== asked); asked = earlier }
    else if (!asked) return false
  }
  const row = { kind: 'out', at: asked ? asked.at : at, legs: [{ asset, atoms: String(big(atoms)) }] }
  if (asked && asked.pay) row.pay = asked.pay
  if (fee && big(fee.atoms) > 0n) row.fee = { asset: fee.asset || asset, atoms: String(big(fee.atoms)) }
  if (later) row.later = true
  if (id) { row.offboard = id; row.stage = 'pending'; if (address) row.address = String(address) }
  if (asked) list[list.indexOf(asked)] = row; else list.push(row)
  save(store, tag, list)
  return true
}

// The payments to an address whose end the page did not see, and still looks for in the library's
// own record of them: asked within the last day.
const LOOK_MS = 24 * 60 * 60 * 1000
export function unknownAddressPayments (store, tag, nowMs = Date.now()) {
  return instantLog(store, tag).filter((r) => r && r.pay && !r.offboard && r.stage === 'unknown' && r.address && Array.isArray(r.before) && nowMs - r.at < LOOK_MS)
}

// Reads those against the library's `offboards`: a payment is the one entry of its asset, amount and
// address that was not there when it was asked and no other row has. None, or more than one, leaves
// it unknown, and so does the same payment being sent now, whose entry it could be. -> [{ pay, stage }] of the ones found.
export function findSent (store, tag, offboards) {
  const list = instantLog(store, tag)
  const taken = new Set(list.map((r) => r && r.offboard).filter(Boolean))
  const found = []
  for (const r of list) {
    if (!r || !r.pay || r.offboard || r.stage !== 'unknown' || !r.address || !Array.isArray(r.before)) continue
    if (list.some((x) => x && x.stage === 'sending' && x.address === r.address && x.legs[0].asset === r.legs[0].asset && x.legs[0].atoms === r.legs[0].atoms)) continue
    const mine = (Array.isArray(offboards) ? offboards : []).filter((o) => o && o.offboard && o.asset === r.legs[0].asset &&
      String(o.amount) === r.legs[0].atoms && o.address === r.address && !taken.has(String(o.offboard)) && !r.before.includes(String(o.offboard)))
    if (mine.length !== 1) continue
    r.offboard = String(mine[0].offboard)
    r.stage = offboardStage(mine[0].state)
    r.later = true
    delete r.before
    taken.add(r.offboard)
    found.push({ pay: r.pay, stage: r.stage })
  }
  if (found.length) save(store, tag, list)
  return found
}

// The payments to an address out of the tree this wallet asked for, as written down (each with its
// `offboard` id and `stage`).
export function addressPayments (store, tag) {
  return instantLog(store, tag).filter((r) => r && r.kind === 'out' && r.offboard)
}

// Writes down where each payment to an address stands now (`stages`: Map(id -> stage)).
// -> whether anything changed.
export function setStages (store, tag, stages) {
  const list = instantLog(store, tag)
  let changed = false
  for (const r of list) {
    if (!r || !r.offboard || !stages.has(r.offboard)) continue
    const st = stages.get(r.offboard)
    if (r.stage !== st) { r.stage = st; changed = true }
  }
  if (changed) save(store, tag, list)
  return changed
}

// The payments to an address that ended without reaching it ('not_made', 'reclaimed') and that the
// person has not acknowledged yet: each is said once, until they press OK (`markTold`).
export function untoldEnds (store, tag) {
  return addressPayments(store, tag).filter((r) => (r.stage === 'not_made' || r.stage === 'reclaimed') && !r.told)
}
export function markTold (store, tag, offboard) {
  const list = instantLog(store, tag)
  const r = list.find((x) => x && x.offboard === offboard)
  if (!r || r.told) return false
  r.told = true
  save(store, tag, list)
  return true
}

// Of an asset, what this wallet's payments to an address still on their way hold of what the tree
// counts as arriving: the coins given up for them come back only as change, so they are no part of
// what will be spendable. In atoms.
export function pendingOut (store, tag, asset) {
  let n = 0n
  for (const r of addressPayments(store, tag)) if (r.stage === 'pending' && r.legs[0] && r.legs[0].asset === asset) n += big(r.legs[0].atoms) + (r.fee ? big(r.fee.atoms) : 0n)
  return n
}

// The composer's trades that moved something: every one sent, waiting, settled or undone after it
// settled (its row says so, and that what was paid is coming back), and one returned that paid fees. A ticket never confirmed, or one that failed or came back whole, moved
// nothing and has no row.
export function tradeRows (records) {
  const out = []
  for (const r of records || []) {
    const t = r && r.ticket
    if (!t || !t.payAsset || !t.receiveAsset) continue
    // A composed trade moved nothing itself: its steps' rows are what moved.
    if (r.source === 'composed') continue
    const at = Number(r.sentAt || r.at) || 0
    if (r.state === 'undone') {
      // Undone: what it was to bring never came; what was paid is coming back, then back.
      // What it paid already never comes back: a cancel's respend margins (`cancelFees`) and the
      // margins of its payment to itself that made the coin it gave (`shapeFees`), both counted in
      // what was paid.
      out.push({ kind: 'swap', at, trade: r, legs: r.undoneBack ? [] : [{ asset: t.payAsset, atoms: '-' + String(big(t.amountIn) - big(r.cancelFees) - big(r.shapeFees)) }], fees: [] })
    } else if (['sent', 'waiting', 'settled'].includes(r.state) || (r.state === 'confirming' && r.uncertain)) {
      out.push({ kind: 'swap', at, trade: r, legs: [{ asset: t.payAsset, atoms: '-' + String(big(t.amountIn)) }, { asset: t.receiveAsset, atoms: String(big(t.receiveAsset === 'BTC' ? (r.btcNet ?? t.amountOut) : t.amountOut)) }],
        fees: [...(t.fees || []), ...(t.receiveAsset === 'BTC' && r.btcReceiveFee != null ? [{ asset: 'BTC', atoms: String(r.btcReceiveFee) }] : [])].filter((f) => big(f.atoms) > 0n) })
    } else if (r.state === 'returned' && (r.feesPaid || []).length) {
      out.push({ kind: 'returned', at, trade: r, legs: [], fees: r.feesPaid.filter((f) => big(f.atoms) > 0n) })
    }
  }
  return out
}

// Every row, newest first: the log's payments and the composer's trades, without a received coin
// that was a trade's.
export function instantRows (log, records) {
  const trades = tradeRows(records)
  const claimed = new Set()
  const ofTrade = (r) => {
    if (r.kind !== 'in' || r.legs.length !== 1) return false
    const l = r.legs[0]
    const i = trades.findIndex((t, k) => !claimed.has(k) && t.kind === 'swap' && t.legs[1].asset === l.asset && t.legs[1].atoms === l.atoms &&
      r.at >= t.at - 60000 && r.at - t.at <= TRADE_REACH_MS)
    if (i < 0) return false
    claimed.add(i); return true
  }
  const rows = [...(log || []).filter((r) => r && Array.isArray(r.legs) && !ofTrade(r)), ...trades]
  return rows.sort((a, b) => (b.at || 0) - (a.at || 0))
}

export const __test__ = { key, TRADE_REACH_MS }
