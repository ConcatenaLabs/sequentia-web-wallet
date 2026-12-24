// The user-mode composer's BTC trades: an asset for BTC, or BTC for an asset, in one hash-lock.
//
// The asset moves inside the operator's tree under a payment hash (the leaf library's
// `lightning_pay` and `lightning_receive` under a hash, the operator settling it between its own
// two wallets); the BTC moves over Bitcoin Lightning under the same hash, between the person's
// Bitcoin Lightning wallet and the maker's node. BTC is never a leaf and never pegged.
//
// The hash is always the one whoever receives the BTC makes, and whoever gives the asset locks
// first; the BTC is paid only once the leaf received under the hash is held for good:
//   selling an asset for BTC   the wallet makes a Bitcoin invoice (its own preimage); the maker
//                              asks to receive the asset under that hash; the wallet's leaf pays
//                              it; once the maker's leaf has come it pays the wallet's invoice,
//                              learns the preimage from it, and claims. The wallet then hands
//                              the preimage to the operator too, so its own payment is settled
//                              even if the maker never claims.
//   buying an asset with BTC   the maker makes a Bitcoin invoice; the wallet asks for the asset
//                              under its hash, two ways at once, and the maker takes one:
//                              - a lock straight to the wallet (`htlc-2`, the library's
//                                `lock_request`), when the maker offers it (its firm answer's
//                                `lock`), the operator co-signs locks and the lock fits the
//                                wallet's instant limit: the maker's coins move into a leaf the
//                                wallet claims with the preimage and the maker takes back by
//                                script from its timeout. It is the wallet's at once, out of
//                                round, so the wallet pays once `lock_ready` says it is held (its
//                                record the request's, its rounds final, its home date far
//                                enough off): no round is waited for. Just before it pays, the
//                                library marks the lock paid (`lock_paid`), so it is taken home
//                                at its home date unless claimed; a payment that then fails for
//                                good clears the mark (`lock_unpaid`), so the lock goes back to
//                                the maker out of round from its timeout;
//                              - a receive through the operator (`htlc-1`), which the maker's leaf
//                                pays: the wallet's leaf is made in the operator's next round, and
//                                the wallet pays once that leaf is held and final, with its home
//                                date far enough off.
//                              Either way the wallet then pays the maker's invoice, learns the
//                              preimage, hands it to the operator at once (so any device of the
//                              wallet claims, the page open or not), and claims.
// Neither side can take what it gets before paying: the lock or the leaf received under the hash
// opens to the wallet only with the preimage (a lock comes back to the maker by script from its
// timeout), and the preimage comes out only when the BTC is paid.
//
// deps.refAtoms(asset, atoms), when given: what `atoms` of `asset` are worth in reference atoms at the
// node's fee rate (null when the node gives none), the measure of the library's instant limit.
//
// deps.btc, the wallet's Bitcoin Lightning (null when it has none): balance(), invoice({sats}),
// decode(invoice), invoiceStatus(hash), cancelInvoice(hash), pay({invoice, maxFeeSats, maxDelay}),
// payStatus(hash), payRoute?(invoice) -> {fee, delay} or payFee?(invoice) — see tooling/cln-rpc.mjs
// clnBitcoinWallet and btc-lightning.js for two.
//
// A payment of BTC is bounded by the whole lock of its route (`delay`, the final delta and every hop's
// on the way), when the wallet can say what it is; else by the invoice's final delta alone, which only a
// payment to a direct peer meets. `delay` is the longest the payment can keep the wallet's own coins
// locked before its preimage is out: from a Bitcoin ark, the wallet's lock to the ark's server and the
// exit after it (btc-ark.js arkPayHold), not the server's onward route, which is shorter. The lock of
// what a purchase buys is sized on it (needSeconds). A wallet whose payRoute throws gives no terms.

import { nextFinalBy, settleMinutesOf } from './default-arca.js'

const big = (v) => { try { return BigInt(v ?? 0) } catch { return 0n } }

const ceilDiv = (a, b) => (a + b - 1n) / b
const validRouteDelay = (v) => v != null && typeof v !== 'boolean' && (typeof v !== 'string' || v.trim() !== '') && Number.isSafeInteger(Number(v)) && Number(v) > 0

// Whether a level of a desk's quotes can price anything: a positive rate, and bounds in order.
const usable = (e) => !!e && [e.rateNum, e.rateDen, e.minReceive, e.maxReceive].every((v) => typeof v === 'bigint') &&
  e.rateNum > 0n && e.rateDen > 0n && e.minReceive >= 0n && e.maxReceive >= e.minReceive

// What the wallet allows the Bitcoin leg: a Bitcoin block at half its pace (the clocks meet only
// in wall time), the blocks a payment's lock may run past its final delta, and the hour the
// receiver keeps to claim after the latest moment the preimage can come out.
export const BITCOIN_BLOCK_SECONDS = 1200
export const EXTRA_BLOCKS = 6
export const REACTION_SECONDS = 3600
// Buying with BTC, how long the wallet waits for the maker to pay its asset into the wallet's
// receive. Nothing of the wallet's has moved by then: past it the trade comes back.
export const MAKER_LOCK_MS = 5 * 60 * 1000
// A Bitcoin invoice the wallet pays must have at least this long to run (v1 unheld mode), or
// HOLD_INVOICE_LEFT_SECONDS when paying a hold invoice immediately on confirm.
export const INVOICE_LEFT_SECONDS = 600
export const HOLD_INVOICE_LEFT_SECONDS = 60
// Buying with BTC on a lock straight from the maker, the wait the page states before the library's
// first answer: what the maker's lock usually takes, and the wallet's read of it. No rule bounds it:
// past MAKER_LOCK_MS the trade comes back.
export const LOCK_WAIT_MS = 60 * 1000
// What a lock's timeout leaves beyond the earliest the wallet's payment can use it, for the time
// between asking for the lock and paying (the maker's lock landing, the wallet reading it).
export const LOCK_PAY_SLACK_SECONDS = 1800
// What the maker adds to the earliest timeout the wallet takes (the desk's LOCK_SPARE_SECONDS).
export const LOCK_SPARE_SECONDS = 3600
// A purchase found ready longer ago than this, its BTC not paid yet (the page closed, the wallet's
// Lightning did not answer), is checked to be held still before the BTC goes out.
export const RECHECK_MS = 10 * 1000
// How long a call to pay whose answer the page lost (the page closed, the call threw) may still start
// a payment at the wallet's Lightning: the LSP's own call runs 60 s and its direct hop up to 105 s
// more; Bark records a payment before its first HTLC leaves. Until then "no payment" is not taken for
// certain. A call that was answered can start nothing more: Bark keeps a payment from before its first
// HTLC until it is paid or revoked, and the LSP reads one in flight while its call for it runs.
export const PAY_SETTLE_MS = 5 * 60 * 1000
// Desk swap states accepted from /v1/btc/lock before sending a hold payment, and states from
// /v1/btc/paid that confirm a hold swap is still active versus terminally closed.
const HOLD_LOCK_READY_STATES = new Set(['awaiting_hold', 'locking', 'locked'])
const HOLD_DESK_ACTIVE_STATES = new Set(['locking', 'locked', 'settled', 'done'])
const HOLD_DESK_TERMINAL_STATES = new Set(['lapsed', 'void', 'released', 'returned'])

// The seconds of median time the leaf received under the hash must keep before its home date,
// for a Bitcoin payment of an invoice whose final delta is `minFinalCltv` blocks.
export function needSeconds (minFinalCltv) {
  return (Number(minFinalCltv || 18) + EXTRA_BLOCKS) * BITCOIN_BLOCK_SECONDS + REACTION_SECONDS
}

// Whether the operator, by its `info` (the leaf library's `server_info`), co-signs locks between two
// holders (`htlc-2`).
export function operatorLocks (serverInfo) {
  const l = serverInfo && serverInfo.templates && serverInfo.templates.list
  return Array.isArray(l) && l.includes('htlc-2')
}

// The earliest timeout (a median time) the wallet takes for a lock it pays for with a Bitcoin
// payment that needs `need` seconds (needSeconds): its home date, the timeout less the unroll of its
// path (the library allows the larger of two blocks a step and the operator's unroll; twice the
// unroll is taken here), its exit delay and ten minutes, still `need` and the slack away. `info` is
// the leaf library's `info`. -> the median time, or null when the lock would run past the
// operator's furthest with the maker's spare hour.
export function lockMinTimeout (info, need, nowSeconds) {
  const median = Number(info && info.tip && info.tip.median_time) || nowSeconds
  const si = (info && info.server_info) || {}
  const exit = Number((info && info.exit_delay_units) || 0) * 512
  const unroll = Number(si.locks && si.locks.unroll_seconds) || 3600
  const t = median + Number(need) + exit + 2 * unroll + 600 + LOCK_PAY_SLACK_SECONDS
  const most = Number(si.locks && si.locks.max_seconds) || 14 * 86400
  return t + LOCK_SPARE_SECONDS <= median + most ? t : null
}

// Whether a lock of `atoms` of `asset` fits the wallet's instant room now, by the library's
// `coin_places` (`instant_limit.room`, in reference atoms) and the asset's worth (`refAtoms`): always
// while the wallet sets no limit; never while the asset has no rate. A lock goes into no round, so
// one past the room would never be held: it is not asked for. Nine tenths of the room, for the
// coins that arrive meanwhile.
export function lockFits (places, worth) {
  const lim = places && places.instant_limit
  if (!lim) return true
  if (worth == null) return false
  return big(worth) * 10n <= big(lim.room) * 9n
}

export function btcTrades ({ run, deps, put, log, now, settleStep, maxFeePpm }) {
  // Read at each use: a page learns whether its Bitcoin Lightning is there after it starts.
  const B = () => deps.btc
  const post = (url, b) => deps.fetchJson(url, { method: 'POST', body: JSON.stringify(b) })
  const release = (maker, swap) => { if (maker && swap) try { Promise.resolve(post(maker + '/v1/btc/release', { swap })).catch(() => {}) } catch {} }
  // The calls to pay this page has made that have not answered yet, by payment hash.
  const payCalls = new Map()
  // Before a smaller offer is asked for, the larger one is let go of and the maker has answered:
  // it holds what an offer gives until the offer is released.
  const releaseNow = async (maker, swap) => { if (maker && swap) { try { await post(maker + '/v1/btc/release', { swap }) } catch {} } }

  // Firm terms of one entry (source 'btc-gateway') for `pay` of the pay asset. `onStep(key)`, when
  // given, is told each step as it starts (user-trade.js tradeSteps); `onRefused(e)` is told the
  // wallet's own refusal of the payment it checks. `refresh`, when given, reads the desk's levels
  // again (null when it is not to be read): asked at most once, when a firm offer is over the
  // level's price and nothing else is wrong with it, since the desk's price may have moved since its
  // quotes were read.
  async function firm (entry, payAsset, receiveAsset, pay, have, sized, onStep = null, onRefused = null, refresh = null) {
    // The wallet read once: every step of these terms, and what lets go of them, is on the same one.
    const b = B()
    if (!b || !usable(entry)) return null
    // What a candidate keeps of it, to let go of its invoice there. Not enumerable: never stored.
    const onWallet = (parts) => Object.defineProperty(parts, 'wallet', { value: b })
    const step = (k) => { if (onStep) try { onStep(k) } catch {} }
    let size = sized
    // Lets go of the offer and the invoice in hand, when there are any.
    let held = null
    const cancel = (hash) => { try { Promise.resolve(b.cancelInvoice(hash)).catch(() => {}) } catch (e) { log('[user trade] btc cancel:', e && e.message) } }
    let refreshed = false
    // Whether the desk's levels, read again, price `want` of the pay asset for `n` of the other:
    // then that level is the one held to from here on. A firm offer is never its own price.
    // Never throws: whatever goes wrong reads as not repriced.
    const repriced = async (n, want) => {
      if (!refresh || refreshed) return false
      refreshed = true
      try {
        const fresh = ((await refresh()) || []).find((e) => usable(e) && n >= e.minReceive && n <= e.maxReceive && want <= ceilDiv(n * e.rateNum, e.rateDen))
        if (!fresh) return false
        entry = fresh.minReceive > 0n ? fresh : { ...fresh, minReceive: 1n }
        return true
      } catch (e) { log('[user trade] btc quotes refresh:', e && e.message); return false }
    }
    const terms = async () => {
      if (receiveAsset === 'BTC') {
        // Selling an asset for BTC: the wallet's invoice first, so the maker's receive is under the
        // wallet's hash.
        let sats = size.receive
        for (let i = 0; i < 4; i++) {
          let inv, o, q
          step('invoice')
          try { inv = await b.invoice({ sats, description: 'trade' }) } catch (e) { log('[user trade] btc invoice:', e.message); return null }
          held = () => cancel(inv.payment_hash)
          step('firm')
          try { o = await post(entry.maker + '/v1/btc/firm', { give_asset: 'BTC', want_asset: payAsset, give: String(sats), invoice: inv.invoice }) }
          catch (e) { log('[user trade] maker btc firm:', e.message); held(); return null }
          const drop = () => { release(entry.maker, o && o.swap); cancel(inv.payment_hash) }
          held = drop
          step('check')
          // The wallet's own refusal (its coins of the asset fall short now) is told to the quote, which
          // then says so, never that the other side gave no price (#666).
          try { q = await run('lightning_pay_quote', { invoice: o.invoice, asset: payAsset, max_fee_ppm: maxFeePpm }) } catch (e) { log('[user trade] lightning_pay_quote:', e.message); if (onRefused) try { onRefused(e, { paying: big(o.want) }) } catch {} drop(); return null }
          // The maker's invoice is under the wallet's own hash, for the asset paid, at the price quoted.
          const hashBad = q.payment_hash !== inv.payment_hash
          const assetBad = q.asset !== payAsset
          const amountBad = big(q.amount) !== big(o.want)
          if (hashBad) log('[user trade] btc invoice hash: not the wallet\'s')
          if (assetBad) log(`[user trade] btc invoice asset: invoice=${q.asset} paid=${payAsset}`)
          if (amountBad) log(`[user trade] btc invoice amount: invoice=${q.amount} want=${o.want}`)
          const fair = ceilDiv(sats * entry.rateNum, entry.rateDen)
          let priceBad = big(o.want) > fair
          if (priceBad) {
            log(`[user trade] btc invoice price: want=${o.want} book=${fair}`)
            if (!hashBad && !assetBad && !amountBad) priceBad = !(await repriced(sats, big(o.want)))
          }
          if (hashBad || assetBad || amountBad || priceBad) { drop(); return null }
          // The change the payment leaves is settled in the operator's next round as part of the trade,
          // so a wallet that sells again and again does not pile up reassignments on it; the settle's
          // fee, at the change's expiry (the earliest of the coins it comes from), is on the ticket.
          let sc = null
          if (big(q.change) > 0n && Array.isArray(q.gives)) {
            try {
              const given = ((await run('coins')) || []).filter((c) => q.gives.includes(c.leaf_id))
              const expiry = Math.min(...given.map((c) => Number(c.expiry)).filter((x) => x > 0))
              sc = await run('settle_quote', { asset: payAsset, value: String(q.change), expiry })
            } catch (e) { log('[user trade] settle_quote:', e.message); drop(); return null }
          }
          const spends = big(q.spends) + (sc ? big(sc.fee) : 0n)
          const limit = pay < have ? pay : have
          if (spends > limit) {
            held = null
            cancel(inv.payment_hash)
            await releaseNow(entry.maker, o.swap)
            sats = sats - ((spends - limit) * entry.rateDen + entry.rateNum - 1n) / entry.rateNum - 1n
            if (sats < entry.minReceive) return null
            continue
          }
          return { source: entry.source, id: entry.id, entry, receive: sats, give: spends, dir: 'sell',
            fees: [{ asset: payAsset, atoms: spends - big(q.amount) }], btc: onWallet({ invoice: inv, offer: o, quote: q, settle: sc }) }
        }
        return null
      }
      // Buying an asset with BTC: the maker's invoice, and what the wallet's leaf would hold.
      let give = size.receive
      // Cache operator info and coin places across retries of one firm() call so sizing down does
      // not repeat operator RPCs or flip htlc-2 eligibility mid-loop.
      let lockCache = null
      for (let i = 0; i < 4; i++) {
        let o, d, rq, sq
        step('firm')
        try { o = await post(entry.maker + '/v1/btc/firm', { give_asset: receiveAsset, want_asset: 'BTC', give: String(give), hold: true }) }
        catch (e) { log('[user trade] maker btc firm:', e.message); return null }
        held = () => release(entry.maker, o && o.swap)
        step('check')
        try { d = await b.decode(o.invoice) } catch (e) { log('[user trade] btc decode:', e.message); release(entry.maker, o.swap); return null }
        const needed = o.hold === true ? HOLD_INVOICE_LEFT_SECONDS : INVOICE_LEFT_SECONDS + 1800
        const expired = () => {
          const left = d.expires_at - now() / 1000
          if (left >= needed) return false
          log(`[user trade] btc invoice expiry: left=${left} required=${needed}`)
          return true
        }
        const amountBad = big(d.sats) !== big(o.want)
        if (amountBad) log(`[user trade] btc invoice amount: invoice=${d.sats} want=${o.want}`)
        let expiryBad = expired()
        const fair = ceilDiv(give * entry.rateNum, entry.rateDen)
        let priceBad = big(o.want) > fair
        if (priceBad) {
          log(`[user trade] btc invoice price: want=${o.want} book=${fair}`)
          if (!amountBad && !expiryBad) {
            priceBad = !(await repriced(give, big(o.want)))
            // The invoice ran on while the quotes were read again.
            if (!priceBad) expiryBad = expired()
          }
        }
        if (amountBad || expiryBad || priceBad) {
          release(entry.maker, o.swap); return null
        }
        // The route's fee and whole lock, which the payment is held to (a payment to the maker's
        // node through another takes the hops' deltas as well as the invoice's; one from the ark,
        // the wallet's own lock to its server and the exit after it). A wallet that refuses to say
        // gives no terms: never the invoice's final delta in its place.
        let rt = null
        if (b.payRoute) {
          try { rt = await b.payRoute(o.invoice) } catch (e) { log('[user trade] btc route:', e && e.message); release(entry.maker, o.swap); return null }
          if (!rt || !validRouteDelay(rt.delay)) { log('[user trade] btc route: invalid delay'); release(entry.maker, o.swap); return null }
        }
        const fee = rt ? big(rt.fee) : big(b.payFee ? await b.payFee(o.invoice).catch(() => null) : 0n)
        const routeDelay = rt ? Number(rt.delay) : Number(d.min_final_cltv || 18)
        let willLock = false
        let claimed = 0n
        let receiveFee = 0n
        let claimMargins = 0n
        try {
          rq = await run('lightning_receive_quote', { asset: receiveAsset, amount: String(give), max_fee_ppm: maxFeePpm })
          if (Array.isArray(o && o.lock) && o.lock.includes('htlc-2') && !lockCache) {
            const inf = await run('info').catch(() => null)
            const pl = inf && operatorLocks(inf.server_info) ? await run('coin_places').catch(() => null) : null
            lockCache = { info: inf, places: pl }
          }
          const ls = lockCache ? await lockSpec(o, receiveAsset, String(give), routeDelay, lockCache.info, lockCache.places) : null
          willLock = !!(ls && ls.min != null)
          const gross = rq.amount != null ? big(rq.amount) : give
          claimMargins = big(rq.claim_margins)
          receiveFee = willLock ? 0n : big(rq.fee)
          claimed = willLock ? gross - claimMargins : big(rq.claimed)
          if (claimed <= 0n) { release(entry.maker, o.swap); return null }
          // The leaf is settled in the operator's next round, at the fee a fresh coin pays.
          sq = await run('settle_quote', { asset: receiveAsset, value: String(claimed), expiry: Math.floor(now() / 1000) + 400 * 86400 })
        } catch (e) { log('[user trade] receive quote:', e.message); release(entry.maker, o.swap); return null }
        const spends = big(d.sats) + fee
        const limit = pay < have ? pay : have
        if (spends > limit) {
          held = null
          await releaseNow(entry.maker, o.swap)
          give = give - ((spends - limit) * entry.rateDen + entry.rateNum - 1n) / entry.rateNum - 1n
          if (give < entry.minReceive) return null
          continue
        }
        if (big(sq.after) <= 0n) { release(entry.maker, o.swap); return null }
        const assetFee = receiveFee + claimMargins + big(sq.fee)
        const fees = assetFee > 0n ? [{ asset: receiveAsset, atoms: assetFee }] : []
        if (fee > 0n) fees.unshift({ asset: 'BTC', atoms: fee })
        return { source: entry.source, id: entry.id, entry, receive: big(sq.after), give: spends, dir: 'buy', fees,
          btc: onWallet({ offer: o, decoded: d, receiveQuote: rq, settle: sq, routeFee: fee, routeDelay,
            leg: willLock ? 'htlc-2' : 'htlc-1', claimed: String(claimed) }) }
      }
      return null
    }
    // Whatever else goes wrong while terms are made, the offer and the invoice are let go.
    try { return await terms() } catch (e) {
      log('[user trade] btc terms:', e && e.message)
      if (held) held()
      return null
    }
  }

  // Takes the one step of a confirmed BTC trade; the record is written before anything is signed.
  // `write` writes to the records of the wallet the confirm started in.
  async function confirm (choice, rec, write = put) {
    const o = choice.btc.offer
    rec.maker = choice.entry.maker; rec.swap = o.swap; rec.dir = choice.dir
    rec.before = ((await run('coins')) || []).map((c) => c.leaf_id)
    if (choice.dir === 'sell') {
      rec.hash = choice.btc.invoice.payment_hash; rec.invoiceX = o.invoice; rec.sats = String(choice.receive)
      rec.spends = choice.btc.quote.spends; rec.amount = choice.btc.quote.amount
      const sc = choice.btc.settle
      rec.settleTargets = sc ? [{ asset: sc.asset, value: sc.value, fee: sc.fee }] : []
      write(rec)
      let r
      try { r = await run('lightning_pay', { invoice: o.invoice, asset: choice.btc.quote.asset, max_fee_ppm: maxFeePpm, shown: choice.btc.quote }) } catch (e) {
        // What the payment would spend changed since the ticket was shown (the wallet's coins moved
        // meanwhile: a coin arrived or settled, and another one is chosen): nothing was signed, and
        // the price is asked again and shown, never paid on terms nobody saw.
        if (!/changed since it was shown/.test(String(e && e.message))) throw e
        const x = new Error('the price is no longer held'); x.code = 'lapsed'; x.cause = e; throw x
      }
      rec.change = r.change || null
      // The change coin by its id: the payment's transfer makes the payment's leaf, then the change.
      // Named, it is followed even once the wallet pays on it, which the next trade often does.
      const outs = r.transfer && Array.isArray(r.transfer.outputs) ? r.transfer.outputs : []
      if (rec.settleTargets.length === 1 && big(r.change) > 0n && typeof outs[1] === 'string' && outs[1]) rec.settleTargets = [{ ...rec.settleTargets[0], leaf_id: outs[1] }]
      rec.state = 'sent'; rec.sentAt = now()
      write(rec)
      post(rec.maker + '/v1/btc/paid', { swap: rec.swap }).catch(() => {})
      return rec
    }
    rec.hash = choice.btc.decoded.payment_hash; rec.invoiceBtc = o.invoice; rec.sats = String(choice.btc.decoded.sats)
    rec.minFinalCltv = choice.btc.decoded.min_final_cltv; rec.routeFee = String(choice.btc.routeFee); rec.routeDelay = choice.btc.routeDelay
    rec.receiveAsset = choice.btc.receiveQuote.asset; rec.claimed = choice.btc.claimed ?? choice.btc.receiveQuote.claimed
    rec.settleTargets = [{ asset: choice.btc.settle.asset, value: choice.btc.settle.value, fee: choice.btc.settle.fee }]
    if (o.hold === true) rec.hold = true
    write(rec)
    // Prepare the local direct lock request first when offered, so a ticket priced for `htlc-2`
    // (omitting a positive operator receive fee) lapses before allocating a receive on the operator
    // if the lock can no longer be requested at confirm.
    const info = await run('info').catch(() => null)
    const lockReq = await askLock(rec, o, info, choice.btc.receiveQuote.amount, write)
    if (choice.btc.leg === 'htlc-2' && !lockReq && big(choice.btc.receiveQuote.fee) > 0n) {
      const x = new Error('the price is no longer held'); x.code = 'lapsed'; throw x
    }
    // A receive that no longer matches what was shown: nothing of the wallet's has moved, so it is a
    // price no longer held, as a payment's is above.
    let r
    try {
      r = await run('lightning_receive', { asset: rec.receiveAsset, amount: choice.btc.receiveQuote.amount, hash: rec.hash, max_fee_ppm: maxFeePpm })
      if (r.fee !== choice.btc.receiveQuote.fee || r.value !== choice.btc.receiveQuote.value) throw new Error('the receive changed since it was shown')
    } catch (e) {
      if (!/changed since it was shown/.test(String(e && e.message))) throw e
      const x = new Error('the price is no longer held'); x.code = 'lapsed'; x.cause = e; throw x
    }
    rec.invoiceX = r.invoice
    write(rec)
    if (rec.hold) {
      // Hold-first buy: hand the desk the receive / lock request first, then send the BTC hold
      // payment without blocking (`wait: false`) and nudge the desk so it locks and settles.
      let ack
      try {
        ack = await post(rec.maker + '/v1/btc/lock', lockBody(rec))
      } catch (e) {
        log('[user trade] the maker did not accept the hold lock:', e && e.message)
        return returned(rec, { why: (e && e.message) || 'the other side did not accept the trade', release: true }, write)
      }
      const validAck = !!ack && typeof ack === 'object' && !Array.isArray(ack) &&
        typeof ack.swap === 'string' && ack.swap.length > 0 && ack.swap === rec.swap &&
        HOLD_LOCK_READY_STATES.has(ack.state)
      if (!validAck) {
        log('[user trade] unexpected hold lock acknowledgement:', ack && ack.swap, ack && ack.state)
        return returned(rec, { why: 'the other side gave an unexpected hold acknowledgement', release: true }, write)
      }
      rec.state = 'sent'; rec.sentAt = now(); rec.paying = true
      write(rec)
      const st = await payOnce(rec, { wait: false, write })
      if (st.state === 'failed') {
        return returned(rec, { why: st.reason || 'the payment failed', release: true }, write)
      }
      if (st.state === 'complete' && st.preimage) {
        rec.preimage = st.preimage
        write(rec)
        return rec
      }
      post(rec.maker + '/v1/btc/paid', { swap: rec.swap }).catch(() => {})
      return rec
    }
    // Nothing of the wallet's is locked until it pays the BTC, which waits for its asset to be held.
    // From here the trade is under way whatever the maker answers now: a lock it refused is asked for
    // again as the trade is followed, and one it never makes lapses and the trade comes back.
    rec.state = 'waiting'; rec.waitingSince = now()
    // What the page says the wait is before the library's first answer: on a lock straight from the
    // maker, the maker's lock (LOCK_WAIT_MS); through the operator, the library's own figure for a
    // leaf made by the operator's next round (settleMinutes, its step "round").
    rec.waitFirstBy = rec.waitingSince + (lockReq ? LOCK_WAIT_MS : settleMinutesOf(info) * 60_000)
    write(rec)
    try { await post(rec.maker + '/v1/btc/lock', lockBody(rec)) } catch (e) { log('[user trade] the maker did not lock yet:', e.message) }
    return rec
  }

  // What the wallet asks the maker to lock: the receive's invoice, and the lock request when it made one.
  const lockBody = (rec) => ({ swap: rec.swap, invoice: rec.invoiceX, ...(rec.leg === 'htlc-2' && rec.lockRequest ? { lock: rec.lockRequest } : {}) })

  // Whether this purchase can ask the maker for a direct `htlc-2` lock, shared by quote pricing
  // (`firm`) and lock creation (`askLock`): the maker offers `htlc-2`, the operator co-signs locks,
  // the lock fits the instant room, and its minimum timeout fits the operator's furthest.
  async function lockSpec (o, receiveAsset, amount, delay, info, places) {
    if (!(Array.isArray(o && o.lock) && o.lock.includes('htlc-2'))) return null
    try {
      const inf = info !== undefined ? info : await run('info').catch(() => null)
      if (!inf || !operatorLocks(inf.server_info)) return null
      const pl = places !== undefined ? places : await run('coin_places')
      if (pl == null) return null
      const worth = deps.refAtoms ? deps.refAtoms(receiveAsset, amount) : null
      if (!lockFits(pl, worth)) return { refused: 'room' }
      const min = lockMinTimeout(inf, needSeconds(delay), Math.floor(now() / 1000))
      if (min == null) return null
      return { min }
    } catch (e) { log('[user trade] no lock asked:', e.message); return null }
  }

  // The wallet's lock request for a purchase (`lock_request`), when the maker's offer `o` locks that
  // way, the operator co-signs locks, the lock fits the instant room and its timeout the operator's
  // furthest: kept on the record (`leg` 'htlc-2'). -> the request, or null (the purchase then waits
  // for its leaf through the operator, as before).
  async function askLock (rec, o, info, amount, write) {
    const ls = await lockSpec(o, rec.receiveAsset, amount, rec.routeDelay || rec.minFinalCltv, info)
    if (!ls || ls.min == null) {
      if (ls && ls.refused === 'room') log('[user trade] a lock of', String(amount), 'would not fit the instant room: through the operator')
      return null
    }
    try {
      const req = await run('lock_request', { asset: rec.receiveAsset, amount: String(amount), hash: rec.hash, min_timeout: ls.min })
      rec.leg = 'htlc-2'; rec.lockRequest = req; write(rec)
      return req
    } catch (e) { log('[user trade] no lock asked:', e.message); return null }
  }

  // Buying on a lock straight from the maker, while waiting: -> 'pay' once the lock is held (the
  // record is then 'sent'), 'wait' while it is not yet, 'htlc-1' when the maker paid the receive
  // through the operator instead (the record goes on as such).
  async function waitLock (rec, rcv) {
    let r
    try { r = await run('lock_ready', { hash: rec.hash, need_seconds: needSeconds(rec.routeDelay || rec.minFinalCltv) }) } catch (e) {
      // Only the library's refusal says the lock will never do (nothing of the wallet's has left);
      // an operator that does not answer now is asked again.
      if (!(e && (e.kind === 'refused' || /^refused\b/i.test(String(e.message))))) { log('[user trade] not ready yet:', e.message); return 'wait' }
      log('[user trade] the lock will not do:', e.message); await comeBack(rec, { why: e.message }); return 'wait'
    }
    if (r.ready) { rec.receiveState = 'held'; rec.state = 'sent'; rec.sentAt = now(); rec.paying = true; put(rec); return 'pay' }
    if (/has not come/.test(String(r.why || ''))) {
      // The maker paid the receive through the operator instead: the purchase goes on that way.
      if (rcv.state && rcv.state !== 'waiting' && rcv.state !== 'failed') { rec.leg = 'htlc-1'; log('[user trade] the maker locked through the operator'); return 'htlc-1' }
      // A maker that has not locked by now is not going to: nothing of the wallet's has moved, so
      // the trade comes back and the maker lets its offer go.
      if (now() - (rec.waitingSince ?? rec.at ?? now()) >= MAKER_LOCK_MS) {
        await comeBack(rec, { why: 'the maker did not lock its side in time', release: true }); return 'wait'
      }
      post(rec.maker + '/v1/btc/lock', lockBody(rec)).catch(() => {})
      rec.waitBy = { finalBy: (rec.waitingSince ?? rec.at) + MAKER_LOCK_MS, step: 'payment' }
      return 'wait'
    }
    // The lock has come and is not held yet (the round its coins rest on is not final): a round's
    // wait at most, as the library's settle states it.
    rec.receiveState = 'held'
    if (rec.notReady !== (r.why || '')) { rec.notReady = r.why || ''; log('[user trade] the lock is not held yet:', rec.notReady) }
    if (!rec.waitBy || rec.waitBy.step === 'payment') rec.waitBy = { finalBy: now() + settleMinutesOf(await run('info').catch(() => null)) * 60_000, step: 'round' }
    return 'wait'
  }

  async function advance (rec) {
    await run('sync').catch((e) => log('[user trade] sync:', e.message))
    return rec.dir === 'sell' ? advanceSell(rec) : advanceBuy(rec)
  }

  // Selling: the BTC comes to the wallet's invoice; its payment of the asset is settled with the
  // preimage, which the wallet hands the operator too.
  async function advanceSell (rec) {
    const pays = (await run('lightning_payments')) || {}
    const p = pays[rec.hash] || {}
    rec.payState = p.state || null
    const inv = await B().invoiceStatus(rec.hash).catch(() => ({ status: 'unknown' }))
    if (inv.status === 'paid') {
      rec.btcPaid = true
      if (inv.net != null && inv.receiveFee != null) { rec.btcNet = String(inv.net); rec.btcReceiveFee = String(inv.receiveFee) }
      if (p.state !== 'paid' && inv.preimage && !rec.posted) {
        try { await run('lightning_post_preimage', { hash: rec.hash, preimage: inv.preimage }); rec.posted = true } catch (e) { log('[user trade] post preimage:', e.message) }
      }
      // Settled once the wallet's payment is settled too, and the change it left is settled in a
      // round that is final.
      if (p.state === 'paid' && (await settleStep(rec)) === 'settled') { rec.state = 'settled'; rec.settledAt = now() }
      return put(rec)
    }
    if (p.state === 'returned') {
      // The maker never paid: the payment failed back and its leaf came back, less its margins.
      rec.state = 'returned'; rec.returnedAt = now()
      B().cancelInvoice(rec.hash).catch(() => {})
      const back = ((await run('coins')) || []).filter((c) => c.state === 'live' && !(rec.before || []).includes(c.leaf_id) && c.asset === rec.ticket.payAsset)
        .reduce((n, c) => n + big(c.value), 0n) - big(rec.change)
      const lost = big(rec.spends) - back
      if (lost > 0n) rec.feesPaid = [{ asset: rec.ticket.payAsset, atoms: String(lost) }]
      return put(rec)
    }
    return put(rec)
  }

  // Buying: wait for the leaf, then pay the BTC, then claim and settle the leaf.
  async function advanceBuy (rec) {
    // Coming back, its lock still marked paid: it pays nothing more, and comes back once the mark
    // is cleared.
    if (rec.ending) return finishEnding(rec)
    const rcv = ((await run('lightning_receives')) || {})[rec.hash] || {}
    if (rec.leg !== 'htlc-2') rec.receiveState = rcv.state || null
    if (rec.hold) return advanceBuyHold(rec, rcv)
    if (rec.state === 'waiting' && rec.leg === 'htlc-2') {
      const next = await waitLock(rec, rcv)
      if (next === 'wait') return put(rec)
      if (next === 'htlc-1') rec.receiveState = rcv.state || null
    }
    if (rec.state === 'waiting') {
      if (rcv.state === 'failed') return comeBack(rec, {})
      // A maker that has not paid the asset in by now is not going to: nothing of the wallet's has
      // moved, so the trade comes back and the maker lets its offer go. The wallet never pays BTC
      // for a trade it has called returned.
      if ((rcv.state === 'waiting' || !rcv.state) && now() - (rec.waitingSince ?? rec.at ?? now()) >= MAKER_LOCK_MS) {
        return comeBack(rec, { why: 'the maker did not lock its side in time', release: true })
      }
      // The maker's lock, asked for again in case it missed it.
      if (rcv.state === 'waiting') post(rec.maker + '/v1/btc/lock', { swap: rec.swap, invoice: rec.invoiceX }).catch(() => {})
      let r
      try { r = await run('lightning_receive_ready', { hash: rec.hash, need_seconds: needSeconds(rec.routeDelay || rec.minFinalCltv) }) }
      catch (e) {
        // Only the library's refusal says the leaf will never do (nothing of the wallet's has left);
        // an operator that does not answer now is asked again.
        if (!(e && (e.kind === 'refused' || /^refused\b/i.test(String(e.message))))) { log('[user trade] not ready yet:', e.message); return put(rec) }
        log('[user trade] the leaf will not do:', e.message); return comeBack(rec, { why: e.message })
      }
      // Why the asset is not final yet, said once each time it changes.
      if (!r.ready) {
        if (rec.notReady !== (r.why || '')) { rec.notReady = r.why || ''; log('[user trade] the asset is not final yet:', rec.notReady) }
        // The wait the page states: the library's own (`usual_in_seconds`, else `final_in_seconds`,
        // and its step), kept while the step stands or moves on. While the maker has not paid in
        // (`payment`, which no round bounds) it is the time the maker has to lock its side.
        rec.waitBy = r.waiting_for === 'payment'
          ? { finalBy: (rec.waitingSince ?? rec.at) + MAKER_LOCK_MS, step: 'payment' }
          : nextFinalBy(rec.waitBy && rec.waitBy.step !== 'payment' ? rec.waitBy : null, r, now())
        return put(rec)
      }
      rec.state = 'sent'; rec.sentAt = now(); rec.paying = true
      put(rec)
    }
    if (rec.state === 'sent' && !rec.preimage) {
      let st
      if (rec.markedPaid || rec.payCalledAt) {
        // The wallet may have paid already: only a reading for certain moves it on. It pays once: a
        // payment that is for certain not made after this page called to pay brings the trade back.
        st = await payState(rec)
        if (st.state === 'pending' || st.state === 'unknown') return put(rec)
        if ((st.state === 'failed' || st.state === 'none') && rec.payCalledAt) return comeBack(rec, { why: st.reason || 'the payment did not go through' })
      } else st = await B().payStatus(rec.hash).catch(() => ({ state: 'none' }))
      // The asset is final only after Bitcoin blocks, which can outlast the maker's invoice: one
      // that runs out soon is renewed by the maker under the same hash, for the same amount, on no
      // longer a lock or a higher fee, or the trade comes back with nothing paid.
      if (st.state === 'none') {
        const fresh = await freshInvoice(rec)
        if (!fresh) return comeBack(rec, { why: 'the maker\'s invoice ran out while the trade waited', whyKind: 'lapsed', release: true })
      }
      if (st.state === 'none' && (await beforePay(rec)) !== 'pay') return put(rec)
      if (st.state === 'none') st = await payOnce(rec)
      // Nothing was paid: the leaf stays unclaimed and goes back to the maker, once the payment is
      // read for certain as not made (`comeBack`).
      if (st.state === 'failed') return comeBack(rec, { why: st.reason || 'the payment failed' })
      if (st.state !== 'complete') return put(rec)
      rec.preimage = st.preimage
      put(rec)
      // The operator is handed the preimage before anything else, so what was bought never rests on
      // this page staying open: the operator serves it, and the wallet on any device (one restored
      // from the phrase included) claims the asset at its next sync. Safe to hand on: it opens the
      // wallet's leaf only with the wallet's own key, and the maker, paid, knows it already.
      // On a lock straight from the maker, `lock_preimage` does all of it: the preimage kept, handed
      // to the operator and the wallet's watchtowers, and the lock claimed out of round.
      if (rec.leg === 'htlc-2') await handLock(rec)
      else {
        await postPreimage(rec)
        await run('lightning_receive_preimage', { hash: rec.hash, preimage: st.preimage })
      }
      await run('sync').catch((e) => log('[user trade] sync:', e.message))
    }
    // Handed on once more while the claim has not run, should the first try have failed.
    if (rec.preimage && !rec.posted && rec.receiveState !== 'received') await (rec.leg === 'htlc-2' ? handLock(rec) : postPreimage(rec))
    if (rec.preimage) {
      let leaf = null
      if (rec.leg === 'htlc-2') {
        const l = ((await run('locks').catch(() => null)) || []).find((x) => x && x.role === 'payee' && x.hash === rec.hash) || {}
        rec.receiveState = l.state === 'claimed' ? 'received' : 'held'
        // The claim is the library's (`lock_preimage` above, and every sync): read until it is made.
        if (l.state !== 'claimed') return put(rec)
        leaf = Array.isArray(l.claimed_into) ? l.claimed_into[0] : null
      } else {
        const r2 = ((await run('lightning_receives')) || {})[rec.hash] || {}
        rec.receiveState = r2.state || null
        if (r2.state !== 'received') return put(rec)
        leaf = r2.leaf
      }
      // The coin the claim made is the one settled, named by its id: its value is the quote's only
      // while the operator's fee rates hold, and a coin looked for by a value it no longer has is
      // never found.
      if (leaf && (rec.settleTargets || []).length === 1 && !rec.settleTargets[0].leaf_id) { rec.settleTargets = [{ ...rec.settleTargets[0], leaf_id: leaf }]; put(rec) }
      // The claimed coin is settled in the next round, at no more than the ticket's fee.
      if ((await settleStep(rec)) === 'settled') { rec.state = 'settled'; rec.settledAt = now() }
    }
    return put(rec)
  }

  // Buying with a hold invoice: follow the non-blocking BTC payment via `payStatus` until the desk
  // locks and settles (revealing the preimage) or cancels the hold (returning the BTC cleanly),
  // then claim whichever leg the desk locked (htlc-2 or htlc-1 fallback) and settle into a round.
  async function advanceBuyHold (rec, rcv) {
    if (rec.state === 'waiting') { rec.state = 'sent'; rec.sentAt = rec.sentAt || now(); put(rec) }
    if (rec.state === 'sent' && !rec.preimage) {
      // If the leaf library already learned the preimage (e.g. desk settled and posted it to the
      // operator while the local BTC wallet store was reset), adopt it rather than abandoning.
      const libPreimage = await knownHoldPreimage(rec, rcv)
      if (libPreimage) {
        rec.preimage = libPreimage
        put(rec)
      }
    }
    if (rec.state === 'sent' && !rec.preimage) {
      const st = await payState(rec)
      if (st.state === 'pending') {
        post(rec.maker + '/v1/btc/paid', { swap: rec.swap }).catch(() => {})
        return put(rec)
      }
      if (st.state === 'unknown') return put(rec)
      if (st.state === 'failed' || st.state === 'none') {
        // Before treating a missing/failed local payment as terminal after pay was called, check
        // whether the desk already locked or settled the swap (protects against a reset BTC store
        // abandoning a live or settled hold trade).
        if (rec.payCalledAt) {
          let desk = null
          try {
            desk = await post(rec.maker + '/v1/btc/paid', { swap: rec.swap })
          } catch (e) {
            log('[user trade] hold status check failed:', e && e.message)
            if (st.state === 'none') return put(rec)
          }
          const validDesk = !!desk && typeof desk === 'object' && !Array.isArray(desk) &&
            typeof desk.swap === 'string' && desk.swap.length > 0 && desk.swap === rec.swap
          if (validDesk && HOLD_DESK_ACTIVE_STATES.has(desk.state)) return put(rec)
          if (st.state === 'none') {
            const explicitTerminal = validDesk && HOLD_DESK_TERMINAL_STATES.has(desk.state)
            if (!explicitTerminal) return put(rec)
          }
        }
        const why = !rec.payCalledAt ? 'the trade did not finish starting' : (st.reason || 'the payment did not go through')
        return returned(rec, { why, release: true })
      }
      if (st.state !== 'complete') return put(rec)
      rec.preimage = st.preimage
      put(rec)
      await claimHold(rec, rcv)
      await run('sync').catch((e) => log('[user trade] sync:', e.message))
    }
    if (rec.preimage && (!rec.posted || rec.receiveState !== 'received')) {
      const rcvNow = ((await run('lightning_receives').catch(() => null)) || {})[rec.hash] || rcv
      await claimHold(rec, rcvNow)
    }
    if (rec.preimage) {
      let leaf = null
      if (rec.leg === 'htlc-2') {
        const l = ((await run('locks').catch(() => null)) || []).find((x) => x && x.role === 'payee' && x.hash === rec.hash) || {}
        rec.receiveState = l.state === 'claimed' ? 'received' : 'held'
        if (l.state !== 'claimed') return put(rec)
        leaf = Array.isArray(l.claimed_into) ? l.claimed_into[0] : null
      } else {
        const r2 = ((await run('lightning_receives')) || {})[rec.hash] || {}
        rec.receiveState = r2.state || null
        if (r2.state !== 'received') return put(rec)
        leaf = r2.leaf
      }
      if (leaf && (rec.settleTargets || []).length === 1 && !rec.settleTargets[0].leaf_id) { rec.settleTargets = [{ ...rec.settleTargets[0], leaf_id: leaf }]; put(rec) }
      if ((await settleStep(rec)) === 'settled') { rec.state = 'settled'; rec.settledAt = now() }
    }
    return put(rec)
  }

  async function knownHoldPreimage (rec, rcv) {
    if (rcv && rcv.preimage) return rcv.preimage
    const locks = (await run('locks').catch(() => null)) || []
    const l = locks.find((x) => x && x.role === 'payee' && x.hash === rec.hash)
    if (l && l.preimage) return l.preimage
    return null
  }

  async function claimHold (rec, rcv) {
    const rNow = ((await run('lightning_receives').catch(() => null)) || {})[rec.hash] || rcv || {}
    if (rec.leg === 'htlc-2') {
      if (rNow && rNow.state && rNow.state !== 'waiting' && rNow.state !== 'failed') {
        rec.leg = 'htlc-1'
        rec.receiveState = rNow.state
        put(rec)
        log('[user trade] the maker locked through the operator')
      } else {
        const l = ((await run('locks').catch(() => null)) || []).find((x) => x && x.role === 'payee' && x.hash === rec.hash)
        if (l && l.state === 'claimed') { rec.posted = true; put(rec); return }
        if (l && l.state && l.state !== 'asked') { await handLock(rec); return }
        return
      }
    }
    if (!rec.posted) await postPreimage(rec)
    if (rNow.state !== 'received') {
      try { await run('lightning_receive_preimage', { hash: rec.hash, preimage: rec.preimage }) }
      catch (e) { log('[user trade] receive preimage:', e && e.message) }
    }
  }

  // Just before the BTC goes out. A purchase found ready a while ago (RECHECK_MS: the page closed, or
  // the wallet's Lightning did not answer, since) is checked to be held still, as when it was found
  // ready: a lock or a leaf that will never do returns the trade, nothing paid; one not held yet
  // sends it back to waiting. On a lock the library then marks it paid (`lock_paid`), kept before
  // the BTC goes out: from the lock's home date the wallet takes it on the chain unless claimed,
  // even if the page never learns the preimage and the operator neither co-signs the claim nor
  // serves it. A library that cannot mark it never sees the BTC paid. -> 'pay', or 'wait' (the
  // record says why).
  async function beforePay (rec) {
    if (now() - (rec.sentAt ?? rec.at ?? 0) > RECHECK_MS) {
      const need = needSeconds(rec.routeDelay || rec.minFinalCltv)
      let r
      try { r = await run(rec.leg === 'htlc-2' ? 'lock_ready' : 'lightning_receive_ready', { hash: rec.hash, need_seconds: need }) } catch (e) {
        if (!refused(e)) { log('[user trade] not checked again yet:', e.message); return 'wait' }
        log('[user trade] no longer held:', e.message)
        await comeBack(rec, { why: e.message, release: true }); return 'wait'
      }
      if (!r.ready) {
        log('[user trade] not held any more, waiting again:', r.why || '')
        rec.state = 'waiting'; rec.paying = false; rec.notReady = r.why || ''; return 'wait'
      }
      rec.sentAt = now(); put(rec)
    }
    if (rec.leg === 'htlc-2' && !rec.markedPaid) {
      try { await run('lock_paid', { hash: rec.hash }); rec.markedPaid = true; put(rec) } catch (e) {
        if (!refused(e)) { log('[user trade] the lock is not marked paid yet:', e.message); return 'wait' }
        log('[user trade] the lock cannot be marked paid, so nothing is paid:', e.message)
        await comeBack(rec, { why: 'the wallet could not mark its lock paid: ' + e.message, release: true }); return 'wait'
      }
    }
    return 'pay'
  }

  // The library's own refusal (or a library without the command), as against one that did not answer.
  const refused = (e) => !!e && (e.kind === 'refused' || e.kind === 'parse' || /^refused\b/i.test(String(e.message)))

  // A purchase on a lock marked paid whose BTC payment is for certain not made (`payState`): the mark
  // is cleared (`lock_unpaid`), so the lock goes back to the maker out of round from its timeout. A
  // library that does not answer, or whose operator does not, is asked again at the next step
  // ('wait'); its refusal (the preimage known, the lock claimed or its exit started, no such command)
  // leaves the mark, and the trade still comes back. -> 'done' or 'wait'.
  async function unmark (rec) {
    if (rec.leg !== 'htlc-2' || !rec.markedPaid) return 'done'
    try { await run('lock_unpaid', { hash: rec.hash }); rec.markedPaid = false; put(rec) } catch (e) {
      if (!refused(e)) { log('[user trade] the lock\'s paid mark is not cleared yet:', e.message); return 'wait' }
      log('[user trade] the lock stays marked paid:', e.message); rec.unmarkRefused = e.message; put(rec)
    }
    return 'done'
  }

  // The blocks `pay` is allowed to lock, always a positive whole number. A wallet that can name the
  // route (`payRoute`) is held to the delay stored for this purchase: a missing or unusable one is
  // not replaced with the invoice's final delta. Any other wallet uses that stored delay, else the
  // invoice's final delta, else 18. -> blocks, or null when no bound can be passed.
  function payLock (b, rec) {
    const base = b && b.payRoute
      ? (validRouteDelay(rec.routeDelay) ? Number(rec.routeDelay) : null)
      : Number(rec.routeDelay ?? rec.minFinalCltv ?? 18)
    if (base == null) return null
    const maxDelay = base + EXTRA_BLOCKS
    return Number.isSafeInteger(maxDelay) && maxDelay > 0 ? maxDelay : null
  }

  // Pays the purchase's BTC, once: the call is recorded before it goes out, and as answered once the
  // wallet's Lightning answers it (a call that throws, or whose page closed, is not). A lock bound
  // that is not a positive whole number of blocks is refused before any wallet is asked.
  async function payOnce (rec, { wait = true, write = put } = {}) {
    const b = B()
    const maxDelay = payLock(b, rec)
    if (b && maxDelay == null) return { state: 'failed', reason: 'refused: the payment\'s lock bound is not a positive whole number of blocks' }
    rec.payCalledAt = now(); rec.payAnswered = false; write(rec)
    payCalls.set(rec.hash, (payCalls.get(rec.hash) || 0) + 1)
    try {
      const st = await b.pay({ invoice: rec.invoiceBtc, maxFeeSats: big(rec.routeFee), maxDelay, ...(wait === false ? { wait: false } : {}) })
      rec.payAnswered = true; write(rec)
      return st
    } catch (e) {
      log('[user trade] the payment did not answer:', e && e.message)
      return { state: 'unknown', reason: e && e.message }
    } finally {
      const n = (payCalls.get(rec.hash) || 1) - 1
      if (n > 0) payCalls.set(rec.hash, n); else payCalls.delete(rec.hash)
    }
  }

  // How the purchase's BTC payment stands: 'complete' (with its preimage), 'pending', 'unknown' (not
  // read), or for certain not made: 'failed' (failed back for good, which the wallet's Lightning says
  // only once no attempt of it can follow) or 'none' (no payment, and no call of this page's to pay
  // can still make one: none still running, and none whose answer was lost within PAY_SETTLE_MS).
  async function payState (rec) {
    let st
    try { st = await B().payStatus(rec.hash) } catch (e) { return { state: 'unknown', reason: e && e.message } }
    const s = st && st.state
    if (s === 'complete' && st.preimage) return st
    if (s === 'pending') return { state: 'pending' }
    if (s === 'failed' || s === 'none') {
      if (payCalls.has(rec.hash)) return { state: 'pending' }
      if (s === 'none' && rec.payCalledAt && !rec.payAnswered && now() - rec.payCalledAt < PAY_SETTLE_MS) return { state: 'pending' }
      return { state: s, reason: st.reason }
    }
    return { state: 'unknown' }
  }

  // The trade comes back, nothing paid (`fields`: why, whyKind, release: the maker lets its offer
  // go). A purchase whose lock is marked paid comes back only once its payment is for certain not
  // made and the mark is cleared: until then it is `ending`, pays nothing more, and its row says so.
  async function comeBack (rec, fields) {
    if (!(rec.leg === 'htlc-2' && rec.markedPaid)) return returned(rec, fields)
    rec.ending = { why: fields.why ?? null, whyKind: fields.whyKind ?? null, release: !!fields.release, notPaid: false }
    put(rec)
    return finishEnding(rec)
  }

  async function finishEnding (rec) {
    const st = await payState(rec)
    if (st.state === 'complete') {
      // It went through after all: the trade goes on as paid.
      log('[user trade] the BTC payment completed after all; the trade goes on')
      rec.ending = null; rec.state = 'sent'
      return put(rec)
    }
    if (st.state !== 'failed' && st.state !== 'none') { log('[user trade] coming back once the BTC payment is read for certain:', st.state); return put(rec) }
    if (!rec.ending.notPaid) { rec.ending.notPaid = true; put(rec) }
    if ((await unmark(rec)) === 'wait') return put(rec)
    const e = rec.ending
    rec.ending = null
    return returned(rec, e)
  }

  function returned (rec, { why, whyKind, release: rel } = {}, write = put) {
    if (rel) release(rec.maker, rec.swap)
    rec.state = 'returned'; rec.returnedAt = now()
    if (why) rec.why = why
    if (whyKind) rec.whyKind = whyKind
    return write(rec)
  }

  // Hands the library the preimage of a purchase on a lock whose BTC is paid (`lock_preimage`: kept,
  // posted to the operator and the watchtowers, the lock claimed); `rec.posted` once it took it. A
  // claim that failed (the operator away) is made again by the library's sync, and asked again here.
  async function handLock (rec) {
    try { await run('lock_preimage', { hash: rec.hash, preimage: rec.preimage }); rec.posted = true; put(rec) }
    catch (e) { log('[user trade] lock preimage:', e.message); if (/holds no lock/.test(String(e.message))) { rec.posted = true; put(rec) } }
  }

  // Hands the operator the preimage of a purchase whose BTC is paid; `rec.posted` once it took it.
  async function postPreimage (rec) {
    try { await run('lightning_post_preimage', { hash: rec.hash, preimage: rec.preimage }); rec.posted = true; put(rec) }
    catch (e) { log('[user trade] post preimage:', e.message) }
  }

  // The maker's invoice for a purchase, renewed when it runs out within INVOICE_LEFT_SECONDS: the
  // same hash and amount, a lock and fee no greater than the trade allowed. -> true when it can be
  // paid now, false when it cannot (the maker gives no new one, or not one like it).
  async function freshInvoice (rec) {
    const b = B()
    if (!b) return false
    const left = async (inv) => { const d = await b.decode(inv); return { d, left: d.expires_at - now() / 1000 } }
    let cur
    try { cur = await left(rec.invoiceBtc) } catch { return false }
    if (cur.left >= INVOICE_LEFT_SECONDS) return true
    let o
    try { o = await post(rec.maker + '/v1/btc/invoice', { swap: rec.swap }) } catch (e) { log('[user trade] the maker gave no new invoice:', e.message); return false }
    let n
    try { n = await left(o.invoice) } catch { return false }
    if (n.d.payment_hash !== rec.hash || big(n.d.sats) !== big(rec.sats) || n.left < INVOICE_LEFT_SECONDS ||
        Number(n.d.min_final_cltv || 18) > Number(rec.minFinalCltv || 18)) { log('[user trade] the maker\'s new invoice is not the trade\'s'); return false }
    let rt = null
    if (b.payRoute) {
      try { rt = await b.payRoute(o.invoice) } catch (e) { log('[user trade] the new invoice\'s route is refused:', e && e.message); return false }
      if (!rt || !validRouteDelay(rt.delay) || !validRouteDelay(rec.routeDelay) || big(rt.fee) > big(rec.routeFee) || Number(rt.delay) > Number(rec.routeDelay)) {
        log('[user trade] the new invoice\'s route costs more than the trade allowed'); return false
      }
    }
    rec.invoiceBtc = o.invoice; put(rec)
    log('[user trade] the maker renewed its invoice for', rec.swap)
    return true
  }

  return { firm, confirm, advance, release }
}
