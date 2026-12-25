// The leaf maker's BTC desk: BTC for an asset, and an asset for BTC, in one hash-lock, from the
// maker's leaves and its own Bitcoin Lightning node. The user-mode composer's 'btc-gateway'
// source (user-trade-btc.js is the wallet's side; its header says why each order is safe).
//
//   The maker gives BTC: the wallet sends its Bitcoin invoice; the maker asks to receive the
//     asset under the invoice's hash (`lightning_receive` with `hash`), answers the operator's
//     invoice, and, once the wallet's leaf has paid it and the leaf received under the hash is
//     held for good (`lightning_receive_ready`), pays the wallet's invoice, learns the preimage
//     and claims.
//   The maker gives an asset: it makes a Bitcoin invoice of its own node's; the wallet asks for
//     the asset under its hash, and the maker locks it one of two ways:
//     - straight to the wallet (`htlc-2`), when the wallet sends a lock request and the operator
//       co-signs locks (its `templates.list` names `htlc-2`): one transfer of the maker's coins
//       into a leaf the wallet claims with the preimage and the maker takes back by script from
//       its timeout (`lock_to`). The wallet holds it at once, out of round, so it pays the BTC
//       without waiting for a round;
//     - through the operator (`htlc-1`), otherwise, or when the library refuses the lock before
//       signing anything (no coin shallow enough, a timeout the operator does not take): the
//       maker's leaf pays the operator's invoice for the wallet's receive (`lightning_pay`, on
//       the terms `lightning_pay_quote` read), and the wallet waits for its received leaf's round.
//     When its node is paid it hands the preimage to the operator: for a lock, as anyone may
//     (`lock_preimage`), so the wallet's claim has a second source; for a payment, which the
//     operator then settles.
//
// HTTP, beside the maker's in-tree endpoints:
//   POST /v1/btc/firm {give_asset, want_asset, give, invoice?} -> { swap, invoice, give, want, expires_at, lock? }
//        give_asset 'BTC': `invoice` is the wallet's Bitcoin invoice for `give` sat; the answer's
//        invoice is the operator's, for `want` of the asset under the same hash.
//        want_asset 'BTC': the answer's invoice is the maker's Bitcoin invoice for `want` sat, and
//        `lock` the ways it locks the asset beyond the operator's invoice: ["htlc-2"] while the
//        operator co-signs locks, [] otherwise.
//   POST /v1/btc/lock {swap, invoice, lock?}  (the maker gives an asset) `lock`, the wallet's lock
//        request (the library's `lock_request`, under the maker's hash, for `give` of the asset):
//        the maker locks straight to it; `invoice`, the operator's invoice for the wallet's receive
//        under the hash: the maker's leaf pays it when it does not lock straight. -> { swap,
//        state, leg } (leg 'htlc-2' or 'htlc-1', once chosen).
//   POST /v1/btc/paid {swap}           a nudge: the wallet paid; the maker follows at once.
//   POST /v1/btc/release {swap}        a firm offer nobody took.
//   POST /v1/btc/invoice {swap}        (the maker gives an asset, the swap locked) the invoice the
//        wallet holds, while it has more than half an hour to run; a new one under the same hash
//        and for the same amount only while the price is still held, one invoice lifetime from the
//        offer: -> { swap, invoice, expires_at }
//   GET  /v1/btc/swap/<id>             -> { swap, state }
//
// Its configuration, under the maker's own: "btc": { "rpc": "/…/lightning-rpc" (its node's socket),
//   "keep_sats": "100000" (what its channels keep), "invoice_seconds": 3600, "max_route_fee_sats":
//   "1000" (the most it pays to route a payment to a wallet's node),
//   "unfinal_max_sats": "0", "unfinal_total_sats": "0", "unfinal_window_seconds": 7200 (see below),
//   "step_seconds": 2 (how often, between the maker's upkeep passes, a purchase the operator has
//   accepted is paid within those caps, and a payment begun is followed), "htlc2": true (false: the
//   desk never locks straight to a wallet, only through the operator),
//   "pairs": [ { "give": "BTC", "want": "<hex>", "rate_num", "rate_den", "min_give" },
//              { "give": "<hex>", "want": "BTC", … } ] } — or "price": true with the maker's price
// feed, its "assets" naming "BTC" too. Swaps are kept in the store directory (btc-swaps.json), so a
// restart follows every one it began.
//
// Paying before the asset is the desk's for good is its owner's own risk choice, off unless
// configured. A BTC purchase of at most `unfinal_max_sats` is paid as soon as the operator holds
// the wallet's payment for the desk (the desk's receive `issuing`: the operator accepted it and
// makes the desk's leaf in its next round), while the operator's hold outlasts the BTC payment's
// route, and while the BTC so paid ahead stays within `unfinal_total_sats` (a payment counts for
// `unfinal_window_seconds` after it). Should the operator never make that leaf, or its round be
// voided, the desk has paid BTC for nothing and bears it, within those caps; anchoring is
// untouched. Above either cap, or at 0 (the default, and what a third-party desk starts with),
// the desk pays once the leaf it received is held for good (its round made and final), as before.
import { readFileSync, writeFileSync, existsSync, renameSync } from 'node:fs'
import { randomBytes, createHash } from 'node:crypto'
import { join } from 'node:path'
import { clnRpc, clnBitcoinWallet } from '../cln-rpc.mjs'
import { needSeconds, EXTRA_BLOCKS, INVOICE_LEFT_SECONDS, LOCK_PAY_SLACK_SECONDS } from '../../user-trade-btc.js'
import { perAsset, ladderOf, slicesOf, ladderQuotes, walkWant } from './leaf-maker-ladder.mjs'

const big = (v) => { try { return BigInt(v ?? 0) } catch { return 0n } }
const ceilDiv = (a, b) => (a + b - 1n) / b
const HEX = /^[0-9a-f]{64}$/
const OPEN = new Set(['offered', 'awaiting_hold', 'locking', 'locked', 'settled', 'paying', 'claiming'])
// Hold-invoice BTC purchase defaults: the BOLT11 final CLTV delta (well inside the Bitcoin ark's
// send delta), the minimum incoming HTLC CLTV margin required before the desk locks its asset, and
// the minimum remaining CLTV margin required before the desk reveals the preimage to settle.
export const HOLD_CLTV_DEFAULT = 36
export const HOLD_MIN_CLTV_MARGIN = 18
export const HOLD_SETTLE_MIN_CLTV_MARGIN = 6
// How long a payment the maker began may go unrecorded by its library before the swap is offered
// again, so the wallet's next lock pays it.
const LOCKING_SECONDS = 120
// How long an invoice of the desk's runs (`invoice_seconds` overrides it): long enough for the
// usual wait for the asset to be final. A new invoice under the same hash is made only within one
// such lifetime of the offer (`reinvoice`); after that the price is no longer held.
const INVOICE_SECONDS = 4 * 3600
// After a BTC payment to a wallet failed, how long the desk waits before it pays again.
const PAY_AGAIN_MS = 30000
// What a node answers when the invoice paid is not its own, or no longer open.
const UNKNOWN_INVOICE = /incorrect_or_unknown_payment_details|doesn't know invoice/
// A lock straight to a wallet times out this long after the earliest the wallet takes (its
// request's `min_timeout`), as the library's own swap does: the wallet's lock is then held even
// if the maker's lock lands a while after it was asked.
export const LOCK_SPARE_SECONDS = 3600
// The furthest `min_timeout` the desk will lock to, measured from now. A wallet's lockMinTimeout
// (user-trade-btc.js) is its chain median, the route it pays (a long one is 60 blocks), its exit
// delay, twice the operator's unroll, ten minutes and the pay slack. An exit delay is a count of
// 512-second units: a wallet takes 36 to 48 hours, which is 254 to 338 units, not 36 units. The
// chain's median may sit two hours ahead of this clock. The ceiling is the long route, the 48
// hour exit, the operator's hour of unroll taken twice, and that skew. A normal swap lands inside
// it. One past it is refused, so a taker cannot choose a lock of many days.
const UNIT_SECONDS = 512
const LOCK_ROUTE_CLTV = 60
const LOCK_EXIT_HOURS = 48
const LOCK_EXIT_UNITS = Math.ceil(LOCK_EXIT_HOURS * 3600 / UNIT_SECONDS)
const LOCK_UNROLL_SECONDS = 3600
const LOCK_CLOCK_SKEW_SECONDS = 2 * 3600
export function latestLockMinTimeout (nowSeconds = Date.now() / 1000) {
  const now = Math.floor(Number(nowSeconds))
  return now + LOCK_CLOCK_SKEW_SECONDS + needSeconds(LOCK_ROUTE_CLTV) + LOCK_EXIT_UNITS * UNIT_SECONDS + 2 * LOCK_UNROLL_SECONDS + 600 + LOCK_PAY_SLACK_SECONDS
}

// Whether the operator, by its `info`, co-signs locks between two holders (`htlc-2`).
export function operatorLocks (info) {
  const l = info && info.templates && info.templates.list
  return Array.isArray(l) && l.includes('htlc-2')
}

// Whether `req` is a lock request for swap `s` (the maker's hash, asset and amount), with an
// earliest timeout the desk will hold coins for: the reason when not. `nowSeconds` is the desk's
// clock, so a test can pin the bound.
export function lockRequestRefusal (req, s, nowSeconds = Date.now() / 1000) {
  if (!req || typeof req !== 'object' || req.kind !== 'arca-lock-request') return 'the lock request is not one'
  if (req.payment_hash !== s.hash || req.asset !== s.give_asset || String(req.value) !== String(s.give)) return 'the lock request is not for this swap'
  const min = Number(req.min_timeout)
  if (!(Number.isFinite(min) && min > 0)) return 'the lock request names no earliest timeout'
  if (min > latestLockMinTimeout(nowSeconds)) return 'the lock request asks to hold the coins past the time this trade can take'
  return null
}

// Whether a swap's BTC (`s.give` sat) may be paid before the asset received for it is final, under
// the desk's caps `b` (unfinal_max_sats per swap, unfinal_total_sats in all, a payment counting for
// unfinal_window_seconds), given the desk's swaps: both caps at 0 (the default) never.
export function mayPayUnfinal (b, swaps, s, now) {
  const per = big(b.unfinal_max_sats ?? 0), total = big(b.unfinal_total_sats ?? 0)
  if (per <= 0n || big(s.give) > per) return false
  const windowMs = Number(b.unfinal_window_seconds ?? 7200) * 1000
  let exposed = 0n
  for (const x of swaps) if (x !== s && x.unfinal && x.state !== 'void' && now - (x.unfinal_at || 0) < windowMs) exposed += big(x.give)
  return exposed + big(s.give) <= total
}

export function checkBtcConfig (b) {
  if (!b) return null
  if (!b.rpc) throw new Error('the BTC desk names no node socket (btc.rpc)')
  for (const key of ['max_open_locks_per_source', 'max_open_locks_total']) {
    if (b[key] != null && (!Number.isSafeInteger(b[key]) || b[key] < 1)) throw new Error(`btc.${key} must be a positive integer`)
  }
  if (b.max_open_lock_share != null && !(Number.isFinite(b.max_open_lock_share) && b.max_open_lock_share > 0 && b.max_open_lock_share < 1)) throw new Error('btc.max_open_lock_share must be between 0 and 1')
  for (const key of ['hold_invoice', 'allow_v1_unheld']) {
    if (b[key] != null && typeof b[key] !== 'boolean') throw new Error(`btc.${key} must be a boolean`)
  }
  for (const key of ['hold_cltv', 'hold_min_cltv_margin', 'hold_settle_min_cltv_margin', 'hold_invoice_seconds']) {
    if (b[key] != null && (!Number.isSafeInteger(b[key]) || b[key] < 1)) throw new Error(`btc.${key} must be a positive integer`)
  }
  const holdCltv = b.hold_cltv ?? HOLD_CLTV_DEFAULT
  const holdMinMargin = b.hold_min_cltv_margin ?? HOLD_MIN_CLTV_MARGIN
  const holdSettleMargin = b.hold_settle_min_cltv_margin ?? HOLD_SETTLE_MIN_CLTV_MARGIN
  if (holdMinMargin > holdCltv) throw new Error('btc.hold_min_cltv_margin must not exceed btc.hold_cltv')
  if (holdSettleMargin > holdMinMargin) throw new Error('btc.hold_settle_min_cltv_margin must not exceed btc.hold_min_cltv_margin')
  for (const p of b.pairs || []) {
    if (!((p.give === 'BTC' && HEX.test(p.want)) || (p.want === 'BTC' && HEX.test(p.give)))) throw new Error('a BTC pair names BTC and one asset id')
    if (!p.price && !(big(p.rate_num) > 0n && big(p.rate_den) > 0n)) throw new Error('a BTC pair\'s rate is two positive integers, or "price": true')
  }
  return b
}

// `lookup(hash)`, when given: the operator's own answer on the payment into its tree under `hash`
// (its `lightning_receive_status`), read without the library, for `stepNow`.
// `onPaid(swap, answer)`, when given: told of each payment the desk made from the maker's coins (the
// library's lightning_pay answer, which names the coins it spent and its change), so the maker's
// book leaves those coins out before it reads its coins again.
// `opInfo()`, when given: the operator's `info` as last read (null while unread), which says
// whether it co-signs locks. `postOp(path, body)`, when given: a POST to the operator, for the
// preimage of a lock the desk made (`/v1/lock_preimage`, which anyone may post).
export async function btcDesk ({ cfg, cmd, log, liveRates, onTrade, lookup, onPaid = null, opInfo = null, postOp = null, now = () => Date.now() }) {
  const b = checkBtcConfig(cfg.btc)
  if (!b) return null
  const lockingMs = Number(b.locking_seconds ?? LOCKING_SECONDS) * 1000
  // Whether the desk locks straight to a wallet that asks it to, now.
  const locksStraight = () => b.htlc2 !== false && !!opInfo && operatorLocks(opInfo())
  // What the library holds of the desk's own under `hash`, read now: { ok: true, lock, pay } (its
  // lock as payer, from `locks`, and its payment through the operator, from `lightning_payments`,
  // each null when there is none), or { ok: false } when either could not be read. Only a read that
  // succeeded says something is not there: an unreadable library proves nothing.
  const heldUnder = async (hash) => {
    try {
      // A taker waits on these, so they go first: behind the library's hold after a quote, each
      // would wait its turn (seconds) before the lock.
      const locks = await cmd('locks', {}, true)
      const pays = await cmd('lightning_payments', {}, true)
      if (!Array.isArray(locks) || !pays || typeof pays !== 'object') return { ok: false }
      return { ok: true, lock: locks.find((l) => l && l.role === 'payer' && l.hash === hash) || null, pay: pays[hash] || null }
    } catch (e) { log('btc: the library could not be read:', e.message); return { ok: false } }
  }
  const node = clnBitcoinWallet(clnRpc(b.rpc))
  if (b.hold_invoice === true) {
    try {
      await node.holdInvoiceLookup('00'.repeat(32))
    } catch (e) {
      throw new Error(`btc.hold_invoice is enabled, but holdinvoice-seq RPC is unavailable: ${e && e.message}`)
    }
  }
  const file = join(cfg.store_dir, 'btc-swaps.json')
  const swaps = new Map(existsSync(file) ? Object.entries(JSON.parse(readFileSync(file, 'utf8'))) : [])
  const save = () => { writeFileSync(file + '.tmp', JSON.stringify(Object.fromEntries(swaps), null, 1)); renameSync(file + '.tmp', file) }
  let sats = 0n, inbound = null
  const refreshBalance = async () => {
    try { sats = await node.balance() } catch (e) { log('btc balance:', e.message) }
    try { if (node.receivable) inbound = await node.receivable() } catch (e) { log('btc receivable:', e.message) }
  }
  await refreshBalance()

  // The operator caps what payments into its tree may hold, not yet claimed, in each asset (a
  // share of its pool), and publishes no figure for it: the maker reads it from the operator's
  // refusal, and gives no more BTC than the asset it would receive fits. A probe asks for far more
  // than any cap; the refusal keeps nothing (the library forgets a refused receive).
  const caps = new Map()   // asset -> { headroom, at }
  const capOf = (msg) => { const m = /is (\d+) \(\d+ ppm of its pool of \d+\): (\d+) is held/.exec(String(msg)); return m ? big(m[1]) - big(m[2]) : null }
  async function probeCaps () {
    for (const a of new Set((b.pairs || []).filter((p) => p.give === 'BTC').map((p) => p.want))) {
      const probe = Array.from({ length: 32 }, () => Math.floor(Math.random() * 256).toString(16).padStart(2, '0')).join('')
      try { await cmd('lightning_receive', { asset: a, amount: '1000000000000000', hash: probe }); log('btc: the operator took a probe receive') } catch (e) {
        const h = capOf(e.message)
        if (h != null) caps.set(a, { headroom: h, at: Date.now() })
      }
    }
  }
  let probedAt = 0

  const pairOf = (give, want) => {
    const p = (b.pairs || []).find((x) => x.give === give && x.want === want)
    if (!p) return null
    if (!p.price) return p
    const r = liveRates().get(give + ':' + want)
    return r ? { ...p, ...r } : null
  }
  // An offered (or awaiting-hold) swap still holds its price until its offer expires, unless the
  // desk already took a payment or accepted a held BTC HTLC for it.
  const holdsPrice = (s) => (s.state !== 'offered' && s.state !== 'awaiting_hold') || s.accepted || s.hold_accepted || !(now() > s.expires)
  // What open swaps hold: sats the maker owes, atoms it has offered.
  const reserved = () => {
    const out = new Map()
    for (const s of swaps.values()) {
      if (!OPEN.has(s.state) || !holdsPrice(s)) continue
      if (s.give_asset === 'BTC' && ['offered', 'paying'].includes(s.state)) out.set('BTC', (out.get('BTC') || 0n) + big(s.give))
      if (s.give_asset !== 'BTC' && ['offered', 'awaiting_hold', 'locking'].includes(s.state)) out.set(s.give_asset, (out.get(s.give_asset) || 0n) + big(s.give))
    }
    return out
  }
  // Offers nobody took, past their price: the coins come back. A payment the desk already took
  // (`accepted`) is left for step, which pays it or records that it failed.
  function lapseOffered () {
    let changed = false, expiredHold = false
    for (const s of swaps.values()) {
      if (s.state === 'awaiting_hold' && !s.hold_accepted && now() > s.expires) {
        expiredHold = true
        continue
      }
      if (s.state !== 'offered' || s.accepted || !(now() > s.expires)) continue
      s.state = 'lapsed'
      changed = true
      if (s.give_asset !== 'BTC') (s.mode === 'hold' ? node.holdInvoiceCancel(s.hash) : node.cancelInvoice(s.hash)).catch(() => {})
    }
    if (changed) save()
    if (expiredHold) stepNow().catch((e) => log('btc:', e.message))
  }
  // Open swaps in one direction: the desk gives BTC, or the desk wants BTC. An offer past its
  // price is not one of them. The two directions do not share a count.
  function openReservations (givingBtc) {
    const out = []
    for (const s of swaps.values()) {
      if (!OPEN.has(s.state) || !holdsPrice(s)) continue
      if (givingBtc ? s.give_asset === 'BTC' : s.want_asset === 'BTC') out.push(s)
    }
    return out
  }
  // The same unpaid-reservation caps in either direction. The inventory share applies only when
  // the desk gives an asset (its coins); BTC it gives is already bounded by its balance.
  function reservationRefusal (givingBtc, source, give, spendable, margin, asset) {
    lapseOffered()
    const open = openReservations(givingBtc)
    const src = source || 'unknown'
    if (open.filter((s) => (s.source || 'unknown') === src).length >= (b.max_open_locks_per_source ?? 2)) return [429, { error: 'unpaid lock limit reached for this source' }]
    if (open.length >= (b.max_open_locks_total ?? 32)) return [429, { error: 'total unpaid lock limit reached' }]
    if (!givingBtc && give > remainingLockShare(asset, spendable, margin)) return [429, { error: 'unpaid locks would exceed the desk inventory share' }]
    return null
  }

  // Locked coins have left spendable; offered, awaiting_hold and locking coins are still in it.
  function remainingLockShare (asset, spendable, margin) {
    let held = 0n, lockedOut = 0n
    for (const s of swaps.values()) {
      if (s.want_asset !== 'BTC' || s.give_asset !== asset || !OPEN.has(s.state) || !holdsPrice(s)) continue
      held += big(s.give)
      if (s.state === 'locked' || s.state === 'claiming' || s.state === 'settled') lockedOut += big(s.give)
    }
    const inventory = (spendable.get(asset) || 0n) + lockedOut - big(perAsset(margin, asset, 0))
    const share = BigInt(Math.floor((b.max_open_lock_share ?? 0.5) * 1000000))
    return inventory * share / 1000000n - held
  }

  // A pair's ladder now (leaf-maker-ladder.mjs): what the desk can give of it, in slices.
  function slicesFor (p0, spendable, margin, held = reserved()) {
    const p = pairOf(p0.give, p0.want)
    if (!p) return null
    let have = p.give === 'BTC' ? sats - big(b.keep_sats ?? 100000) - (held.get('BTC') || 0n)
      : (spendable.get(p.give) || 0n) - (held.get(p.give) || 0n) - big(perAsset(margin, p.give, 0))
    // BTC given only for as much of the asset as the operator's cap lets the maker receive, at the
    // ladder's worst rate.
    const lad = ladderOf(p0, cfg)
    // the ladder's worst rate, as an exact fraction: want atoms per give atom = wNum / wDen
    const wNum = big(p.rate_num) * BigInt(10000 + lad.stepBps * (lad.levels - 1)), wDen = big(p.rate_den) * 10000n
    const cap = p.give === 'BTC' ? caps.get(p.want) : null
    if (cap) {
      const fits = (cap.headroom * 9n / 10n) * wDen / wNum
      if (fits < have) have = fits
    }
    // An asset given for BTC only for as much as the maker's channels can be paid, less what open
    // swaps will pay it: a quote past that would ask a wallet for a payment the node cannot take.
    if (p.want === 'BTC' && inbound != null) {
      const owed = [...swaps.values()].filter((s) => OPEN.has(s.state) && holdsPrice(s) && s.want_asset === 'BTC' && s.state !== 'settled').reduce((n, s) => n + big(s.want), 0n)
      const room = inbound * 9n / 10n - owed
      const fits = room > 0n ? room * wDen / wNum : 0n
      if (fits < have) have = fits
    }
    if (p.want === 'BTC') {
      const remaining = remainingLockShare(p.give, spendable, margin)
      if (remaining < have) have = remaining
    }
    const min = big(p.min_give || 1)
    const slices = slicesOf(p, have, min, lad)
    return slices.length ? { slices, min, pair: p } : null
  }

  function quotes (spendable, margin) {
    lapseOffered()
    const held = reserved(), out = []
    for (const p0 of b.pairs || []) {
      const sl = slicesFor(p0, spendable, margin, held)
      if (sl) out.push(...ladderQuotes(p0.give, p0.want, sl.slices, sl.min))
    }
    return out
  }

  async function firm (body, spendable, margin, source) {
    const p0 = (b.pairs || []).find((x) => x.give === body.give_asset && x.want === body.want_asset)
    const p = p0 ? pairOf(p0.give, p0.want) : null
    if (!p) return [404, { error: 'the maker quotes no such pair' }]
    const give = big(body.give)
    // Offers reserve capacity before a buyer asks for a lock, in either direction. Count locked
    // coins too, until settlement or a confirmed refund releases them.
    const capped = reservationRefusal(p.give === 'BTC', source, give, spendable, margin, p.give)
    if (capped) return capped
    const sl = slicesFor(p0, spendable, margin)
    const w = sl && give >= sl.min ? walkWant(sl.slices, give) : null
    if (!w) return [409, { error: 'the maker does not hold that much now', quote: sl ? ladderQuotes(p0.give, p0.want, sl.slices, sl.min).pop() : null }]
    const want = w.want
    const id = `btc-${Date.now()}-${Math.random().toString(16).slice(2, 10)}`
    const ttl = (cfg.offer_ttl_seconds ?? 300)
    if (p.give === 'BTC') {
      // The wallet's invoice: for exactly what is given, with time to run.
      const d = await node.decode(String(body.invoice || ''))
      if (d.sats !== give) return [409, { error: `the invoice asks ${d.sats} sat, not ${give}` }]
      if (d.expires_at - Date.now() / 1000 < ttl + 1800) return [409, { error: 'the invoice expires too soon' }]
      // The route to the wallet's node, its fee the maker's to pay and its whole lock what the
      // maker's leaf must outlast (a hosted node is reached through its service's node).
      let rt
      try { rt = await node.payRoute(String(body.invoice)) } catch (e) { return [409, { error: 'no route to the invoice\'s node now' }] }
      if (big(rt.fee) > big(b.max_route_fee_sats ?? 1000)) return [409, { error: `the route to the invoice's node costs ${rt.fee} sat, more than the maker pays` }]
      let r
      try { r = await cmd('lightning_receive', { asset: p.want, amount: String(want), hash: d.payment_hash, description: 'trade' }, true) }
      catch (e) { const h = capOf(e.message); if (h != null) caps.set(p.want, { headroom: h, at: Date.now() }); throw e }
      const s = { swap: id, give_asset: 'BTC', want_asset: p.want, give: String(give), want: String(want), hash: d.payment_hash, invoice_btc: body.invoice,
        min_final_cltv: d.min_final_cltv, route_delay: rt.delay, route_fee: String(rt.fee), invoice_x: r.invoice, source: source || 'unknown', state: 'offered', at: Date.now(), expires: Date.now() + ttl * 1000 }
      swaps.set(id, s); save()
      log('btc firm', id, 'gives', String(give), 'sat for', String(want), p.want.slice(0, 8))
      return [200, { swap: id, invoice: r.invoice, give: String(give), want: String(want), expires_at: Math.floor(s.expires / 1000) }]
    }
    // Buying an asset for BTC: hold-first mode when requested and enabled on the desk, else v1
    // unheld mode (unless disabled via btc.allow_v1_unheld: false).
    const wantHold = body.hold === true
    if (wantHold && b.hold_invoice === true) {
      const ownPreimage = randomBytes(32).toString('hex')
      const H = createHash('sha256').update(Buffer.from(ownPreimage, 'hex')).digest('hex')
      const holdCltv = Number(b.hold_cltv ?? HOLD_CLTV_DEFAULT)
      const holdExpiry = b.hold_invoice_seconds != null ? Math.max(60, Number(b.hold_invoice_seconds)) : Math.max(ttl + 60, 180)
      await node.holdInvoice({ paymentHash: H, sats: want, description: 'trade', cltv: holdCltv })
      let inv
      try {
        inv = await node.mintHoldBolt11({ paymentHash: H, sats: want, description: 'trade', expiry: holdExpiry, cltv: holdCltv })
        if (inv.payment_hash !== H) throw new Error('minted hold invoice hash mismatch')
      } catch (e) {
        node.holdInvoiceCancel(H).catch(() => {})
        throw e
      }
      const tNow = now()
      const s = {
        swap: id, mode: 'hold', give_asset: p.give, want_asset: 'BTC',
        give: String(give), want: String(want), hash: H, invoice_btc: inv.invoice, own_preimage: ownPreimage,
        source: source || 'unknown', state: 'offered', at: tNow, expires: tNow + ttl * 1000,
      }
      swaps.set(id, s); save()
      log('btc firm (hold)', id, 'gives', String(give), p.give.slice(0, 8), 'for', String(want), 'sat')
      return [200, { swap: id, invoice: inv.invoice, give: String(give), want: String(want), expires_at: Math.floor(s.expires / 1000),
        lock: locksStraight() ? ['htlc-2'] : [], hold: true }]
    }
    if (b.allow_v1_unheld === false) {
      if (wantHold) return [409, { error: 'hold-invoice BTC purchases are not enabled on this desk and unheld purchases are disabled' }]
      return [426, { error: 'unheld BTC purchases are disabled on this desk; use hold-invoice mode (hold: true)' }]
    }
    // Under a preimage the desk keeps, so a wallet whose trade waited longer than the invoice runs
    // (its asset final only after Bitcoin blocks) is given a new invoice under the same hash.
    const ownPreimage = randomBytes(32).toString('hex')
    const inv = await node.invoice({ sats: want, description: 'trade', expiry: b.invoice_seconds ?? INVOICE_SECONDS, preimage: ownPreimage })
    const s = { swap: id, give_asset: p.give, want_asset: 'BTC', give: String(give), want: String(want), hash: inv.payment_hash, invoice_btc: inv.invoice, own_preimage: ownPreimage,
      source, state: 'offered', at: Date.now(), expires: Date.now() + ttl * 1000 }
    swaps.set(id, s); save()
    log('btc firm', id, 'gives', String(give), p.give.slice(0, 8), 'for', String(want), 'sat')
    return [200, { swap: id, invoice: inv.invoice, give: String(give), want: String(want), expires_at: Math.floor(s.expires / 1000),
      lock: locksStraight() ? ['htlc-2'] : [] }]
  }

  // Whether the library's record `h` (heldUnder) shows nothing of the desk's standing under the
  // hash: read, with no lock of its but one refused before anything was locked, and no payment
  // through the operator but one whose coin came back. A lock asked and not answered, or a payment
  // not refused, can still land (the library posts it again at its sync): a second lock, or a
  // payment by the other leg, would give the asset twice.
  const nothingStands = (h) => h.ok && (!h.lock || h.lock.state === 'refused') && (!h.pay || h.pay.state === 'returned')

  // Whether a swap 'locking' past the window may be offered again: only once the library says
  // nothing of the desk's stands under its hash.
  async function mayOfferAgain (s) {
    return nothingStands(await heldUnder(s.hash))
  }

  // The wallet's asset under the maker's hash: locked straight to the wallet when it asks and the
  // operator co-signs locks, else its receive paid from the maker's leaves, on the terms read.
  // In hold-first mode (`s.mode === 'hold'`), validates and persists the receive / lock request and
  // waits for the buyer's BTC HTLC to arrive held before locking any asset.
  async function lock (body) {
    const s = swaps.get(String(body.swap || ''))
    if (!s || s.give_asset === 'BTC') return [404, { error: 'no such swap' }]
    if (s.mode === 'hold') return lockHold(s, body)
    // A payment begun and not recorded within LOCKING_SECONDS is offered again (tick), and a lock
    // asked while one is under way answers its state: the swap is paid once.
    if (s.state === 'locking' && Date.now() - (s.locking_at || 0) > lockingMs && await mayOfferAgain(s)) { s.state = 'offered'; s.leg = null }
    if (s.state === 'released' || s.state === 'lapsed') return [409, { error: 'the offer is no longer available', state: s.state }]
    if (s.state !== 'offered') return [200, { swap: s.swap, state: s.state, leg: s.leg || null }]
    if (Date.now() > s.expires) return [409, { error: 'the offer lapsed' }]
    // Each leg only while nothing of the other stands under the hash, read from the library now: a
    // payment through the operator left standing by an attempt that got no answer, or a lock, is
    // the swap's leg already.
    const h = await heldUnder(s.hash)
    if (s.state === 'locking' || s.state === 'locked') return [200, { swap: s.swap, state: s.state, leg: s.leg || null }]
    if (s.state !== 'offered' || Date.now() > s.expires) return [409, { error: 'the offer is no longer available', state: s.state }]
    if (!h.ok) return [503, { error: 'the desk cannot read its library now; ask again', swap: s.swap, state: s.state }]
    if (h.lock && h.lock.state !== 'refused') { s.state = h.lock.state === 'locking' ? 'locking' : 'locked'; s.leg = 'htlc-2'; s.locking_at = Date.now(); save(); return [200, { swap: s.swap, state: s.state, leg: s.leg }] }
    if (h.pay && h.pay.state !== 'returned') { s.state = 'locked'; s.leg = 'htlc-1'; save(); return [200, { swap: s.swap, state: s.state, leg: s.leg }] }
    if (body.lock && locksStraight() && !s.straight_refused) {
      const r = await lockStraight(s, body.lock)
      if (r) return r
    }
    if (!body.invoice) return [409, { error: 'the desk does not lock straight to the wallet now, and the wallet sent no invoice to pay' }]
    // The maker's own coins can move between its quote and its payment (a board, a settle, another
    // swap): the payment is then quoted again, for the same invoice, and made on the new quote.
    // The swap is 'locking' while the library pays, and 'locked' only once it has: a payment that
    // never completes (no coin free to spend it) cannot leave the swap 'locked' and unpaid.
    // Each attempt carries its own token: a call that returns or fails after a later attempt took
    // over changes nothing.
    if (s.state === 'locking' || s.state === 'locked') return [200, { swap: s.swap, state: s.state, leg: s.leg || null }]
    if (s.state !== 'offered' || Date.now() > s.expires) return [409, { error: 'the offer is no longer available', state: s.state }]
    const attempt = Date.now() + ':' + Math.random().toString(16).slice(2, 8)
    s.state = 'locking'; s.locking_at = Date.now(); s.attempt = attempt; s.invoice_x = body.invoice; s.leg = 'htlc-1'; save()
    const mine = () => s.attempt === attempt && s.state === 'locking'
    const back = () => { if (mine()) { s.state = 'offered'; save() } }
    let paid = null
    for (let i = 0; ; i++) {
      let q
      try { q = await cmd('lightning_pay_quote', { invoice: String(body.invoice || ''), asset: s.give_asset }, true) } catch (e) { back(); throw e }
      if (q.payment_hash !== s.hash || q.asset !== s.give_asset || q.amount !== s.give) { back(); return [409, { error: 'the invoice is not for this swap' }] }
      if (!mine()) return [200, { swap: s.swap, state: s.state }]
      try {
        paid = await cmd('lightning_pay', { invoice: body.invoice, asset: s.give_asset, shown: q }, true)
        if (onPaid) { try { onPaid(s, paid) } catch {} }
        break
      } catch (e) {
        if (i < 2 && /changed since it was shown/.test(String(e.message)) && mine()) continue
        // Offered again only when the library recorded no payment: one it recorded stands (no answer,
        // or an answer it did not accept after the operator co-signed), and is posted again by its
        // sync; and an unreadable library proves nothing. The swap stays 'locking' then.
        if (nothingStands(await heldUnder(s.hash))) back()
        else log('btc swap', s.swap, 'the payment through the operator may stand:', e.message, '- the swap stays locking')
        throw e
      }
    }
    if (mine() || s.state === 'offered') { s.state = 'locked'; save() }
    // The coins the library chose to pay it from, and its change: which coin a lock takes decides
    // what of the maker's is out of round after it.
    log('btc locked', s.swap, String(s.give), s.give_asset.slice(0, 8), 'through the operator (htlc-1) from', ((paid && paid.inputs) || []).map((l) => String(l).slice(0, 12)).join(',') || '?', 'change', (paid && paid.change) || '0')
    return [200, { swap: s.swap, state: s.state, leg: s.leg }]
  }

  // The lock straight to the wallet (`lock_to`), its timeout an hour past the earliest the wallet
  // takes. -> the answer, or null when the library refused it before signing anything (the swap
  // then locks through the operator, as the library's own swap does).
  async function lockStraight (s, req) {
    const why = lockRequestRefusal(req, s)
    if (why) return [409, { error: why }]
    const timeout = Number(req.min_timeout) + LOCK_SPARE_SECONDS
    const attempt = Date.now() + ':' + Math.random().toString(16).slice(2, 8)
    s.state = 'locking'; s.locking_at = Date.now(); s.attempt = attempt; s.leg = 'htlc-2'; s.lock_timeout = timeout; save()
    let l
    try { l = await cmd('lock_to', { request: req, timeout }, true) } catch (e) {
      // Asked and not answered: the library's record stands, and its sync posts the transfer again;
      // nothing else is locked meanwhile. Refused, or never recorded: nothing was signed. An
      // unreadable library proves neither: the swap stays 'locking' on this leg, and is read again.
      const h = await heldUnder(s.hash)
      if (!nothingStands(h)) { log('btc swap', s.swap, h.ok ? 'the lock is asked and not answered yet:' : 'the lock may stand (the library could not be read):', e.message); return [200, { swap: s.swap, state: s.state, leg: s.leg }] }
      log('btc swap', s.swap, 'not locking straight to the wallet:', e.message, '- locking through the operator')
      s.straight_refused = String(e.message || e); s.state = 'offered'; s.leg = null; save()
      return null
    }
    if (onPaid) { try { onPaid(s, l) } catch {} }
    if (s.attempt === attempt && s.state === 'locking') { s.state = 'locked'; s.lock_leaf = l && l.leaf_id; save() }
    log('btc locked', s.swap, String(s.give), s.give_asset.slice(0, 8), 'straight to the wallet (htlc-2) until median time', timeout, 'from',
      ((l && l.inputs) || []).map((x) => String(x).slice(0, 12)).join(',') || '?', 'change', (l && l.change) || '0')
    return [200, { swap: s.swap, state: s.state, leg: s.leg }]
  }

  // A new invoice for a swap the desk has locked, under the same hash and for the same amount, when
  // the one the wallet holds runs out within half an hour: the wallet pays only once the asset it
  // receives is final, which can take longer than an invoice runs.
  async function reinvoice (body) {
    const s = swaps.get(String(body.swap || ''))
    if (!s || s.give_asset === 'BTC') return [404, { error: 'no such swap' }]
    if (s.mode === 'hold') return [409, { error: 'a hold swap invoice cannot be renewed', state: s.state }]
    if (!s.own_preimage) return [409, { error: 'this swap\'s invoice cannot be renewed: it was made before the desk kept its preimages', state: s.state }]
    if (s.state !== 'locked') return [409, { error: `the swap is ${s.state}`, state: s.state }]
    const d = await node.decode(s.invoice_btc)
    if (d.expires_at - now() / 1000 > 1800) return [200, { swap: s.swap, invoice: s.invoice_btc, expires_at: d.expires_at }]
    // One invoice lifetime from the offer. The first renewal, asked while the original invoice is
    // inside its last half hour, still falls in this window. A later one would keep the old price.
    // The status call and the drop are awaited, so the window is read again after each of them and
    // immediately before a replacement is asked: past it, nothing new is minted. An invoice that
    // can still be paid is left as it is.
    const life = Number(b.invoice_seconds ?? INVOICE_SECONDS)
    const heldUntil = Math.floor(Number(s.at) / 1000) + life
    const priceHeld = () => now() / 1000 <= heldUntil
    const current = () => [200, { swap: s.swap, invoice: s.invoice_btc, expires_at: d.expires_at }]
    const lapsed = () => [409, { error: 'the price is no longer held', state: s.state }]
    if (!priceHeld()) return lapsed()
    const st = await node.invoiceStatus(s.hash)
    if (st.status === 'paid') return [409, { error: 'the invoice is paid', state: s.state }]
    if (!priceHeld()) return d.expires_at - now() / 1000 > 0 ? current() : lapsed()
    await node.dropUnpaidInvoice(s.hash)
    if (!priceHeld()) return lapsed()
    const inv = await node.invoice({ sats: big(s.want), description: 'trade', expiry: b.invoice_seconds ?? INVOICE_SECONDS, preimage: s.own_preimage })
    if (inv.payment_hash !== s.hash) return [500, { error: 'the new invoice is under another hash' }]
    s.invoice_btc = inv.invoice; save()
    log('btc reinvoice', s.swap, 'runs to', inv.expires_at)
    return [200, { swap: s.swap, invoice: inv.invoice, expires_at: inv.expires_at }]
  }

  async function release (body) {
    const s = swaps.get(String(body.swap || ''))
    if (!s) return [404, { error: 'no such swap' }]
    if (s.mode === 'hold') {
      return inTurn(async () => {
        if (s.state === 'offered' || s.state === 'awaiting_hold') {
          const ok = await cancelHoldAndMark(s, 'released by client', 'released')
          if (!ok && s.state === 'awaiting_hold') {
            s.hold_cancel_reason = 'released by client'
            s.hold_cancel_state = 'released'
            save()
          }
        }
        return [200, { swap: s.swap, state: s.state }]
      })
    }
    if (s.state === 'offered') {
      s.state = 'released'; save()
      if (s.give_asset !== 'BTC') node.cancelInvoice(s.hash).catch(() => {})
    }
    return [200, { swap: s.swap, state: s.state }]
  }

  // `tick` and `stepNow` take turns: each moves the same swaps on.
  let turn = Promise.resolve(), stepping = null, stepQueued = false
  const inTurn = (fn) => { const t = turn.then(fn, fn); turn = t.catch(() => {}); return t }

  // Hold-first mode (`s.mode === 'hold'`): validates the buyer's Sequentia receive / lock request
  // and moves the swap to `awaiting_hold` without locking any asset yet.
  async function lockHold (s, body) {
    if (s.state === 'released' || s.state === 'lapsed' || s.state === 'void') return [409, { error: 'the offer is no longer available', state: s.state }]
    if (['awaiting_hold', 'locking', 'locked', 'settled', 'done'].includes(s.state)) return [200, { swap: s.swap, state: s.state, leg: s.leg || null }]
    if (s.state !== 'offered') return [409, { error: 'the offer is no longer available', state: s.state }]
    if (now() > s.expires) {
      await inTurn(async () => { if (s.state === 'offered') await cancelHoldAndMark(s, 'offer expired before lock', 'lapsed') })
      return [409, { error: 'the offer lapsed', state: s.state }]
    }
    let hasStraight = !!(body.lock && locksStraight())
    let straightRefused = null
    if (hasStraight) {
      const why = lockRequestRefusal(body.lock, s, now() / 1000)
      if (why) {
        // If a wallet (e.g. a Bitcoin ark wallet with a longer send+exit hold) asks for a straight
        // lock timeout past the desk's htlc-2 bound and also sends a valid htlc-1 receive invoice,
        // decline htlc-2 and fall back cleanly to the operator leg. Any malformed or mismatched lock
        // request, or one with no invoice fallback, is refused with 409.
        if (body.invoice && /past the time this trade can take/.test(why)) {
          hasStraight = false
          straightRefused = why
        } else {
          return [409, { error: why }]
        }
      }
    }
    if (!body.invoice && !hasStraight) return [409, { error: 'the desk does not lock straight to the wallet now, and the wallet sent no invoice to pay' }]
    if (body.invoice) {
      const q = await cmd('lightning_pay_quote', { invoice: String(body.invoice), asset: s.give_asset }, true)
      if (q.payment_hash !== s.hash || q.asset !== s.give_asset || String(q.amount) !== String(s.give)) {
        return [409, { error: 'the invoice is not for this swap' }]
      }
    }
    // Serialize the final state re-check and transition into `awaiting_hold` with `inTurn` so
    // `lockHold` cannot race with `stepHold` or `release` cancelling/lapsing the hold.
    const outcome = await inTurn(() => {
      if (['awaiting_hold', 'locking', 'locked', 'settled', 'done'].includes(s.state)) {
        return { entered: false, res: [200, { swap: s.swap, state: s.state, leg: s.leg || null }] }
      }
      if (s.state !== 'offered' || now() > s.expires) {
        return { entered: false, res: [409, { error: 'the offer is no longer available', state: s.state }] }
      }
      if (body.invoice) s.invoice_x = String(body.invoice)
      if (hasStraight) s.lock_request = body.lock
      if (straightRefused) s.straight_refused = straightRefused
      s.state = 'awaiting_hold'
      s.awaiting_hold_at = now()
      save()
      log('btc awaiting hold', s.swap, String(s.give), s.give_asset.slice(0, 8), 'for', String(s.want), 'sat')
      return { entered: true, res: [200, { swap: s.swap, state: s.state, leg: null }] }
    })
    if (outcome.entered) stepNow().catch((e) => log('btc:', e.message))
    return outcome.res
  }

  // Cancels a hold on CLN and marks the swap terminal once cancelled (or confirmed unknown on node).
  // Returns false on a transient RPC error so the next pass retries cancellation.
  async function cancelHoldAndMark (s, reason, terminalState = 'void') {
    try {
      await node.holdInvoiceCancel(s.hash)
    } catch (e) {
      if (!/unknown held payment_hash/i.test(String(e && e.message))) {
        log('btc swap', s.swap, 'hold cancel failed (will retry):', e && e.message)
        return false
      }
    }
    s.state = terminalState
    delete s.hold_cancel_reason
    delete s.hold_cancel_state
    if (reason) s.hold_refused = reason
    save()
    log('btc swap', s.swap, terminalState + ':', reason || '')
    return true
  }

  // Locks the desk's asset for a hold-first swap whose incoming BTC HTLC is already held and
  // verified. Only cancels the hold on failure if the library confirms nothing was signed/sent.
  async function executeHoldLock (s) {
    const h = await heldUnder(s.hash)
    if (!h.ok) return
    if (h.lock && h.lock.state !== 'refused') {
      s.leg = 'htlc-2'
      s.state = h.lock.state === 'locking' ? 'locking' : 'locked'
      s.locking_at = s.locking_at || now()
      if (h.lock.leaf_id) s.lock_leaf = h.lock.leaf_id
      save()
      return
    }
    if (h.pay && h.pay.state && h.pay.state !== 'returned') {
      s.leg = 'htlc-1'
      s.state = 'locked'
      save()
      return
    }
    if (s.lock_request && locksStraight() && !s.straight_refused) {
      const why = lockRequestRefusal(s.lock_request, s, now() / 1000)
      if (why) {
        s.straight_refused = why
        save()
      } else {
        const timeout = Number(s.lock_request.min_timeout) + LOCK_SPARE_SECONDS
        s.state = 'locking'; s.locking_at = now(); s.leg = 'htlc-2'; s.lock_timeout = timeout; save()
        try {
          const l = await cmd('lock_to', { request: s.lock_request, timeout }, true)
          if (onPaid) { try { onPaid(s, l) } catch {} }
          s.state = 'locked'; s.lock_leaf = l && l.leaf_id; save()
          log('btc locked (hold)', s.swap, String(s.give), s.give_asset.slice(0, 8), 'straight to the wallet (htlc-2) until median time', timeout, 'from',
            ((l && l.inputs) || []).map((x) => String(x).slice(0, 12)).join(',') || '?', 'change', (l && l.change) || '0')
          return
        } catch (e) {
          const h2 = await heldUnder(s.hash)
          if (!nothingStands(h2)) {
            log('btc swap', s.swap, h2.ok ? 'the lock is asked and not answered yet:' : 'the lock may stand (the library could not be read):', e.message)
            return
          }
          log('btc swap', s.swap, 'not locking straight to the wallet (hold):', e.message, '- trying operator leg')
          s.straight_refused = String(e.message || e); s.leg = null; s.state = 'awaiting_hold'; save()
        }
      }
    }
    if (s.invoice_x) {
      s.state = 'locking'; s.locking_at = now(); s.leg = 'htlc-1'; save()
      for (let i = 0; ; i++) {
        let q
        try {
          q = await cmd('lightning_pay_quote', { invoice: s.invoice_x, asset: s.give_asset }, true)
        } catch (e) {
          const h2 = await heldUnder(s.hash)
          if (!nothingStands(h2)) { log('btc swap', s.swap, 'quote failed after lock check; staying locking:', e.message); return }
          s.state = 'awaiting_hold'; s.leg = null; s.hold_cancel_reason = 'could not quote asset lock: ' + String(e.message || e); s.hold_cancel_state = 'void'; save()
          await cancelHoldAndMark(s, s.hold_cancel_reason, 'void')
          return
        }
        if (q.payment_hash !== s.hash || q.asset !== s.give_asset || String(q.amount) !== String(s.give)) {
          s.state = 'awaiting_hold'; s.leg = null; s.hold_cancel_reason = 'the invoice is not for this swap'; s.hold_cancel_state = 'void'; save()
          await cancelHoldAndMark(s, s.hold_cancel_reason, 'void')
          return
        }
        try {
          const paid = await cmd('lightning_pay', { invoice: s.invoice_x, asset: s.give_asset, shown: q }, true)
          if (onPaid) { try { onPaid(s, paid) } catch {} }
          s.state = 'locked'; save()
          log('btc locked (hold)', s.swap, String(s.give), s.give_asset.slice(0, 8), 'through the operator (htlc-1) from',
            ((paid && paid.inputs) || []).map((l) => String(l).slice(0, 12)).join(',') || '?', 'change', (paid && paid.change) || '0')
          return
        } catch (e) {
          if (i < 2 && /changed since it was shown/.test(String(e.message))) continue
          const h2 = await heldUnder(s.hash)
          if (!nothingStands(h2)) {
            log('btc swap', s.swap, 'the payment through the operator may stand:', e.message, '- the swap stays locking')
            return
          }
          s.state = 'awaiting_hold'; s.leg = null; s.hold_cancel_reason = 'could not lock asset: ' + String(e.message || e); s.hold_cancel_state = 'void'; save()
          await cancelHoldAndMark(s, s.hold_cancel_reason, 'void')
          return
        }
      }
    }
    const h3 = await heldUnder(s.hash)
    if (!nothingStands(h3)) return
    s.state = 'awaiting_hold'; s.leg = null; s.hold_cancel_reason = s.straight_refused || 'no lock leg available'; s.hold_cancel_state = 'void'; save()
    await cancelHoldAndMark(s, s.hold_cancel_reason, 'void')
  }

  // Checks whether the operator reports an htlc-1 receive round final ('final'), cancelled
  // ('cancelled'), or still waiting ('waiting'). Fails closed ('waiting') on any read error.
  async function htlc1RoundState (s, pay) {
    if (pay && pay.state === 'paid') return 'final'
    if (!lookup || !postOp) return 'waiting'
    const st = await lookup(s.hash).catch(() => null)
    if (!st) return 'waiting'
    if (st.state === 'claimed') return 'final'
    if (st.state === 'cancelled') return 'cancelled'
    if (st.state !== 'accepted' || !st.participation_id) return 'waiting'
    const ps = await postOp('/v1/participation_status', { participation_id: st.participation_id }).catch(() => null)
    if (!ps || ps.state !== 'released') return 'waiting'
    const leafId = (ps.outputs || []).find((o) => o && o.leaf_id)?.leaf_id
    if (!leafId) return 'waiting'
    const bs = await postOp('/v1/batch_status', { leaf_id: leafId }).catch(() => null)
    return bs && Array.isArray(bs.rounds) && bs.rounds.some((r) => r && r.state === 'final') ? 'final' : 'waiting'
  }

  async function postHoldPreimage (s) {
    if (s.posted || !s.own_preimage) return
    if (s.leg === 'htlc-2') {
      if (!postOp) return
      try {
        await postOp('/v1/lock_preimage', { payment_hash: s.hash, preimage: s.own_preimage })
        s.posted = true; save()
      } catch (e) { log('post lock preimage:', e.message) }
    } else {
      try {
        await cmd('lightning_post_preimage', { hash: s.hash, preimage: s.own_preimage }, true)
        s.posted = true; save()
      } catch (e) { log('post preimage:', e.message) }
    }
  }

  // Drives a hold-first swap across offered -> awaiting_hold -> locking -> locked -> settled -> done.
  // Always invoked inside `inTurn` (from `stepNow` or `tickNow`).
  async function stepHold (s, lib = null) {
    if (s.state === 'offered') {
      if (now() > s.expires) await cancelHoldAndMark(s, 'offer expired before lock', 'lapsed')
      return
    }
    if (s.state === 'awaiting_hold') {
      if (s.hold_cancel_reason) {
        await cancelHoldAndMark(s, s.hold_cancel_reason, s.hold_cancel_state || 'void')
        return
      }
      const hl = await node.holdInvoiceLookup(s.hash)
      if (hl.state === 'cancelled' || hl.state === 'unknown') {
        s.state = now() > s.expires ? 'lapsed' : 'void'
        s.hold_refused = hl.state === 'cancelled' ? 'hold cancelled' : 'hold unknown on node'
        save()
        log('btc swap', s.swap, s.state + ':', s.hold_refused)
        return
      }
      if (hl.state === 'settled') {
        log('btc swap', s.swap, 'ERROR: hold is already settled while awaiting_hold')
        return
      }
      if (hl.state !== 'accepted') {
        if (now() > s.expires) await cancelHoldAndMark(s, 'offer expired with no held BTC payment', 'lapsed')
        return
      }
      if (!s.hold_accepted && now() > s.expires) {
        await cancelHoldAndMark(s, 'the price was no longer held when the hold arrived', 'void')
        return
      }
      const wantMsat = big(s.want) * 1000n
      if (hl.received_msat == null || hl.received_msat < wantMsat) {
        await cancelHoldAndMark(s, `held amount ${hl.received_msat ?? 'unknown'} msat is below ${wantMsat} msat`, 'void')
        return
      }
      const minMargin = Number(b.hold_min_cltv_margin ?? HOLD_MIN_CLTV_MARGIN)
      if (hl.cltv_expiry == null || hl.blockheight == null) {
        await cancelHoldAndMark(s, 'hold lookup missing cltv_expiry or blockheight', 'void')
        return
      }
      const margin = hl.cltv_expiry - hl.blockheight
      if (margin < minMargin) {
        await cancelHoldAndMark(s, `hold CLTV margin ${margin} blocks is below ${minMargin}`, 'void')
        return
      }
      s.hold_accepted = true
      s.hold_cltv_expiry = hl.cltv_expiry
      s.hold_received_msat = String(hl.received_msat)
      save()
      await executeHoldLock(s)
    }
    if (s.state === 'locking') {
      const h = lib && lib.locksRead
        ? { ok: true, lock: lib.lock, pay: lib.pay && lib.pay.state ? lib.pay : null }
        : await heldUnder(s.hash)
      if (!h.ok) return
      if (h.lock && ['locked', 'claimed'].includes(h.lock.state)) {
        s.leg = 'htlc-2'; s.state = 'locked'; if (h.lock.leaf_id) s.lock_leaf = h.lock.leaf_id; save()
        log('btc locked (hold)', s.swap, 'the lock is recorded')
      } else if (h.pay && h.pay.state && h.pay.state !== 'returned') {
        s.leg = 'htlc-1'; s.state = 'locked'; save()
        log('btc locked (hold)', s.swap, 'payment recorded')
      } else if (nothingStands(h) && now() - (s.locking_at || 0) > lockingMs) {
        await cancelHoldAndMark(s, 'asset lock never landed', 'void')
        return
      } else {
        return
      }
    }
    if (s.state === 'locked') {
      if (lib) {
        if (s.leg === 'htlc-2') {
          const back = lib.lock && (lib.lock.state === 'refunded' || (lib.lock.state === 'locked' && lib.lock.coin_state === 'exited'))
          if (back) {
            const hl = await node.holdInvoiceLookup(s.hash).catch(() => null)
            if (hl && hl.state === 'settled') {
              s.state = 'done'; save()
              log('btc done', s.swap, 'settled, and the lock came back from its timeout unclaimed')
              return
            }
            await cancelHoldAndMark(s, 'lock came back from its timeout, unsettled', 'void')
            return
          }
        } else {
          if (lib.pay && lib.pay.state === 'returned') {
            const hl = await node.holdInvoiceLookup(s.hash).catch(() => null)
            if (hl && hl.state === 'settled') {
              if (!s.home_but_paid) { s.home_but_paid = true; save(); log('btc swap', s.swap, 'ERROR: hold was settled but htlc-1 payment returned') }
              return
            }
            await cancelHoldAndMark(s, 'payment returned, unsettled', 'void')
            return
          }
          if (lib.pay && lib.pay.state !== 'paid' && lib.pay.htlc_leaf_id && lib.home && lib.home.has(lib.pay.htlc_leaf_id)) {
            const hl = await node.holdInvoiceLookup(s.hash).catch(() => null)
            if (hl && hl.state === 'settled') {
              if (!s.home_but_paid) { s.home_but_paid = true; save(); log('btc swap', s.swap, 'ERROR: its lock was taken home on the chain but its hold is settled: the buyer is owed the asset') }
              return
            }
            await cancelHoldAndMark(s, 'its lock was taken home on the chain', 'void')
            return
          }
        }
      }
      if (s.hold_cancelled) return
      const hl = await node.holdInvoiceLookup(s.hash)
      if (hl.state === 'settled') {
        s.state = 'settled'; s.settled_at = s.settled_at || now(); save()
        log('btc hold already settled on node', s.swap)
      } else if (hl.state === 'cancelled' || hl.state === 'unknown') {
        s.hold_cancelled = true; save()
        log('btc swap', s.swap, 'hold is', hl.state, 'while locked: not settling, awaiting lock refund')
        return
      } else if (hl.state === 'accepted') {
        const wantMsat = big(s.want) * 1000n
        const minSettleMargin = Number(b.hold_settle_min_cltv_margin ?? HOLD_SETTLE_MIN_CLTV_MARGIN)
        if (hl.received_msat == null || hl.received_msat < wantMsat) {
          log('btc swap', s.swap, 'hold amount short before settle: cancelling hold without revealing preimage')
          await node.holdInvoiceCancel(s.hash).catch((e) => log('hold cancel:', e.message))
          s.hold_cancelled = true; save()
          return
        }
        if (hl.cltv_expiry == null || hl.blockheight == null) {
          log('btc swap', s.swap, 'hold lookup missing cltv_expiry/blockheight before settle: waiting')
          return
        }
        const margin = hl.cltv_expiry - hl.blockheight
        if (margin < minSettleMargin) {
          log('btc swap', s.swap, `hold CLTV margin ${margin} below settle floor ${minSettleMargin}: cancelling hold without revealing preimage`)
          await node.holdInvoiceCancel(s.hash).catch((e) => log('hold cancel:', e.message))
          s.hold_cancelled = true; save()
          return
        }
        if (s.leg !== 'htlc-2') {
          const rState = await htlc1RoundState(s, lib && lib.pay)
          if (rState === 'cancelled') {
            log('btc swap', s.swap, 'operator cancelled htlc-1 receive: cancelling hold without revealing preimage')
            await node.holdInvoiceCancel(s.hash).catch((e) => log('hold cancel:', e.message))
            s.hold_cancelled = true; save()
            return
          }
          if (rState !== 'final') return
        }
        try {
          await node.holdInvoiceSettle(s.hash, s.own_preimage)
        } catch (e) {
          log('btc swap', s.swap, 'hold settle failed (will retry):', e && e.message)
          return
        }
        s.state = 'settled'; s.settled_at = now(); save()
        log('btc hold settled', s.swap, s.want, 'sat')
      } else {
        return
      }
    }
    if (s.state === 'settled') {
      if (!s.posted) await postHoldPreimage(s)
      if (lib) {
        if (s.leg === 'htlc-2') {
          if (lib.lock && lib.lock.state === 'claimed') {
            s.state = 'done'; save()
            log('btc done', s.swap, 'the wallet claimed the lock (hold)')
            return
          }
          const back = lib.lock && (lib.lock.state === 'refunded' || (lib.lock.state === 'locked' && lib.lock.coin_state === 'exited'))
          if (back) {
            s.state = 'done'; save()
            log('btc done', s.swap, 'settled, and the lock came back from its timeout unclaimed')
            return
          }
        } else {
          if (lib.pay && lib.pay.state === 'paid') {
            s.state = 'done'; save()
            log('btc done', s.swap, '(hold)')
            return
          }
          if (lib.pay && lib.pay.state !== 'paid' && lib.pay.htlc_leaf_id && lib.home && lib.home.has(lib.pay.htlc_leaf_id)) {
            if (!s.home_but_paid) { s.home_but_paid = true; save(); log('btc swap', s.swap, 'ERROR: its lock was taken home on the chain but its hold is settled: the buyer is owed the asset') }
          }
        }
      }
    }
  }

  // The leaves the library has taken home on the chain (coin `exited`: a refund, or an exit, final),
  // read only when a swap of the desk's holds a lock. A lock taken home that way never reaches a
  // `returned` payment record, which only an out-of-round refund sets.
  async function homeLeaves (open) {
    const home = new Set()
    // Only a lock through the operator (htlc-1) needs this: a lock straight to the wallet (htlc-2)
    // carries its coin's state in the library's lock record.
    if (!open.some((s) => s.give_asset !== 'BTC' && (s.state === 'locked' || s.state === 'settled') && s.leg !== 'htlc-2')) return home
    // The brief listing: the full one reads every coin's record and chain facts and holds the
    // library (one command at a time) for seconds ahead of every firm offer.
    const coins = await cmd('coins', { brief: true }).catch((e) => { log('btc coins:', e.message); return [] })
    for (const c of Array.isArray(coins) ? coins : []) if (c && c.state === 'exited' && c.leaf_id) home.add(c.leaf_id)
    return home
  }

  // Each open swap, moved on as far as it goes now (the caller syncs the library first).
  const tick = () => inTurn(tickNow)
  async function tickNow () {
    await refreshBalance()
    if (Date.now() - probedAt > 120000) { probedAt = Date.now(); await probeCaps() }
    const open = [...swaps.values()].filter((s) => OPEN.has(s.state))
    if (!open.length) return
    const receives = (await cmd('lightning_receives')) || {}
    const pays = (await cmd('lightning_payments')) || {}
    const home = await homeLeaves(open)
    const straight = open.some((s) => s.leg === 'htlc-2' || s.state === 'locking' || s.mode === 'hold') ? await cmd('locks').catch(() => null) : null
    const payerLocks = new Map((Array.isArray(straight) ? straight : []).filter((l) => l && l.role === 'payer').map((l) => [l.hash, l]))
    // A swap 'locking' on the operator's leg is offered again only with the locks read too.
    const locksRead = Array.isArray(straight)
    for (const s of open) {
      const was = s.state
      // Hold-first swaps use holdinvoicelookup / holdinvoicesettle / holdinvoicecancel exclusively.
      // A v1 lock straight to the wallet is followed only from the library's record of it: unread
      // now, it waits for the next pass rather than be taken for a payment that never began.
      try {
        if (s.mode === 'hold') {
          await stepHold(s, { locksRead, lock: payerLocks.get(s.hash) || null, pay: pays[s.hash] || null, home })
        } else {
          await (s.leg !== 'htlc-2' ? step(s, receives[s.hash] || {}, pays[s.hash] || {}, { locksRead, lock: payerLocks.get(s.hash) || null }, home) : straight ? stepStraight(s, payerLocks.get(s.hash) || null, pays[s.hash] || null) : null)
        }
      } catch (e) { log('btc swap', s.swap, e.message) }
      // A swap settled: the trade it made goes to the market's trade log.
      if (was !== 'done' && s.state === 'done' && onTrade) onTrade(s)
    }
    lapseOffered()
    save()
  }

  const unfinalAllowed = (s) => mayPayUnfinal(b, swaps.values(), s, Date.now())

  // Between the upkeep's passes, which on a busy library come a minute or two apart (`tick` runs
  // after the library's sync), what moves on quickly:
  //   - a BTC purchase the operator has accepted, paid at once within the owner's caps, and a BTC
  //     payment begun, followed to its end;
  //   - hold-first asset purchases (`mode === 'hold'`): polled via `holdinvoicelookup` so an
  //     accepted HTLC triggers the asset lock and settle in seconds, and an expired hold cancels.
  async function stepNow () {
    if (stepping) { stepQueued = true; return stepping }
    stepping = (async () => {
      try {
        let passes = 0
        do {
          stepQueued = false
          passes++
          await inTurn(async () => {
            for (const s of swaps.values()) {
              try {
                if (s.give_asset === 'BTC') {
                  if (!lookup) continue
                  if (s.state === 'offered') {
                    if (!unfinalAllowed(s)) continue
                    const st = await lookup(s.hash).catch(() => null)
                    if (!st || st.state !== 'accepted' || !Number(st.timeout)) continue
                    await step(s, { state: 'issuing', timeout: Number(st.timeout) }, {})
                  } else if (s.state === 'paying') {
                    await step(s, {}, {})
                  }
                } else if (s.mode === 'hold' && OPEN.has(s.state)) {
                  await stepHold(s, null)
                }
              } catch (e) { log('btc swap', s.swap, e.message) }
            }
            save()
          })
        } while (stepQueued && passes < 3)
      } finally { stepping = null }
    })()
    return stepping
  }

  // A swap whose asset the desk locked straight to the wallet (`htlc-2`), given the library's
  // record of that lock (`l`, null when it holds none): locked once the library recorded it; when
  // the desk's node is paid, the preimage handed to the operator, which serves it to the wallet's
  // claim; done once the wallet claimed. A lock nobody paid for comes back to the desk from its
  // timeout (the library's sync refunds it), and the swap is void.
  async function stepStraight (s, l, pay) {
    if (s.state === 'offered' || s.state === 'locking') {
      if (l && ['locked', 'claimed'].includes(l.state)) { s.state = 'locked'; log('btc locked', s.swap, 'the lock is recorded'); return }
      if (s.state === 'locking' && Date.now() - (s.locking_at || 0) > lockingMs && nothingStands({ ok: true, lock: l, pay })) { s.state = 'offered'; s.leg = null; log('btc swap', s.swap, 'its lock never landed: offered again') }
      if (s.state === 'offered' && Date.now() > s.expires) { s.state = 'lapsed'; node.cancelInvoice(s.hash).catch(() => {}) }
      return
    }
    const inv = await node.invoiceStatus(s.hash)
    const paid = inv.status === 'paid' && inv.preimage
    if (paid && !s.posted && postOp) {
      try { await postOp('/v1/lock_preimage', { payment_hash: s.hash, preimage: inv.preimage }); s.posted = true } catch (e) { log('post lock preimage:', e.message) }
    }
    if (l && l.state === 'claimed') { s.state = 'done'; log('btc done', s.swap, 'the wallet claimed the lock'); return }
    // The lock back with the desk: refunded out of round (`refunded`), or taken home on the chain by
    // its refund, final, which leaves the record `locked` beside its coin `exited` (#833). With the
    // invoice unpaid the desk never revealed the preimage, so nobody but the desk could have taken it.
    // Paid, it is done: on this leg the wallet held the preimage and could claim for itself, unlike
    // a lock through the operator (htlc-1), which step() keeps standing with an error instead.
    const back = l && (l.state === 'refunded' || (l.state === 'locked' && l.coin_state === 'exited'))
    if (back) {
      if (paid) { s.state = 'done'; log('btc done', s.swap, 'paid, and the lock came back to the desk from its timeout unclaimed') } else { s.state = 'void'; node.cancelInvoice(s.hash).catch(() => {}); log('btc swap', s.swap, 'the lock came back to the desk from its timeout, unpaid') }
    }
  }

  async function step (s, rcv, pay, straight = { locksRead: false, lock: null }, home = new Set()) {
    if (s.give_asset === 'BTC') {
      if (rcv.state === 'failed') { s.state = 'void'; log('btc swap', s.swap, 'void:', rcv.reason || ''); return }
      if (s.state === 'offered') {
        if (s.retry_at && Date.now() < s.retry_at) return
        // The price runs out with the offer. A payment the desk had not already taken, seen only
        // after that, is not paid: nothing is posted, and the operator's hold returns it. One
        // still waiting lapses, so the sats are free at the offer's end.
        if (!s.accepted && Date.now() > s.expires) {
          if (rcv && rcv.state && rcv.state !== 'waiting' && rcv.state !== 'failed') {
            s.state = 'void'
            log('btc swap', s.swap, 'void: the price was no longer held when the payment arrived')
            return
          }
          s.state = 'lapsed'
          return
        }
        if (!rcv || rcv.state !== 'issuing') return
        if (!s.accepted) { s.accepted = true; save() }
        // Only the library's refusal says the leaf will never do; an operator that does not answer
        // now (a restart) is asked again at the next pass, the wallet's payment held meanwhile.
        const need = needSeconds(s.route_delay || s.min_final_cltv)
        // Within the owner's caps: paid now, the operator holding the wallet's payment for the desk,
        // as long as that hold outlasts the BTC payment's route.
        const holdLeft = Number(rcv.timeout || 0) - Math.floor(Date.now() / 1000)
        if (unfinalAllowed(s) && holdLeft >= need) {
          s.unfinal = true; s.unfinal_at = Date.now()
          log('btc swap', s.swap, 'pays', s.give, 'sat on the operator\'s acceptance, before the desk\'s leaf is made (the desk\'s own risk)')
        } else {
          const r = await cmd('lightning_receive_ready', { hash: s.hash, need_seconds: need })
            .catch((e) => (e && (e.kind === 'refused' || /^refused\b/i.test(String(e.message))) ? { ready: false, never: e.message } : { ready: false, why: e.message }))
          if (r.never) { s.state = 'void'; log('btc swap', s.swap, 'not paid:', r.never); return }
          // The wallet's asset is received; the BTC is paid once it is held for good (its round made
          // and final, past Bitcoin blocks). Said once each time the reason changes, so a swap that
          // waits is seen waiting, not taken for one the desk forgot.
          if (!r.ready) {
            const why = r.why || 'not yet'
            if (s.wait_why !== why) { s.wait_why = why; save(); log('btc swap', s.swap, 'pays once the asset is held for good:', why) }
            return
          }
        }
        const d = await node.decode(s.invoice_btc)
        if (d.expires_at - Date.now() / 1000 < INVOICE_LEFT_SECONDS) { s.state = 'void'; log('btc swap', s.swap, 'the wallet\'s invoice runs out'); return }
        s.state = 'paying'; s.paying_at = Math.floor(Date.now() / 1000); save()
      }
      if (s.state === 'paying') {
        let st = await node.payStatus(s.hash)
        // An attempt that failed before this one began (the wallet was away to take it, a route
        // that failed) is paid again, not taken for this one's failure.
        const before = st.state === 'failed' && Number(st.at || 0) < Number(s.paying_at || 0)
        if (st.state === 'none' || before) st = await node.pay({ invoice: s.invoice_btc, maxFeeSats: big(s.route_fee ?? b.max_route_fee_sats ?? 0), maxDelay: Number(s.route_delay || s.min_final_cltv || 18) + EXTRA_BLOCKS })
        // The wallet's node no longer knows the invoice (its receive given up): paying again can
        // never succeed, and the wallet's payment to the desk returns to it when the operator's
        // hold runs out.
        if (st.state === 'failed' && UNKNOWN_INVOICE.test(String(st.reason || ''))) { s.state = 'void'; log('btc swap', s.swap, 'void: the wallet\'s node no longer knows its invoice'); return }
        if (st.state === 'failed') { s.state = 'offered'; s.retry_at = Date.now() + PAY_AGAIN_MS; log('btc swap', s.swap, 'payment failed:', st.reason || '', '(paid again in', PAY_AGAIN_MS / 1000, 's)'); return }
        if (st.state !== 'complete') return
        s.preimage = st.preimage
        await cmd('lightning_receive_preimage', { hash: s.hash, preimage: st.preimage })
        s.state = 'claiming'
        log('btc paid', s.swap, s.give, 'sat')
      }
      if (s.state === 'claiming' && rcv.state === 'received') { s.state = 'done'; log('btc done', s.swap) }
      return
    }
    // The maker gives an asset.
    // A payment its library records is a lock, whenever it was made (a pay call that outlived its
    // request); one begun and never recorded is offered again after LOCKING_SECONDS.
    if ((s.state === 'offered' || s.state === 'locking') && pay.state) { s.state = 'locked'; log('btc locked', s.swap, 'payment recorded') }
    if (s.state === 'locking') {
      // Offered again only once the library, read, holds nothing of the desk's under the hash.
      if (Date.now() - (s.locking_at || 0) > lockingMs && straight.locksRead && nothingStands({ ok: true, lock: straight.lock, pay: pay.state ? pay : null })) { s.state = 'offered'; log('btc swap', s.swap, 'its payment never began: offered again') }
      return
    }
    if (s.state === 'offered') {
      if (Date.now() > s.expires) { s.state = 'lapsed'; node.cancelInvoice(s.hash).catch(() => {}) }
      return
    }
    if (pay.state === 'returned') { s.state = 'void'; node.cancelInvoice(s.hash).catch(() => {}); log('btc swap', s.swap, 'returned'); return }
    // The lock's coin came home on the chain (its refund final), not paid: the lock stands no more,
    // and the Bitcoin invoice is closed, as for a lock returned out of round.
    const inv = await node.invoiceStatus(s.hash)
    if (pay.state !== 'paid' && pay.htlc_leaf_id && home.has(pay.htlc_leaf_id)) {
      // Paid in BTC while its lock went home: the desk owes the buyer the asset. Never voided (that
      // would hide a sale it owes); kept as it stands, for its operator to see, and said once.
      if (inv.status === 'paid') {
        if (!s.home_but_paid) { s.home_but_paid = true; log('btc swap', s.swap, 'ERROR: its lock was taken home on the chain but its Bitcoin invoice is paid: the buyer is owed the asset') }
        return
      }
      s.state = 'void'; node.cancelInvoice(s.hash).catch(() => {}); log('btc swap', s.swap, 'void: its lock was taken home on the chain'); return
    }
    if (inv.status === 'paid' && inv.preimage) {
      if (pay.state !== 'paid') await cmd('lightning_post_preimage', { hash: s.hash, preimage: inv.preimage }).catch((e) => log('post preimage:', e.message))
      if (pay.state === 'paid') { s.state = 'done'; log('btc done', s.swap) }
    }
  }

  let firmTurn = Promise.resolve()
  // BTC the desk gives is admitted on its own queue. A slow receive must not hold up an offer of
  // an asset, and two offers of BTC must not both pass the reservation cap.
  let giveTurn = Promise.resolve()
  const route = async (method, p, body, spendable, margin, source = 'unknown') => {
    if (method === 'GET' && p.startsWith('/v1/btc/swap/')) { const s = swaps.get(p.slice('/v1/btc/swap/'.length)); return [s ? 200 : 404, s ? { swap: s.swap, state: s.state } : { error: 'no such swap' }] }
    if (method !== 'POST') return null
    if (p === '/v1/btc/firm') {
      const queue = body.give_asset === 'BTC' ? 'give' : body.want_asset === 'BTC' ? 'firm' : null
      if (!queue) return firm(body, await spendable(), margin, source)
      const turn = queue === 'give' ? giveTurn : firmTurn
      const next = turn.then(async () => firm(body, await spendable(), margin, source))
      if (queue === 'give') giveTurn = next.catch(() => {})
      else firmTurn = next.catch(() => {})
      return next
    }
    if (p === '/v1/btc/lock') return lock(body)
    if (p === '/v1/btc/release') return release(body)
    if (p === '/v1/btc/invoice') return reinvoice(body)
    if (p === '/v1/btc/paid') {
      const s = swaps.get(String(body.swap))
      if (s && s.mode === 'hold' && OPEN.has(s.state)) stepNow().catch((e) => log('btc:', e.message))
      return [200, { swap: body.swap, state: (s && s.state) || null }]
    }
    return null
  }

  const hasPendingRecovery = (s) => s.state === 'settled' && !s.posted && !!s.own_preimage
  const hasActiveSwaps = (allowSoft = false) => !!stepping || [...swaps.values()].some((s) => {
    if (!s || !OPEN.has(s.state)) return false
    if (s.state === 'locking' || s.state === 'paying' || hasPendingRecovery(s)) return true
    return !allowSoft && !s.home_but_paid
  })

  return { quotes, route, tick, stepNow, swaps, reserved, hasActiveSwaps }
}
