// A site's market and limit orders (the provider protocol's `placeOrder`, `getOrders`,
// `cancelOrder`), settled the way this wallet's own Trade tab settles a trade.
//
// A market order is one trade of the user composer's engine (user-trade.js): it reads the
// single-step book, has the leaf library price each candidate, and settles the best one in one
// step, from the wallet's leaves or, where the engine is given them, its on-chain coins. A limit
// order is that same trade when the best price meets the limit; otherwise the whole amount rests
// on the book as an order placed from the wallet's leaves (the library's `order_quote` and
// `order_place`), listed by the wallet once it rests, and taken back by its refund once its time
// has run out. Against BTC a limit order only trades: BTC is paid over the wallet's Bitcoin
// Lightning, and nothing of it rests.
//
// A limit order takes four options (the provider protocol's, listed in getCapabilities'
// features as ORDER_FEATURES): `post_only` (it only rests: one that would trade at once is
// refused), `rest: false` (it only trades: nothing is placed when the book does not meet the
// price), `min_fill` (base atoms: the smallest part of the resting order one fill may take) and
// `take_back_after` (seconds from now, an hour to a week: when what is left can be taken back,
// or the earliest time after it the operator takes a resting order for).
//
// Each step answers what the person must approve (`display`, in the words of
// docs/DEFAULT_MODE.md) before anything is signed; the approval itself is the caller's: the web
// wallet's dialog, the extension's approval window, Ambra's sheet. Every amount on it is the
// engine's or the library's; nothing the site sent is trusted beyond the market, the side, the
// amount and the price.
//
// deps:
//   engine            createEngine's (quote, confirm, drop, advance, records)
//   leaves.command(name, args) -> the leaf library's answer
//   assetMeta(hex)    -> { ticker, precision }
//   fmtAtoms(atoms, precision) -> a decimal string
//   store             getItem/setItem; tag() names the wallet
//   list(order, rec)  -> posts an order placed here on the book once it rests; optional
//   busy(on)          told while a review is being priced or settled, so a page's own follow of
//                     its trades waits (the wallet answers one command at a time); optional
//   followTrades      where the page's own follow of the engine's trades moves every trade on (the
//                     web wallet's Trade tab): a function that wakes that follow, asked the moment
//                     a site's trade is written and at every `follow` while one is open, so a trade
//                     accepted while that follow rested has its row and its end; `follow` then
//                     moves no trade itself. `false` leaves the trades to that follow alone;
//                     absent, `follow` moves them on itself
//   now()             -> milliseconds; optional
//   note(text)        tells the person something while a review is being priced (a price asked
//                     again, "Getting a price for …"); optional
//   wait(ms)          -> a promise resolved after `ms` (setTimeout's); optional
//   answerMs          how long a trade's step is waited on before the site is answered with the
//                     trade under way (SITE_ANSWER_MS); optional
//   log(...)          optional

import { USER_WORDS, costLine, heldAlready, tradeStateWord, OFFERED_AGAIN_EVERY_MS } from './user-trade.js'
import { settleWords } from './default-arca.js'

const HEX64 = /^[0-9a-f]{64}$/
// The asset a library order sells, as the wallet names assets: its terms carry it (`asset_a`) in the
// library's own byte order, the reverse of the name. null when the terms do not say.
const soldAssetOf = (x) => { const h = x && x.terms && x.terms.asset_a; return typeof h === 'string' && /^[0-9a-f]{64}$/i.test(h) ? h.toLowerCase().match(/../g).reverse().join('') : null }
// Whether a library order is the one a placement record (`placing`) asked for: the same asset sold,
// the same amount, and, where both say it, the same price.
export function samePlacement (x, rec) {
  if (!x || !rec || String(x.amount ?? x.holds ?? '') !== String(rec.sold)) return false
  if (soldAssetOf(x) !== String(rec.sell || '').toLowerCase()) return false
  const t = x.terms || {}
  if (rec.rate_num != null && t.rate_num != null && (String(t.rate_num) !== String(rec.rate_num) || String(t.rate_den) !== String(rec.rate_den))) return false
  return true
}
const big = (v) => { try { return BigInt(v ?? 0) } catch { return 0n } }
const ceilDiv = (a, b) => (a + b - 1n) / b
const KEY = 'swk.siteorders'
const QUOTE_TTL_MS = 5 * 60 * 1000
const DAY = 86400
export const TAKE_BACK_MIN = 3600
export const TAKE_BACK_MAX = 7 * DAY
// What getCapabilities lists for the options this module serves.
export const ORDER_FEATURES = Object.freeze(['order-post-only', 'order-no-rest', 'order-min-fill', 'order-take-back-after'])
// A trade's step (paying a maker's invoice from the Bitcoin ark, a leaf received first) can take
// minutes behind the wallet's other work. The site is answered once the step is taken or this
// long has passed, whichever is first: then with the trade under way (`under_way`, `filled: 0`),
// which getOrders follows, never with a fill that has not happened.
export const SITE_ANSWER_MS = 20_000
// A price the site asks for that nobody gave just now (a pair offered a moment ago and not again
// yet, no maker confirming firm terms in time, the wallet finishing something it started) is asked
// again by itself every OFFERED_AGAIN_EVERY_MS, for up to SITE_PRICE_AGAIN_MS, before the site is
// answered: a maker that offers again after a fill does so within seconds.
export const SITE_PRICE_AGAIN_MS = 30_000

export const SITE_WORDS = Object.freeze({
  tradeTitle: 'Trade?',
  restTitle: 'Place an order?',
  takeBackTitle: 'Take back what is left of your order?',
  askedBy: 'Asked by',
  youSell: 'You sell',
  forAtLeast: 'For',
  price: 'Price',
  smallest: 'Smallest part filled',
  takeBack: 'What is left can be taken back from',
  restText: 'Nothing on the book meets your price now, so the order rests on the book at your price: anyone can fill it, all or in parts, while your wallet is closed. What it is paid arrives in your wallet.',
  tradeText: 'One trade, at the best price the book offers now.',
  takeBackText: 'The order comes off the book and what is left of it returns to your wallet.',
  notYet: (when) => `this order can be taken back from ${when}; until then it stays on the book for anyone to fill at your price`,
  priceNotMet: 'Nothing on the book meets that price right now.',
  cannotRest: 'This order could not be placed. Nothing moved.',
  notReady: (t) => `Not enough ${t} is ready to place this order yet: what arrived recently is ready once it settles. Nothing moved.`,
  wouldTrade: 'This order would trade at once. Nothing was placed.',
  neverRests: 'An order against BTC trades at once and never rests on the book. Nothing was placed.',
  minFillTooBig: 'The smallest fill is more than the order. Nothing was placed.',
  lapsed: 'This review is no longer current. Nothing has moved.',
  // An approved trade whose price no longer held when it was sent, priced again at once: worse than
  // what was approved, so nothing was sent; the price now, in the site's terms.
  priceMoved: (pay, get) => `The price moved before this was sent: it is now ${pay} for ${get}. Nothing has moved.`,
  // Nobody offers the pair after the wallet asked again for SITE_PRICE_AGAIN_MS.
  offeredSoon: (get, pay) => `Nobody offers ${get} for ${pay} at this moment. It is usually offered again within a few minutes. Nothing has moved.`,
  noFirmOffer: (secs) => `No one confirmed a price for this within ${secs} seconds. Nothing has moved.`,
  walletBusy: (secs) => `Your wallet was finishing something it started and could not price this within ${secs} seconds. Nothing has moved.`,
})

// The order's terms from the site's params; refuses what is not a market of two assets, a side,
// an amount and (limit) a price.
export function readParams (p) {
  const type = p && p.type === 'limit' ? 'limit' : p && p.type === 'market' ? 'market' : null
  if (!type) throw new Error("type must be 'market' or 'limit'")
  const base = String((p && p.base) || '').toLowerCase()
  const quote = p && p.quote === 'BTC' ? 'BTC' : String((p && p.quote) || '').toLowerCase()
  if (!HEX64.test(base)) throw new Error('base must be a 32-byte hex asset id')
  if (quote !== 'BTC' && !HEX64.test(quote)) throw new Error("quote must be a 32-byte hex asset id or 'BTC'")
  if (base === quote) throw new Error('base and quote must differ')
  const side = p.side === 'buy' || p.side === 'sell' ? p.side : null
  if (!side) throw new Error("side must be 'buy' or 'sell'")
  const amount = String(p.amount ?? '')
  if (!/^\d+$/.test(amount) || big(amount) <= 0n) throw new Error('amount must be a positive number of base atoms')
  let price = null
  if (type === 'limit') {
    price = String(p.price ?? '')
    if (!/^\d+$/.test(price) || big(price) <= 0n) throw new Error('a limit order needs a price: quote atoms per whole base unit')
  }
  return { type, base, quote, side, amount: big(amount), price: price == null ? null : big(price), opts: readOptions(p, type) }
}

// A limit order's options: { postOnly, rest, minFill (base atoms) | null, takeBackAfter (s) | null }.
// Each is refused on a market order, and post only beside `rest: false`. Neither `min_fill` nor
// `take_back_after` shapes anything when nothing rests, so beside `rest: false` they are let be.
export function readOptions (p, type) {
  const has = (k) => p && p[k] !== undefined && p[k] !== null
  const asked = ['post_only', 'rest', 'min_fill', 'take_back_after'].filter(has)
  if (asked.length && type !== 'limit') throw new Error(asked.join(', ') + ': options of a limit order')
  if (has('post_only') && typeof p.post_only !== 'boolean') throw new Error('post_only must be true or false')
  if (has('rest') && typeof p.rest !== 'boolean') throw new Error('rest must be true or false')
  const postOnly = p ? p.post_only === true : false
  const rest = !(p && p.rest === false)
  if (postOnly && !rest) throw new Error('post_only and rest: false cannot be asked together: one only rests, the other never does')
  let minFill = null
  if (has('min_fill')) {
    if (!/^\d+$/.test(String(p.min_fill)) || big(p.min_fill) <= 0n) throw new Error('min_fill must be a positive number of base atoms')
    minFill = big(p.min_fill)
  }
  let takeBackAfter = null
  if (has('take_back_after')) {
    const s = Number(p.take_back_after)
    if (!Number.isInteger(s) || s < TAKE_BACK_MIN || s > TAKE_BACK_MAX) throw new Error(`take_back_after must be whole seconds from ${TAKE_BACK_MIN} (an hour) to ${TAKE_BACK_MAX} (a week)`)
    takeBackAfter = s
  }
  return { postOnly, rest, minFill, takeBackAfter }
}

// The smallest fill of the resting order, in what it sells: `min_fill` in base atoms, as is for a
// sale and at the price for a purchase (rounded up); a tenth of the order when none is asked.
export function minLotOf (o, terms, unit) {
  const mf = o.opts && o.opts.minFill
  if (mf == null) return terms.amount / 10n > 0n ? terms.amount / 10n : 1n
  const lot = o.side === 'sell' ? mf : ceilDiv(mf * o.price, unit)
  if (lot > terms.amount) throw new Error(SITE_WORDS.minFillTooBig)
  return lot > 0n ? lot : 1n
}

// What a limit order rests as: what it sells, for what, at which rate (want atoms per sold atoms).
// `unit` is 10^(base precision): the price is quote atoms per whole base unit.
// The rate is kept in lowest terms: a fill multiplies by it in 64-bit arithmetic.
const gcd = (a, b) => { while (b) [a, b] = [b, a % b]; return a }
export function restTerms (o, unit) {
  const g = gcd(o.price, unit)
  if (o.side === 'sell') return { sell: o.base, want: o.quote, amount: o.amount, rate_num: o.price / g, rate_den: unit / g }
  return { sell: o.quote, want: o.base, amount: ceilDiv(o.amount * o.price, unit), rate_num: unit / g, rate_den: o.price / g }
}

// Whether a ticket meets a limit: a sale gets at least the price per base, a purchase pays at most it.
export function meetsLimit (o, ticket, unit) {
  const inA = big(ticket.amountIn); const out = big(ticket.amountOut)
  if (inA <= 0n || out <= 0n) return false
  // sell: out(quote) / in(base) >= price / unit; buy: in(quote) / out(base) <= price / unit
  return o.side === 'sell' ? out * unit >= o.price * inA : inA * unit <= o.price * out
}

export function makeSiteOrders (d) {
  const now = () => (d.now ? d.now() : Date.now())
  const log = d.log || (() => {})
  const tag = () => { try { return d.tag ? d.tag() : 'default' } catch { return 'default' } }
  const key = () => KEY + '.' + tag()
  const read = () => { try { return JSON.parse(d.store.getItem(key()) || '{}') || {} } catch { return {} } }
  const write = (v) => { try { d.store.setItem(key(), JSON.stringify(v)) } catch {} }
  const db = () => { const v = read(); v.trades = v.trades || {}; v.orders = v.orders || {}; return v }
  const pending = new Map()

  const meta = (h) => { if (h === 'BTC') return { ticker: 'BTC', precision: 8 }; try { return d.assetMeta(h) || {} } catch { return {} } }
  const tick = (h) => { const m = meta(h); return m.ticker && m.ticker !== '?' ? m.ticker : String(h).slice(0, 8) + '…' }
  const prec = (h) => Number(meta(h).precision || 0)
  const fmt = (h, atoms) => d.fmtAtoms(big(atoms), prec(h)) + ' ' + tick(h)
  const unitOf = (h) => 10n ** BigInt(prec(h))
  const when = (unix) => new Date(Number(unix) * 1000).toISOString().slice(0, 16).replace('T', ' ') + ' UTC'
  const priceText = (o) => d.fmtAtoms(o.price, prec(o.quote)) + ' ' + tick(o.quote) + ' per ' + tick(o.base)
  const nid = () => `${now()}-${Math.random().toString(16).slice(2, 10)}`
  // The fees' one line, under its own label: "<amount>, included above", or "No fees".
  const feeRow = (fees, pay) => { const l = costLine(fees, fmt, pay); return [USER_WORDS.fees, l.startsWith(USER_WORDS.fees + ' ') ? l.slice(USER_WORDS.fees.length + 1) : l] }

  function refusal (q, pay, get) {
    const W = USER_WORDS
    if (q.why === 'not-listed') return W.notListed(tick(get), tick(pay))
    // Asked again by itself already (SITE_PRICE_AGAIN_MS): what happened, with the wait it has.
    const secs = Math.round(SITE_PRICE_AGAIN_MS / 1000)
    if (q.why === 'not-offered') return q.again ? SITE_WORDS.offeredSoon(tick(get), tick(pay)) : W.notOffered(tick(get), tick(pay))
    if (q.why === 'no-funds') return W.noFunds(tick(pay))
    if (q.why === 'not-ready') return W.notReady(tick(pay), q.soon)
    if (q.why === 'redoing') return W.redoing(tick(pay))
    if (q.why === 'busy') return W.busy(tick(pay))
    if (q.why === 'freeing') return W.freeing(tick(pay), q.soon)
    if (q.why === 'readying') return W.readying(tick(pay), q.soon)
    // More than the wallet holds, nothing of it on its way: the whole of it, named.
    if (q.why === 'part-ready') return W.moreThanHeld(fmt(pay, q.ready))
    if (q.why === 'restoring') return W.restoring
    if (q.why === 'too-small') return W.tooSmall
    if (q.why === 'own-short') return W.ownShort(fmt(pay, q.most))
    if (q.why === 'no-firm-offer') return SITE_WORDS.noFirmOffer(secs)
    if (q.why === 'wallet-busy') return SITE_WORDS.walletBusy(secs)
    if (q.why === 'btc-ahead') return W.btcAhead
    // A reason this list does not know is never told as the amount's fault.
    return W.failed
  }

  // One trade of the engine for the order: a sale pays its amount; a purchase pays what the book
  // asks for its amount. A market purchase reads that from the makers' published prices (no firm
  // offer, nothing held), then asks a firm offer for it: one round with each maker, of the
  // purchase's size. A firm offer for all the wallet can pay, only to learn the price, cost a
  // second round, and a slow maker's first answer could use up the time a person waits; it is
  // what is asked when no published price is to be had.
  async function tradeQuote (o) {
    const pay = o.side === 'sell' ? o.base : o.quote
    const get = o.side === 'sell' ? o.quote : o.base
    if (o.side === 'sell') return { pay, get, q: await d.engine.quote({ payAsset: pay, receiveAsset: get, amount: o.amount }) }
    if (o.price == null && d.engine.estimate) {
      const est = await d.engine.estimate({ payAsset: pay, receiveAsset: get, receive: o.amount }).catch(() => null)
      if (est && est.ok && big(est.pay) > 0n) {
        const q = await d.engine.quote({ payAsset: pay, receiveAsset: get, amount: big(est.pay) })
        if (!q.ok || big(q.ticket.amountOut) <= o.amount) return { pay, get, q }
        try { d.engine.drop(q.choice) } catch {}
        const want = ceilDiv(o.amount * big(q.ticket.amountIn), big(q.ticket.amountOut))
        return { pay, get, q: await d.engine.quote({ payAsset: pay, receiveAsset: get, amount: want }) }
      }
      if (est && !est.ok && ['not-listed', 'not-offered', 'btc-ahead'].includes(est.why)) return { pay, get, q: est }
    }
    const probeAmount = o.price != null ? ceilDiv(o.amount * o.price, unitOf(o.base)) : 10n ** 18n
    const probe = await d.engine.quote({ payAsset: pay, receiveAsset: get, amount: probeAmount })
    if (!probe.ok) return { pay, get, q: probe }
    const t = probe.ticket
    if (big(t.amountOut) <= o.amount) return { pay, get, q: probe }
    try { d.engine.drop(probe.choice) } catch {}
    const want = ceilDiv(o.amount * big(t.amountIn), big(t.amountOut))
    return { pay, get, q: await d.engine.quote({ payAsset: pay, receiveAsset: get, amount: want }) }
  }

  // tradeQuote, asked again by itself every OFFERED_AGAIN_EVERY_MS while the answer is one that a
  // moment cures (offered a moment ago, no firm terms in time, the wallet busy), for up to
  // SITE_PRICE_AGAIN_MS. -> tradeQuote's answer, or null when it threw.
  async function quoteAgainWhileNone (o) {
    const t0 = now()
    let noted = false
    for (;;) {
      let tq = null
      try { tq = await tradeQuote(o) } catch (e) { log('[site orders] no price:', e && e.message) }
      const q = tq && tq.q
      const cured = q && !q.ok && ((q.why === 'not-offered' && q.again) || q.why === 'no-firm-offer' || q.why === 'wallet-busy')
      if (!cured || now() - t0 + OFFERED_AGAIN_EVERY_MS > SITE_PRICE_AGAIN_MS) return tq
      if (!noted && q.why === 'not-offered') { noted = true; try { d.note && d.note(USER_WORDS.offeredAgain(tick(tq.get), tick(tq.pay))) } catch {} }
      log(`[site orders] no price yet (${q.why}): asked again`)
      await (d.wait || d.sleep ? (d.wait || d.sleep)(OFFERED_AGAIN_EVERY_MS) : new Promise((r) => setTimeout(r, OFFERED_AGAIN_EVERY_MS)))
    }
  }

  // An approved trade whose review lapsed, or whose price no longer held when it was sent: priced
  // again at once, and sent only when the new price is what was approved or better (no less
  // received, no more paid). -> the pending trade with the new price; throws the price now
  // otherwise, nothing sent.
  async function repriceApproved (p) {
    const tq = await quoteAgainWhileNone(p.o)
    const q = tq && tq.q
    if (!q || !q.ok) throw new Error(q ? refusal(q, tq.pay, tq.get) : SITE_WORDS.lapsed)
    const t = q.ticket
    const approved = p.ticket
    const totals = (fees) => { const m = new Map(); for (const f of fees || []) m.set(f.asset, (m.get(f.asset) || 0n) + big(f.atoms)); return m }
    const approvedFees = totals(approved.fees)
    const higherFees = [...totals(t.fees)].some(([asset, atoms]) => !approvedFees.has(asset) || atoms > approvedFees.get(asset))
    const sameAssets = t.payAsset === approved.payAsset && t.receiveAsset === approved.receiveAsset
    const worseAmounts = sameAssets && (big(t.amountIn) > big(approved.amountIn) || big(t.indicative ? t.about : t.amountOut) < big(approved.indicative ? approved.about : approved.amountOut))
    const longerWait = Number(t.bringIn || 0) > Number(approved.bringIn || 0) || Number(t.minutes || 0) > Number(approved.minutes || 0)
    if (!t.indicative && !approved.indicative && sameAssets && !worseAmounts && !higherFees && !longerWait) {
      log(`[site orders] priced again within what was approved: ${t.amountIn} -> ${t.amountOut}`)
      return { ...p, choice: q.choice, ticket: t, at: now() }
    }
    try { d.engine.drop(q.choice) } catch {}
    throw new Error(worseAmounts ? SITE_WORDS.priceMoved(fmt(t.payAsset, t.amountIn), fmt(t.receiveAsset, t.indicative ? t.about : t.amountOut)) : SITE_WORDS.lapsed)
  }

  // While a review is priced or settled, the page's own follow of its trades waits.
  let busyCount = 0
  const setBusy = (on) => { const was = busyCount > 0; busyCount += on ? 1 : -1; if (was !== (busyCount > 0)) { try { d.busy && d.busy(busyCount > 0) } catch {} } }
  const busy = (fn) => async (...a) => { setBusy(true); try { return await fn(...a) } finally { setBusy(false) } }

  // -> { id, display }: what the person approves. Nothing is signed yet.
  async function quote (params, origin) {
    const o = readParams(params)
    if (o.quote === 'BTC' && o.opts.postOnly) throw new Error(SITE_WORDS.neverRests)
    const asked = [SITE_WORDS.askedBy, String(origin || '')]
    let tq = null
    const t0 = now()
    tq = await quoteAgainWhileNone(o)
    log(`[site orders] ${o.type} ${o.side}: priced in ${now() - t0} ms:`, tq && tq.q ? (tq.q.ok ? `${tq.q.ticket.amountIn} -> ${tq.q.ticket.amountOut}` : tq.q.why) : 'no price')
    const unit = unitOf(o.base)
    const opts = o.opts || {}
    // A ticket whose coins settle first (the engine's ticket to wait and go) meets a limit at the
    // book's price now, and then goes only at the limit or better: its least is raised to it.
    const ind = tq && tq.q && tq.q.ok && tq.q.ticket.indicative ? tq.q.ticket : null
    const takes = tq && tq.q && tq.q.ok && (o.type === 'market' || meetsLimit(o, ind ? { ...ind, amountOut: ind.about } : tq.q.ticket, unit))
    if (takes && ind && o.type === 'limit') {
      const need = o.side === 'sell' ? ceilDiv(o.price * big(ind.amountIn), unit) : ceilDiv(big(ind.amountIn) * unit, o.price)
      if (need > big(ind.amountOut)) tq.q.ticket = { ...ind, amountOut: String(need) }
    }
    if (takes && opts.postOnly) { try { d.engine.drop(tq.q.choice) } catch {} throw new Error(SITE_WORDS.wouldTrade) }
    if (takes) {
      const t = tq.q.ticket
      const id = nid()
      pending.set(id, { kind: 'take', o, origin, choice: tq.q.choice, ticket: t, at: now() })
      // What it pays waits for a round first: the book's price now, the least it goes for after its
      // fees, and how long it waits; the trade then goes by itself, or comes back.
      const rows = t.indicative
        ? [[USER_WORDS.amountIn, fmt(t.payAsset, t.amountIn)], [USER_WORDS.amountOut, USER_WORDS.about + ' ' + fmt(t.receiveAsset, t.about)],
            ['', USER_WORDS.atLeast(fmt(t.receiveAsset, t.amountOut))], ...((t.fees || []).length ? [feeRow(t.fees, t.payAsset)] : []),
            // The wait, only as the wallet gave it; with none given, no time is promised.
            ['', t.finalBy == null ? USER_WORDS.settling : settleWords(t.finalBy, 1, now(), USER_WORDS)]]
        : [[USER_WORDS.amountIn, fmt(t.payAsset, t.amountIn)], [USER_WORDS.amountOut, fmt(t.receiveAsset, t.amountOut)],
            feeRow(t.fees, t.payAsset)]
      if (t.upTo) rows.push(['', USER_WORDS.upTo(fmt(t.payAsset, t.upTo))])
      rows.push(asked)
      return { id, kind: 'take', display: { title: SITE_WORDS.tradeTitle, text: SITE_WORDS.tradeText, rows } }
    }
    if (tq && tq.q && tq.q.ok) { try { d.engine.drop(tq.q.choice) } catch {} }
    if (o.type === 'market' || o.quote === 'BTC' || opts.rest === false) {
      if (o.type === 'limit') throw new Error(SITE_WORDS.priceNotMet)
      throw new Error(tq && tq.q ? refusal(tq.q, tq.pay, tq.get) : USER_WORDS.failed)
    }
    // Rest the whole amount at the price, from the wallet's leaves.
    const terms = restTerms(o, unit)
    const sch = await d.leaves.command('schedule', {})
    const args = { sell: terms.sell, want: terms.want, amount: String(terms.amount), rate_num: String(terms.rate_num), rate_den: String(terms.rate_den),
      min_lot: String(minLotOf(o, terms, unit)), expiry: String(Number(sch.now) + (opts.takeBackAfter || DAY)) }
    let q
    const t1 = now()
    const orderQuote = async () => {
      try { return await d.leaves.command('order_quote', args) } catch (e) {
        // The operator takes a resting order only some hours ahead of its refund: a shorter time
        // asked becomes the earliest it names, which the approval then shows.
        const m = String(e && e.message).match(/name an expiry of at least (\d+)/)
        if (!opts.takeBackAfter || !m) throw e
        args.expiry = m[1]
        return await d.leaves.command('order_quote', args)
      }
    }
    try { q = await orderQuote(); log(`[site orders] order_quote in ${now() - t1} ms`) } catch (e) {
      log('[site orders] order_quote:', e && e.message)
      const short = /live coins of asset/.test(String(e && e.message))
      const x = new Error(short ? SITE_WORDS.notReady(tick(args.sell)) : SITE_WORDS.cannotRest); x.cause = e; throw x
    }
    const id = nid()
    pending.set(id, { kind: 'rest', o, origin, args, quote: q, at: now() })
    const fee = q.fee || {}
    const rows = [[SITE_WORDS.youSell, fmt(args.sell, args.amount)], [SITE_WORDS.forAtLeast, fmt(args.want, q.full_price)],
      [SITE_WORDS.price, priceText(o)], [SITE_WORDS.smallest, fmt(args.sell, q.min_lot ?? args.min_lot)],
      // The placement's fee is paid on top of what is sold.
      [USER_WORDS.fees, fee.amount && big(fee.amount) > 0n ? fmt(fee.asset || args.sell, fee.amount) + ', on top' : USER_WORDS.noFees],
      [SITE_WORDS.takeBack, when(q.expiry_locktime ?? args.expiry)], asked]
    return { id, kind: 'rest', display: { title: SITE_WORDS.restTitle, text: SITE_WORDS.restText, rows } }
  }

  // A review the person declined, or that lapsed: what it held is let go.
  function drop (id) {
    const p = pending.get(id); pending.delete(id)
    if (p && p.kind === 'take') { try { d.engine.drop(p.choice) } catch {} }
  }

  // Settles an approved review. -> placeOrder's answer.
  async function confirm (id) {
    let p = pending.get(id); pending.delete(id)
    if (!p) throw new Error(SITE_WORDS.lapsed)
    if (now() - p.at > QUOTE_TTL_MS) {
      if (p.kind !== 'take') { throw new Error(SITE_WORDS.lapsed) }
      try { d.engine.drop(p.choice) } catch {}
      p = await repriceApproved(p)
    }
    const market = { base: p.o.base, quote: p.o.quote }
    if (p.kind === 'take') return await placeTake(p, market)
    return await busy(placeRest)(p, market)
  }

  // Sends an approved trade; once more, priced again within what was approved, when its price no
  // longer held (`lapsed`). -> placeOrder's answer.
  async function placeTake (p, market, again = false) {
    {
      const gave = p.ticket.amountIn, got = p.ticket.amountOut
      // In the market's terms: base and quote atoms of the one fill.
      const fill = p.o.side === 'sell' ? { base: String(gave), quote: String(got) } : { base: String(got), quote: String(gave) }
      const mark = (recId) => { const v = db(); if (!v.trades[recId]) { v.trades[recId] = { origin: p.origin, market, side: p.o.side, type: p.o.type, at: now(), ...fill }; write(v) } }
      // The engine writes the trade's record before its step: the record new since now is this trade.
      const before = new Set((d.engine.records ? d.engine.records() : []).map((r) => r.id))
      // The page's own follow of its trades waits until the step is taken, however the site is
      // answered meanwhile.
      setBusy(true)
      const done = d.engine.confirm(p.choice, p.ticket)
      // Once the step is taken (or the trade is written to wait for its coins), the page's follow is
      // woken: the trade has its row from then, and moves on by itself (#770).
      done.then((rec) => { if (rec && rec.id && rec.state !== 'failed') mark(rec.id) }, (e) => log('[site orders] confirm:', e && e.message))
        .finally(() => { setBusy(false); wake() })
      const later = Symbol('later')
      let rec
      // The price no longer held (the offer lapsed, or what it spends changed since it was shown):
      // nothing was signed. It is priced again at once and sent only within what was approved.
      try { rec = await Promise.race([done, new Promise((r) => setTimeout(() => r(later), d.answerMs ?? SITE_ANSWER_MS))]) } catch (e) {
        if (e && e.code === 'lapsed') { if (again) throw new Error(SITE_WORDS.lapsed); return placeTake(await repriceApproved(p), market, true) }
        throw e
      }
      if (rec === later) {
        const r = (d.engine.records ? d.engine.records() : []).find((x) => !before.has(x.id))
        // No record yet: nothing was signed or sent, and the site is told only that much.
        if (!r) { log('[site orders] the trade has not started yet'); throw new Error(USER_WORDS.failed) }
        mark(r.id)
        log(`[site orders] answered the site with trade ${r.id} under way (${r.state})`)
        return { trade: r.id, filled: 0, under_way: 1, state: tradeState(r), failed: [], order: null, order_error: null, gave: '0', got: '0' }
      }
      if (rec.state === 'failed') throw new Error(USER_WORDS.failed)
      mark(rec.id)
      // Accepted to go once what it pays is settled: under way, never a fill yet.
      if (rec.state === 'settling') return { trade: rec.id, filled: 0, under_way: 1, state: tradeState(rec), failed: [], order: null, order_error: null, gave: '0', got: '0' }
      // A purchase with BTC is traded only once its BTC is paid and what it buys is collected, minutes
      // after the confirmation, and only while the page stays open until its BTC is paid: under way
      // until then, with what the wallet says of it (`note`), never "traded".
      if (rec.source === 'btc-gateway' && !heldAlready(rec)) {
        return { trade: rec.id, filled: 0, under_way: 1, state: tradeState(rec), note: tradeStateWord(rec, now()), failed: [], order: null, order_error: null, gave: '0', got: '0' }
      }
      return { trade: rec.id, filled: 1, failed: [], order: null, order_error: null, gave, got }
    }
  }

  // Places an approved resting order. -> placeOrder's answer.
  async function placeRest (p, market) {
    const offerId = [...crypto.getRandomValues(new Uint8Array(16))].map((x) => x.toString(16).padStart(2, '0')).join('')
    const rec = { origin: p.origin, market, side: p.o.side, price: String(p.o.price), amount: String(p.o.amount),
      sell: p.args.sell, sold: p.args.amount, rate_num: p.args.rate_num, rate_den: p.args.rate_den, offer_id: offerId, at: now() }
    // Written before the library is asked, so an order whose page closed while it was placed is
    // still this site's: it shows as being placed until the library's orders name it.
    let v = db(); v.placing = v.placing || {}; v.placing[offerId] = rec; write(v)
    let r
    try { r = await d.leaves.command('order_place', { ...p.args, shown: p.quote }) } catch (e) {
      v = db(); if (v.placing) delete v.placing[offerId]; write(v); throw e
    }
    v = db(); if (v.placing) delete v.placing[offerId]
    v.orders[r.order] = rec
    write(v)
    return { trade: null, filled: 0, failed: [], order: r.order, order_error: null, gave: '0', got: '0' }
  }

  // The page's own follow of every trade, woken (followTrades as a function); never thrown from.
  function wake () {
    if (typeof d.followTrades !== 'function') return
    try { Promise.resolve(d.followTrades()).catch((e) => log('[site orders] follow of trades:', e && e.message)) } catch (e) { log('[site orders] follow of trades:', e && e.message) }
  }

  // Moves this wallet's site trades on (or wakes the page's follow of them), and lists the orders
  // placed here that rest now.
  async function follow () {
    const v = db()
    const open = (d.engine.records ? d.engine.records() : []).filter((r) => v.trades[r.id] && !['settled', 'returned', 'failed', 'undone'].includes(r.state))
    if (open.length) wake()
    const recs = d.followTrades === false || typeof d.followTrades === 'function' ? [] : open
    for (const r of recs) {
      try { if (keepEnded(v, await d.engine.advance(r))) write(v) } catch (e) { log('[site orders] follow:', e && e.message) }
    }
    const mine = Object.keys(v.orders)
    if (!mine.length || !d.list) return
    let lib = []
    try { lib = (await d.leaves.command('orders', {})) || [] } catch (e) { log('[site orders] orders:', e && e.message); return }
    for (const o of lib) {
      const rec = v.orders[o.order]
      if (!rec || rec.listed || o.state !== 'resting' || o.relay === null || o.legacy_fill_leaf) continue
      try {
        const res = await d.list(o, rec)
        const w = db(); w.orders[o.order] = { ...w.orders[o.order], listed: o.rests_at, relay_expires: res && res.relay_expires }; write(w)
      } catch (e) { log('[site orders] list:', e && e.message) }
    }
  }

  // A trade is `received` as soon as what it brings is the wallet's (a swap the maker completed,
  // seconds after it is sent): only its settling with the network is left, which no longer holds
  // the person's trade at "Sent".
  function tradeState (r) {
    if (!r) return 'sent'
    // The wallet has not paid or signed its side yet: the step is being taken.
    if (r.state === 'confirming' && !r.uncertain) return 'sending'
    // Waiting for what it pays to settle, then priced again and sent by itself.
    if (r.state === 'settling') return 'sending'
    if (r.state === 'settled') return 'settled'
    if (r.state === 'failed' || r.state === 'returned') return 'failed'
    return heldAlready(r) ? 'received' : 'sent'
  }
  function orderState (o, rec) {
    const s = String(o && o.state || 'waiting')
    if (s === 'filled') return 'filled'
    if (s === 'refunded' || s === 'spent' || s === 'not_placed') return 'withdrawn'
    if (s !== 'resting') return 'placing'
    return big(o.holds) < big(rec.sold) ? 'filling' : 'open'
  }

  // A site trade whose record has ended keeps how it ended here, in `swk.siteorders`: the wallet
  // keeps the records of ended trades only up to a bound (user-trade.js KEEP_ENDED), and getOrders
  // answers for a trade after its record is gone. Returns whether it changed `v`.
  function keepEnded (v, r) {
    const t = r && r.id && v.trades[r.id]
    if (!t || !['settled', 'returned', 'failed', 'undone'].includes(r.state)) return false
    const state = tradeState(r), note = tradeStateWord(r, now())
    if (t.ended === state && t.endedNote === note) return false
    t.ended = state; t.endedNote = note
    return true
  }

  // getOrders' answer: the trades and orders this site made through this wallet.
  async function orders (origin) {
    const v = db()
    const recs = d.engine.records ? d.engine.records() : []
    const byId = new Map(recs.map((r) => [r.id, r]))
    let kept = false
    for (const r of recs) kept = keepEnded(v, r) || kept
    if (kept) write(v)
    const trades = Object.entries(v.trades).filter(([, t]) => t.origin === origin).map(([id, t]) => {
      const r = byId.get(id)
      // A record no longer kept is that of an ended trade (an unfinished one is never dropped): how
      // it ended, as kept when it ended, or `ended` when the wallet never saw it end.
      const state = r ? tradeState(r) : (t.ended || 'ended')
      // The trade's own words, as the wallet's list says them (with the minutes it has waited).
      const note = r ? tradeStateWord(r, now()) : (t.endedNote || null)
      return { trade: id, at: t.at, market: t.market, side: t.side, type: t.type, kind: 'take', order: null, state, note,
        fills: t.base != null ? [{ txid: id, base: t.base, quote: t.quote, state }] : [] }
    })
    const placing = Object.entries(v.placing || {}).filter(([, o]) => o.origin === origin)
    let ids = Object.entries(v.orders).filter(([, o]) => o.origin === origin)
    let lib = []
    if (ids.length || placing.length) { try { lib = (await d.leaves.command('orders', {})) || [] } catch (e) { log('[site orders] orders:', e && e.message) } }
    // An order placed while its page closed: the library's order of the same asset sold, amount and
    // price, made after the record and named by no other record, is it. An order of another asset (a
    // placement of the same amount elsewhere) is never taken for it.
    if (placing.length && lib.length) {
      const known = new Set(Object.keys(v.orders))
      for (const [pid, rec] of placing) {
        const o = lib.find((x) => !known.has(x.order) && samePlacement(x, rec))
        if (!o) continue
        known.add(o.order); v.orders[o.order] = rec; delete v.placing[pid]
      }
      write(v)
      ids = Object.entries(v.orders).filter(([, o]) => o.origin === origin)
    }
    const byOrder = new Map(lib.map((o) => [o.order, o]))
    const t = Math.floor(now() / 1000)
    const out = ids.map(([id, rec]) => {
      const o = byOrder.get(id) || null
      const state = orderState(o, rec)
      const soldNow = big(rec.sold) - big(o ? o.holds : rec.sold)
      // In base atoms: a sale filled what it sold; a purchase what it was paid, at its rate.
      const filled = rec.side === 'sell' ? soldNow : (soldNow * big(rec.rate_num)) / big(rec.rate_den)
      const from = o && o.refund_from != null ? Number(o.refund_from) : null
      return { order: id, market: rec.market, side: rec.side, price: rec.price, at: rec.at, amount: rec.amount,
        filled: String(filled < 0n ? 0n : filled), holds: String(o ? o.holds ?? '0' : rec.sold), sell: rec.sell, state, settled: state === 'filled',
        take_back_from: from, take_back_from_text: from ? when(from) : '', can_take_back: !!from && t >= from && (state === 'open' || state === 'filling'),
        fills: [], note: o && o.note ? String(o.note) : '' }
    })
    for (const [pid, rec] of Object.entries(v.placing || {}).filter(([, o]) => o.origin === origin)) {
      out.push({ order: pid, market: rec.market, side: rec.side, price: rec.price, at: rec.at, amount: rec.amount, filled: '0', holds: rec.sold,
        sell: rec.sell, state: 'placing', settled: false, take_back_from: null, take_back_from_text: '', can_take_back: false, fills: [], note: '' })
    }
    return { orders: out, trades }
  }

  // -> { id, display } for taking back one of this site's orders, once its time has run out.
  async function quoteCancel (params, origin) {
    const id = String((params && params.order) || '')
    const v = db(); const rec = v.orders[id]
    if (!rec || rec.origin !== origin) throw new Error('no such order of this site')
    const lib = (await d.leaves.command('orders', {})) || []
    const o = lib.find((x) => x.order === id)
    const from = o && o.refund_from != null ? Number(o.refund_from) : null
    if (!from || Math.floor(now() / 1000) < from) throw new Error(SITE_WORDS.notYet(from ? when(from) : 'its refund date'))
    const qid = nid()
    pending.set(qid, { kind: 'cancel', order: id, at: now() })
    return { id: qid, display: { title: SITE_WORDS.takeBackTitle, text: SITE_WORDS.takeBackText,
      rows: [[SITE_WORDS.youSell, fmt(rec.sell, rec.sold)], [SITE_WORDS.price, priceText({ ...rec, base: rec.market.base, quote: rec.market.quote, price: big(rec.price) })], [SITE_WORDS.askedBy, String(origin || '')]] } }
  }
  async function confirmCancel (qid) {
    const p = pending.get(qid); pending.delete(qid)
    if (!p || p.kind !== 'cancel') throw new Error(SITE_WORDS.lapsed)
    const r = await d.leaves.command('order_refund', { order: p.order })
    // The library answers the refund's txid as `refund`.
    return { order: p.order, txid: (r && (r.refund || r.txid || r.refund_txid)) || null }
  }

  return { quote: busy(quote), confirm: busy(confirm), drop, follow, orders, quoteCancel, confirmCancel: busy(confirmCancel) }
}
