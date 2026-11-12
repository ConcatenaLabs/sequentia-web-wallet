// site-orders.js: a site's orders mapped onto the user composer's engine and the leaf library's
// placement, against fakes; the engine and the library are driven live by the browser drives.
import test from 'node:test'
import assert from 'node:assert/strict'
import { makeSiteOrders, readParams, readOptions, restTerms, meetsLimit, SITE_WORDS, ORDER_FEATURES, SITE_PRICE_AGAIN_MS } from './site-orders.js'
import { forbiddenIn, USER_WORDS } from './user-trade.js'

const B = 'bb'.repeat(32), Q = 'cc'.repeat(32)
const meta = (h) => (h === B ? { ticker: 'GOLD', precision: 8 } : { ticker: 'USDX', precision: 8 })
const fmtAtoms = (a, p) => { const s = a.toString().padStart(p + 1, '0'); return p ? s.slice(0, -p) + '.' + s.slice(-p) : s }
const mem = () => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)) } }

// A book that sells GOLD at 4000 USDX each and buys it at 3900.
function fakeEngine () {
  const E = { quotes: [], dropped: [], recs: [] }
  E.quote = async ({ payAsset, receiveAsset, amount }) => {
    E.quotes.push({ payAsset, amount: BigInt(amount) })
    const have = 10n ** 12n
    const pay = BigInt(amount) < have ? BigInt(amount) : have
    const out = payAsset === Q ? pay / 4000n : pay * 3900n
    const ticket = { payAsset, receiveAsset, amountIn: String(pay), amountOut: String(out), fees: [{ asset: payAsset, atoms: '10' }] }
    return { ok: true, ticket, choice: { pay } }
  }
  // The makers' published prices: what paying for `receive` takes.
  E.estimate = async ({ payAsset, receive }) => (E.noEstimate ? { ok: false, why: 'too-small' }
    : { ok: true, pay: String(payAsset === Q ? BigInt(receive) * 4000n : (BigInt(receive) + 3899n) / 3900n), receive: String(receive), short: null })
  E.drop = (c) => E.dropped.push(c)
  E.confirm = async (choice, ticket) => { const r = { id: 'r' + E.recs.length, state: 'sent', ticket }; E.recs.push(r); return r }
  E.records = () => E.recs
  E.advance = async (r) => r
  return E
}
function fakeLeaves () {
  const calls = []
  return { calls, command: async (c, a) => { calls.push([c, a]); if (c === 'schedule') return { now: 1000 }
    if (c === 'order_quote') return { fee: { asset: a.sell, amount: '25' }, full_price: '999', min_lot: a.min_lot, expiry_locktime: 87400 }
    if (c === 'order_place') return { order: 'o1', state: 'waiting' }
    if (c === 'orders') return [{ order: 'o1', state: 'resting', holds: '60000000', refund_from: 87400, rests_at: 't:0' }]
    if (c === 'order_refund') return { refund: 'rf' }
    throw new Error('no ' + c) } }
}

test('every word a site\'s order shows is a default-mode word', () => {
  const all = Object.values(SITE_WORDS).map((w) => (typeof w === 'function' ? w('GOLD') : w)).join(' | ')
  assert.deepEqual(forbiddenIn(all), [])
})

test('params: a market of two assets, a side, an amount; a limit needs its price', () => {
  assert.throws(() => readParams({ type: 'x' }), /type/)
  assert.throws(() => readParams({ type: 'limit', base: B, quote: Q, side: 'buy', amount: '5' }), /price/)
  assert.throws(() => readParams({ type: 'market', base: B, quote: B, side: 'buy', amount: '5' }), /differ/)
  assert.equal(readParams({ type: 'market', base: B, quote: 'BTC', side: 'sell', amount: '5' }).quote, 'BTC')
})

test('rest terms and the limit check: the price is quote atoms per whole base unit', () => {
  const U = 10n ** 8n
  const sell = { side: 'sell', base: B, quote: Q, amount: 2n * U, price: 4100n * U }
  assert.deepEqual(restTerms(sell, U), { sell: B, want: Q, amount: 2n * U, rate_num: 4100n, rate_den: 1n })
  const buy = { side: 'buy', base: B, quote: Q, amount: U / 2n, price: 3950n * U }
  assert.deepEqual(restTerms(buy, U), { sell: Q, want: B, amount: 1975n * U, rate_num: 1n, rate_den: 3950n })
  assert.deepEqual(restTerms({ ...sell, price: 12345n }, U), { sell: B, want: Q, amount: 2n * U, rate_num: 2469n, rate_den: 20000000n })
  assert.equal(meetsLimit(sell, { amountIn: String(2n * U), amountOut: String(7800n * U) }, U), false)
  assert.equal(meetsLimit({ ...sell, price: 3900n * U }, { amountIn: String(2n * U), amountOut: String(7800n * U) }, U), true)
  assert.equal(meetsLimit(buy, { amountIn: String(2000n * U), amountOut: String(U / 2n) }, U), false)
  assert.equal(meetsLimit({ ...buy, price: 4000n * U }, { amountIn: String(2000n * U), amountOut: String(U / 2n) }, U), true)
})

test('a market buy is priced from the published prices and asked firm once, for its own size', async () => {
  const E = fakeEngine(), L = fakeLeaves()
  const S = makeSiteOrders({ engine: E, leaves: L, assetMeta: meta, fmtAtoms, store: mem(), tag: () => 't' })
  const q = await S.quote({ type: 'market', base: B, quote: Q, side: 'buy', amount: String(10n ** 8n) }, 'https://s/dex/')
  assert.equal(q.kind, 'take')
  assert.deepEqual(E.quotes.map((x) => x.amount), [4000n * 10n ** 8n], 'one firm offer, for 1 GOLD at 4000, never for all the wallet holds')
  assert.equal(E.dropped.length, 0)
})

test('a market buy is sized from a first price, shown, and settled as one trade', async () => {
  const E = fakeEngine(), L = fakeLeaves()
  // No published price to be had: a first firm price for all the wallet can pay sizes it.
  E.noEstimate = true
  const S = makeSiteOrders({ engine: E, leaves: L, assetMeta: meta, fmtAtoms, store: mem(), tag: () => 't' })
  const q = await S.quote({ type: 'market', base: B, quote: Q, side: 'buy', amount: String(10n ** 8n) }, 'https://s/dex/')
  assert.equal(q.kind, 'take')
  assert.equal(E.quotes.length, 2)
  assert.equal(E.quotes[1].amount, 4000n * 10n ** 8n)   // 1 GOLD at 4000
  assert.equal(E.dropped.length, 1)
  const words = JSON.stringify(q.display)
  assert.deepEqual(forbiddenIn(words), [])
  assert.match(words, /Asked by/)
  const r = await S.confirm(q.id)
  assert.equal(r.filled, 1); assert.equal(r.got, String(10n ** 8n))
  const o = await S.orders('https://s/dex/')
  assert.equal(o.trades.length, 1); assert.equal(o.trades[0].state, 'sent')
  assert.deepEqual(o.trades[0].fills, [{ txid: r.trade, base: String(10n ** 8n), quote: String(4000n * 10n ** 8n), state: 'sent' }])
  assert.deepEqual((await S.orders('https://other/')).trades, [])
  await assert.rejects(S.confirm(q.id), /no longer current/)
})

test('a trade is "received" as soon as the maker completed it, with the wallet\'s own words', async () => {
  const E = fakeEngine(), L = fakeLeaves()
  const S = makeSiteOrders({ engine: E, leaves: L, assetMeta: meta, fmtAtoms, store: mem(), tag: () => 't' })
  const q = await S.quote({ type: 'market', base: B, quote: Q, side: 'buy', amount: String(10n ** 8n) }, 'https://s/dex/')
  const r = await S.confirm(q.id)
  // The swap the maker completed: what it brings is the wallet's, only its settling is left.
  Object.assign(E.recs[0], { source: 'leaf-maker', swapState: 'done', sentAt: Date.now() })
  let o = await S.orders('https://s/dex/')
  assert.equal(o.trades[0].state, 'received')
  assert.equal(o.trades[0].note, USER_WORDS.received)
  // Still settling a quarter of an hour on: said to be slow, never "Sent".
  Object.assign(E.recs[0], { sentAt: Date.now() - 15 * 60000, settleState: ['released', 'pending'] })
  o = await S.orders('https://s/dex/')
  assert.equal(o.trades[0].state, 'received')
  assert.match(o.trades[0].note, /taking longer than usual/)
  assert.deepEqual(forbiddenIn(o.trades[0].note), [])
  assert.ok(r.trade)
})

test('a limit order away from the book rests from leaves, listed once it rests, taken back only after its date', async () => {
  const E = fakeEngine(), L = fakeLeaves()
  const listed = []
  let t = 1000 * 1000
  const S = makeSiteOrders({ engine: E, leaves: L, assetMeta: meta, fmtAtoms, store: mem(), tag: () => 't', now: () => t, list: async (o, rec) => { listed.push([o.order, rec.offer_id]); return { relay_expires: 5 } } })
  const U = 10n ** 8n
  const q = await S.quote({ type: 'limit', base: B, quote: Q, side: 'sell', amount: String(U), price: String(4200n * U) }, 'https://s/dex/')
  assert.equal(q.kind, 'rest')
  assert.equal(E.dropped.length, 1)   // the price that did not meet the limit is let go
  assert.deepEqual(forbiddenIn(JSON.stringify(q.display)), [])
  const qa = L.calls.find((c) => c[0] === 'order_quote')[1]
  assert.deepEqual([qa.sell, qa.want, qa.amount, qa.rate_num, qa.rate_den, qa.expiry], [B, Q, String(U), '4200', '1', '87400'])
  const r = await S.confirm(q.id)
  assert.equal(r.order, 'o1'); assert.equal(r.filled, 0)
  assert.equal(L.calls.find((c) => c[0] === 'order_place')[1].shown.full_price, '999')
  await S.follow()
  assert.equal(listed.length, 1)
  await S.follow()
  assert.equal(listed.length, 1)
  const o = (await S.orders('https://s/dex/')).orders[0]
  assert.equal(o.state, 'filling'); assert.equal(o.filled, String(U - 60000000n)); assert.equal(o.can_take_back, false)
  await assert.rejects(S.quoteCancel({ order: 'o1' }, 'https://s/dex/'), /can be taken back from 1970-01-02 00:16 UTC/)
  t = 90000 * 1000
  const c = await S.quoteCancel({ order: 'o1' }, 'https://s/dex/')
  assert.deepEqual(await S.confirmCancel(c.id), { order: 'o1', txid: 'rf' })
  await assert.rejects(S.quoteCancel({ order: 'o1' }, 'https://x/'), /no such order/)
})

test('a market order nobody offers is refused in plain words, and a limit against BTC only trades', async () => {
  const E = fakeEngine(); E.quote = async () => ({ ok: false, why: 'not-offered' })
  const S = makeSiteOrders({ engine: E, leaves: fakeLeaves(), assetMeta: meta, fmtAtoms, store: mem() })
  await assert.rejects(S.quote({ type: 'market', base: B, quote: Q, side: 'sell', amount: '5' }, 'o'), /Not offered right now: nobody offers USDX for GOLD/)
  await assert.rejects(S.quote({ type: 'limit', base: B, quote: 'BTC', side: 'sell', amount: '5', price: '9' }, 'o'), new RegExp(SITE_WORDS.priceNotMet))
})

test('an order whose coins are still arriving is refused in plain words', async () => {
  const L = fakeLeaves(); const inner = L.command
  L.command = async (c, a) => { if (c === 'order_quote') throw new Error("refused: the wallet's live coins of asset " + B + ' hold 0 and the order of 5 and its fee need 9'); return inner(c, a) }
  const S = makeSiteOrders({ engine: fakeEngine(), leaves: L, assetMeta: meta, fmtAtoms, store: mem() })
  await assert.rejects(S.quote({ type: 'limit', base: B, quote: Q, side: 'sell', amount: '5', price: String(9000n * 10n ** 8n) }, 'o'), /Not enough GOLD is ready to place this order yet/)
  assert.deepEqual(forbiddenIn(SITE_WORDS.notReady('GOLD')), [])
})

test('options: a limit order\'s four, refused on a market order and post only beside rest: false', () => {
  const L = { type: 'limit', base: B, quote: Q, side: 'sell', amount: '5', price: '9' }
  assert.deepEqual(readOptions(L, 'limit'), { postOnly: false, rest: true, minFill: null, takeBackAfter: null })
  assert.deepEqual(readParams({ ...L, post_only: true, min_fill: '2', take_back_after: 3600 }).opts, { postOnly: true, rest: true, minFill: 2n, takeBackAfter: 3600 })
  assert.equal(readParams({ ...L, rest: false }).opts.rest, false)
  assert.throws(() => readParams({ ...L, type: 'market', price: undefined, post_only: true }), /post_only: options of a limit order/)
  assert.throws(() => readParams({ ...L, post_only: true, rest: false }), /cannot be asked together/)
  assert.throws(() => readParams({ ...L, post_only: 'yes' }), /post_only must be true or false/)
  assert.throws(() => readParams({ ...L, min_fill: '0' }), /min_fill must be a positive/)
  assert.throws(() => readParams({ ...L, take_back_after: 60 }), /from 3600 \(an hour\) to 604800 \(a week\)/)
  assert.throws(() => readParams({ ...L, take_back_after: 604801 }), /a week/)
  assert.deepEqual([...ORDER_FEATURES], ['order-post-only', 'order-no-rest', 'order-min-fill', 'order-take-back-after'])
  for (const w of [SITE_WORDS.wouldTrade, SITE_WORDS.neverRests, SITE_WORDS.minFillTooBig]) assert.deepEqual(forbiddenIn(w), [])
})

test('post only: refused before any approval when it would trade, rests when it would not', async () => {
  const U = 10n ** 8n
  const E = fakeEngine(), L = fakeLeaves()
  const S = makeSiteOrders({ engine: E, leaves: L, assetMeta: meta, fmtAtoms, store: mem() })
  // The book buys at 3900: a sale at 3800 would trade.
  await assert.rejects(S.quote({ type: 'limit', base: B, quote: Q, side: 'sell', amount: String(U), price: String(3800n * U), post_only: true }, 'o'), new RegExp(SITE_WORDS.wouldTrade))
  assert.equal(E.dropped.length, 1)
  assert.equal(L.calls.some((c) => c[0] === 'order_quote'), false)
  const q = await S.quote({ type: 'limit', base: B, quote: Q, side: 'sell', amount: String(U), price: String(4200n * U), post_only: true }, 'o')
  assert.equal(q.kind, 'rest')
  await assert.rejects(S.quote({ type: 'limit', base: B, quote: 'BTC', side: 'sell', amount: '5', price: '9', post_only: true }, 'o'), new RegExp(SITE_WORDS.neverRests))
})

test('rest: false trades when the book meets the price and places nothing when it does not', async () => {
  const U = 10n ** 8n
  const E = fakeEngine(), L = fakeLeaves()
  const S = makeSiteOrders({ engine: E, leaves: L, assetMeta: meta, fmtAtoms, store: mem() })
  const q = await S.quote({ type: 'limit', base: B, quote: Q, side: 'sell', amount: String(U), price: String(3800n * U), rest: false }, 'o')
  assert.equal(q.kind, 'take')
  await assert.rejects(S.quote({ type: 'limit', base: B, quote: Q, side: 'sell', amount: String(U), price: String(4200n * U), rest: false }, 'o'), new RegExp(SITE_WORDS.priceNotMet))
  assert.equal(L.calls.some((c) => c[0] === 'order_quote'), false)
})

test('min_fill sets the resting order\'s smallest fill, at the price for a purchase; take_back_after its refund', async () => {
  const U = 10n ** 8n
  const L = fakeLeaves()
  const S = makeSiteOrders({ engine: fakeEngine(), leaves: L, assetMeta: meta, fmtAtoms, store: mem() })
  await S.quote({ type: 'limit', base: B, quote: Q, side: 'sell', amount: String(2n * U), price: String(4200n * U), min_fill: String(U / 4n), take_back_after: 604800 }, 'o')
  let a = L.calls.filter((c) => c[0] === 'order_quote').pop()[1]
  assert.deepEqual([a.min_lot, a.expiry], [String(U / 4n), String(1000 + 604800)])
  // A purchase of 1 GOLD at 3800 sells 3800 USDX; a smallest fill of 0.25 GOLD is 950 USDX.
  await S.quote({ type: 'limit', base: B, quote: Q, side: 'buy', amount: String(U), price: String(3800n * U), min_fill: String(U / 4n) }, 'o')
  a = L.calls.filter((c) => c[0] === 'order_quote').pop()[1]
  assert.deepEqual([a.sell, a.amount, a.min_lot, a.expiry], [Q, String(3800n * U), String(950n * U), String(1000 + 86400)])
  await assert.rejects(S.quote({ type: 'limit', base: B, quote: Q, side: 'sell', amount: String(U), price: String(4200n * U), min_fill: String(2n * U) }, 'o'), new RegExp(SITE_WORDS.minFillTooBig))
})

test('take_back_after shorter than the operator allows becomes the earliest it names, and the approval shows it', async () => {
  const U = 10n ** 8n
  const L = fakeLeaves(); const inner = L.command
  L.command = async (c, a) => {
    if (c === 'order_quote' && Number(a.expiry) < 1000 + 21600) { L.calls.push([c, { ...a }]); throw new Error('refused: the order would be refundable from median time ' + a.expiry + ', and the operator takes no take of an order refundable within 21600 s: name an expiry of at least 23800 (the chain\'s median time is 1000)') }
    if (c === 'order_quote') { L.calls.push([c, { ...a }]); return { fee: { asset: a.sell, amount: '25' }, full_price: '999', min_lot: a.min_lot, expiry_locktime: Number(a.expiry) } }
    return inner(c, a)
  }
  const S = makeSiteOrders({ engine: fakeEngine(), leaves: L, assetMeta: meta, fmtAtoms, store: mem() })
  const q = await S.quote({ type: 'limit', base: B, quote: Q, side: 'sell', amount: String(U), price: String(4200n * U), take_back_after: 3600 }, 'o')
  const asks = L.calls.filter((c) => c[0] === 'order_quote').map((c) => c[1].expiry)
  assert.deepEqual(asks, ['4600', '23800'])
  assert.match(JSON.stringify(q.display), /1970-01-01 06:36 UTC/)
  // Without the option asked, the same refusal is not worked around.
  const L2 = fakeLeaves(); L2.command = async (c, a) => { if (c === 'order_quote') throw new Error('refused: name an expiry of at least 99999999'); return c === 'schedule' ? { now: 1000 } : null }
  const S2 = makeSiteOrders({ engine: fakeEngine(), leaves: L2, assetMeta: meta, fmtAtoms, store: mem() })
  await assert.rejects(S2.quote({ type: 'limit', base: B, quote: Q, side: 'sell', amount: String(U), price: String(4200n * U) }, 'o'), new RegExp(SITE_WORDS.cannotRest))
})

test('a take whose price is no longer held when approved asks for the review again (TR1)', async () => {
  const E = fakeEngine(), L = fakeLeaves()
  E.noEstimate = true
  E.confirm = async () => { const e = new Error('the price is no longer held'); e.code = 'lapsed'; throw e }
  const S = makeSiteOrders({ engine: E, leaves: L, assetMeta: meta, fmtAtoms, store: mem(), tag: () => 't' })
  const q = await S.quote({ type: 'market', base: B, quote: Q, side: 'buy', amount: String(10n ** 8n) }, 'https://s/dex/')
  await assert.rejects(S.confirm(q.id), (e) => e.message === SITE_WORDS.lapsed)
})

test('a trade whose step outlasts the site\'s wait is answered as under way, never as filled (#596)', async () => {
  const E = fakeEngine(), L = fakeLeaves()
  // The engine writes the record, then its step (paying a maker's invoice) takes long.
  let finish
  E.confirm = (choice, ticket) => { const r = { id: 'slow', state: 'confirming', ticket, at: Date.now() }; E.recs.push(r)
    return new Promise((ok) => { finish = () => { r.state = 'sent'; r.sentAt = Date.now(); ok(r) } }) }
  const busy = []
  const S = makeSiteOrders({ engine: E, leaves: L, assetMeta: meta, fmtAtoms, store: mem(), tag: () => 't', answerMs: 30, busy: (on) => busy.push(on) })
  const q = await S.quote({ type: 'market', base: B, quote: Q, side: 'buy', amount: String(10n ** 8n) }, 'https://s/dex/')
  busy.length = 0
  const r = await S.confirm(q.id)
  assert.deepEqual(r, { trade: 'slow', filled: 0, under_way: 1, state: 'sending', failed: [], order: null, order_error: null, gave: '0', got: '0' })
  let o = await S.orders('https://s/dex/')
  assert.equal(o.trades[0].trade, 'slow'); assert.equal(o.trades[0].state, 'sending')
  // The page's own follow still waits for the step.
  assert.deepEqual(busy, [true])
  finish(); await new Promise((ok) => setTimeout(ok, 5))
  assert.deepEqual(busy, [true, false])
  o = await S.orders('https://s/dex/')
  assert.equal(o.trades.length, 1); assert.equal(o.trades[0].state, 'sent')
})

test('a step that is quick is answered with its fill, as before; one that never started is refused', async () => {
  const E = fakeEngine(), L = fakeLeaves()
  const S = makeSiteOrders({ engine: E, leaves: L, assetMeta: meta, fmtAtoms, store: mem(), tag: () => 't', answerMs: 1000 })
  let q = await S.quote({ type: 'market', base: B, quote: Q, side: 'buy', amount: String(10n ** 8n) }, 'https://s/dex/')
  assert.equal((await S.confirm(q.id)).filled, 1)
  // No record and no answer within the wait: nothing was sent, and the site is not told otherwise.
  E.confirm = () => new Promise(() => {})
  const S2 = makeSiteOrders({ engine: E, leaves: L, assetMeta: meta, fmtAtoms, store: mem(), tag: () => 't', answerMs: 20 })
  q = await S2.quote({ type: 'market', base: B, quote: Q, side: 'buy', amount: String(10n ** 8n) }, 'https://s/dex/')
  await assert.rejects(S2.confirm(q.id), (e) => e.message === USER_WORDS.failed)
})

test('a trade whose record the wallet no longer keeps reads as it ended, never as "sent" (#656)', async () => {
  const E = fakeEngine(), L = fakeLeaves(), store = mem()
  const S = makeSiteOrders({ engine: E, leaves: L, assetMeta: meta, fmtAtoms, store, tag: () => 't' })
  const take = async () => { const q = await S.quote({ type: 'market', base: B, quote: Q, side: 'buy', amount: String(10n ** 8n) }, 'https://s/dex/'); return (await S.confirm(q.id)).trade }
  const seen = await take(), followed = await take(), unseen = await take()
  // One settles while getOrders is asked, one while the page follows it, one while nobody looks.
  E.recs[0].state = 'settled'
  assert.equal((await S.orders('https://s/dex/')).trades.find((t) => t.trade === seen).state, 'settled')
  E.advance = async (r) => (r.id === followed ? Object.assign(r, { state: 'failed', error: 'not taken' }) : r)
  await S.follow()
  E.recs[2].state = 'settled'
  // The engine trims the ended records past its bound: all three are gone.
  E.recs = []
  const o = await S.orders('https://s/dex/')
  const st = Object.fromEntries(o.trades.map((t) => [t.trade, t.state]))
  assert.equal(st[seen], 'settled', 'how it ended, kept when getOrders saw it')
  assert.equal(st[followed], 'failed', 'how it ended, kept when the follow saw it')
  assert.equal(st[unseen], 'ended', 'ended unseen: never "sent"')
  assert.ok(o.trades.find((t) => t.trade === seen).note, 'the kept note')
  assert.ok(!Object.values(st).includes('sent'))
})

// web #659: a pair offered a moment ago that nobody offers now (a maker reading its coins again
// after a trade) is asked again, as the Trade tab does, and the person is told; never "Not offered
// right now" for a pair offered seconds ago.
test('a site\'s order for a pair offered a moment ago is asked again, and says it is getting a price', async () => {
  const E = fakeEngine(), L = fakeLeaves()
  const base = E.estimate
  let n = 0
  E.estimate = async (a) => (++n <= 2 ? { ok: false, why: 'not-offered', again: true } : base(a))
  const notes = [], waits = []
  let t = 0
  const S = makeSiteOrders({ engine: E, leaves: L, assetMeta: meta, fmtAtoms, store: mem(), tag: () => 't', now: () => t,
    note: (x) => notes.push(x), wait: async (ms) => { waits.push(ms); t += ms } })
  const q = await S.quote({ type: 'market', base: B, quote: Q, side: 'buy', amount: String(10n ** 8n) }, 'https://s/dex/')
  assert.equal(q.kind, 'take', 'priced once the maker offers it again')
  assert.deepEqual(waits, [5000, 5000])
  assert.deepEqual(notes, [USER_WORDS.offeredAgain('GOLD', 'USDX')])
  assert.match(notes[0], /^Getting a price for GOLD for USDX/)
})

test('a pair asked again is given up at the Trade tab\'s bound, with its words', async () => {
  const E = fakeEngine(), L = fakeLeaves()
  E.estimate = async () => ({ ok: false, why: 'not-offered', again: true })
  let t = 0
  const S = makeSiteOrders({ engine: E, leaves: L, assetMeta: meta, fmtAtoms, store: mem(), tag: () => 't', now: () => t, wait: async (ms) => { t += ms } })
  await assert.rejects(S.quote({ type: 'market', base: B, quote: Q, side: 'buy', amount: String(10n ** 8n) }, 'https://s/dex/'), (e) => e.message === SITE_WORDS.offeredSoon('GOLD', 'USDX'))
  assert.ok(t === SITE_PRICE_AGAIN_MS, 'asked again for the site retry bound: ' + t)
  // Never offered: refused at once, as before.
  const E2 = fakeEngine()
  E2.estimate = async () => ({ ok: false, why: 'not-offered' })
  let waited = 0
  const S2 = makeSiteOrders({ engine: E2, leaves: fakeLeaves(), assetMeta: meta, fmtAtoms, store: mem(), tag: () => 't', wait: async () => { waited++ } })
  await assert.rejects(S2.quote({ type: 'market', base: B, quote: Q, side: 'buy', amount: String(10n ** 8n) }, 'https://s/dex/'), (e) => e.message === USER_WORDS.notOffered('GOLD', 'USDX'))
  assert.equal(waited, 0)
})

test('an order placed while its page closed is matched on its asset, amount and price, never on its amount alone', async () => {
  const rev = (h) => h.match(/../g).reverse().join('')
  const lib = [
    // Another placement of the same amount, of another asset (another site's, the person's own).
    { order: 'oOther', state: 'resting', amount: '5000', holds: '5000', refund_from: 87400, rests_at: 't:1', terms: { asset_a: rev(Q), asset_b: rev(B), rate_num: '9', rate_den: '1' } },
    // This placement's own order.
    { order: 'oMine', state: 'resting', amount: '5000', holds: '5000', refund_from: 87400, rests_at: 't:2', terms: { asset_a: rev(B), asset_b: rev(Q), rate_num: '2', rate_den: '1' } },
  ]
  const run = async (orders) => {
    const store = mem()
    const tag = 'w1'
    store.setItem('swk.siteorders.' + tag, JSON.stringify({ trades: {}, orders: {}, placing: { p1: { origin: 'https://a.example', market: { base: B, quote: Q }, side: 'sell',
      price: '200000000', amount: '5000', sell: B, sold: '5000', rate_num: '2', rate_den: '1', offer_id: 'p1', at: 1 } } }))
    const leaves = { command: async (c) => { if (c === 'orders') return orders; throw new Error('no ' + c) } }
    const so = makeSiteOrders({ engine: fakeEngine(), leaves, assetMeta: meta, fmtAtoms, store, tag: () => tag })
    return { listed: await so.orders('https://a.example'), db: JSON.parse(store.getItem('swk.siteorders.' + tag)) }
  }
  // Only the other asset's order of the same amount: not claimed; the placement still waits.
  let r = await run([lib[0]])
  assert.deepEqual(Object.keys(r.db.orders), [])
  assert.deepEqual(Object.keys(r.db.placing), ['p1'])
  assert.deepEqual(r.listed.orders.map((o) => o.state), ['placing'])
  // Its own order there too: that one is claimed, the other left alone.
  r = await run(lib)
  assert.deepEqual(Object.keys(r.db.orders), ['oMine'])
  assert.deepEqual(r.db.placing, {})
  // The same asset and amount at another price is not it either.
  r = await run([{ ...lib[1], order: 'oPrice', terms: { ...lib[1].terms, rate_num: '3' } }])
  assert.deepEqual(Object.keys(r.db.orders), [])
})

test('site review calls the page fmtAmount at runtime', async () => {
  const { readFileSync } = await import('node:fs')
  const vm = await import('node:vm')
  const html = readFileSync('index.html', 'utf8')
  const ctx = vm.createContext({})
  vm.runInContext(html.slice(html.indexOf('function fmtAtoms('), html.indexOf('// ---------- local asset labels')), ctx)
  let calls = 0
  const S = makeSiteOrders({ engine: fakeEngine(), leaves: fakeLeaves(), assetMeta: meta,
    fmtAtoms: (a, d) => { calls++; return ctx.fmtAmount(a, d) }, store: mem(), tag: () => 't' })
  const q = await S.quote({ type: 'market', base: B, quote: Q, side: 'buy', amount: '100000000' }, 'https://s/dex/')
  assert.ok(calls > 0)
  assert.ok(JSON.stringify(q.display).includes(ctx.fmtAmount(400000000000n, 8) + ' USDX'))
})

// A pair offered a moment ago, or a price nobody confirmed in time: the site's order asks again by
// itself and goes, never ending on words that tell the person to repeat it (#755; the box's
// DX-TRADE-BTC-USDX-SELL, a maker not offering again yet after the trade before).
const clock = () => { const c = { t: 1_000_000 }; c.now = () => c.t; c.sleep = async (ms) => { c.t += ms }; return c }
test('a site\'s order that nobody offers a moment after a trade is asked again by itself, and goes once offered', async () => {
  for (const why of ['not-offered', 'no-firm-offer', 'wallet-busy']) {
    const E = fakeEngine(), c = clock(); const inner = E.quote; let n = 0
    E.quote = async (a) => (++n <= 2 ? { ok: false, why, ...(why === 'not-offered' ? { again: true } : {}) } : inner(a))
    const S = makeSiteOrders({ engine: E, leaves: fakeLeaves(), assetMeta: meta, fmtAtoms, store: mem(), now: c.now, sleep: c.sleep })
    const q = await S.quote({ type: 'market', base: B, quote: Q, side: 'sell', amount: '5' }, 'o')
    assert.ok(q.id, why + ': a review to approve')
    assert.equal(n, 3, why + ': asked three times')
    assert.ok(c.t - 1_000_000 <= SITE_PRICE_AGAIN_MS, why + ': within the bound')
  }
})

test('a site\'s order nobody offers for the whole bound ends in words that name the wait, never "try again"', async () => {
  for (const [why, re] of [['not-offered', /Nobody offers USDX for GOLD at this moment\. It is usually offered again within a few minutes\. Nothing has moved\./],
    ['no-firm-offer', /No one confirmed a price for this within 30 seconds\. Nothing has moved\./],
    ['wallet-busy', /Your wallet was finishing something it started and could not price this within 30 seconds\. Nothing has moved\./]]) {
    const E = fakeEngine(), c = clock(); let n = 0
    E.quote = async () => { n++; return { ok: false, why, ...(why === 'not-offered' ? { again: true } : {}) } }
    const S = makeSiteOrders({ engine: E, leaves: fakeLeaves(), assetMeta: meta, fmtAtoms, store: mem(), now: c.now, sleep: c.sleep })
    await assert.rejects(S.quote({ type: 'market', base: B, quote: Q, side: 'sell', amount: '5' }, 'o'), (e) => { assert.match(e.message, re); assert.ok(!/try again|again later|place the order again/i.test(e.message), e.message); return true })
    assert.ok(n >= 2 && c.t - 1_000_000 <= SITE_PRICE_AGAIN_MS, `${why}: asked ${n} times within the bound`)
  }
})

test('an approved trade whose price lapsed is priced again at once and sent when it is what was approved or better', async () => {
  const E = fakeEngine(); const inner = E.confirm, quote = E.quote; let lapsed = 0, heldBusy = false
  E.quote = async (args) => { assert.equal(heldBusy, true, 'busy while repricing after a lapsed confirm'); return quote(args) }
  E.confirm = async (ch, t) => { if (lapsed++ === 0) { const e = new Error('the price is no longer held'); e.code = 'lapsed'; throw e } return inner(ch, t) }
  const S = makeSiteOrders({ engine: E, leaves: fakeLeaves(), assetMeta: meta, fmtAtoms, store: mem(), tag: () => 't', busy: (on) => { heldBusy = on } })
  const q = await S.quote({ type: 'market', base: B, quote: Q, side: 'sell', amount: '5' }, 'o')
  const r = await S.confirm(q.id)
  assert.equal(r.filled, 1, JSON.stringify(r))
  assert.equal(E.quotes.length, 2, 'priced again once')
})

test('an approved trade whose price lapsed and moved against it sends nothing and says the price now', async () => {
  const E = fakeEngine(); const inner = E.quote; let n = 0
  E.quote = async (a) => { const q = await inner(a); if (++n > 1) q.ticket.amountOut = String(BigInt(q.ticket.amountOut) - 1n); return q }
  E.confirm = async () => { const e = new Error('the price is no longer held'); e.code = 'lapsed'; throw e }
  const S = makeSiteOrders({ engine: E, leaves: fakeLeaves(), assetMeta: meta, fmtAtoms, store: mem(), tag: () => 't' })
  const q = await S.quote({ type: 'market', base: B, quote: Q, side: 'sell', amount: '5' }, 'o')
  await assert.rejects(S.confirm(q.id), /The price moved before this was sent: it is now 0\.00000005 GOLD for 0\.00019499 USDX\. Nothing has moved\./)
  assert.equal(E.dropped.length, 1, 'the new price let go')
})

test('no trade sentence of a site\'s order or the Trade tab tells the person to repeat it (#755)', () => {
  const words = [SITE_WORDS.lapsed, SITE_WORDS.priceMoved('1 A', '2 B'), SITE_WORDS.offeredSoon('A', 'B'), SITE_WORDS.noFirmOffer(30), SITE_WORDS.walletBusy(30),
    USER_WORDS.noFirmOffer, USER_WORDS.walletBusy, USER_WORDS.notYet]
  for (const w of words) {
    assert.ok(!/try again|place the order again|again later/i.test(w), w)
    assert.deepEqual(forbiddenIn(w), [], w)
  }
})

for (const side of ['buy', 'sell']) for (const change of ['equal', 'better', 'worse', 'more-paid', 'other-asset']) {
  test(`expired ${side} approval reprices safely: ${change}`, async () => {
    const E = fakeEngine(), c = clock(), quote = E.quote
    let calls = 0
    E.quote = async (args) => {
      const q = await quote(args)
      if (++calls > 1) {
        if (change === 'better') q.ticket.amountOut = String(BigInt(q.ticket.amountOut) + 1n)
        if (change === 'worse') q.ticket.amountOut = String(BigInt(q.ticket.amountOut) - 1n)
        if (change === 'more-paid') q.ticket.amountIn = String(BigInt(q.ticket.amountIn) + 1n)
        if (change === 'other-asset') q.ticket.receiveAsset = 'dd'.repeat(32)
      }
      return q
    }
    const S = makeSiteOrders({ engine: E, leaves: fakeLeaves(), assetMeta: meta, fmtAtoms, store: mem(), now: c.now })
    const review = await S.quote({ type: 'market', base: B, quote: Q, side, amount: '50000' }, 'o')
    c.t += 600_000
    if (['equal', 'better'].includes(change)) {
      assert.equal((await S.confirm(review.id)).filled, 1)
      assert.equal(E.recs.length, 1)
    } else {
      await assert.rejects(S.confirm(review.id), (e) => change === 'other-asset' ? e.message === SITE_WORDS.lapsed : /The price moved before this was sent: it is now/.test(e.message))
      assert.equal(E.recs.length, 0, 'nothing sent outside the approval')
    }
    assert.equal(calls, side === 'buy' && change === 'better' ? 3 : 2, 'a better buy is resized to the requested amount')
    assert.ok(E.dropped.length >= 1, 'expired terms released')
  })
}

for (const [label, before, after, accepted, moved] of [
  ['higher pay fee', {}, { fees: [{ asset: B, atoms: '11' }] }, false],
  ['higher receive fee', { fees: [{ asset: Q, atoms: '10' }] }, { fees: [{ asset: Q, atoms: '11' }] }, false],
  ['higher third fee', { fees: [{ asset: 'BTC', atoms: '10' }] }, { fees: [{ asset: 'BTC', atoms: '11' }] }, false],
  ['new fee asset', {}, { fees: [{ asset: 'BTC', atoms: '1' }] }, false],
  ['summed fees', {}, { fees: [{ asset: B, atoms: '6' }, { asset: B, atoms: '5' }] }, false],
  ['new bring in', {}, { bringIn: 1 }, false],
  ['longer bring in', { bringIn: 1 }, { bringIn: 2 }, false],
  ['new minutes', {}, { minutes: 1 }, false],
  ['longer minutes', { minutes: 1 }, { minutes: 2 }, false],
  ['equal fees and wait', { bringIn: 2, minutes: 2 }, { bringIn: 2, minutes: 2 }, true],
  ['lower fees and wait', { bringIn: 2, minutes: 2 }, { bringIn: 1, minutes: 1, fees: [{ asset: B, atoms: '4' }, { asset: B, atoms: '5' }] }, true],
  ['approved indicative', { indicative: true, about: '19500' }, {}, false],
  ['new indicative', {}, { indicative: true, about: '19500' }, false],
  ['both indicative', { indicative: true, about: '19500' }, { indicative: true, about: '19500' }, false],
]) test('expired approval checks ' + label, async () => {
  const E = fakeEngine(), quote = E.quote
  let time = 0, count = 0, heldBusy = false
  E.quote = async (a) => {
    assert.equal(heldBusy, true, 'busy throughout repricing')
    const q = await quote(a); Object.assign(q.ticket, count++ ? after : before); return q
  }
  const S = makeSiteOrders({ engine: E, leaves: fakeLeaves(), assetMeta: meta, fmtAtoms, store: mem(), now: () => time, busy: (on) => { heldBusy = on } })
  const q = await S.quote({ type: 'market', base: B, quote: Q, side: 'sell', amount: '5' }, 'o')
  time = 300001
  if (accepted) assert.equal((await S.confirm(q.id)).filled, 1)
  else await assert.rejects(S.confirm(q.id), (e) => moved ? e.message.startsWith('The price moved') : e.message === SITE_WORDS.lapsed)
  assert.equal(E.recs.length, accepted ? 1 : 0)
  assert.equal(heldBusy, false)
})

test('expired approval retries transient no-firm-offer up to 30 seconds before failing or filling', async () => {
  const E = fakeEngine(), quote = E.quote
  let time = 0, calls = 0, sleeps = 0
  E.quote = async (a) => {
    calls++
    if (calls === 1) return quote(a)
    if (calls < 4) return { ok: false, why: 'no-firm-offer' }
    return quote(a)
  }
  const S = makeSiteOrders({
    engine: E, leaves: fakeLeaves(), assetMeta: meta, fmtAtoms, store: mem(),
    now: () => time, sleep: async (ms) => { sleeps++; time += ms },
  })
  const q = await S.quote({ type: 'market', base: B, quote: Q, side: 'sell', amount: '5' }, 'o')
  time = 300001
  assert.equal((await S.confirm(q.id)).filled, 1)
  assert.equal(calls, 4)
  assert.equal(sleeps, 2)
  assert.equal(E.recs.length, 1)

  // Exhausting retries during reprice waits the full 30 seconds before naming 30 seconds.
  const E2 = fakeEngine(), quote2 = E2.quote
  let time2 = 0, calls2 = 0, sleeps2 = 0
  E2.quote = async (a) => { calls2++; return calls2 === 1 ? quote2(a) : { ok: false, why: 'no-firm-offer' } }
  const S2 = makeSiteOrders({
    engine: E2, leaves: fakeLeaves(), assetMeta: meta, fmtAtoms, store: mem(),
    now: () => time2, sleep: async (ms) => { sleeps2++; time2 += ms },
  })
  const q2 = await S2.quote({ type: 'market', base: B, quote: Q, side: 'sell', amount: '5' }, 'o')
  time2 = 300001
  await assert.rejects(S2.confirm(q2.id), (e) => e.message === SITE_WORDS.noFirmOffer(30))
  assert.ok(sleeps2 >= 5 && time2 - 300001 >= 25000, 'actually waited through retries')
})
