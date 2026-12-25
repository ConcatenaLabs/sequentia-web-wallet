// The leaf maker's resting desk: orders resting as leaves in the operator's tree, a ladder of them
// per pair, each listed on SeqDEX's relay (`resting_leaf`), the depth of the wallets' 'leaf-resting'
// source and of the SeqDEX site's default view.
//
// Each pass (`interval_seconds`) it keeps one order resting per pair and level:
//   - a level with no order, or whose order was filled whole, cancelled, not rested, or reached its
//     time, is rested again at the feed's rate of now (`order_rest_quote`, then `order_rest`),
//     top-of-book levels first, only when the operator's `info` shows enough `fundable` room (and
//     in-flight headroom when capped) for the order and its change, and with exponential backoff
//     after a `not_rested` ending;
//   - a resting order whose rate is more than `reprice_bps` off the feed's, that the feed's mid has
//     moved through (it sells at or below mid * (1 + guard_bps), the rule every maker of the books
//     follows), that has reached its delist time (within the operator's order margin of its landed
//     expiry), or that fills have brought below `refill_pct` (25) percent of its size, is cancelled
//     (`order_cancel_resting_quote`, `order_cancel_resting`, and its relay listing cancelled), and
//     rested again on a later pass;
//   - an order whose coin is within two reassignments of the operator's depth limit (`hops`, its
//     info's `depth_limit`), whose coin nears its batch expiry (ahead of the library's plain
//     pre-expiry refresh, which would turn it into a plain leaf and cancel the order), or that has
//     used its four fills (`exhausted`), is refreshed in the operator's next round
//     (`order_refresh_resting_quote`, `order_refresh_resting`): it keeps its id, terms and amount at
//     a fresh coin, a round's leaf with four fills ahead of it. While the refresh runs the order
//     reads `refreshing` and is left alone; once it rests at its new coin it is listed there. An
//     order due for a cancel that its depth no longer allows is refreshed first and cancelled on a
//     later pass;
//   - an order that rests at the operator and has no live listing (never posted, or the relay
//     restarted and lost it, or its listing is near its end) is posted to the relay.
// A level is never rested at a rate that crosses the pair's combined best bid on the relay, or comes
// within `guard_bps` of it (the relay's ticker: every rail of the on-chain book, both orientations);
// such a level waits for a later pass.
// A part fill moves the order to a coin holding the rest; the relay follows it there. What a fill
// brings in is a received coin, refreshed in a round by the maker's own loop.
//
// Configuration, under the maker's own:
//   "rest": { "relay": "http://127.0.0.1:9955", "days": 7, "reprice_bps": 300, "guard_bps": 10, "refill_pct": 25, "interval_seconds": 60,
//             "max_new_per_pass": 6,
//             "pairs": [ { "give": "<hex>", "want": "<hex>", "price": true,
//                          "ladder": { "levels": 8, "step_bps": 25, "growth": 1.4, "first": "5000000" } } ] }
// A pair rests `levels` orders, level k `first` × growth^k atoms of `give`, at the feed's rate
// (the maker's spread included) step_bps × k further from it. An order is rested only from coins
// the maker can spend now; a level it cannot fund waits for a later pass. A level cancelled to be
// repriced is rested again at what its coin came back with (restSize), so the library rests it
// from that coin alone and the operator fronts no change beside it.
import { readFileSync, writeFileSync, existsSync, renameSync } from 'node:fs'
import { join } from 'node:path'
import { createHash, randomBytes } from 'node:crypto'
import * as seqob from '../../seqob.js'
import { ladderOf } from './leaf-maker-ladder.mjs'
import { makerRelayKey } from './trade-report.mjs'

const big = (v) => { try { return BigInt(v ?? 0) } catch { return 0n } }
const ceilDiv = (a, b) => (a + b - 1n) / b
const hex = (b) => Buffer.from(b).toString('hex')
// `lost`: the round of its refresh left the chain for good; the operator names the coin whose exit
// brings its value home whole (`exit_coin`), and the level is rested again from other coins.
const DONE = new Set(['filled', 'cancelled', 'expired', 'refunded', 'landed', 'exited', 'lost'])

// How close to the operator's depth limit an order's coin comes before the desk refreshes it: two
// reassignments, as the maker refreshes its other coins (REFRESH_WITHIN_HOPS in arca
// bark/src/arca/resting.rs).
export const REFRESH_WITHIN_HOPS = 2
// Minimum remaining lifetime for a relay listing (matches restOffer).
export const LISTING_MIN_LEFT_S = 600
// Exit deadline margin before a coin's batch expiry (matches restOffer and arca EXIT_DEADLINE).
export const EXIT_MARGIN_S = 3 * 86400
// How early before a resting order coin's batch expiry the desk refreshes it (keeping the order)
// so it moves to a fresh batch ahead of the library's plain refresh_from (EXIT_DEADLINE + 2 days).
export const REFRESH_BEFORE_EXPIRY_S = 6 * 86400
// Exponential backoff for a slot whose resting participation ended `not_rested`: 5 min up to 1 h.
export const NOT_RESTED_BASE_S = 300
export const NOT_RESTED_MAX_S = 3600
// Bounded concurrency and overall budget for operator participation_status checks during a pass.
export const STATUS_CONCURRENCY = 6
export const STATUS_BUDGET_MS = 5000
export const STATUS_REQ_TIMEOUT_MS = 2000
// Grace window for a released/unresolved refresh whose new coin has not been published yet.
export const REFRESH_PUBLISH_GRACE_S = 1800
// Grace window for an interrupted write-ahead rest intent before it is discarded if still absent.
export const SUBMIT_GRACE_S = 120
// Participation states known to no longer consume operator `fundable` room once observed before `info`.
const RELEASED_FROM_FUNDABLE = new Set(['issued', 'released', 'void', 'expired'])
const IN_FLIGHT_PART = new Set(['submitting', 'pending', 'issued', 'forfeiting'])
// Errors that definitively prove the library/operator rejected a submission before recording it.
const DEFINITIVE_REFUSAL = /refused|changed since it was shown|above the wallet|below its own|not enough|short of|supervised|rate_stale|malformed|no coin|too many coins|not an order|nothing rests/i
// Relay cancel errors that definitively mean the listing is already gone.
const RELAY_ALREADY_GONE = /not found|no such offer|already cancell?ed|unknown offer/i

// Default order fill/delist margin when the operator does not publish `order_margin_seconds`.
export const DEFAULT_ORDER_MARGIN_S = 6 * 3600
const orderMargin = (m) => (m != null && Number.isFinite(Number(m)) ? Number(m) : DEFAULT_ORDER_MARGIN_S)

// Expiry timing of a resting order `served` at `nowUnix` with operator `marginSecs`:
//   - `refundExpired`: past its delist/fill margin on `terms.expiry` (a refresh keeps the same
//     terms, so the order must be cancelled and rested anew);
//   - `coinNearExpiry`: its batch coin is within REFRESH_BEFORE_EXPIRY_S of expiry (ahead of the
//     library's plain refresh_due, which would turn it into a plain leaf and cancel the order);
//   - `coinPastExit`: its batch coin is already past its relay exit deadline.
export function restOrderTiming (served, nowUnix, marginSecs = null) {
  if (!served || nowUnix == null) return { refundExpired: false, coinNearExpiry: false, coinPastExit: false }
  const t = served.terms || {}
  const refundBy = t.expiry != null ? Number(t.expiry) - orderMargin(marginSecs) : Infinity
  const refundExpired = Number.isFinite(refundBy) && refundBy <= nowUnix + LISTING_MIN_LEFT_S
  const coinExpiry = served.expiry != null ? Number(served.expiry) : Infinity
  const coinNearExpiry = Number.isFinite(coinExpiry) && coinExpiry <= nowUnix + REFRESH_BEFORE_EXPIRY_S
  const coinPastExit = Number.isFinite(coinExpiry) && coinExpiry - EXIT_MARGIN_S <= nowUnix + LISTING_MIN_LEFT_S
  return { refundExpired, coinNearExpiry, coinPastExit }
}

// What the operator can fund in a round now of each asset, from its info: `fundable`, bounded by
// what `in_flight_cap` less `in_flight` leaves when capped (matching arca's `fundable_room`).
// Only assets for which the operator publishes at least one of those bounds are in the map.
export function fundableRoom (info) {
  const out = new Map()
  const si = (info && info.server_info) || info || {}
  for (const a of si.assets || []) {
    if (!a || typeof a.asset !== 'string') continue
    let room = null
    if (a.fundable != null) {
      try { room = BigInt(a.fundable) } catch {}
    }
    if (a.in_flight_cap != null) {
      try {
        const cap = BigInt(a.in_flight_cap) - BigInt(a.in_flight ?? 0)
        const h = cap > 0n ? cap : 0n
        room = room == null || h < room ? h : room
      } catch {}
    }
    if (room != null) out.set(a.asset, room > 0n ? room : 0n)
  }
  return out
}

// Assets whose rate at the operator is currently marked stale (the operator refuses new
// participations in them until its node gives a fresh rate). -> Set.
export function staleRateAssets (info) {
  const out = new Set()
  const si = (info && info.server_info) || info || {}
  for (const a of si.assets || []) {
    if (a && typeof a.asset === 'string' && a.rate && a.rate.stale === true) out.add(a.asset)
  }
  return out
}

// Seconds remaining before `slot` may be rested again after consecutive `not_rested` endings in
// `recs` at `nowUnix`: doubles from `baseSec` up to `maxSec`, and resets once any later record for
// `slot` has another outcome.
export function notRestedWait (recs, slot, nowUnix, { baseSec = NOT_RESTED_BASE_S, maxSec = NOT_RESTED_MAX_S } = {}) {
  let streak = 0, lastAt = 0
  for (let i = (recs || []).length - 1; i >= 0; i--) {
    const x = recs[i]
    if (!x || x.slot !== slot) continue
    if (x.done !== 'not_rested') break
    if (streak === 0) lastAt = Number(x.done_at ?? x.at ?? 0)
    streak++
  }
  if (streak === 0) return 0
  const wait = Math.min(maxSec, baseSec * (2 ** Math.min(streak - 1, 10)))
  const left = lastAt + wait - Number(nowUnix)
  return left > 0 ? left : 0
}

// What the desk does with an order the operator serves as `served` (its `state`, `hops`, `expiry`,
// `terms`): 'cancel' when it is due for one (`wantsCancel`, or past its landed delist time when
// `nowUnix` is given) and a cancel, one reassignment more, is within `depthLimit`; 'refresh' when
// the operator keeps an order through a refresh (`refreshKeeps`) and it has used its fills, its
// coin is within REFRESH_WITHIN_HOPS of the limit, its coin nears batch expiry, or it is due for a
// cancel its depth no longer allows; null otherwise. -> 'cancel' | 'refresh' | null
export function restUpkeep (served, { depthLimit = null, refreshKeeps = false, wantsCancel = false, nowUnix = null, marginSecs = null } = {}) {
  if (!served || !['resting', 'exhausted'].includes(served.state)) return null
  const hops = Number(served.hops ?? 0)
  const canCancel = depthLimit == null || hops + 1 <= depthLimit
  const timing = restOrderTiming(served, nowUnix, marginSecs)
  const mustCancel = wantsCancel || timing.refundExpired
  if (mustCancel && canCancel) return 'cancel'
  const due = served.state === 'exhausted' || (depthLimit != null && hops + REFRESH_WITHIN_HOPS >= depthLimit) || timing.coinNearExpiry
  if (refreshKeeps && (due || mustCancel)) return 'refresh'
  // An older operator keeps no order through a refresh: an exhausted or expiring order is cancelled instead.
  if ((served.state === 'exhausted' || timing.coinNearExpiry || timing.coinPastExit) && canCancel) return 'cancel'
  return null
}

// The size of each level of a pair's resting ladder, in atoms of `give`.
export function restSizes (p, cfg) {
  const lad = ladderOf(p, cfg)
  const first = lad.first || big(p.min_give || 0)
  if (first <= 0n) return []
  return Array.from({ length: lad.levels }, (_, k) => BigInt(Math.floor(Number(first) * Math.pow(lad.growth, k))))
}

// The order of level k: `size` atoms of give for the whole `want` it asks, at the pair's rate
// (want atoms per give atom, rate_num/rate_den) step_bps × k further from it. The order's own rate
// is want/size, so its price is a whole number of atoms, as an offer must state it.
export function restTerms (size, rate, stepBps, k) {
  const num = big(rate.rate_num) * BigInt(10000 + stepBps * k), den = big(rate.rate_den) * 10000n
  const want = ceilDiv(big(size) * num, den)
  return { amount: big(size), want, rate_num: want, rate_den: big(size) }
}

// The size to rest level `size` at again: the value its cancelled order's coin came back with
// (`back`, the order's value less the cancel's fee) when that is within a thousandth of the size,
// else the size. Resting the level at its own coin's value lets the library give up that coin and
// nothing else; at the full size the coin falls short by the fee, and the library takes a larger
// coin, whose change the operator fronts anew while the order rests beside it.
export const BACK_WITHIN = 1000n
export function restSize (size, back) {
  const s = big(size), b = big(back)
  return b > 0n && b <= s && b * BACK_WITHIN >= s * (BACK_WITHIN - 1n) ? b : s
}

// Whether an order rested at rate `r` (want per give) is more than `bps` off `now`.
export function offPrice (r, now, bps) {
  const a = Number(r.rate_num) / Number(r.rate_den), b = Number(now.rate_num) / Number(now.rate_den)
  return b > 0 && Math.abs(a / b - 1) * 10000 > Number(bps)
}

// Whether the feed's mid has moved through an order rested at rate `r` (want per give): it sells
// at or below mid * (1 + guardBps). `now` is the feed's rate with the maker's spread on it
// (rateFromPrices), so the mid is `now` without the spread.
export function throughMid (r, now, spreadBps, guardBps) {
  const a = Number(r.rate_num) / Number(r.rate_den)
  const mid = Number(now.rate_num) / Number(now.rate_den) / (1 + Number(spreadBps || 0) / 10000)
  return mid > 0 && a <= mid * (1 + Number(guardBps ?? 10) / 10000)
}

// Whether an order at rate `r` (want atoms per give atom) would cross, or come within guardBps of,
// the book's best bid for give in want (`bid`, in the same terms; 0 when there is none).
export function crossesBook (r, bid, guardBps) {
  const a = Number(r.rate_num) / Number(r.rate_den)
  return bid > 0 && a <= bid * (1 + Number(guardBps ?? 10) / 10000)
}

// The pair's combined best bid on the relay (its ticker), in atoms of `want` per atom of `give`.
async function bestBid (relay, give, want) {
  try {
    const r = await fetch(`${relay}/v1/market/${give}/${want}/ticker`, { signal: AbortSignal.timeout(10000) })
    const j = await r.json()
    return Number(j.best_bid) || 0
  } catch { return 0 }
}

// The operator's state for participation `pid` ('pending', 'issued', 'released', 'void', ...), or
// null when the operator cannot be reached or does not answer with a state string within `timeoutMs`.
async function participationState (server, pid, timeoutMs = STATUS_REQ_TIMEOUT_MS) {
  if (!server || !pid || timeoutMs <= 0) return null
  try {
    const r = await fetch(`${String(server).replace(/\/+$/, '')}/v1/participation_status`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ participation_id: pid }), signal: AbortSignal.timeout(timeoutMs),
    })
    if (!r.ok) return null
    const j = await r.json()
    return j && typeof j.state === 'string' ? j.state : null
  } catch { return null }
}

// Resolves participation states for `pids` with bounded concurrency, round-robin starting offset
// `startOffset` (preventing starvation of later records), and an overall deadline so unresponsive
// status calls cannot stall the upkeep pass. -> { states: Map pid -> state | null, queried: number }.
export async function fetchParticipationStates (server, pids, { concurrency = STATUS_CONCURRENCY, budgetMs = STATUS_BUDGET_MS, reqTimeoutMs = STATUS_REQ_TIMEOUT_MS, startOffset = 0 } = {}) {
  const unique = [...new Set((pids || []).filter(Boolean))]
  const states = new Map()
  if (!server || !unique.length) return { states, queried: 0 }
  const off = ((startOffset % unique.length) + unique.length) % unique.length
  const ordered = off ? [...unique.slice(off), ...unique.slice(0, off)] : unique
  const deadline = Date.now() + budgetMs
  let idx = 0, queried = 0
  const worker = async () => {
    for (;;) {
      const i = idx++
      if (i >= ordered.length) return
      const left = deadline - Date.now()
      if (left <= 0) { states.set(ordered[i], null); continue }
      queried++
      states.set(ordered[i], await participationState(server, ordered[i], Math.min(reqTimeoutMs, left)))
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, ordered.length) }, worker))
  return { states, queried }
}

// The offer that lists a resting order on the relay, from the operator's view of it.
export function restOffer (rec, served, op, nowUnix, marginSecs = null) {
  const t = served.terms || {}
  const refundBy = Number(t.expiry) - orderMargin(marginSecs)
  const exitBy = served.expiry != null ? Number(served.expiry) - EXIT_MARGIN_S : Infinity
  const expires = Math.min(nowUnix + 7 * 86400 - 60, refundBy, exitBy)
  if (expires <= nowUnix + LISTING_MIN_LEFT_S) return null
  return {
    offer_id: rec.offer_id, schema_version: 1, pair: { base_asset: served.asset, quote_asset: t.asset_b }, trade_dir: 'TRADE_DIR_SELL',
    base_amount: big(rec.amount).toString(), offer_amount: big(rec.amount).toString(), offer_asset: served.asset,
    want_amount: ((big(rec.amount) * big(t.rate_num)) / big(t.rate_den)).toString(), want_asset: t.asset_b,
    allow_partial: true, min_fill: String(t.min_lot), created_at_unix: String(nowUnix), expires_at_unix: String(expires),
    resting_leaf: { operator_url: op.server, operator_key: op.operator, order_id: served.order, asset_a: served.asset, asset_b: t.asset_b,
      rate_num: String(t.rate_num), rate_den: String(t.rate_den), min_lot: String(t.min_lot), landed_maker: t.maker,
      landed_expiry: Number(t.expiry), refund_key: t.refund_key, coin: served.coin, value: String(served.value) },
  }
}

// The orders the desk follows, read a command at a time, each command one read of the operator's
// (the library reads it a hundred orders at a time): the orders by their ids, and the desk's own as the
// library's store holds them (`brief`), not asked of the operator. A maker rests orders all day, and
// asking after every one it ever rested took thirty reads of the operator a command, seconds that a
// firm offer waited behind. A library without `brief` asks after them all, as before.
export const RESTING_PER_READ = 64
export const restingArgs = (ids) => ({ orders: [...ids], brief: true })

export async function restDesk ({ cfg, cmd, log, liveRates, spendable }) {
  const r = cfg.rest
  if (!r || !(r.pairs || []).length) return null
  const file = join(cfg.store_dir, 'rest-orders.json')
  let recs = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : []
  const save = () => { writeFileSync(file + '.tmp', JSON.stringify(recs, null, 1)); renameSync(file + '.tmp', file) }
  // One key for the maker's listings, kept beside its store: the relay sees one maker.
  const { priv, pub: makerPub } = makerRelayKey(cfg.store_dir)
  const relay = r.relay || 'http://127.0.0.1:9955'
  let lastPass = 0
  let running = false
  let opServer = null
  let statusCursor = 0
  const waitingRoom = new Map()  // asset -> { need, have } for assets currently waiting on operator funding
  const waitingStale = new Set() // assets currently waiting on a fresh operator rate
  let roomWaitLog = ''
  let staleRateLog = ''

  async function tick () {
    if (running || Date.now() - lastPass < (r.interval_seconds ?? 60) * 1000) return false
    running = true
    try { return await tickInner() } finally { running = false }
  }

  async function tickInner () {
    lastPass = Date.now()
    seqob.setSeqobBase(relay)
    const now = Math.floor(Date.now() / 1000)
    // Read `order_resting` BEFORE reading `info` for funding so any order published during this
    // check is already reflected in `info.fundable`.
    const ids0 = recs.filter((x) => x.order && !x.done).map((x) => x.order)
    const first = await cmd('order_resting', restingArgs(ids0.slice(0, RESTING_PER_READ)))
    const mine = first.orders || []
    let changed = false
    const refreshing = new Set()
    // Reconcile any interrupted pre-submit rest intents (written before `order_rest` was sent):
    // match only unambiguously when a single submitting intent exists and exactly one new entry
    // after `after_pid` matches its amount (including `not_rested` so backoff still applies).
    // Hold unresolved intents for SUBMIT_GRACE_S before clearing.
    const knownRestedBy = new Set(recs.map((x) => x.rested_by).filter(Boolean))
    const submittingCount = recs.filter((x) => x && !x.done && x.submitting).length
    for (let i = recs.length - 1; i >= 0; i--) {
      const rec = recs[i]
      if (!rec || rec.done || !rec.submitting) continue
      const afterIdx = rec.after_pid ? mine.findIndex((o) => o && o.rested_by === rec.after_pid) : -1
      const slice = rec.after_pid ? (afterIdx >= 0 ? mine.slice(afterIdx + 1) : []) : mine
      const matches = slice.filter((o) => o && o.rested_by && !knownRestedBy.has(o.rested_by) && String(o.amount ?? '') === String(rec.amount))
      if (submittingCount === 1 && matches.length === 1) {
        const match = matches[0]
        rec.rested_by = match.rested_by
        if (match.order) rec.order = match.order
        delete rec.submitting; delete rec.after_pid
        knownRestedBy.add(match.rested_by)
        save()
      } else if (now - Number(rec.at || 0) >= SUBMIT_GRACE_S) {
        if (rec.replaces) {
          const prev = recs.find((x) => x.rested_by === rec.replaces && x.reused)
          if (prev) delete prev.reused
        }
        recs.splice(i, 1)
        save()
      }
    }
    for (const rec of recs) {
      if (rec.done) continue
      const m = mine.find((o) => o.rested_by === rec.rested_by)
      if (m && m.order && !rec.order) { rec.order = m.order }
      if (m && m.state === 'not_rested') {
        rec.done = 'not_rested'
        rec.done_at = now
        if (rec.replaces) {
          const prev = recs.find((x) => x.rested_by === rec.replaces && x.reused)
          if (prev) { delete prev.reused; prev.done_at = now }
        }
        save()
        log('rest', rec.slot, String(rec.rested_by || '').slice(0, 12), 'not_rested' + (m.note ? ': ' + m.note : ''))
      }
      if (m && m.state === 'refreshing') refreshing.add(rec.rested_by)
    }
    const ids = recs.filter((x) => x.order && !x.done).map((x) => x.order)
    const others = [...(first.others || [])]
    const asked = new Set(ids0.slice(0, RESTING_PER_READ))
    const rest = ids.filter((id) => !asked.has(id))
    for (let i = 0; i < rest.length; i += RESTING_PER_READ) others.push(...((await cmd('order_resting', restingArgs(rest.slice(i, i + RESTING_PER_READ)))).others || []))
    // On the first pass before `opServer` is known, read `info` once to learn the server URL;
    // on subsequent passes, resolve participation statuses BEFORE reading `info` so `fundable` is
    // strictly at least as fresh as every observed `issued` / `released` / `published` state.
    let info = null
    if (!opServer) {
      info = await cmd('info')
      opServer = info.server || null
    }
    const checkPids = []
    for (const x of recs) {
      if (x.done) continue
      if (!x.order) {
        if (x.rested_by) checkPids.push(x.rested_by)
        continue
      }
      if (x.refresh_pid) checkPids.push(x.refresh_pid)
    }
    const { states: statuses, queried } = await fetchParticipationStates(opServer, checkPids, { startOffset: statusCursor })
    if (checkPids.length) statusCursor = (statusCursor + Math.max(1, queried)) % checkPids.length
    // Read `info` AFTER `order_resting` and `fetchParticipationStates` (or re-read if we had to
    // bootstrap `opServer` first and checked any PIDs). If a re-read after bootstrap fails, keep
    // reservations conservatively instead of releasing against a stale snapshot.
    let infoFreshAfterStatus = false
    if (!info) {
      info = await cmd('info')
      opServer = info.server || opServer
      infoFreshAfterStatus = true
    } else if (!checkPids.length) {
      infoFreshAfterStatus = true
    } else {
      try {
        info = await cmd('info')
        opServer = info.server || opServer
        infoFreshAfterStatus = true
      } catch {}
    }
    const op = { server: info.server, operator: info.operator }
    const rawMargin = ((info.server_info || {}).fills || {}).order_margin_seconds
    const margin = rawMargin != null && Number.isFinite(Number(rawMargin)) ? Number(rawMargin) : null
    const depthLimit = Number.isFinite((info.server_info || {}).depth_limit) ? info.server_info.depth_limit : null
    const refreshKeeps = (((info.server_info || {}).fills || {}).refresh_keeps_order) === true
    const room = fundableRoom(info)
    const stale = staleRateAssets(info)
    const deductRoom = (asset, amount) => {
      if (!asset || !room.has(asset)) return
      room.set(asset, room.get(asset) > amount ? room.get(asset) - amount : 0n)
    }
    const reserveUnknown = (asset) => { if (asset && room.has(asset)) room.set(asset, 0n) }
    for (const x of recs) {
      if (x.done) continue
      const asset = String(x.slot || '').split(':')[0]
      if (!x.order) {
        const st = statuses.get(x.rested_by) ?? null
        const prevState = x.part_state
        if (st != null) x.part_state = st
        if (!room.has(asset)) continue
        // Release from `fundable` ONLY when the participation is confirmed in a state that no
        // longer consumes `fundable` AND `info` was read after that observation (or it was already
        // confirmed released on a prior pass). Unrecognized/intermediate states stay reserved.
        const released = st != null
          ? (RELEASED_FROM_FUNDABLE.has(st) && (infoFreshAfterStatus || RELEASED_FROM_FUNDABLE.has(prevState)))
          : RELEASED_FROM_FUNDABLE.has(prevState)
        if (!released) {
          if (x.fronted != null) deductRoom(asset, big(x.fronted))
          else reserveUnknown(asset)
        }
        continue
      }
      const served = others.find((o) => o.order === x.order)
      const authoritativeTerminal = !!(served && DONE.has(served.state) && served.state !== 'cancelled')
      const coinAdvanced = !!(served && served.coin && x.refresh_coin && served.coin !== x.refresh_coin)
      const st = x.refresh_pid ? (statuses.get(x.refresh_pid) ?? null) : null
      const prevRefState = x.refresh_part_state
      if (x.refresh_pid && st != null) x.refresh_part_state = st
      if (st === 'released' && !x.refresh_released_at) x.refresh_released_at = now
      let isRefreshing = !authoritativeTerminal && ((served && served.state === 'refreshing') || refreshing.has(x.rested_by))
      if (!isRefreshing && !authoritativeTerminal && (x.refresh_pid || x.refresh_submitting) && !coinAdvanced) {
        const withinSubmitGrace = now - Number(x.refresh_at || 0) < REFRESH_PUBLISH_GRACE_S
        const withinReleaseGrace = now - Number(x.refresh_released_at || now) < REFRESH_PUBLISH_GRACE_S
        const stillInFlight = st != null
          ? (IN_FLIGHT_PART.has(st) || (st === 'released' && withinReleaseGrace))
          : (withinSubmitGrace && !['void', 'expired'].includes(prevRefState))
        if (stillInFlight) {
          isRefreshing = true
          refreshing.add(x.rested_by)
        }
      }
      if (!isRefreshing) continue
      if (!room.has(asset)) continue
      const released = st != null
        ? (RELEASED_FROM_FUNDABLE.has(st) && (infoFreshAfterStatus || RELEASED_FROM_FUNDABLE.has(prevRefState)))
        : RELEASED_FROM_FUNDABLE.has(prevRefState)
      if (!released) {
        if (x.refresh_fronted != null) deductRoom(asset, big(x.refresh_fronted))
        else reserveUnknown(asset)
      }
    }
    const roomBeforePass = new Map(room)
    const restedAssets = new Set()
    const skippedRoom = new Map()
    const skippedStale = new Set()
    const noteRoomWait = (asset, need, have) => {
      const prev = skippedRoom.get(asset)
      if (!prev || need < prev.need) skippedRoom.set(asset, { need, have })
    }
    const listed = new Set()
    let listedRead = false
    try { for (const o of (await seqob.fetchMyOrders(makerPub))) listed.add(o.offer_id || o.offerId); listedRead = true } catch {}
    // Retry any pending relay cancellations from prior passes whose relay call failed or was interrupted.
    for (const rec of recs) {
      if (!rec.done || !rec.relay_cancel_pending) continue
      if (listedRead && !listed.has(rec.offer_id)) { delete rec.relay_cancel_pending; save(); continue }
      try {
        await seqob.signAndCancel(rec.offer_id, priv, now)
        delete rec.relay_cancel_pending
        save()
      } catch (e) {
        if (RELAY_ALREADY_GONE.test(String(e && e.message))) { delete rec.relay_cancel_pending; save() }
      }
    }
    const rates = liveRates()
    for (const rec of recs) {
      if (rec.done || !rec.order) continue
      const served = others.find((o) => o.order === rec.order)
      if (!served) continue
      const authoritativeTerminal = DONE.has(served.state) && served.state !== 'cancelled'
      // A refresh under way: the order's coin is given up in a round for a fresh coin of the same
      // order, which the operator may read as cancelled until the new coin is published.
      if (!authoritativeTerminal && (served.state === 'refreshing' || refreshing.has(rec.rested_by))) continue
      if (rec.refresh_fronted || rec.refresh_pid || rec.refresh_at || rec.refresh_coin || rec.refresh_part_state || rec.refresh_submitting || rec.refresh_released_at) {
        delete rec.refresh_fronted; delete rec.refresh_pid; delete rec.refresh_at; delete rec.refresh_coin; delete rec.refresh_part_state; delete rec.refresh_submitting; delete rec.refresh_released_at
      }
      if (DONE.has(served.state)) {
        if (served.state === 'cancelled' && rec.cancel_pending) {
          if (rec.cancel_pending.back) rec.back = rec.cancel_pending.back
          rec.done = rec.cancel_pending.done || 'cancelled'
          rec.relay_cancel_pending = true
          delete rec.cancel_pending
        } else {
          delete rec.cancel_pending
          rec.done = served.state
        }
        rec.done_at = now
        save()
        log('rest', rec.slot, rec.order.slice(0, 12), served.state === 'lost' ? `lost: its value is whole in coin ${served.exit_coin}, home by its exit` : rec.done)
        continue
      }
      if (rec.cancel_pending) { delete rec.cancel_pending }
      if (served.state !== 'resting' && served.state !== 'exhausted') continue
      const p = (r.pairs || []).find((x) => x.give + ':' + x.want === rec.slot.split('#')[0])
      const rate = p && (p.price ? rates.get(p.give + ':' + p.want) : p)
      // A level filled down to a small remainder is rested again at its whole size, as a level
      // filled whole is: what is left of it is too little for the trades it is there for.
      const low = big(served.value || 0) * 100n < big(rec.amount) * BigInt(r.refill_pct ?? 25)
      const off = !!(rate && offPrice(rec, rate, r.reprice_bps ?? 300))
      const through = !!(p && p.price && rate && throughMid(rec, rate, (cfg.prices || {}).spread_bps, r.guard_bps))
      const timing = restOrderTiming(served, now, margin)
      const wantsCancel = off || through || low
      const upkeep = restUpkeep(served, { depthLimit, refreshKeeps, wantsCancel, nowUnix: now, marginSecs: margin })
      if (upkeep === 'refresh') {
        const asset = served.asset || String(rec.slot || '').split(':')[0]
        const minNeed = big(served.value || 0)
        let refreshedNow = false
        if (asset && stale.has(asset)) {
          skippedStale.add(asset)
        } else if (asset && room.has(asset) && room.get(asset) < minNeed) {
          noteRoomWait(asset, minNeed, room.get(asset))
        } else {
          let q, fronted
          let quoted = false
          try {
            q = await cmd('order_refresh_resting_quote', { order: rec.order })
            fronted = minNeed + big(q && q.change)
            quoted = true
          } catch (e) { log('rest refresh', rec.slot, e.message) }
          if (quoted) {
            if (asset && room.has(asset) && room.get(asset) < fronted) {
              noteRoomWait(asset, fronted, room.get(asset))
            } else {
              // Persist write-ahead refresh intent before submitting so a disk error fails before
              // the operator accepts the refresh and rolls back in-memory state cleanly.
              // Use the quoted coin (`q.coin`) so a partial fill between `order_resting` and the
              // quote is never mistaken for refresh completion.
              rec.refresh_submitting = true
              rec.refresh_fronted = fronted.toString()
              rec.refresh_at = Math.floor(Date.now() / 1000)
              rec.refresh_coin = (q && q.coin) || served.coin || null
              try { save() } catch (e) {
                delete rec.refresh_submitting; delete rec.refresh_fronted; delete rec.refresh_at; delete rec.refresh_coin
                throw e
              }
              let res
              try {
                res = await cmd('order_refresh_resting', { order: rec.order, shown: q })
              } catch (e) {
                if (DEFINITIVE_REFUSAL.test(String(e && e.message))) {
                  delete rec.refresh_submitting; delete rec.refresh_fronted; delete rec.refresh_at; delete rec.refresh_coin
                  save()
                } else {
                  // Ambiguous transport/library error: reserve funding, force a holdings reread,
                  // and skip relisting the old coin while the refresh may already be underway.
                  deductRoom(asset, fronted)
                  changed = true
                  refreshedNow = true
                }
                log('rest refresh', rec.slot, e.message)
                res = null
              }
              if (res) {
                delete rec.refresh_submitting
                rec.refresh_pid = res.participation || null
                rec.refresh_part_state = typeof res.answer_state === 'string' ? res.answer_state : 'pending'
                deductRoom(asset, fronted)
                if (asset) restedAssets.add(asset)
                changed = true
                refreshedNow = true
                const why = served.state === 'exhausted' ? 'its fills are used'
                  : (depthLimit != null && Number(served.hops ?? 0) + REFRESH_WITHIN_HOPS >= depthLimit) ? `its coin is ${served.hops} reassignments deep, the limit ${depthLimit}`
                    : timing.coinNearExpiry ? 'its coin nears expiry'
                      : `its coin is at the depth limit ${depthLimit} before cancel`
                log('rest', rec.slot, rec.order.slice(0, 12), `refreshed in the next round: ${why}`)
                save()
              }
            }
          }
        }
        // Only fall through to relay listing when refresh was deferred/failed on an order that is
        // still validly priced and fillable (never relist one due for cancellation).
        if (refreshedNow || wantsCancel || timing.refundExpired) continue
      }
      if (upkeep === 'cancel') {
        let q
        try {
          q = await cmd('order_cancel_resting_quote', { order: rec.order })
        } catch (e) { log('rest cancel', rec.slot, e.message); continue }
        const expiredOnly = !low && !off && !through && (timing.refundExpired || timing.coinNearExpiry || timing.coinPastExit)
        const doneState = low ? 'refilled' : expiredOnly ? 'expired' : 'repriced'
        const backVal = !low ? String(((q || {}).gets || {}).amount || '') : ''
        // Persist write-ahead cancel intent before submitting so a crash or ambiguous failure
        // after operator acceptance still recovers `rec.back` and retries relay cancellation.
        rec.cancel_pending = { done: doneState, back: backVal }
        try { save() } catch (e) { delete rec.cancel_pending; throw e }
        try {
          await cmd('order_cancel_resting', { order: rec.order, shown: q })
        } catch (e) {
          if (DEFINITIVE_REFUSAL.test(String(e && e.message))) { delete rec.cancel_pending; save() }
          else changed = true
          log('rest cancel', rec.slot, e.message)
          continue
        }
        delete rec.cancel_pending
        if (!low) rec.back = backVal
        rec.done = doneState
        rec.done_at = now
        rec.relay_cancel_pending = true
        changed = true
        save()
        try {
          await seqob.signAndCancel(rec.offer_id, priv, now)
          delete rec.relay_cancel_pending
          save()
        } catch (e) {
          if (RELAY_ALREADY_GONE.test(String(e && e.message))) { delete rec.relay_cancel_pending; save() }
        }
        const why = low ? `holds ${served.value} of ${rec.amount}: cancelled to be rested at its whole size`
          : through ? 'the feed\'s mid moved through it: cancelled to be rested at the feed\'s rate'
            : off ? 'cancelled to be rested at the feed\'s rate'
              : timing.refundExpired ? 'reached its delist time: cancelled to be rested anew'
                : 'its coin nears expiry: cancelled to be rested anew'
        log('rest', rec.slot, rec.order.slice(0, 12), why)
        continue
      }
      // An order whose fills are used takes none: it is not listed until a refresh renews them.
      if (served.state !== 'resting') continue
      // listed again when the relay has no live listing of it (a restart), or the listing is near its end
      const due = !listed.has(rec.offer_id) || !rec.relay_expires || Number(rec.relay_expires) - now < 3600 || rec.posted_coin !== served.coin
      if (!due) continue
      const offer = restOffer(rec, served, op, now, margin)
      if (!offer) continue
      try {
        offer.created_at_unix = String(now)
        await seqob.postRestingOffer(offer, priv)
        rec.relay_expires = Number(offer.expires_at_unix); rec.posted_coin = served.coin
        log('rest', rec.slot, rec.order.slice(0, 12), 'listed at the relay')
      } catch (e) {
        if (/already resting|already listed/i.test(e.message)) { rec.posted_coin = served.coin; rec.relay_expires = rec.relay_expires || now + 3600 } else { log('rest post', rec.slot, e.message); continue }
      }
      save()
    }
    // Levels with no live order are rested again, top-of-book levels first across pairs, from coins
    // spendable now and within the operator's fundable room.
    let made = 0
    const maxNew = r.max_new_per_pass ?? 6
    const sp = await spendable()
    const med = now - 3600
    const pairs = (r.pairs || []).map((p) => {
      const rate = p.price ? rates.get(p.give + ':' + p.want) : p
      return rate ? { p, rate, lad: ladderOf(p, cfg), sizes: restSizes(p, cfg) } : null
    }).filter(Boolean)
    const maxLevels = pairs.reduce((m, e) => Math.max(m, e.sizes.length), 0)
    const bids = new Map()
    const pairBlocked = new Set()
    // Do not submit additional new orders while an ambiguous write-ahead rest intent is awaiting
    // reconciliation, preventing cross-slot adoption of equal-sized participations.
    let hasAmbiguousSubmit = recs.some((x) => !x.done && x.submitting)
    for (let k = 0; k < maxLevels && made < maxNew && !hasAmbiguousSubmit; k++) {
      for (const { p, rate, lad, sizes } of pairs) {
        if (made >= maxNew || hasAmbiguousSubmit) break
        if (k >= sizes.length) continue
        const pairKey = p.give + ':' + p.want
        if (pairBlocked.has(pairKey)) continue
        const slot = `${pairKey}#${k}`
        if (recs.some((x) => x.slot === slot && !x.done)) continue
        if (notRestedWait(recs, slot, now) > 0) continue
        if (stale.has(p.give)) { skippedStale.add(p.give); continue }
        // A level cancelled to be repriced or expired is rested again at what its coin came back with.
        const prior = recs.filter((x) => x.slot === slot && (x.done === 'repriced' || x.done === 'expired') && x.back && !x.reused).pop()
        const size = restSize(sizes[k], prior && prior.back)
        const t = restTerms(size, rate, lad.stepBps, k)
        if ((sp.get(p.give) || 0n) < t.amount + big(cfg.fee_margin_rest || 0)) continue
        if (room.has(p.give) && room.get(p.give) < t.amount) { noteRoomWait(p.give, t.amount, room.get(p.give)); continue }
        if (!bids.has(pairKey)) bids.set(pairKey, await bestBid(relay, p.give, p.want))
        const bid = bids.get(pairKey)
        if (crossesBook(t, bid, r.guard_bps)) { log('rest', slot, `not rested: its rate would cross the book's best bid ${bid}`); continue }
        const args = { sell: p.give, amount: t.amount.toString(), want: p.want, rate_num: t.rate_num.toString(), rate_den: t.rate_den.toString(),
          min_lot: String(t.amount / 100n > 0n ? t.amount / 100n : 1n), expiry: med + Math.floor((r.days ?? 7) * 86400) }
        let q, fronted, locked
        try {
          q = await cmd('order_rest_quote', args, true)
          fronted = t.amount + big(q && q.change)
          locked = fronted + big(q && q.fee && q.fee.amount)
        } catch (e) { log('rest', slot, e.message); pairBlocked.add(pairKey); continue }
        if (room.has(p.give) && room.get(p.give) < fronted) { noteRoomWait(p.give, fronted, room.get(p.give)); continue }
        // Persist write-ahead intent BEFORE submitting `order_rest` so a disk failure aborts
        // before submission and an interruption after submission can reconcile from `mine`.
        const afterPid = mine.length ? (mine[mine.length - 1] && mine[mine.length - 1].rested_by) || null : null
        const submitAt = Math.floor(Date.now() / 1000)
        const intent = { slot, rested_by: null, order: null, offer_id: hex(randomBytes(16)), amount: t.amount.toString(),
          fronted: fronted.toString(), part_state: 'pending', submitting: true,
          ...(afterPid ? { after_pid: afterPid } : {}),
          ...(prior ? { replaces: prior.rested_by } : {}),
          rate_num: t.rate_num.toString(), rate_den: t.rate_den.toString(), at: submitAt }
        recs.push(intent)
        if (prior) prior.reused = true
        try { save() } catch (e) {
          recs.pop()
          if (prior) delete prior.reused
          throw e
        }
        let res
        try {
          res = await cmd('order_rest', { ...args, shown: q }, true)
        } catch (e) {
          if (DEFINITIVE_REFUSAL.test(String(e && e.message))) {
            const pos = recs.indexOf(intent)
            if (pos >= 0) recs.splice(pos, 1)
            if (prior) delete prior.reused
            save()
          } else {
            // Ambiguous transport/library error: keep the write-ahead intent, reserve its room,
            // force a holdings reread, and pause further new rests until reconciled.
            deductRoom(p.give, fronted)
            const prevSp = sp.get(p.give) || 0n
            sp.set(p.give, prevSp > locked ? prevSp - locked : 0n)
            changed = true
            hasAmbiguousSubmit = true
          }
          log('rest', slot, e.message)
          pairBlocked.add(pairKey)
          continue
        }
        delete intent.submitting; delete intent.after_pid
        intent.rested_by = res.order
        intent.part_state = (res && typeof res.state === 'string') ? res.state : 'pending'
        const prevSp = sp.get(p.give) || 0n
        sp.set(p.give, prevSp > locked ? prevSp - locked : 0n)
        deductRoom(p.give, fronted)
        restedAssets.add(p.give)
        made++
        changed = true
        log('rest', slot, 'rested', t.amount.toString(), 'for', t.want.toString())
        save()
      }
    }
    // Update wait-state trackers from pre-submission room and actual pass progress so hitting
    // `max_new_per_pass`, backoff, or low spendable cannot emit false recovery, while a waited
    // asset that successfully placed an order clears cleanly.
    for (const [a, prev] of [...waitingRoom]) {
      if (skippedRoom.has(a)) continue
      if (!roomBeforePass.has(a) || roomBeforePass.get(a) >= prev.need || restedAssets.has(a)) waitingRoom.delete(a)
      else waitingRoom.set(a, { need: prev.need, have: roomBeforePass.get(a) })
    }
    for (const [a, x] of skippedRoom) waitingRoom.set(a, x)
    const nextRoomLog = [...waitingRoom].sort(([a], [b]) => (a < b ? -1 : 1)).map(([a, x]) => `${a.slice(0, 8)} (needs ${x.need}, operator can fund ${x.have})`).join(', ')
    if (nextRoomLog !== roomWaitLog) {
      log(nextRoomLog ? 'rest waits for operator funding: ' + nextRoomLog : 'rest operator funding room open again')
      roomWaitLog = nextRoomLog
    }
    for (const a of [...waitingStale]) if (!stale.has(a)) waitingStale.delete(a)
    for (const a of skippedStale) waitingStale.add(a)
    const nextStaleLog = [...waitingStale].sort().map((a) => a.slice(0, 8)).join(', ')
    if (nextStaleLog !== staleRateLog) {
      log(nextStaleLog ? 'rest waits for fresh operator rate: ' + nextStaleLog : 'rest operator rates fresh again')
      staleRateLog = nextStaleLog
    }
    // Keep the record short: what ended more than a day ago goes, unless an active replacement
    // references it, a relay cancellation is pending retry, or it is the latest unused returned-
    // coin hint for a currently unfilled slot.
    const referenced = new Set(recs.filter((x) => !x.done && x.replaces).map((x) => x.replaces))
    const activeSlots = new Set(recs.filter((x) => !x.done).map((x) => x.slot))
    const keepHints = new Set()
    const seenHintSlot = new Set()
    for (let i = recs.length - 1; i >= 0; i--) {
      const x = recs[i]
      if ((x.done === 'repriced' || x.done === 'expired') && x.back && !x.reused && !activeSlots.has(x.slot) && !seenHintSlot.has(x.slot)) {
        seenHintSlot.add(x.slot)
        keepHints.add(x)
      }
    }
    recs = recs.filter((x) => !x.done || x.relay_cancel_pending || referenced.has(x.rested_by) || keepHints.has(x) || now - (x.done_at || x.at || now) < 86400)
    save()
    return changed
  }

  return { tick, makerPub, records: () => recs }
}
