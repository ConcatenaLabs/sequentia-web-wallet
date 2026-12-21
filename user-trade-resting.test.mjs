// The user composer's fill of an order resting in the operator's tree, against stand-ins of the
// leaf library and the relay: the ticket from the library's quote, the fill on the terms shown,
// one new quote when the order moved, and Settled only once the relay's fill record is final
// and the coins the fill brought are settled in a final round.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createEngine } from './user-trade.js'

const X = 'aa'.repeat(32), Y = 'bb'.repeat(32), OP = 'ab'.repeat(32), ORDER = 'cd'.repeat(32)
const admitted = () => ({ pairs: { chains: { g: { pairs: [{ pay: X, receive: Y, sources: ['leaf-resting'] }] } } }, genesis: 'g' })

function standIn ({ moved = false, movedPrice = null } = {}) {
  const s = { coins: [{ leaf_id: 'c1', asset: X, value: '2000000', state: 'live', expiry: 1800000000 }], parts: [], fills: [], calls: [], moved }
  const mem = new Map()
  s.store = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, v) }
  const quote = (amount, coin) => ({ order: ORDER, coin, rests: '600000', filled: amount, gets: { asset: Y, amount }, paid: String(BigInt(amount) * 2n),
    fee: { asset: X, amount: '300' }, change: String(2000000n - BigInt(amount) * 2n - 300n - 200n), remainder: null, gives: ['c1'],
    served: { order: ORDER, expiry: 1790000000 } })
  s.lib = {
    command (cmd, a) {
      s.calls.push(cmd)
      switch (cmd) {
        case 'info': return { operator: OP }
        case 'coins': return s.coins.map((c) => ({ ...c }))
        case 'plans': return { plans: [] }
        case 'sync': return {}
        case 'participations': return s.parts.map((p) => ({ ...p }))
        case 'order_fill_resting_quote': {
          const q = quote(a.amount, s.atCoin || 'coin-1')
          if (movedPrice && s.atCoin === 'coin-2') q.paid = movedPrice
          return q
        }
        case 'order_fill_resting':
          if (s.moved && a.shown.coin === 'coin-1') { s.moved = false; s.atCoin = 'coin-2'; const e = new Error('refused: order_moved'); e.code = 'order_moved'; throw e }
          s.shownCoin = a.shown.coin
          s.coins[0].state = 'spent'
          s.coins.push({ leaf_id: 'got', asset: Y, value: a.amount, state: 'live', expiry: 1790000000 },
            { leaf_id: 'chg', asset: X, value: a.shown.change, state: 'live', expiry: 1790000000 })
          return { order: ORDER, filled: a.amount, paid: a.shown.paid, fee: '300', change: a.shown.change, gives: ['c1'], answer: { transfer_id: 'tr1', coins: [] } }
        case 'settle_quote': assert.equal(a.expiry, 1790000000, 'the coins it brings expire with the earliest of the order\'s and the wallet\'s'); return { asset: a.asset, value: a.value, fee: '3', after: String(BigInt(a.value) - 3n) }
        case 'quote': return { coins: a.leaves.map((l) => ({ leaf_id: l, fee: '3' })) }
        case 'participate': s.parts = a.leaves.map((l, i) => ({ participation: 'p' + i, state: 'pending' })); return { participations: s.parts }
        default: throw new Error('no command ' + cmd)
      }
    },
  }
  s.relayBook = async () => [{ offer_asset: Y, want_asset: X, _verified: true, _status: { active_amount: '600000' },
    resting_leaf: { operator_key: OP, order_id: ORDER, asset_a: Y, asset_b: X, rate_num: '2', rate_den: '1', min_lot: '10000', value: '600000' } }]
  s.relayFills = async () => s.fills
  return s
}
const engineOf = (s) => createEngine({ leaves: s.lib, fetchJson: async () => ({}), makers: () => [], relayBook: s.relayBook, relayFills: s.relayFills, admitted, store: s.store })

test('a resting order filled from the ticket the library quoted, Settled once the relay and the round call it final', async () => {
  const s = standIn()
  const eng = engineOf(s)
  const q = await eng.quote({ payAsset: X, receiveAsset: Y, amount: '400503' })
  assert.ok(q.ok, q.why)
  assert.equal(q.ticket.source, 'leaf-resting')
  // The fill sized down until the price, the fee of 300, margins of 200 and the change's settle
  // fee of 3 fit what is paid; what it gets less its own settle fee of 3.
  const filled = BigInt(q.choice.quote.filled)
  assert.ok(BigInt(q.ticket.amountIn) <= 400503n)
  assert.equal(q.ticket.amountIn, String(filled * 2n + 503n)); assert.equal(q.ticket.amountOut, String(filled - 3n))
  assert.deepEqual(q.ticket.fees, [{ asset: X, atoms: '503' }, { asset: Y, atoms: '3' }])
  let r = await eng.confirm(q.choice, q.ticket)
  assert.equal(r.state, 'sent'); assert.equal(r.transfer, 'tr1')
  r = await eng.advance(eng.records()[0])
  assert.ok(r.settle, 'the coins it brought are asked into the next round')
  s.parts.forEach((p) => { p.state = 'released'; p.new_leaves = [{ state: 'live' }] })
  r = await eng.advance(eng.records()[0])
  assert.equal(r.state, 'sent', 'not Settled before the relay records the fill final')
  s.fills.push({ txid: 'tr1', state: 'final', taker: { via: 'operator_tree' } })
  r = await eng.advance(eng.records()[0])
  assert.equal(r.state, 'settled')
})

test('an order that moved is filled at its new coin only on the same terms', async () => {
  const s = standIn({ moved: true })
  const eng = engineOf(s)
  const q = await eng.quote({ payAsset: X, receiveAsset: Y, amount: '400503' })
  const r = await eng.confirm(q.choice, q.ticket)
  assert.equal(r.state, 'sent'); assert.equal(s.shownCoin, 'coin-2'); assert.equal(r.movedFrom, 'coin-1')
  const s2 = standIn({ moved: true, movedPrice: '400002' })
  const e2 = engineOf(s2)
  const q2 = await e2.quote({ payAsset: X, receiveAsset: Y, amount: '400503' })
  await assert.rejects(e2.confirm(q2.choice, q2.ticket), (e) => e.code === 'lapsed', 'a new price is shown again, never taken')
  assert.deepEqual(e2.records(), [], 'nothing was filled, so no trade is listed')
  assert.equal(s2.coins[0].state, 'live')
})

test('an order of another operator is not offered', async () => {
  const s = standIn()
  s.lib.command = ((orig) => (cmd, a) => (cmd === 'info' ? { operator: 'ef'.repeat(32) } : orig(cmd, a)))(s.lib.command)
  const q = await engineOf(s).quote({ payAsset: X, receiveAsset: Y, amount: '400503' })
  assert.equal(q.why, 'not-offered')
})

test('a fill that did not answer is followed, not called failed: the library may still complete it', async () => {
  const s = standIn()
  const orig = s.lib.command.bind(s.lib)
  let once = true
  s.lib.command = (cmd, a) => {
    if (cmd === 'order_fill_resting' && once) { once = false; orig(cmd, a); const e = new Error('cannot reach the operator: order_fill'); e.kind = 'unreachable'; throw e }
    return orig(cmd, a)
  }
  const eng = engineOf(s)
  const q = await eng.quote({ payAsset: X, receiveAsset: Y, amount: '400503' })
  const r = await eng.confirm(q.choice, q.ticket)
  assert.equal(r.state, 'confirming'); assert.equal(r.uncertain, true)
  const r2 = await eng.advance(eng.records()[0])
  assert.equal(r2.state, 'sent', 'the coin it brought is found: the fill went through')
  // One refused outright is failed at once: nothing moved.
  const s3 = standIn()
  const o3 = s3.lib.command.bind(s3.lib)
  s3.lib.command = (cmd, a) => { if (cmd === 'order_fill_resting') { const e = new Error('refused: the order is filled'); e.kind = 'server_refused'; throw e } return o3(cmd, a) }
  const e3 = engineOf(s3)
  const q3 = await e3.quote({ payAsset: X, receiveAsset: Y, amount: '400503' })
  await assert.rejects(e3.confirm(q3.choice, q3.ticket), /refused/)
  assert.equal(e3.records()[0].state, 'failed')
})

test('a resting fill the wallet\'s eligible coins cannot pay in full is sized to what they hold', async () => {
  const s = standIn()
  const orig = s.lib.command.bind(s.lib)
  // Only 300,000 of the wallet's coins are no older than the order's.
  s.lib.command = (cmd, a) => {
    if (cmd === 'order_fill_resting_quote') {
      const takes = BigInt(a.amount) * 2n + 500n
      if (takes > 300000n) throw new Error(`refused: the outputs take ${takes} of asset ${X}, more than the 300000 the inputs hold`)
    }
    return orig(cmd, a)
  }
  const q = await engineOf(s).quote({ payAsset: X, receiveAsset: Y, amount: '400503' })
  assert.ok(q.ok, q.why)
  assert.equal(q.ticket.source, 'leaf-resting')
  assert.ok(BigInt(q.choice.quote.filled) * 2n + 500n <= 300000n, 'the fill fits what the eligible coins hold')
  assert.ok(BigInt(q.choice.quote.filled) > 100000n, 'and is not sized down further than that')
})

test('orders that cannot be filled make way for the next one: the engine does not stop at three', async () => {
  const s = standIn()
  const ids = ['01', '02', '03', '04'].map((x) => x.repeat(32))
  const order = (id, num) => ({ offer_asset: Y, want_asset: X, _verified: true, _status: { active_amount: '600000' },
    resting_leaf: { operator_key: OP, order_id: id, asset_a: Y, asset_b: X, rate_num: num, rate_den: '10', min_lot: '10000', value: '600000' } })
  // Four orders at a better price than the fifth, each refused by the library.
  s.relayBook = async () => [...ids.map((id) => order(id, '19')), order(ORDER, '20')]
  const orig = s.lib.command.bind(s.lib)
  s.lib.command = (cmd, a) => { if (cmd === 'order_fill_resting_quote' && ids.includes(a.order)) throw new Error('refused: the order is filled'); return orig(cmd, a) }
  const q = await engineOf(s).quote({ payAsset: X, receiveAsset: Y, amount: '400503' })
  assert.ok(q.ok, q.why)
  assert.equal(q.choice.id, ORDER)
})

test('coins expiring before the resting order\'s are refreshed for the trade, never "nobody could confirm"', async () => {
  const s = standIn()
  s.coins[0].expiry = 1700000000
  const quoteOf = s.lib.command.bind(s.lib)
  s.lib.command = (cmd, a) => {
    if (cmd === "order_fill_resting_quote") { s.calls.push(cmd + ":" + a.amount); throw new Error(`refused: the wallet's live coins of asset ${X} that expire no earlier than the order's coin (median time 1790000000) keep 0 past their checkpoints; the fill of 10 costs 20 and its fee, with change of none or at least 1000`) }
    return quoteOf(cmd, a)
  }
  const eng = createEngine({ leaves: s.lib, fetchJson: async () => ({}), makers: () => [], relayBook: s.relayBook, relayFills: s.relayFills, admitted, store: s.store, anchorDepth: () => 0 })
  const q = await eng.quote({ payAsset: X, receiveAsset: Y, amount: '400503' })
  assert.deepEqual([q.ok, q.why, q.soon], [false, 'readying', true])
  assert.deepEqual(s.parts.length, 1, 'the old coin given up in the next round')
  assert.ok(s.calls.includes('participate'))
  // Asked again while that round runs: still getting ready, nothing asked twice.
  const n = s.calls.filter((c) => c === 'participate').length
  assert.equal((await eng.quote({ payAsset: X, receiveAsset: Y, amount: '400503' })).why, 'readying')
  assert.equal(s.calls.filter((c) => c === 'participate').length, n)
})

test('a coin new enough for the order is never refreshed for it', async () => {
  const s = standIn()
  const quoteOf = s.lib.command.bind(s.lib)
  s.lib.command = (cmd, a) => {
    if (cmd === "order_fill_resting_quote") { s.calls.push(cmd + ":" + a.amount); throw new Error(`refused: the wallet's live coins of asset ${X} that expire no earlier than the order's coin (median time 1790000000) keep 0 past their checkpoints`) }
    return quoteOf(cmd, a)
  }
  const eng = createEngine({ leaves: s.lib, fetchJson: async () => ({}), makers: () => [], relayBook: s.relayBook, relayFills: s.relayFills, admitted, store: s.store })
  const q = await eng.quote({ payAsset: X, receiveAsset: Y, amount: '400503' })
  assert.equal(q.why, 'no-firm-offer', 'its coin (expiry 1800000000) is not older than the order\'s: nothing to refresh')
  assert.ok(!s.calls.includes('participate'))
})

// Seen live (RB4): a resting order whose fill costs more than the wallet's coins hold whatever
// amount is asked (its lot rule) was asked again three times, each a library command of minutes
// that held every other command of the wallet behind it. A refusal the same as the last is not
// asked again, and nothing is asked again past the quote's deadline.
test('a resting fill refused the same way twice is not asked a third time', async () => {
  const s = standIn()
  const lib = s.lib.command
  s.lib.command = (cmd, a) => {
    if (cmd === "order_fill_resting_quote") { s.calls.push(cmd + ":" + a.amount); throw new Error(`refused: the outputs take 2000000 of asset ${X}, more than the 1000000 the inputs hold`) }
    return lib(cmd, a)
  }
  const eng = engineOf(s)
  const q = await eng.quote({ payAsset: X, receiveAsset: Y, amount: '400503' })
  assert.ok(!q.ok)
  // The quote's two passes over the order each ask once, and once more at the size the first
  // refusal names; the second refusal is the same, so neither asks again (four each before).
  const asked = s.calls.filter((c) => c.startsWith('order_fill_resting_quote'))
  assert.deepEqual(asked, ['order_fill_resting_quote:200251', 'order_fill_resting_quote:100124', 'order_fill_resting_quote:200251',
    'order_fill_resting_quote:100124'], 'asked once more after the first refusal, not again: ' + s.calls.join(','))
})

test('a fill refused because its coin was spent elsewhere is priced again into the same record (#710)', async () => {
  const s = standIn()
  const DEAD = 'e1'.repeat(32)
  s.coins[0].leaf_id = DEAD
  const lib = s.lib.command.bind(s.lib)
  let refusedOnce = false
  s.lib.command = (cmd, a) => {
    if (cmd === 'order_fill_resting' && !refusedOnce) {
      refusedOnce = true
      // The operator refuses: a second device gave the coin to a round. The library caught up: the
      // coin is spent, and the round's coin is held in its place.
      s.coins[0].state = 'spent'
      s.coins.push({ leaf_id: 'r1', asset: X, value: '2000000', state: 'live', expiry: 1800000000 })
      const e = new Error(`refused: the server refused order_fill (409 double_spend): leaf ${DEAD} is already spent: the server co-signs one spend of a leaf`)
      e.kind = 'server_refused'; throw e
    }
    if (cmd === 'order_fill_resting') { s.calls.push(cmd); s.shownCoin = a.shown.coin; s.coins.find((c) => c.leaf_id === 'r1').state = 'spent'
      s.coins.push({ leaf_id: 'got', asset: Y, value: a.amount, state: 'live', expiry: 1790000000 })
      return { order: ORDER, filled: a.amount, paid: a.shown.paid, fee: '300', change: a.shown.change, gives: ['r1'], answer: { transfer_id: 'tr2', coins: [] } } }
    const v = lib(cmd, a)
    if (cmd === 'order_fill_resting_quote') v.gives = s.coins.filter((c) => c.state === 'live' && c.asset === X).map((c) => c.leaf_id)
    return v
  }
  const eng = engineOf(s)
  const q = await eng.quote({ payAsset: X, receiveAsset: Y, amount: '400503' })
  assert.ok(q.ok, q.why)
  let r = await eng.confirm(q.choice, q.ticket)
  assert.equal(r.state, 'repricing', 'not returned: priced again')
  assert.equal(r.gave.length, 1); assert.equal(r.gave[0].whose, 'taker')
  r = await eng.advance(eng.records()[0])
  assert.equal(eng.records().length, 1, 'the same record')
  assert.equal(r.state, 'sent', JSON.stringify(r))
  assert.equal(r.transfer, 'tr2')
  assert.ok(BigInt(r.ticket.amountOut) >= BigInt(q.ticket.amountOut) && BigInt(r.ticket.amountIn) <= BigInt(q.ticket.amountIn), 'at the price accepted or better')
})

test('a refusal that names no coin of the wallet\'s returns the fill as before', async () => {
  const s = standIn()
  const lib = s.lib.command.bind(s.lib)
  s.lib.command = (cmd, a) => {
    if (cmd === 'order_fill_resting') { const e = new Error('refused: the server refused order_fill (409 double_spend): leaf ' + 'f0'.repeat(32) + ' is already spent'); e.kind = 'server_refused'; throw e }
    return lib(cmd, a)
  }
  const eng = engineOf(s)
  const q = await eng.quote({ payAsset: X, receiveAsset: Y, amount: '400503' })
  await assert.rejects(eng.confirm(q.choice, q.ticket))
  assert.equal(eng.records()[0].state, 'failed')
})

test('a fill refused for coins too many payments from a round waits for a round and goes, never "Returned" with nothing offered (#746)', async () => {
  const s = standIn()
  const lib = s.lib.command.bind(s.lib)
  let deep = true, given = false, through = false, fills = 0
  s.lib.command = (cmd, a) => {
    if (cmd === 'order_fill_resting' && deep) {
      s.calls.push(cmd)
      const e = new Error('refused: the server refused order_fill (409 depth_limit): leaf c1 is 5 reassignments from its round, the operator\'s limit')
      e.kind = 'server_refused'; e.code = 'depth_limit'
      throw e
    }
    if (cmd === 'order_fill_resting') fills++
    if (cmd === 'settle_first') {
      s.calls.push(cmd)
      assert.deepEqual(a, { asset: X, spread: true }, 'the coins of the asset paid that wait for a round')
      if (!given) { given = true; s.coins[0].state = 'given'; return { settling: ['c1'], waiting: [], done: [], left: [], ready: false, final_in_seconds: 300, usual_in_seconds: 120, waiting_for: 'round' } }
      if (!through) return { settling: [], waiting: ['c1'], done: [], left: [], ready: false, final_in_seconds: 300, usual_in_seconds: 120, waiting_for: 'round' }
      return { settling: [], waiting: [], done: ['c1'], left: [], ready: true }
    }
    // The library's quote gives the wallet's live coin of X (the round's, once through).
    if (cmd === 'order_fill_resting_quote') { const q = lib(cmd, a); q.gives = [s.coins[0].leaf_id]; return q }
    if (cmd === 'sync' && through && s.coins[0].state === 'given') {
      s.coins[0] = { leaf_id: 'c2', asset: X, value: '2000000', state: 'live', expiry: 1800000000 }
      deep = false
    }
    return lib(cmd, a)
  }
  let t = 1_000_000
  const eng = createEngine({ leaves: s.lib, fetchJson: async () => ({}), makers: () => [], relayBook: s.relayBook, relayFills: s.relayFills, admitted, store: s.store, now: () => t, log: (...a) => { if (process.env.DBG) console.log(...a) } })
  const q = await eng.quote({ payAsset: X, receiveAsset: Y, amount: '400503' })
  assert.ok(q.ok, q.why)
  assert.equal(q.ticket.source, 'leaf-resting')
  let r
  try { r = await eng.confirm(q.choice, q.ticket) } catch (e) { assert.fail('the trade is never ended by a refusal a round cures: ' + e.message) }
  assert.equal(r.state, 'settling', 'it waits for a round, with the ticket accepted as its bound')
  assert.deepEqual(r.accepted, q.ticket)
  // The engine syncs at most every ten seconds: each follow is eleven after the last.
  t += 11_000
  r = await eng.advance(eng.records()[0])
  assert.equal(r.state, 'settling')
  through = true
  for (let i = 0; i < 8 && !['sent', 'settled', 'returned', 'failed'].includes(r.state); i++) { t += 11_000; r = await eng.advance(eng.records()[0]) }
  assert.equal(r.state, 'sent', JSON.stringify(r))
  assert.equal(eng.records().length, 1, 'the same trade')
  assert.equal(fills, 1, 'filled once')
  assert.ok(BigInt(r.ticket.amountOut) >= BigInt(q.ticket.amountOut), 'at the price accepted or better')
})

test('a fill refused while the other device\'s round is not final waits for the library\'s catch-up, then goes (RV46 P6)', async () => {
  // The second device's round is broadcast, not final: the library's catch-up after the refusal
  // finds nothing yet, so it holds the coin out of every spend and answers a quote `settle_first`
  // naming it, and `settle_first` waits until a catch-up settles it. The trade waits by that word,
  // asking no fill in the meantime, and goes from the round's coin once it is ready; never three
  // re-prices in seconds ending "Returned".
  const s = standIn()
  const DEAD = 'e1'.repeat(32)
  s.coins[0].leaf_id = DEAD
  let t = 1_000_000
  let final = false, refused = 0, fills = 0, waits = 0
  const lib = s.lib.command.bind(s.lib)
  const settleFirst = () => { const e = new Error(`refused: the wallet's coins of asset ${X} that pay this now hold 0, short of the 400503 it takes; 2000000 more are given up by another device of this wallet, in a round that is not final yet`); e.kind = 'settle_first'; e.coins = [DEAD]; e.asset = X; return e }
  s.lib.command = (cmd, a) => {
    if (cmd === 'order_fill_resting') {
      fills++
      if (!final) {
        refused++
        const e = new Error(`refused: the server refused order_fill (409 double_spend): leaf ${DEAD} is already spent: the server co-signs one spend of a leaf`)
        e.kind = 'server_refused'; throw e
      }
      s.calls.push(cmd); s.shownCoin = a.shown.coin; s.coins.find((c) => c.leaf_id === 'r1').state = 'spent'
      s.coins.push({ leaf_id: 'got', asset: Y, value: a.amount, state: 'live', expiry: 1790000000 })
      return { order: ORDER, filled: a.amount, paid: a.shown.paid, fee: '300', change: a.shown.change, gives: ['r1'], answer: { transfer_id: 'tr3', coins: [] } }
    }
    if (cmd === 'order_fill_resting_quote' && refused > 0 && !final) throw settleFirst()
    if (cmd === 'settle_first') {
      if (!final) { waits++; return { settling: [], waiting: [DEAD], done: [], left: [], ready: false, final_in_seconds: 900, usual_in_seconds: 360, waiting_for: 'round' } }
      return { settling: [], waiting: [], done: [DEAD], left: [], ready: true }
    }
    const v = lib(cmd, a)
    if (cmd === 'order_fill_resting_quote') v.gives = s.coins.filter((c) => c.state === 'live' && c.asset === X).map((c) => c.leaf_id)
    return v
  }
  const eng = createEngine({ leaves: s.lib, fetchJson: async () => ({}), makers: () => [], relayBook: s.relayBook, relayFills: s.relayFills, admitted, store: s.store, now: () => t })
  const q = await eng.quote({ payAsset: X, receiveAsset: Y, amount: '400503' })
  assert.ok(q.ok, q.why)
  let r = await eng.confirm(q.choice, q.ticket)
  assert.equal(r.state, 'repricing', JSON.stringify(r))
  // Advanced as the page follows it, every few seconds, over two minutes: it waits.
  for (let i = 0; i < 30; i++) {
    t += 4000
    r = await eng.advance(eng.records()[0])
    assert.notEqual(r.state, 'returned', 'never returned while the library says it waits: ' + JSON.stringify(r))
  }
  assert.equal(r.state, 'settling', JSON.stringify(r))
  assert.equal(fills, 1, 'no fill asked while the coin waits')
  assert.ok(waits > 0, 'the library\'s settle_first was asked')
  // The round final: the library's catch-up holds the round's coin, and the trade goes from it.
  final = true
  s.coins[0].state = 'spent'
  s.coins.push({ leaf_id: 'r1', asset: X, value: '2000000', state: 'live', expiry: 1800000000 })
  t += 4000
  r = await eng.advance(eng.records()[0])
  assert.equal(eng.records().length, 1, 'the same record')
  assert.equal(r.state, 'sent', JSON.stringify(r))
  assert.equal(r.transfer, 'tr3')
})

for (const refusals of [1, 10]) {
  test('spent order reprices in the same record, refusals=' + refusals, async () => {
    const s = standIn()
    const command = s.lib.command.bind(s.lib)
    let attempts = 0
    s.lib.command = (cmd, a) => {
      if (cmd === 'order_fill_resting' && ++attempts <= refusals) {
        throw new Error("refused: order abc:0 is spent, in a block or in the node's mempool: it was filled or refunded")
      }
      return command(cmd, a)
    }
    const eng = engineOf(s)
    const q = await eng.quote({ payAsset: X, receiveAsset: Y, amount: '400503' })
    let r = await eng.confirm(q.choice, q.ticket)
    const id = r.id
    assert.equal(r.state, 'repricing')
    assert.equal(s.coins[0].state, 'live')
    for (let i = 0; i < 5 && r.state === 'repricing'; i++) r = await eng.advance(eng.records()[0])
    assert.equal(r.id, id)
    assert.equal(eng.records().length, 1)
    assert.equal(attempts, refusals === 1 ? 2 : 3)
    assert.equal(r.state, refusals === 1 ? 'sent' : 'returned')
    if (refusals > 1) assert.equal(s.coins[0].state, 'live')
  })
}


for (const message of ["unrelated filled or refunded", "order abc:0 is spent, in a block or in the node's mempool: it was filled or refunded"]) {
  test('unverified order error stays uncertain: ' + message, async () => {
    const s = standIn(), command = s.lib.command.bind(s.lib)
    let attempts = 0
    s.lib.command = (cmd, a) => {
      if (cmd === 'order_fill_resting') { attempts++; throw new Error(message) }
      return command(cmd, a)
    }
    const eng = engineOf(s)
    const q = await eng.quote({ payAsset: X, receiveAsset: Y, amount: '400503' })
    const r = await eng.confirm(q.choice, q.ticket)
    assert.equal(r.uncertain, true)
    assert.equal(r.state, 'confirming')
    await eng.confirm(q.choice, q.ticket, r)
    assert.equal(attempts, 1)
    assert.equal(eng.records().length, 1)
  })
}

test('a non-order source cannot reprice on the order-spent refusal', async () => {
  const s = standIn(), command = s.lib.command.bind(s.lib)
  s.lib.command = (cmd, a) => {
    if (cmd === 'coins') throw new Error("refused: order abc:0 is spent, in a block or in the node's mempool: it was filled or refunded")
    return command(cmd, a)
  }
  const eng = engineOf(s)
  const choice = { source: 'leaf-maker', entry: { maker: 'https://m' }, offer: { swap: 's' },
    terms: { gets: { value: '1', asset: Y } } }
  await assert.rejects(eng.confirm(choice, { payAsset: X, receiveAsset: Y, amountIn: '1', amountOut: '1' }), /refused/)
  assert.equal(eng.records()[0].state, 'failed')
})

for (const late of [false, true]) {
  test(late ? 'a trade priced again whose price keeps lapsing past its time is returned with words'
    : 'a trade priced again whose order moved to worse terms keeps its record and goes at the next price', async () => {
    const s = standIn()
    const DEAD = 'e1'.repeat(32)
    s.coins[0].leaf_id = DEAD
    const lib = s.lib.command.bind(s.lib)
    let fills = 0, clock = Date.now()
    s.lib.command = (cmd, a) => {
      if (cmd === 'order_fill_resting') {
        fills++
        if (fills === 1) {
          s.coins[0].state = 'spent'
          s.coins.push({ leaf_id: 'r1', asset: X, value: '2000000', state: 'live', expiry: 1800000000 })
          const e = new Error(`refused: the server refused order_fill (409 double_spend): leaf ${DEAD} is already spent: the server co-signs one spend of a leaf`)
          e.kind = 'server_refused'; throw e
        }
        if (fills === 2) {
          // The order moved, and its new terms charge more.
          s.worse = true
          if (late) clock += 3600_000
          const e = new Error('refused: order_moved'); e.code = 'order_moved'; throw e
        }
        return { order: ORDER, answer: { transfer_id: 'tr2', coins: [] } }
      }
      const v = lib(cmd, a)
      if (cmd === 'order_fill_resting_quote') {
        v.gives = s.coins.filter((c) => c.state === 'live' && c.asset === X).map((c) => c.leaf_id)
        if (s.worse) { s.worse = false; v.fee = { ...v.fee, amount: '301' } }
      }
      return v
    }
    const eng = createEngine({ leaves: s.lib, fetchJson: async () => ({}), makers: () => [], relayBook: s.relayBook, relayFills: s.relayFills, admitted, store: s.store, now: () => clock })
    const q = await eng.quote({ payAsset: X, receiveAsset: Y, amount: '400503' })
    let r = await eng.confirm(q.choice, q.ticket)
    assert.equal(r.state, 'repricing')
    const kept = eng.records()[0]
    r = await eng.advance(kept)
    assert.equal(fills, 2)
    assert.equal(eng.records().length, 1)
    if (late) {
      assert.equal(r.state, 'returned'); assert.equal(r.whyKind, 'late')
      return
    }
    assert.deepEqual(eng.records()[0], kept, 'as it was: still to be priced again')
    r = await eng.advance(eng.records()[0])
    assert.equal(r.state, 'sent', JSON.stringify(r)); assert.equal(r.transfer, 'tr2'); assert.equal(r.id, kept.id)
  })
}

// A stand-in whose order moves again before every fill, at unchanged terms.
function alwaysMoving (s, onFill = () => {}) {
  const inner = s.lib.command.bind(s.lib)
  s.fillsAsked = 0
  s.lib.command = (cmd, a) => {
    if (cmd !== 'order_fill_resting') return inner(cmd, a)
    onFill(++s.fillsAsked)
    const e = new Error('refused: order_moved'); e.code = 'order_moved'; throw e
  }
  return inner
}

test('an order that moved twice is a price no longer held: the confirm leaves no record', async () => {
  const s = standIn()
  alwaysMoving(s)
  const eng = engineOf(s)
  const q = await eng.quote({ payAsset: X, receiveAsset: Y, amount: '400503' })
  await assert.rejects(eng.confirm(q.choice, q.ticket), (e) => e.code === 'lapsed')
  assert.equal(s.fillsAsked, 2)
  assert.deepEqual(eng.records(), [])
  assert.equal(s.coins[0].state, 'live')
})

const KEY = 'swk.usertrade.'

test('repeated lapses count what was paid already once, and keep the first deadline until the trade comes back', async () => {
  const s = standIn()
  const inner = s.lib.command
  let clock = 1_700_000_000_000
  const eng = createEngine({ leaves: s.lib, fetchJson: async () => ({}), makers: () => [], relayBook: s.relayBook, relayFills: s.relayFills, admitted, store: s.store, now: () => clock })
  const q = await eng.quote({ payAsset: X, receiveAsset: Y, amount: '400503' })
  alwaysMoving(s)
  const since = clock
  const prior = { id: 'p1', at: since - 5, source: 'leaf-resting', state: 'repricing', repriceSince: since, cancelFees: '40', shapeFees: '60',
    ticket: q.ticket, accepted: { ...q.ticket, amountIn: String(BigInt(q.ticket.amountIn) + 100n) } }
  s.store.setItem(KEY + 'default', JSON.stringify([prior]))
  for (const at of [0, 25_000, 50_000]) {
    clock = since + at
    const r = await eng.advance(eng.records()[0])
    assert.equal(r.state, 'repricing', 'at ' + at)
    assert.deepEqual(eng.records(), [prior], 'the record, its deadline and its fees are as they were')
  }
  assert.equal(s.fillsAsked, 6, 'each of the three was tried, at both coins')
  clock = since + 61_000
  const back = await eng.advance(eng.records()[0])
  assert.equal(back.state, 'returned'); assert.equal(back.whyKind, 'late'); assert.equal(back.repriceSince, since)
  assert.deepEqual(back.feesPaid, [{ asset: X, atoms: '100' }])

  // The same record priced again after two lapses: the fees are in what is paid and in its fees once.
  s.lib.command = inner
  s.store.setItem(KEY + 'default', JSON.stringify([prior]))
  alwaysMoving(s)
  for (let i = 0; i < 2; i++) await assert.rejects(eng.confirm(q.choice, q.ticket, structuredClone(eng.records()[0])), (e) => e.code === 'lapsed')
  s.lib.command = inner
  const sent = await eng.confirm(q.choice, q.ticket, structuredClone(eng.records()[0]))
  assert.equal(sent.state, 'sent')
  assert.equal(sent.ticket.amountIn, String(BigInt(q.ticket.amountIn) + 100n))
  assert.deepEqual(sent.ticket.fees, [...q.ticket.fees, { asset: X, atoms: '100' }])
})

test('a wallet switched while a confirm waits: its lapse rolls back in the wallet it started in', async () => {
  for (const before of [false, true]) {
    const s = standIn()
    let tag = 'a'
    const eng = createEngine({ leaves: s.lib, fetchJson: async () => ({}), makers: () => [], relayBook: s.relayBook, relayFills: s.relayFills, admitted, store: s.store, tag: () => tag })
    const q = await eng.quote({ payAsset: X, receiveAsset: Y, amount: '400503' })
    const mine = { id: 'p1', at: 1, source: 'leaf-resting', state: 'repricing', repriceSince: 1, ticket: q.ticket, accepted: q.ticket }
    const other = JSON.stringify([{ id: 'b1', state: 'settled' }])
    s.store.setItem(KEY + 'a', JSON.stringify(before ? [mine] : []))
    s.store.setItem(KEY + 'b', other)
    alwaysMoving(s, () => { tag = 'b' })
    await assert.rejects(eng.confirm(q.choice, q.ticket, before ? structuredClone(mine) : null), (e) => e.code === 'lapsed')
    assert.equal(s.store.getItem(KEY + 'b'), other, 'nothing of wallet A in wallet B')
    assert.deepEqual(JSON.parse(s.store.getItem(KEY + 'a')), before ? [mine] : [])
  }
})
