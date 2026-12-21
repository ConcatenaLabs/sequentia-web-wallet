// A trade paid with money the wallet holds on the chain (a payment received there a moment ago):
// taken by an order on the chain at once when a book offers one for the pair and the whole amount;
// otherwise priced at once, the ticket saying how long it takes, and, once confirmed, the money is
// moved in first and the trade goes ahead by itself at the ticket's price or better (user-trade.js
// bringPlan, bringInTicket, advanceSettling). Never "try again".
//
// The engine on a stand-in library, maker and chain. The library behaves as the real one does
// (chain-money-library.test.mjs shows it): it reads no coin on the chain; after the move in, the
// board's coin is pending, `settle_first` waits on it until it is final, and a swap pays from it then.
//
//   node --test chain-trade.test.mjs
import assert from 'node:assert/strict'
import test from 'node:test'
import { createEngine, USER_WORDS, tradeStateWord, costLine, settlingBy } from './user-trade.js'
import { planPlaceOrder, buildCovenantTerms } from './covenant-order.js'

const X = 'aa'.repeat(31) + '01', Y = 'bb'.repeat(31) + '02'
const rev = (h) => h.match(/../g).reverse().join('')

const realSetTimeout = globalThis.setTimeout
for (const k of ['setTimeout', 'setInterval']) {
  const orig = globalThis[k]
  globalThis[k] = (f, ms, ...a) => { const t = orig(f, ms, ...a); if (t && t.unref) t.unref(); return t }
}
const tick = () => new Promise((r) => realSetTimeout(r, 0))

function settleFirst (coins) {
  const e = new Error('refused: the wallet\'s coins of asset ' + X + ' that pay this now hold 0 … not final yet … settle them first (settle_first)')
  e.kind = 'settle_first'; e.asset = X; e.coins = coins
  return e
}

// The wallet holds `onchain` of X on the chain and nothing in the tree. `bringIn` boards it (less a
// fee of 39): a pending coin, final once `credit()` is called; `rollBack()` makes it pending again,
// as an anchor rollback does. The maker sells Y for X at rateNum/rateDen X per Y.
function standIn ({ onchain = 3000000n, rateNum = 4n, rateDen = 3n } = {}) {
  const s = { coins: [], accepts: [], brings: 0, posts: [], swaps: [], chain: onchain, rateNum, rateDen, t: 1_000_000 }
  const board = () => s.coins.find((c) => c.leaf_id === 'b1')
  s.lib = {
    command (cmd, a) {
      switch (cmd) {
        case 'coins': return s.coins.map((c) => ({ ...c }))
        case 'plans': return { plans: [] }
        case 'info': return { server_info: { depth_limit: 5, batches: { no_sweep: true }, fills: { round_interval_seconds: 60, block_seconds: 60 } } }
        case 'participations': return []
        case 'swaps': return s.swaps.map((x) => ({ ...x }))
        case 'sync': return {}
        case 'settle_first': {
          const b = board()
          // Coins of the tree that settle first as well (s.treeWait): the library says how long.
          if (s.treeWait) return { settling: [], waiting: ['t1', ...(b && b.state === 'pending' ? ['b1'] : [])], done: [], left: [], ready: false, ...s.treeWait }
          if (b && b.state === 'pending') return { settling: [], waiting: ['b1'], done: [], left: [], ready: false }
          return { settling: [], waiting: [], done: [], left: [], ready: true }
        }
        case 'swap_read':
          if (board() && board().state === 'pending') throw settleFirst(['b1'])
          if (!board()) { const e = new Error('refused: the wallet holds 0 of asset ' + X + ' in live coins'); e.kind = 'refused'; throw e }
          return { swap: 's1', gets: { asset: Y, value: a.offer.split(':')[1] }, gives: { asset: X, value: a.offer.split(':')[2] }, pays: { asset: X, margins: '192' },
            change: { asset: X, value: '1000' }, hops: 1, dates: { expiry: 1800000000 } }
        case 'swap_accept': {
          if (!board() || board().state === 'pending') throw settleFirst(['b1'])
          s.accepts.push(a.offer); s.swaps.push({ swap: 's' + s.accepts.length, role: 'taker', state: 'accepted' })
          return { swap: 's' + s.accepts.length, accept: 'swap-accept:xyz' }
        }
        case 'settle_quote': return { asset: a.asset, value: a.value, fee: '0', after: a.value }
        default: throw new Error('no command ' + cmd)
      }
    },
  }
  s.fetchJson = async (url, init) => {
    if (url.endsWith('/v1/quotes')) return { quotes: [{ give_asset: Y, want_asset: X, rate_num: String(s.rateNum), rate_den: String(s.rateDen), max_give: '5000000', min_give: '10000' }] }
    const b = init && init.body ? JSON.parse(init.body) : {}
    s.posts.push(url.split('/v1/')[1])
    if (url.endsWith('/v1/firm')) {
      const want = (BigInt(b.give) * s.rateNum + s.rateDen - 1n) / s.rateDen
      return { swap: 's1', offer: `swap-offer:${b.give}:${want}`, give: b.give, want: String(want) }
    }
    if (url.endsWith('/v1/accept')) { for (const x of s.swaps) x.state = 'done'; return { state: 'done' } }
    return {}
  }
  s.store = { m: {}, getItem (k) { return this.m[k] ?? null }, setItem (k, v) { this.m[k] = v } }
  s.wants = []; s.opts = []; s.refuse = null
  s.bringIn = async (asset, want, opts) => {
    s.brings++; s.wants.push(want); s.opts.push(opts)
    if (s.refuse) return { refused: s.refuse }
    if (asset !== X || board() || s.chain <= 0n) return board() ? { already: true } : null
    s.coins.push({ leaf_id: 'b1', asset: X, value: String(s.chain - 39n), state: 'pending', kind: 'board' })
    s.chain = 0n; s.movedAt = s.t
    return { boarded: { fee: '39' } }
  }
  // The move's fee, as the wallet keeps it (leaves.js movedFees).
  s.movedFees = (asset, since) => (asset === X && s.movedAt != null && s.movedAt >= since ? 39n : 0n)
  s.credit = () => { board().state = 'live' }
  s.rollBack = () => { board().state = 'pending' }
  // What the page tells the engine: the balance (the chain, and what the tree holds), and the chain.
  s.held = () => s.chain + s.coins.filter((c) => c.asset === X).reduce((n, c) => n + BigInt(c.value), 0n)
  s.chainDep = () => ({ atoms: s.chain, movable: s.chain, margin: 2000n, minutes: 5 })
  return s
}

const admitted = (sources = ['leaf-maker']) => () => ({ pairs: { chains: { g: { pairs: [{ pay: X, receive: Y, sources }] } } }, genesis: 'g' })
const engineOf = (s, extra = {}) => createEngine({ leaves: s.lib, fetchJson: s.fetchJson, makers: () => ['http://m'], admitted: admitted(), store: s.store,
  sleep: async () => {}, quoteFirmMs: 2000, now: () => s.t, held: s.held, chain: s.chainDep, bringIn: s.bringIn, movedFees: s.movedFees, ...extra })

async function confirmed (s, eng, amount = '400000') {
  const q = await eng.quote({ payAsset: X, receiveAsset: Y, amount })
  assert.ok(q.ok, 'priced at once, not ' + q.why)
  const rec = await eng.confirm(q.choice, q.ticket)
  return { q, rec }
}
const recOf = (eng, rec) => eng.records().find((x) => x.id === rec.id)
// Changes a record as the browser holds it.
function editRecord (s, id, change) {
  for (const [k, v] of Object.entries(s.store.m)) {
    const all = JSON.parse(v)
    const r = Object.values(all).flat().find((x) => x && x.id === id)
    if (r) { change(r); s.store.m[k] = JSON.stringify(all); return }
  }
  throw new Error('no record ' + id)
}

test('money only on the chain, no order on the chain: priced at once, the ticket says how long, never "try again"', async () => {
  const s = standIn()
  const eng = engineOf(s)
  const q = await eng.quote({ payAsset: X, receiveAsset: Y, amount: '400000' })
  console.log('quote of 400,000 X held only on the chain ->', q.ok ? JSON.stringify(q.ticket) : q.why)
  assert.notEqual(q.why, 'settle-first', 'settled first (nothing to settle), then "This is taking longer than usual … try again"')
  assert.ok(q.ok, q.why)
  assert.equal(q.ticket.bringIn, 5, 'the ticket says it goes through within about 5 minutes')
  assert.equal(USER_WORDS.bringIn(q.ticket.bringIn), 'Goes through within about 5 minutes')
  assert.equal(q.ticket.amountIn, '400000')
  assert.equal(q.ticket.amountOut, '298500', 'at the maker\'s price, 4 X per 3 Y, for what is paid less 2,000 kept for the fees')
  assert.equal(s.brings, 0, 'nothing is moved before the person confirms')
})

test('confirmed: moved in once, the trade waits, then goes ahead once at the ticket\'s price', async () => {
  const s = standIn()
  const eng = engineOf(s)
  const { q, rec } = await confirmed(s, eng)
  assert.equal(rec.state, 'settling')
  assert.equal(tradeStateWord(rec, s.t), 'Goes through within about 5 minutes')
  await tick()
  assert.equal(s.brings, 1, 'the money is moved in when the trade is confirmed')
  assert.equal(s.wants[0], 402000n, 'once the chain holds what it pays and the 2,000 kept for the fees')
  // Not final yet: the trade waits, and asks for nothing.
  for (let i = 0; i < 3; i++) { s.t += 30_000; assert.equal((await eng.advance(recOf(eng, rec))).state, 'settling') }
  assert.equal(s.accepts.length, 0)
  s.credit()
  s.t += 30_000
  const r = await eng.advance(recOf(eng, rec))
  console.log('after the move in is final:', r.state, 'pay', r.ticket.amountIn, 'receive', r.ticket.amountOut, 'accepts', s.accepts.length)
  assert.equal(r.state, 'sent')
  assert.equal(s.accepts.length, 1)
  assert.ok(BigInt(r.ticket.amountOut) >= BigInt(q.ticket.amountOut))
  assert.ok(BigInt(r.ticket.amountIn) <= BigInt(q.ticket.amountIn) + 2n)
})

test('two follows overlapping once the money is in accept the trade once', async () => {
  const s = standIn()
  const eng = engineOf(s)
  const { rec } = await confirmed(s, eng)
  await eng.advance(recOf(eng, rec))
  s.credit()
  await Promise.all([eng.resume(), eng.resume(), eng.advance(recOf(eng, rec))])
  for (let i = 0; i < 3; i++) await eng.resume()
  console.log('overlapping follows: accepts', s.accepts.length, 'records', eng.records().map((x) => x.state).join(','))
  assert.equal(s.accepts.length, 1)
  assert.equal(eng.records().length, 1)
})

test('a price that moved while the money came in: returned with the words, nothing traded', async () => {
  const s = standIn({ rateNum: 400n, rateDen: 300n })
  const eng = engineOf(s)
  const { rec } = await confirmed(s, eng)
  s.rateNum = 400n * 1009n; s.rateDen = 300n * 1000n
  s.credit()
  let r = recOf(eng, rec)
  for (let i = 0; i < 4 && r.state === 'settling'; i++) { s.t += 30_000; r = await eng.advance(recOf(eng, rec)) }
  assert.equal(r.state, 'returned')
  assert.equal(tradeStateWord(r), USER_WORDS.returnedMoved)
  assert.equal(s.accepts.length, 0)
  assert.equal(s.held(), 3000000n - 39n, 'the money is the wallet\'s, in the tree now, less the move\'s fee')
})

test('an anchor rollback while it waits: the moved coin is pending again; the trade waits and goes once, the wallet whole', async () => {
  const s = standIn()
  const eng = engineOf(s)
  const { rec } = await confirmed(s, eng)
  s.credit(); s.rollBack()
  for (let i = 0; i < 3; i++) { s.t += 30_000; assert.equal((await eng.advance(recOf(eng, rec))).state, 'settling') }
  assert.equal(s.accepts.length, 0, 'nothing is accepted from a coin that is not final')
  assert.equal(s.held(), 3000000n - 39n, 'still held, counted once')
  s.credit()
  s.t += 30_000
  assert.equal((await eng.advance(recOf(eng, rec))).state, 'sent')
  assert.equal(s.accepts.length, 1)
})

test('the money never comes in within the wait: returned, nothing traded, never accepted', async () => {
  const s = standIn()
  const eng = engineOf(s)
  const { rec } = await confirmed(s, eng)
  s.t += 16 * 60_000
  const r = await eng.advance(recOf(eng, rec))
  assert.equal(r.state, 'returned')
  assert.equal(r.whyKind, 'late')
  assert.equal(s.accepts.length, 0)
})

test('an order on the chain that takes the whole amount: taken at once from the chain, nothing moved in', async () => {
  const params = { assetA: rev(Y), assetB: rev(X), sellAtoms: 1000000n, rateNum: 4n, rateDen: 3n, minLot: 10000n,
    expiryLocktime: 1900000000, makerProg: '11'.repeat(32), makerX: '22'.repeat(32) }
  const plan = planPlaceOrder(params)
  const terms = buildCovenantTerms(plan.order, 'cd'.repeat(32), 0, plan.tap)
  const offer = { offer_id: 'o1', offer_asset: Y, want_asset: X, offer_amount: '1000000', covenant: terms, _verified: true, _status: { active_amount: '1000000' } }
  const s = standIn()
  const taken = []
  const eng = engineOf(s, { admitted: admitted(['leaf-maker', 'onchain-fill']), relayBook: async () => [offer],
    onchain: { balance: () => s.chain, fee: () => ({ asset: X, atoms: 50n }), take: async (m, { onTxid }) => { taken.push(m); onTxid('f1'.repeat(32)); return { txid: 'f1'.repeat(32) } }, status: () => 'pending' } })
  const q = await eng.quote({ payAsset: X, receiveAsset: Y, amount: '400050' })
  console.log('with an order on the chain ->', q.ok ? q.ticket.source + ' ' + q.ticket.amountOut : q.why)
  assert.ok(q.ok, q.why)
  assert.equal(q.ticket.source, 'onchain-fill')
  assert.equal(q.ticket.bringIn, undefined)
  const r = await eng.confirm(q.choice, q.ticket)
  assert.equal(r.state, 'sent')
  assert.equal(taken.length, 1)
  assert.equal(s.brings, 0)
})

test('more than the balance: said at once, nothing moved in', async () => {
  const s = standIn()
  const eng = engineOf(s)
  const q = await eng.quote({ payAsset: X, receiveAsset: Y, amount: '5000000' })
  assert.deepEqual([q.ok, q.why], [false, 'part-ready'])
  assert.equal(s.brings, 0)
})

test('B1: the ticket is all-in: its fee line is the most the fees can be, and the move\'s fee is inside what it pays', async () => {
  const s = standIn()
  const eng = engineOf(s)
  const { q, rec } = await confirmed(s, eng)
  const line = costLine(q.ticket.fees, (a, n) => `${n} ${a === X ? 'X' : 'Y'}`, X)
  console.log('fee line the person reads:', line)
  assert.notEqual(line, USER_WORDS.noFees, 'never "No fees" while the move and the trade pay fees')
  assert.equal(line, 'Fees at most 2000 X, included above')
  await tick()
  s.credit(); s.t += 30_000
  const r = await eng.advance(recOf(eng, rec))
  assert.equal(r.state, 'sent')
  // The record says what the wallet paid: the trade and the move's fee, never more than the ticket.
  const paidTrade = BigInt(s.accepts[0].split(':')[2])
  console.log('trade paid', String(paidTrade), '+ move fee 39 =', r.ticket.amountIn, 'against a ticket of', q.ticket.amountIn, '; fees', JSON.stringify(r.ticket.fees))
  assert.ok(paidTrade + 39n <= BigInt(q.ticket.amountIn), `the trade paid ${paidTrade} and the move 39 against a ticket of ${q.ticket.amountIn}`)
  assert.ok(BigInt(r.ticket.amountIn) <= BigInt(q.ticket.amountIn), 'the record pays no more than the ticket, the move\'s fee counted')
  assert.ok(r.ticket.fees.some((f) => f.asset === X && f.atoms === '39'), 'the move\'s fee is in the record\'s fees')
  assert.ok(BigInt(r.ticket.amountOut) >= BigInt(q.ticket.amountOut))
})

test('B2: the move is asked once per trade, and ends once the trade no longer waits for it', async () => {
  const s = standIn()
  const eng = engineOf(s)
  // A move that never answers while the trade waits (its coin not in a block yet).
  let release
  s.bringIn = async (asset, want, opts) => { s.brings++; s.opts.push(opts); await new Promise((r) => { release = r }); return null }
  const e2 = engineOf(s, { bringIn: s.bringIn })
  const { rec } = await confirmed(s, e2)
  for (let i = 0; i < 5; i++) { s.t += 10_000; await e2.advance(recOf(e2, rec)) }
  assert.equal(s.brings, 1, 'one ask, however many follows')
  assert.equal(s.opts[0].stop(), false, 'the trade still waits for it')
  assert.equal(s.opts[0].until, rec.settleSince + 5 * 60_000, 'it is asked for as long as the ticket says, no longer')
  s.t += 8 * 60_000
  const r = await e2.advance(recOf(e2, rec))
  assert.equal(r.state, 'returned')
  assert.equal(s.opts[0].stop(), true, 'the move stops asking once the trade has left its wait')
  release()
  void eng
})

test('B2: once the trade went ahead, the move it asked for is told to stop', async () => {
  const s = standIn()
  const eng = engineOf(s)
  const { rec } = await confirmed(s, eng)
  await tick()
  s.credit(); s.t += 30_000
  assert.equal((await eng.advance(recOf(eng, rec))).state, 'sent')
  assert.equal(s.opts[0].stop(), true)
})

test('a move the network refuses returns the trade at once, with words, nothing traded', async () => {
  const s = standIn()
  s.refuse = 'the board amount is below the smallest leaf'
  const eng = engineOf(s)
  const { rec } = await confirmed(s, eng)
  await tick(); await tick()
  const r = recOf(eng, rec)
  assert.equal(r.state, 'returned')
  assert.equal(tradeStateWord(r), USER_WORDS.returnedRefused)
  assert.ok(!/try again|something went wrong/i.test(USER_WORDS.returnedRefused))
  assert.equal(s.accepts.length, 0)
})

test('money on the chain that cannot be moved in (too little, or an asset not taken in): a plain reason at once, never settled first', async () => {
  for (const stays of ['dust', 'unserved']) {
    const s = standIn({ onchain: 900n })
    s.chainDep = () => ({ atoms: s.chain, movable: 0n, margin: 2000n, minutes: 5, stays })
    const eng = engineOf(s, { chain: s.chainDep })
    const q = await eng.quote({ payAsset: X, receiveAsset: Y, amount: '800' })
    console.log(stays, '->', JSON.stringify(q))
    assert.deepEqual([q.ok, q.why, q.stays], [false, 'chain-stays', stays])
    assert.equal(s.brings, 0)
    assert.ok(!s.lib.command('swaps').length)
  }
  for (const w of [USER_WORDS.chainDust('XT'), USER_WORDS.chainStays('XT')]) {
    assert.ok(!/try again|something went wrong|ark|leaf|board|round|operator|limit|chain/i.test(w), w)
  }
})

test('money on the chain moved in and coins that settle first, in one trade: one wait, the later of the two, never a second one', async () => {
  const s = standIn()
  const eng = engineOf(s)
  const { rec } = await confirmed(s, eng)
  assert.equal(tradeStateWord(recOf(eng, rec), s.t), 'Goes through within about 5 minutes', 'the ticket\'s minutes, before the library has said')
  // The library says the coins it settles first take about 10 minutes (at most 15).
  s.treeWait = { final_in_seconds: 600, usual_in_seconds: 600, waiting_for: 'round' }
  let r = await eng.advance(recOf(eng, rec))
  assert.equal(r.state, 'settling')
  assert.equal(settlingBy(r), s.t + 600_000, 'the later of the move (5 minutes) and the settle (10)')
  assert.equal(tradeStateWord(r, s.t), 'Goes through within about 10 minutes', 'one figure: never 5 and then 10')
  // Past the move's 5 minutes it still waits: the settle the library named extends the bound.
  s.credit()
  s.t += 7 * 60_000
  r = await eng.advance(recOf(eng, rec))
  assert.equal(r.state, 'settling', 'not returned at the move\'s minutes while the library says its coins take longer')
  assert.equal(tradeStateWord(r, s.t), 'Goes through within about 3 minutes', 'counted down')
  s.t += 4 * 60_000
  assert.equal(tradeStateWord(recOf(eng, rec), s.t), USER_WORDS.goesThroughLate, 'during the grace period: it says it takes longer, and goes by itself')
  assert.ok(!/try again/i.test(USER_WORDS.goesThroughLate))
  // Through: it goes ahead once, at the ticket's price.
  s.treeWait = null
  s.t += 30_000
  r = await eng.advance(recOf(eng, rec))
  assert.equal(r.state, 'sent')
  assert.equal(s.accepts.length, 1)
  // The visible extension is the bound; no doubled margin.
  assert.equal(r.settleMost, 600_000)
})

test('the visible extension is bounded: returned with nothing traded after it expires', async () => {
  const s = standIn()
  const eng = engineOf(s)
  const { rec } = await confirmed(s, eng)
  s.treeWait = { final_in_seconds: 600, usual_in_seconds: 600, waiting_for: 'round' }
  await eng.advance(recOf(eng, rec))
  s.t += 900_000 + 1000
  const r = await eng.advance(recOf(eng, rec))
  assert.equal(r.state, 'returned')
  assert.equal(r.whyKind, 'late')
  assert.equal(s.accepts.length, 0)
})

test('money on the chain its issuer froze for this wallet: said at once with the freeze, never moved in nor settled first', async () => {
  // All of it frozen.
  const s = standIn({ onchain: 1_000_000n })
  s.chainDep = () => ({ atoms: s.chain, movable: 0n, margin: 2000n, minutes: 5, frozen: s.chain })
  const eng = engineOf(s)
  const q = await eng.quote({ payAsset: X, receiveAsset: Y, amount: '400000' })
  console.log('all frozen ->', JSON.stringify(q))
  assert.deepEqual([q.ok, q.why, q.stays, q.frozen, q.most], [false, 'chain-stays', 'frozen', '1000000', '0'])
  assert.equal(s.brings, 0, 'nothing moved in')
  assert.equal(USER_WORDS.chainFrozen('0.01 Z', ''), '0.01 Z is frozen by its issuer and stays where it is until the issuer lifts the freeze. Nothing has moved.')
  assert.equal(USER_WORDS.chainFrozen('0.006 Z', '0.00398 Z'), '0.006 Z is frozen by its issuer and stays where it is until the issuer lifts the freeze. You can trade up to 0.00398 Z now. Nothing has moved.')
  for (const w of [USER_WORDS.chainFrozen('0.01 Z', ''), USER_WORDS.chainFrozen('0.01 Z', '0.002 Z')]) {
    assert.ok(!/try again|can't be traded|cannot be traded|ark|arca|leaf|board|round|operator|chain/i.test(w), w)
  }
  // Part of it frozen, and the amount needs that part.
  const p = standIn({ onchain: 1_000_000n })
  p.chainDep = () => ({ atoms: p.chain, movable: 400_000n, margin: 2000n, minutes: 5, frozen: 600_000n })
  const q2 = await engineOf(p).quote({ payAsset: X, receiveAsset: Y, amount: '800000' })
  // The rest trades now: what can be moved in less the fees kept back (400,000 − 2,000).
  assert.deepEqual([q2.ok, q2.why, q2.stays, q2.frozen, q2.most], [false, 'chain-stays', 'frozen', '600000', '398000'])
  assert.equal(p.brings, 0)
  // What is not frozen still trades: moved in, the ticket at once.
  const q3 = await engineOf(p).quote({ payAsset: X, receiveAsset: Y, amount: '300000' })
  assert.ok(q3.ok, q3.why)
  assert.equal(q3.ticket.bringIn, 5)
})

for (const moveMinutes of [5, 8]) {
  test('mixed funding names the later wait: move ' + moveMinutes + ', round 6 minutes', async () => {
    const s = standIn()
    s.coins.push({ leaf_id: 't1', asset: X, value: '100000', state: 'pending' })
    s.chainDep = () => ({ atoms: s.chain, movable: s.chain, margin: 2000n, minutes: moveMinutes })
    const commands = []
    const command = s.lib.command
    s.lib.command = (cmd, args) => { commands.push(cmd); return command(cmd, args) }
    const eng = engineOf(s)
    const q = await eng.quote({ payAsset: X, receiveAsset: Y, amount: '400000' })
    assert.equal(q.ticket.bringIn, Math.max(moveMinutes, 6))
    assert.equal(q.choice.minutes, Math.max(moveMinutes, 6))
    assert.equal(commands.includes('settle_first'), false)
    assert.equal(commands.includes('participate'), false)
    assert.equal(s.brings, 0)
    const rec = await eng.confirm(q.choice, q.ticket)
    s.treeWait = { final_in_seconds: 360, usual_in_seconds: 360, waiting_for: 'round' }
    s.t += 30_000
    // A countdown from the quote does not introduce a fresh wait at every poll.
    s.treeWait.usual_in_seconds = 330
    s.treeWait.final_in_seconds = 330
    const r = await eng.advance(recOf(eng, rec))
    assert.equal(r.settleMost, Math.max(moveMinutes, 6) * 60_000)
  })
}

test('named bound stays fixed and a later round extends the row only once', async () => {
  const s = standIn()
  const eng = engineOf(s)
  const { rec } = await confirmed(s, eng)
  s.treeWait = { final_in_seconds: 300, usual_in_seconds: 300, waiting_for: 'release' }
  let r = await eng.advance(recOf(eng, rec))
  assert.equal(r.settleMost, 300_000)
  s.t += 30_000
  s.treeWait = { final_in_seconds: 360, usual_in_seconds: 360, waiting_for: 'round' }
  r = await eng.advance(recOf(eng, rec))
  assert.equal(r.settleMost, 390_000)
  assert.equal(tradeStateWord(r, s.t), 'Goes through within about 6 minutes')
  const by = r.finalBy
  for (let i = 0; i < 3; i++) {
    s.t += 1000
    r = await eng.advance(recOf(eng, rec))
    assert.equal(r.finalBy, by)
    assert.equal(r.settleMost, 390_000)
  }
})

for (const kind of ['shallow', 'spent', 'exited', 'extra-deep', 'unrelated', 'deep', 'unknown', 'pending', 'arriving', 'coins-error', 'info-error', 'null-info']) {
  test('mixed quote round estimate: ' + kind, async () => {
    const s = standIn()
    const waiting = ['deep', 'unknown', 'pending', 'arriving'].includes(kind)
    s.coins = [{ leaf_id: 't1', asset: X, value: '100000', state: waiting && ['pending', 'arriving'].includes(kind) ? kind : 'live',
      hops: kind === 'unknown' ? null : kind === 'deep' ? 4 : 1 }]
    if (['spent', 'exited', 'extra-deep', 'unrelated'].includes(kind)) {
      s.coins.push({ leaf_id: 'old', asset: kind === 'unrelated' ? Y : X, value: '1', state: ['unrelated', 'extra-deep'].includes(kind) ? 'live' : kind, hops: 9 })
    }
    const command = s.lib.command
    const reads = []
    s.lib.command = (cmd, args) => {
      if (cmd === 'coins') {
        reads.push(args)
        if (kind === 'coins-error') throw new Error('read failed')
      }
      if (cmd === 'info' && kind === 'info-error') throw new Error('read failed')
      if (cmd === 'info' && kind === 'null-info') return null
      return command(cmd, args)
    }
    const q = await engineOf(s).quote({ payAsset: X, receiveAsset: Y, amount: '400000' })
    assert.equal(q.ok, true)
    assert.equal(q.ticket.bringIn, waiting ? 6 : 5)
    assert.ok(reads.some((args) => args?.held && args?.brief))
  })
}

test('same-step slip extends once, tolerates missing bound, and displays grace before cutoff', async () => {
  const s = standIn()
  const eng = engineOf(s)
  const { rec } = await confirmed(s, eng)
  s.treeWait = { final_in_seconds: 300, usual_in_seconds: 300, waiting_for: 'round' }
  let r = await eng.advance(recOf(eng, rec))
  delete r.settleMost
  s.t += 30_000
  s.treeWait = { final_in_seconds: 420, usual_in_seconds: 360, waiting_for: 'round' }
  r = await eng.advance(r)
  assert.equal(r.waitExtended, true)
  assert.equal(r.finalBy, s.t + 420_000)
  assert.equal(r.settleMost, 450_000)
  const by = r.finalBy
  s.treeWait.final_in_seconds = 900
  s.t += 1000
  r = await eng.advance(r)
  assert.equal(r.finalBy, by)
  assert.equal(r.settleMost, 450_000)
  s.t = by + 1000
  r = await eng.advance(r)
  assert.equal(r.state, 'settling')
  assert.equal(tradeStateWord(r, s.t), USER_WORDS.goesThroughLate)
  s.t = by + 120_001
  r = await eng.advance(r)
  assert.equal(r.state, 'returned')
  assert.equal(r.whyKind, 'late')
})

test('no tree contribution needs no round wait even with a deep dust coin', async () => {
  const s = standIn()
  s.coins.push({ leaf_id: 'dust', asset: X, value: '1', state: 'live', hops: 9 })
  const q = await engineOf(s).quote({ payAsset: X, receiveAsset: Y, amount: '400000' })
  assert.equal(q.ok, true)
  assert.equal(q.ticket.bringIn, 5)
})

// ---- a better price once the money is in (#754) ----
async function afterMove (num, den) {
  const s = standIn()
  const eng = engineOf(s)
  const { q, rec } = await confirmed(s, eng)
  await tick()
  s.rateNum = num; s.rateDen = den
  s.credit(); s.t += 30_000
  const r = await eng.advance(recOf(eng, rec))
  assert.equal(r.state, 'sent', r.error)
  assert.equal(s.accepts.length, 1)
  return { q, r, paid: BigInt(s.accepts[0].split(':')[2]), got: BigInt(s.accepts[0].split(':')[1]) }
}

test('a better price once the money is in: the trade pays the ticket\'s net and receives more; the margin is not spent', async () => {
  const { q, r, paid, got } = await afterMove(1n, 1n)
  assert.equal(paid, 400000n - 2000n, 'the other side is paid the ticket\'s net')
  assert.equal(got, 398000n)
  assert.ok(got > BigInt(q.ticket.amountOut))
  // With the trade's margins (192) and the move's fee (39), out of the 2,000 kept: the rest stays.
  assert.equal(r.ticket.amountIn, String(398000n + 192n + 39n))
})

test('the same price once the money is in: the ticket\'s net is paid for the ticket\'s figure', async () => {
  const { q, paid, got } = await afterMove(4n, 3n)
  assert.equal(paid, 398000n)
  assert.equal(String(got), q.ticket.amountOut)
})

test('a slightly worse price the margin still covers: the trade goes for no less than the ticket, within what it pays', async () => {
  // The other side's price is a little above the ticket's: the net no longer buys its figure.
  const { q, paid, got } = await afterMove(4n * 1002n, 3n * 1000n)
  assert.ok(paid > 398000n && paid + 39n <= 400000n, String(paid))
  assert.ok(got >= BigInt(q.ticket.amountOut), String(got))
})

// ---- the move's fee under its own name (#752) ----
test('the move\'s fee is kept as boardFee; a composed trade\'s moveFee is never counted as it', async () => {
  const { r } = await afterMove(4n, 3n)
  assert.equal(r.boardFee, '39')
  assert.equal(r.moveFee, undefined)

  const fees = async (prior) => {
    const s = standIn()
    const eng = engineOf(s)
    const ticket = { payAsset: X, receiveAsset: Y, amountIn: '1000', amountOut: '700', fees: [], source: 'settling' }
    const rec = await eng.confirm({ source: 'settling', coins: [] }, ticket, null)
    const again = await eng.confirm({ source: 'onchain-fill', entry: { id: 'o1', raw: {} }, fee: { asset: X, atoms: 1n } }, ticket, { ...rec, ...prior })
      .catch(() => eng.records()[0])
    return [again.ticket.amountIn, again.boardFee]
  }
  assert.deepEqual(await fees({ moveFee: '500' }), ['1000', undefined], 'not moved in: another meaning')
  assert.deepEqual(await fees({ bringIn: X, boardFee: '39' }), ['1039', '39'])
  assert.deepEqual(await fees({ bringIn: X, moveFee: '39' }), ['1039', '39'], 'a record written before the fee had its own name')
})

// The page reloaded: the wallet no longer says what the move cost, and the record still does.
for (const [how, movedFees] of [['answers nothing', () => 0n], ['fails', () => { throw new Error('gone') }], ['is missing', undefined]]) {
  for (const field of ['boardFee', 'moveFee']) {
    test('the record\'s ' + field + ' caps the price again when movedFees ' + how, async () => {
      const s = standIn()
      const eng = engineOf(s, { movedFees })
      const { rec } = await confirmed(s, eng)
      await tick()
      // A fee large enough that only counting it keeps the trade within what was accepted.
      editRecord(s, rec.id, (r) => { r[field] = '5000' })
      s.credit(); s.t += 30_000
      const r = await eng.advance(recOf(eng, rec))
      assert.equal(s.accepts.length, 0, 'the net no longer buys the ticket\'s figure within the cap')
      assert.equal(r.state, 'returned')
      assert.equal(r.whyKind, 'moved')
    })
  }
}

test('a trade priced again after a reload pays, the move\'s fee counted, no more than was accepted', async () => {
  const s = standIn()
  const eng = engineOf(s, { movedFees: () => 0n })
  const { rec } = await confirmed(s, eng)
  await tick()
  editRecord(s, rec.id, (r) => { r.boardFee = '39' })
  s.rateNum = 4n * 1002n; s.rateDen = 3n * 1000n
  s.credit(); s.t += 30_000
  const r = await eng.advance(recOf(eng, rec))
  assert.equal(r.state, 'sent', r.error)
  assert.ok(BigInt(r.ticket.amountIn) <= 400000n, r.ticket.amountIn)
  assert.equal(r.boardFee, '39')
})

// ---- the fee taken in what is received, at its price (#754) ----
test('1,000 at an equal price with a fee of 10 in what is received: 10 more is paid, not 11', async () => {
  const s = standIn({ rateNum: 1n, rateDen: 1n })
  const fetchJson = s.fetchJson
  s.fetchJson = async (url, init) => {
    const r = await fetchJson(url, init)
    if (url.endsWith('/v1/quotes')) r.quotes[0].min_give = '1'
    return r
  }
  const command = s.lib.command
  s.lib.command = (cmd, a) => {
    const r = command(cmd, a)
    if (cmd !== 'swap_read') return r
    return { ...r, gets: { asset: Y, value: String(BigInt(r.gets.value) - 10n) }, tops_up: { asset: Y, margin: '10' },
      pays: { asset: X, margins: '0' }, change: { asset: X, value: '0' } }
  }
  s.chainDep = () => ({ atoms: s.chain, movable: s.chain, margin: 100n, minutes: 5 })
  const eng = engineOf(s)
  const { rec } = await confirmed(s, eng, '1100')
  await tick()
  editRecord(s, rec.id, (r) => { r.accepted.amountOut = '990' })
  s.credit(); s.t += 30_000
  const r = await eng.advance(recOf(eng, rec))
  assert.equal(r.state, 'sent', r.error)
  assert.equal(s.accepts.at(-1), 'swap-offer:1010:1010')
})

test('money on the chain under the network fee: the returned trade says it is too small to move, not to send it', async () => {
  for (const tooSmall of [true, false]) {
    const s = standIn()
    const eng = engineOf(s, { bringIn: async () => ({ refused: 'nothing to board after the fee', ...(tooSmall ? { tooSmall } : {}) }) })
    const { rec } = await confirmed(s, eng)
    await tick()
    const word = tradeStateWord(recOf(eng, rec))
    assert.equal(word, tooSmall ? USER_WORDS.returnedTooSmall : USER_WORDS.returnedRefused)
    assert.equal(/address/i.test(word), !tooSmall)
  }
})
