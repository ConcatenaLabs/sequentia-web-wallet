// One pass of the resting desk against stubbed library commands and a stubbed relay: an order the
// feed's mid moved through is cancelled; a new level that would cross the book's best bid is not
// rested, one clear of it is.
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { writeFileSync } from 'node:fs'
import { restDesk, restUpkeep, fetchParticipationStates } from './leaf-maker-rest.mjs'

const G = 'aa'.repeat(32), W = 'bb'.repeat(32)

test('a pass cancels an order the mid moved through and never rests a level through the best bid', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'rest-desk-'))
  // one order resting at 1.003 want per give (slot level 0), recorded by an earlier pass
  writeFileSync(join(dir, 'rest-orders.json'), JSON.stringify([{ slot: `${G}:${W}#0`, rested_by: 'r0', order: 'o0', offer_id: 'f0', amount: '1000', rate_num: '1003', rate_den: '1000', at: Math.floor(Date.now() / 1000) }]))
  const calls = []
  const cmd = async (name, args) => {
    calls.push([name, args])
    if (name === 'info') return { server: 'http://op', operator: 'k', server_info: {} }
    if (name === 'order_resting') return args && args.orders ? { others: [{ order: 'o0', state: 'resting', value: '1000', coin: 'c0', asset: G, terms: { asset_b: W, rate_num: '1003', rate_den: '1000', min_lot: '10', expiry: 9e9 } }] } : { orders: [{ rested_by: 'r0', order: 'o0' }] }
    if (name === 'order_rest') return { order: 'r' + calls.length }
    return {}
  }
  const bids = []
  const realFetch = globalThis.fetch
  globalThis.fetch = async (url) => {
    const u = String(url)
    if (u.includes('/ticker')) { bids.push(u); return new Response(JSON.stringify({ best_bid: 1.0035 })) } // someone bids 1.0035
    return new Response(JSON.stringify({ offers: [] }))
  }
  try {
    const cfg = { store_dir: dir, prices: { spread_bps: 0 }, rest: { relay: 'http://relay', interval_seconds: 0, guard_bps: 10, max_new_per_pass: 6,
      pairs: [{ give: G, want: W, price: true, ladder: { levels: 3, step_bps: 25, growth: 1, first: '1000' } }] } }
    // the feed has moved: mid 1.002, so the order at 1.003 is within 10 bps of it
    const rates = new Map([[`${G}:${W}`, { rate_num: '1002', rate_den: '1000' }]])
    const desk = await restDesk({ cfg, cmd, log: () => {}, liveRates: () => rates, spendable: async () => new Map([[G, 10n ** 9n]]) })
    await desk.tick()
    const names = calls.map((c) => c[0])
    assert.ok(names.includes('order_cancel_resting'), 'the stale order is cancelled')
    assert.equal(desk.records().find((r) => r.order === 'o0').done, 'repriced')
    // level 0 at 1.002 is under the bid 1.0035; levels 1 and 2 (1.005, 1.008 in whole atoms) are clear of it
    const rested = calls.filter((c) => c[0] === 'order_rest').map((c) => Number(c[1].rate_num) / Number(c[1].rate_den))
    assert.deepEqual(rested, [1.005, 1.008], 'levels 1 and 2 rested, level 0 not')
    assert.ok(rested.every((x) => x > 1.0035 * 1.001), 'every rested level is clear of the best bid')
    assert.equal(bids.length, 1, 'the ticker is read once a pair')
  } finally { globalThis.fetch = realFetch }
})

// Seen live: a cancel costs the order's coin a fee (2,368 atoms of tSEQ), so a level rested again at
// its full size could not be paid from its own cancelled coin, and the library took the maker's
// largest coin instead, whose change the operator fronted again beside the resting order.
test('a repriced level is rested again at what its cancelled coin came back with', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'rest-desk-'))
  writeFileSync(join(dir, 'rest-orders.json'), JSON.stringify([{ slot: `${G}:${W}#0`, rested_by: 'r0', order: 'o0', offer_id: 'f0', amount: '28625282061', rate_num: '1100', rate_den: '1000', at: Math.floor(Date.now() / 1000) }]))
  const calls = []
  const cmd = async (name, args) => {
    calls.push([name, args])
    if (name === 'info') return { server: 'http://op', operator: 'k', server_info: {} }
    if (name === 'order_resting') return args && args.orders ? { others: [{ order: 'o0', state: 'resting', value: '28625282061', coin: 'c0', asset: G, terms: { asset_b: W, rate_num: '1100', rate_den: '1000', min_lot: '10', expiry: 9e9 } }] } : { orders: [{ rested_by: 'r0', order: 'o0' }] }
    if (name === 'order_cancel_resting_quote') return { coin: 'c0', holds: '28625282061', fee: { amount: '2368' }, gets: { amount: String(28625282061 - 2368) } }
    if (name === 'order_rest') return { order: 'r' + calls.length }
    return {}
  }
  const realFetch = globalThis.fetch
  globalThis.fetch = async (url, init) => {
    const u = String(url)
    if (u.includes('/v1/participation_status')) {
      const pid = JSON.parse(init.body).participation_id
      return new Response(JSON.stringify({ state: pid === 'old_issued' ? 'issued' : 'pending' }))
    }
    return new Response(JSON.stringify(u.includes('/ticker') ? { best_bid: 0 } : { offers: [] }))
  }
  try {
    const cfg = { store_dir: dir, prices: { spread_bps: 0 }, rest: { relay: 'http://relay', interval_seconds: 0, guard_bps: 10, reprice_bps: 300, max_new_per_pass: 6,
      pairs: [{ give: G, want: W, price: true, ladder: { levels: 2, step_bps: 25, growth: 1.3, first: '28625282061' } }] } }
    // the feed moved 10 %: the order is repriced (cancelled) on this pass and rested on the next
    const rates = new Map([[`${G}:${W}`, { rate_num: '1000', rate_den: '1000' }]])
    const desk = await restDesk({ cfg, cmd, log: () => {}, liveRates: () => rates, spendable: async () => new Map([[G, 10n ** 15n]]) })
    await desk.tick()
    assert.equal(desk.records().find((r) => r.order === 'o0').done, 'repriced')
    const rests = calls.filter((c) => c[0] === 'order_rest').map((c) => c[1].amount)
    // level 0 at its coin's value, level 1 (never cancelled) at its full size
    assert.deepEqual(rests, [String(28625282061 - 2368), String(Math.floor(28625282061 * 1.3))])
    await desk.tick()
    assert.equal(calls.filter((c) => c[0] === 'order_rest').length, 2, 'the cancelled coin is used once')
  } finally { globalThis.fetch = realFetch }
})

// arca #908: an order the operator holds at its depth limit could be neither filled, cancelled nor
// refreshed. The desk refreshes an order before it gets there, and never asks for a cancel its depth
// no longer allows.
test('the upkeep refreshes an order near the depth limit or out of fills, and cancels only what it can', () => {
  const at = (hops, state = 'resting') => ({ state, hops })
  const o = { depthLimit: 5, refreshKeeps: true }
  assert.equal(restUpkeep(at(0), o), null, 'a fresh order is left alone')
  assert.equal(restUpkeep(at(2), o), null, 'three short of the limit')
  assert.equal(restUpkeep(at(3), o), 'refresh', 'within two reassignments of the limit')
  assert.equal(restUpkeep(at(1, 'exhausted'), o), 'refresh', 'its four fills used')
  assert.equal(restUpkeep(at(3), { ...o, wantsCancel: true }), 'cancel', 'a cancel it can take goes first')
  assert.equal(restUpkeep(at(5), { ...o, wantsCancel: true }), 'refresh', 'at the limit: refreshed, cancelled on a later pass')
  assert.equal(restUpkeep(at(4), { ...o, wantsCancel: true }), 'cancel', 'one short of the limit: the cancel lands at it')
  assert.equal(restUpkeep(at(5), { depthLimit: 5, refreshKeeps: false, wantsCancel: true }), null, 'an older operator: nothing it can do')
  assert.equal(restUpkeep(at(1, 'exhausted'), { depthLimit: 5 }), 'cancel', 'an older operator: an exhausted order is cancelled')
  assert.equal(restUpkeep(at(0, 'refreshing'), o), null)
  assert.equal(restUpkeep(at(3), { refreshKeeps: true }), null, 'no depth limit published')
})

test('a pass refreshes the order stuck at the limit instead of asking for a cancel, and leaves a refresh under way alone', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'rest-desk-'))
  const now = Math.floor(Date.now() / 1000)
  writeFileSync(join(dir, 'rest-orders.json'), JSON.stringify([
    { slot: `${G}:${W}#0`, rested_by: 'r0', order: 'o0', offer_id: 'f0', amount: '1000', rate_num: '1100', rate_den: '1000', at: now },
    { slot: `${G}:${W}#1`, rested_by: 'r1', order: 'o1', offer_id: 'f1', amount: '1000', rate_num: '1100', rate_den: '1000', at: now },
  ]))
  const calls = []
  const logs = []
  let lostNow = false
  const terms = { asset_b: W, rate_num: '1100', rate_den: '1000', min_lot: '10', expiry: 9e9 }
  const cmd = async (name, args) => {
    calls.push([name, args])
    if (name === 'info') return { server: 'http://op', operator: 'k', server_info: { depth_limit: 5, fills: { refresh_keeps_order: true } } }
    if (name === 'order_resting') {
      // o0 is the testnet's: five reassignments deep, off the feed's price; o1's refresh is under way,
      // its old coin read as cancelled by the operator until the new one is published
      // the library's answer: its own orders as its store holds them, and the operator's view of those asked
      return { orders: [{ rested_by: 'r0', order: 'o0', state: 'published' }, { rested_by: 'r1', order: 'o1', state: lostNow ? 'lost' : 'refreshing' }],
        others: [{ order: 'o0', state: 'resting', hops: 5, whole_only: true, value: '1000', coin: 'c0', asset: G, terms },
          lostNow ? { order: 'o1', state: 'lost', exit_coin: 'c1old', hops: 0, value: '1000', coin: 'c1', asset: G, terms }
            : { order: 'o1', state: 'cancelled', hops: 1, value: '1000', coin: 'c1', asset: G, terms }] }
    }
    if (name === 'order_refresh_resting_quote') return { coin: 'c0', fee: { amount: '0' }, gives: ['c0'] }
    if (name === 'order_refresh_resting') return { state: 'refreshing' }
    return {}
  }
  const realFetch = globalThis.fetch
  globalThis.fetch = async (url) => new Response(JSON.stringify(String(url).includes('/ticker') ? { best_bid: 0 } : { offers: [] }))
  try {
    const cfg = { store_dir: dir, prices: { spread_bps: 0 }, rest: { relay: 'http://relay', interval_seconds: 0, guard_bps: 10, reprice_bps: 300, max_new_per_pass: 0,
      pairs: [{ give: G, want: W, price: true, ladder: { levels: 2, step_bps: 25, growth: 1, first: '1000' } }] } }
    const rates = new Map([[`${G}:${W}`, { rate_num: '1000', rate_den: '1000' }]])
    const desk = await restDesk({ cfg, cmd, log: (...a) => logs.push(a.join(' ')), liveRates: () => rates, spendable: async () => new Map([[G, 10n ** 9n]]) })
    await desk.tick()
    const names = calls.map((c) => c[0])
    assert.ok(!names.includes('order_cancel_resting'), 'no cancel of an order at the limit')
    assert.deepEqual(calls.filter((c) => c[0] === 'order_refresh_resting').map((c) => c[1].order), ['o0'], 'o0 refreshed, as quoted')
    assert.equal(calls.find((c) => c[0] === 'order_refresh_resting')[1].shown.coin, 'c0')
    assert.equal(desk.records().find((r) => r.order === 'o0').done, undefined, 'o0 is still the level\'s order')
    assert.equal(desk.records().find((r) => r.order === 'o1').done, undefined, 'o1, mid-refresh, is not taken for cancelled')
    // o1's refresh round then leaves the chain for good: the operator reads it lost and names its exit coin
    lostNow = true
    await desk.tick()
    assert.equal(desk.records().find((r) => r.order === 'o1').done, 'lost', 'a lost order ends its level, rested again later')
    assert.ok(logs.some((l) => l.includes('lost') && l.includes('c1old')), 'the exit coin is logged')
  } finally { globalThis.fetch = realFetch }
})

for (const refreshKeeps of [true, false]) {
  test(`an exhausted order ${refreshKeeps ? 'refreshes with its level intact' : 'cancels and re-rests its level immediately'}`, async () => {
    const dir = mkdtempSync(join(tmpdir(), 'rest-exhausted-'))
    writeFileSync(join(dir, 'rest-orders.json'), JSON.stringify([{ slot: `${G}:${W}#0`, rested_by: 'r0', order: 'o0', offer_id: 'f0', amount: '1000', rate_num: '1', rate_den: '1', at: Math.floor(Date.now() / 1000) }]))
    const calls = []
    const cmd = async (name, args) => {
      calls.push([name, args])
      if (name === 'info') return { server: 'http://op', operator: 'k', server_info: { fills: { refresh_keeps_order: refreshKeeps } } }
      if (name === 'order_resting') return { orders: [{ rested_by: 'r0', order: 'o0', state: 'published' }], others: [{ order: 'o0', state: 'exhausted', hops: 0, value: '800', coin: 'c0', asset: G, terms: { asset_b: W, rate_num: '1', rate_den: '1', min_lot: '10', expiry: 9e9 } }] }
      if (name === 'order_cancel_resting_quote') return { coin: 'c0', gets: { amount: '790' } }
      if (name === 'order_refresh_resting_quote') return { coin: 'c0', fee: { amount: '0' } }
      if (name === 'order_rest') return { order: 'r1' }
      return {}
    }
    const realFetch = globalThis.fetch
    globalThis.fetch = async (url) => new Response(JSON.stringify(String(url).includes('/ticker') ? { best_bid: 0 } : { offers: [] }))
    try {
      const cfg = { store_dir: dir, rest: { relay: 'http://relay', interval_seconds: 0, pairs: [{ give: G, want: W, rate_num: '1', rate_den: '1', ladder: { levels: 1, first: '1000' } }] } }
      const desk = await restDesk({ cfg, cmd, log: () => {}, liveRates: () => new Map(), spendable: async () => new Map([[G, 10000n]]) })
      await desk.tick()
      const names = calls.map(([name]) => name)
      if (refreshKeeps) {
        assert.ok(names.includes('order_refresh_resting'))
        assert.equal(calls.find(([name]) => name === 'order_refresh_resting')[1].shown.coin, 'c0')
        assert.ok(!names.includes('order_cancel_resting'))
        assert.ok(!names.includes('order_rest'))
        assert.equal(desk.records()[0].done, undefined)
      } else {
        assert.ok(!names.includes('order_refresh_resting'))
        assert.ok(names.includes('order_cancel_resting'))
        assert.equal(calls.find(([name]) => name === 'order_rest')[1].amount, '1000')
        assert.equal(desk.records()[0].done, 'repriced')
      }
    } finally { globalThis.fetch = realFetch }
  })
}

test('a pass skips levels that exceed the operator fundable room (including change) and counts pending rests', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'rest-fundable-'))
  const now = Math.floor(Date.now() / 1000)
  // An ancient pending record (> 15 min old, e.g. already in an issued round) must not eat fresh fundable room.
  writeFileSync(join(dir, 'rest-orders.json'), JSON.stringify([
    { slot: `${G}:${'cc'.repeat(32)}#0`, rested_by: 'old_issued', order: null, offer_id: 'f_old', amount: '5000000000', fronted: '5000000000', rate_num: '1', rate_den: '1', at: now - 7200 },
  ]))
  const calls = []
  const logs = []
  const cmd = async (name, args) => {
    calls.push([name, args])
    if (name === 'info') return { server: 'http://op', operator: 'k', server_info: { assets: [{ asset: G, fundable: '8688061421' }] } }
    if (name === 'order_resting') return { orders: [{ rested_by: 'old_issued', state: 'participating' }], others: [] }
    if (name === 'order_rest_quote') {
      // level 0 fits with zero change; level 1 needs a huge reserve coin (change 25B -> fronted 31.7B > remaining 3.8B)
      if (args.amount === '4828585224') return { fee: { amount: '0' }, gives: ['c0'], change: '0' }
      return { fee: { amount: '0' }, gives: ['c1'], change: '25474368402' }
    }
    if (name === 'order_rest') return { order: 'r' + calls.length }
    return {}
  }
  const realFetch = globalThis.fetch
  globalThis.fetch = async (url, init) => {
    const u = String(url)
    if (u.includes('/v1/participation_status')) {
      const pid = JSON.parse(init.body).participation_id
      return new Response(JSON.stringify({ state: pid === 'old_issued' ? 'issued' : 'pending' }))
    }
    return new Response(JSON.stringify(u.includes('/ticker') ? { best_bid: 0 } : { offers: [] }))
  }
  try {
    const cfg = { store_dir: dir, rest: { relay: 'http://relay', interval_seconds: 0, max_new_per_pass: 6,
      pairs: [{ give: G, want: W, rate_num: '1', rate_den: '1', ladder: { levels: 3, step_bps: 25, growth: 1.3, first: '4828585224' } }] } }
    const desk = await restDesk({ cfg, cmd, log: (...a) => logs.push(a.join(' ')), liveRates: () => new Map(), spendable: async () => new Map([[G, 10n ** 15n]]) })
    await desk.tick()
    // Level 0 (4.83B, change 0) fits in 8.69B; level 1 (6.28B + 25.47B change) exceeds remaining 3.86B; level 2 (8.16B > 3.86B) skipped before quote.
    assert.deepEqual(calls.filter((c) => c[0] === 'order_rest').map((c) => c[1].amount), ['4828585224'])
    assert.deepEqual(calls.filter((c) => c[0] === 'order_rest_quote').map((c) => c[1].amount), ['4828585224'], 'level 1 (6.28B) exceeds remaining 3.86B even before quote')
    assert.ok(logs.some((l) => l.includes('waits for operator funding')), 'funding wait is logged once')
    // Second pass while level 0 is still pending: its 4.83B is deducted from 8.69B, leaving 3.86B, so nothing more is rested.
    const before = calls.length
    await desk.tick()
    assert.equal(calls.slice(before).filter((c) => c[0] === 'order_rest').length, 0)
  } finally { globalThis.fetch = realFetch }
})

test('a pass skips order_rest when quote change pushes fronted amount over fundable room', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'rest-fundable-change-'))
  const calls = []
  const cmd = async (name, args) => {
    calls.push([name, args])
    if (name === 'info') return { server: 'http://op', operator: 'k', server_info: { assets: [{ asset: G, fundable: '10000' }] } }
    if (name === 'order_resting') return { orders: [], others: [] }
    if (name === 'order_rest_quote') return { fee: { amount: '0' }, gives: ['big'], change: '25000' }
    if (name === 'order_rest') return { order: 'r1' }
    return {}
  }
  const realFetch = globalThis.fetch
  globalThis.fetch = async (url) => new Response(JSON.stringify(String(url).includes('/ticker') ? { best_bid: 0 } : { offers: [] }))
  try {
    const cfg = { store_dir: dir, rest: { relay: 'http://relay', interval_seconds: 0, max_new_per_pass: 6,
      pairs: [{ give: G, want: W, rate_num: '1', rate_den: '1', ladder: { levels: 1, first: '5000' } }] } }
    const desk = await restDesk({ cfg, cmd, log: () => {}, liveRates: () => new Map(), spendable: async () => new Map([[G, 10n ** 9n]]) })
    await desk.tick()
    assert.equal(calls.filter((c) => c[0] === 'order_rest_quote').length, 1, 'quote runs because amount <= fundable')
    assert.equal(calls.filter((c) => c[0] === 'order_rest').length, 0, 'order_rest skipped because amount + change (30000) > fundable (10000)')
  } finally { globalThis.fetch = realFetch }
})

test('a not_rested slot is logged and backed off instead of immediately re-rested and starving other slots', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'rest-backoff-'))
  const now = Math.floor(Date.now() / 1000)
  writeFileSync(join(dir, 'rest-orders.json'), JSON.stringify([
    { slot: `${G}:${W}#0`, rested_by: 'r0', order: null, offer_id: 'f0', amount: '1000', rate_num: '1', rate_den: '1', at: now - 120 },
  ]))
  const calls = []
  const logs = []
  const cmd = async (name, args) => {
    calls.push([name, args])
    if (name === 'info') return { server: 'http://op', operator: 'k', server_info: {} }
    if (name === 'order_resting') return { orders: [{ rested_by: 'r0', state: 'not_rested', note: 'its participation is void' }], others: [] }
    if (name === 'order_rest_quote') return { fee: { amount: '0' }, gives: ['c1'], change: '0' }
    if (name === 'order_rest') return { order: 'r' + calls.length }
    return {}
  }
  const realFetch = globalThis.fetch
  globalThis.fetch = async (url, init) => {
    const u = String(url)
    if (u.includes('/v1/participation_status')) {
      const pid = JSON.parse(init.body).participation_id
      return new Response(JSON.stringify({ state: pid === 'old_issued' ? 'issued' : 'pending' }))
    }
    return new Response(JSON.stringify(u.includes('/ticker') ? { best_bid: 0 } : { offers: [] }))
  }
  try {
    const cfg = { store_dir: dir, rest: { relay: 'http://relay', interval_seconds: 0, max_new_per_pass: 1,
      pairs: [{ give: G, want: W, rate_num: '1', rate_den: '1', ladder: { levels: 2, growth: 2, first: '1000' } }] } }
    const desk = await restDesk({ cfg, cmd, log: (...a) => logs.push(a.join(' ')), liveRates: () => new Map(), spendable: async () => new Map([[G, 10n ** 9n]]) })
    await desk.tick()
    const failed = desk.records().find((r) => r.rested_by === 'r0')
    assert.equal(failed.done, 'not_rested')
    assert.ok(failed.done_at >= now)
    assert.ok(logs.some((l) => l.includes('not_rested') && l.includes('void')), 'not_rested reason is logged')
    // Level #0 is on backoff, so the single max_new_per_pass slot goes to level #1 (amount 2000), not retrying #0!
    assert.deepEqual(calls.filter((c) => c[0] === 'order_rest').map((c) => c[1].amount), ['2000'])
  } finally { globalThis.fetch = realFetch }
})

test('new resting orders fill top-of-book levels across pairs before deeper levels', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'rest-levels-'))
  const W2 = 'cc'.repeat(32)
  const calls = []
  const bids = []
  const cmd = async (name, args) => {
    calls.push([name, args])
    if (name === 'info') return { server: 'http://op', operator: 'k', server_info: {} }
    if (name === 'order_resting') return { orders: [], others: [] }
    if (name === 'order_rest_quote') return { fee: { amount: '0' }, gives: ['c'], change: '0' }
    if (name === 'order_rest') return { order: 'r' + calls.length }
    return {}
  }
  const realFetch = globalThis.fetch
  globalThis.fetch = async (url) => {
    const u = String(url)
    if (u.includes('/ticker')) { bids.push(u); return new Response(JSON.stringify({ best_bid: 0 })) }
    return new Response(JSON.stringify({ offers: [] }))
  }
  try {
    const cfg = { store_dir: dir, rest: { relay: 'http://relay', interval_seconds: 0, max_new_per_pass: 3,
      pairs: [
        { give: G, want: W, rate_num: '1', rate_den: '1', ladder: { levels: 3, growth: 2, first: '1000' } },
        { give: G, want: W2, rate_num: '1', rate_den: '1', ladder: { levels: 3, growth: 2, first: '1000' } },
      ] } }
    const desk = await restDesk({ cfg, cmd, log: () => {}, liveRates: () => new Map(), spendable: async () => new Map([[G, 10n ** 9n]]) })
    await desk.tick()
    const rested = calls.filter((c) => c[0] === 'order_rest').map((c) => `${c[1].want.slice(0, 4)}:${c[1].amount}`)
    assert.deepEqual(rested, ['bbbb:1000', 'cccc:1000', 'bbbb:2000'], 'both pairs get level 0 before either gets level 1')
    assert.equal(bids.length, 2, 'each pair ticker is fetched at most once per pass')
  } finally { globalThis.fetch = realFetch }
})

test('a pass cancels an order past its delist time, keeps its returned coin past 24h from original rest, and re-rests from it', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'rest-expired-'))
  const now = Math.floor(Date.now() / 1000)
  // Order rested 8 days ago; its landed terms expiry is now within the 6h order margin.
  writeFileSync(join(dir, 'rest-orders.json'), JSON.stringify([
    { slot: `${G}:${W}#0`, rested_by: 'r0', order: 'o0', offer_id: 'f0', amount: '1000000', rate_num: '1', rate_den: '1', at: now - 8 * 86400 },
  ]))
  const calls = []
  const logs = []
  const cmd = async (name, args) => {
    calls.push([name, args])
    if (name === 'info') return { server: 'http://op', operator: 'k', server_info: { fills: { order_margin_seconds: 21600, refresh_keeps_order: true } } }
    if (name === 'order_resting') return {
      orders: [{ rested_by: 'r0', order: 'o0', state: 'published' }],
      others: [{ order: 'o0', state: 'resting', hops: 0, value: '1000000', coin: 'c0', asset: G, expiry: now + 20 * 86400,
        terms: { asset_b: W, rate_num: '1', rate_den: '1', min_lot: '10000', expiry: now + 21600 + 300 } }],
    }
    if (name === 'order_cancel_resting_quote') return { coin: 'c0', gets: { amount: '999500' } }
    if (name === 'order_rest_quote') return { fee: { amount: '0' }, gives: ['c_back'], change: '0' }
    if (name === 'order_rest') return { order: 'r1' }
    return {}
  }
  const realFetch = globalThis.fetch
  globalThis.fetch = async (url) => new Response(JSON.stringify(String(url).includes('/ticker') ? { best_bid: 0 } : { offers: [] }))
  try {
    // First pass with max_new_per_pass: 0 cancels it and must retain the record (via done_at) despite at being 8 days old.
    const cfg = { store_dir: dir, rest: { relay: 'http://relay', interval_seconds: 0, max_new_per_pass: 0,
      pairs: [{ give: G, want: W, rate_num: '1', rate_den: '1', ladder: { levels: 1, first: '1000000' } }] } }
    const desk = await restDesk({ cfg, cmd, log: (...a) => logs.push(a.join(' ')), liveRates: () => new Map(), spendable: async () => new Map([[G, 10n ** 9n]]) })
    await desk.tick()
    assert.ok(calls.some((c) => c[0] === 'order_cancel_resting'), 'expired order is cancelled')
    const rec = desk.records().find((r) => r.order === 'o0')
    assert.ok(rec, 'done record is retained using done_at rather than pruned on its 8-day-old at')
    assert.equal(rec.done, 'expired')
    assert.equal(rec.back, '999500')
    assert.ok(logs.some((l) => l.includes('delist time')))
    // Next pass with max_new_per_pass: 1 re-rests at rec.back (999500) so no change is fronted.
    cfg.rest.max_new_per_pass = 1
    await desk.tick()
    assert.deepEqual(calls.filter((c) => c[0] === 'order_rest').map((c) => c[1].amount), ['999500'])
  } finally { globalThis.fetch = realFetch }
})

test('a pass refreshes an order whose batch coin nears expiry before the library plain refresh cancels it', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'rest-coin-expiry-'))
  const now = Math.floor(Date.now() / 1000)
  writeFileSync(join(dir, 'rest-orders.json'), JSON.stringify([
    { slot: `${G}:${W}#0`, rested_by: 'r0', order: 'o0', offer_id: 'f0', amount: '1000000', rate_num: '1', rate_den: '1', at: now - 22 * 86400 },
  ]))
  const calls = []
  const logs = []
  const cmd = async (name, args) => {
    calls.push([name, args])
    if (name === 'info') return { server: 'http://op', operator: 'k', server_info: { depth_limit: 5, fills: { order_margin_seconds: 21600, refresh_keeps_order: true } } }
    if (name === 'order_resting') return {
      orders: [{ rested_by: 'r0', order: 'o0', state: 'published' }],
      others: [{ order: 'o0', state: 'resting', hops: 0, value: '1000000', coin: 'c0', asset: G, expiry: now + 5 * 86400 + 3600,
        terms: { asset_b: W, rate_num: '1', rate_den: '1', min_lot: '10000', expiry: now + 20 * 86400 } }],
    }
    if (name === 'order_refresh_resting_quote') return { coin: 'c0', fee: { amount: '0' }, change: '0' }
    if (name === 'order_refresh_resting') return { state: 'refreshing' }
    return {}
  }
  const realFetch = globalThis.fetch
  globalThis.fetch = async (url) => new Response(JSON.stringify(String(url).includes('/ticker') ? { best_bid: 0 } : { offers: [] }))
  try {
    const cfg = { store_dir: dir, rest: { relay: 'http://relay', interval_seconds: 0, max_new_per_pass: 0,
      pairs: [{ give: G, want: W, rate_num: '1', rate_den: '1', ladder: { levels: 1, first: '1000000' } }] } }
    const desk = await restDesk({ cfg, cmd, log: (...a) => logs.push(a.join(' ')), liveRates: () => new Map(), spendable: async () => new Map([[G, 10n ** 9n]]) })
    await desk.tick()
    assert.ok(calls.some((c) => c[0] === 'order_refresh_resting'), 'order is refreshed keeping its id')
    assert.ok(!calls.some((c) => c[0] === 'order_cancel_resting'), 'order is not cancelled')
    assert.ok(logs.some((l) => l.includes('nears expiry')), 'refresh reason names coin expiry')
  } finally { globalThis.fetch = realFetch }
})

test('pending refresh funding reservation persists across restart and respects participation_status', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'rest-refresh-persist-'))
  const now = Math.floor(Date.now() / 1000)
  writeFileSync(join(dir, 'rest-orders.json'), JSON.stringify([
    { slot: `${G}:${W}#0`, rested_by: 'r0', order: 'o0', offer_id: 'f0', amount: '600', rate_num: '1', rate_den: '1', at: now },
  ]))
  let refreshState = 'resting'
  let partStatus = 'pending'
  const restedAll = []
  const makeCmd = () => async (name, args) => {
    if (name === 'info') return { server: 'http://op', operator: 'k', server_info: { assets: [{ asset: G, fundable: '1000' }], fills: { refresh_keeps_order: true } } }
    if (name === 'order_resting') return { orders: [{ rested_by: 'r0', order: 'o0', state: refreshState === 'refreshing' ? 'refreshing' : 'published' }],
      others: [{ order: 'o0', state: refreshState, hops: 0, value: '600', coin: 'c0', asset: G, expiry: now + 400000,
        terms: { asset_b: W, rate_num: '1', rate_den: '1', min_lot: '10', expiry: now + 20 * 86400 } }] }
    if (name === 'order_refresh_resting_quote') return { coin: 'c0', fee: { amount: '0' }, change: '0' }
    if (name === 'order_refresh_resting') { refreshState = 'refreshing'; return { state: 'refreshing', participation: 'p_ref' } }
    if (name === 'order_rest_quote') return { fee: { amount: '0' }, gives: ['c1'], change: '0' }
    if (name === 'order_rest') { restedAll.push(args.amount); return { order: 'r_new_' + restedAll.length } }
    return {}
  }
  const realFetch = globalThis.fetch
  globalThis.fetch = async (url) => {
    const u = String(url)
    if (u.includes('/v1/participation_status')) return new Response(JSON.stringify({ state: partStatus }))
    return new Response(JSON.stringify(u.includes('/ticker') ? { best_bid: 0 } : { offers: [] }))
  }
  try {
    const cfg = { store_dir: dir, rest: { relay: 'http://relay', interval_seconds: 0, max_new_per_pass: 6,
      pairs: [{ give: G, want: W, rate_num: '1', rate_den: '1', ladder: { levels: 2, growth: 1, first: '600' } }] } }
    // Pass 1: refreshes o0 (600 of 1000 fundable), leaving 400 -> level #1 (600) must wait.
    const desk1 = await restDesk({ cfg, cmd: makeCmd(), log: () => {}, liveRates: () => new Map(), spendable: async () => new Map([[G, 5000n]]) })
    await desk1.tick()
    assert.deepEqual(restedAll, [], 'level 1 does not overcommit in pass 1')
    // Restart desk with unchanged fundable=1000 and participation still pending -> must still hold 600 reservation.
    const desk2 = await restDesk({ cfg, cmd: makeCmd(), log: () => {}, liveRates: () => new Map(), spendable: async () => new Map([[G, 5000n]]) })
    await desk2.tick()
    assert.deepEqual(restedAll, [], 'after restart, pending refresh still reserves 600 so level 1 waits')
    // Once operator marks refresh participation `issued` (already deducted from fundable), level 1 fits in remaining 1000.
    partStatus = 'issued'
    await desk2.tick()
    assert.deepEqual(restedAll, ['600'], 'issued refresh is no longer double-counted against fundable')
  } finally { globalThis.fetch = realFetch }
})

test('refresh checks fundable room and stale rate before submitting, and a crash mid-pass preserves earlier rests', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'rest-refresh-gates-'))
  const now = Math.floor(Date.now() / 1000)
  writeFileSync(join(dir, 'rest-orders.json'), JSON.stringify([
    { slot: `${G}:${W}#0`, rested_by: 'r0', order: 'o0', offer_id: 'f0', amount: '600', rate_num: '1', rate_den: '1', at: now },
    { slot: `${G}:${W}#1`, rested_by: 'r1', order: 'o1', offer_id: 'f1', amount: '600', rate_num: '1', rate_den: '1', at: now },
  ]))
  let staleFlag = true
  const refreshed = []
  const cmd = async (name, args) => {
    if (name === 'info') return { server: 'http://op', operator: 'k', server_info: {
      assets: [{ asset: G, fundable: '800', rate: { stale: staleFlag } }], fills: { refresh_keeps_order: true } } }
    if (name === 'order_resting') return { orders: [], others: [
      { order: 'o0', state: 'resting', hops: 0, value: '600', coin: 'c0', asset: G, expiry: now + 400000, terms: { asset_b: W, rate_num: '1', rate_den: '1', min_lot: '10', expiry: now + 20 * 86400 } },
      { order: 'o1', state: 'resting', hops: 0, value: '600', coin: 'c1', asset: G, expiry: now + 400000, terms: { asset_b: W, rate_num: '1', rate_den: '1', min_lot: '10', expiry: now + 20 * 86400 } },
    ] }
    if (name === 'order_refresh_resting_quote') return { coin: 'c', fee: { amount: '0' }, change: '0' }
    if (name === 'order_refresh_resting') { refreshed.push(args.order); return { state: 'refreshing', participation: 'p_' + args.order } }
    return {}
  }
  const realFetch = globalThis.fetch
  globalThis.fetch = async (url) => new Response(JSON.stringify(String(url).includes('/ticker') ? { best_bid: 0 } : { offers: [] }))
  try {
    const cfg = { store_dir: dir, rest: { relay: 'http://relay', interval_seconds: 0, max_new_per_pass: 0,
      pairs: [{ give: G, want: W, rate_num: '1', rate_den: '1', ladder: { levels: 2, growth: 1, first: '600' } }] } }
    const desk = await restDesk({ cfg, cmd, log: () => {}, liveRates: () => new Map(), spendable: async () => new Map([[G, 5000n]]) })
    await desk.tick()
    assert.deepEqual(refreshed, [], 'stale rate blocks refreshes')
    staleFlag = false
    await desk.tick()
    assert.deepEqual(refreshed, ['o0'], 'only o0 fits in fundable=800; o1 waits instead of overcommitting')
  } finally { globalThis.fetch = realFetch }
})

test('a failed replacement preserves its returned-coin hint past 24h, and write-ahead save failure aborts BEFORE submitting the next order', async () => {
  const { mkdirSync, rmdirSync, readFileSync } = await import('node:fs')
  const dir = mkdtempSync(join(tmpdir(), 'rest-replaces-crash-'))
  const tmpBlocker = join(dir, 'rest-orders.json.tmp')
  const now = Math.floor(Date.now() / 1000)
  // Slot #0 was repriced >24h ago with back=999500; its replacement r1 is still referenced, then ends not_rested.
  writeFileSync(join(dir, 'rest-orders.json'), JSON.stringify([
    { slot: `${G}:${W}#0`, rested_by: 'r0', order: 'o0', offer_id: 'f0', amount: '1000000', rate_num: '1', rate_den: '1', at: now - 90000, done: 'repriced', done_at: now - 90000, back: '999500', reused: true },
    { slot: `${G}:${W}#0`, rested_by: 'r1', order: null, offer_id: 'f1', amount: '999500', rate_num: '1', rate_den: '1', at: now - 900, replaces: 'r0' },
  ]))
  let restCalls = 0
  let quoteCalls = 0
  const cmd = async (name) => {
    if (name === 'info') return { server: 'http://op', operator: 'k', server_info: { assets: [{ asset: G, fundable: '3000000' }] } }
    if (name === 'order_resting') return { orders: [{ rested_by: 'r1', state: 'not_rested', note: 'void' }], others: [] }
    if (name === 'order_rest_quote') {
      quoteCalls++
      // Create a directory at rest-orders.json.tmp before level #2's write-ahead save:
      // deterministic EISDIR across root/non-root and platforms.
      if (quoteCalls === 2) mkdirSync(tmpBlocker)
      return { fee: { amount: '0' }, gives: ['c'], change: '0' }
    }
    if (name === 'order_rest') {
      restCalls++
      return { order: 'r_ok_' + restCalls }
    }
    return {}
  }
  const realFetch = globalThis.fetch
  globalThis.fetch = async (url) => new Response(JSON.stringify(String(url).includes('/ticker') ? { best_bid: 0 } : { offers: [] }))
  try {
    const cfg = { store_dir: dir, rest: { relay: 'http://relay', interval_seconds: 0, max_new_per_pass: 6,
      pairs: [{ give: G, want: W, rate_num: '1', rate_den: '1', ladder: { levels: 4, growth: 1, first: '1000000' } }] } }
    const desk = await restDesk({ cfg, cmd, log: () => {}, liveRates: () => new Map(), spendable: async () => new Map([[G, 10n ** 9n]]) })
    await assert.rejects(() => desk.tick(), /EISDIR/, 'write-ahead save failure aborts tick deterministically')
    rmdirSync(tmpBlocker)
    // Level #2's write-ahead save failed BEFORE order_rest was called: only level #1 was submitted!
    assert.equal(restCalls, 1, 'order_rest was never called when write-ahead persistence failed')
    const onDisk = JSON.parse(readFileSync(join(dir, 'rest-orders.json'), 'utf8'))
    const r0 = onDisk.find((x) => x.rested_by === 'r0')
    assert.ok(r0, 'predecessor >24h old was preserved on disk')
    assert.equal(r0.reused, undefined, 'failed replacement released r0.reused on disk')
    assert.ok(r0.done_at >= now, 'predecessor done_at refreshed on disk')
    assert.ok(onDisk.some((x) => x.slot === `${G}:${W}#1` && x.rested_by === 'r_ok_1'), 'level 1 was durably saved before level 2 aborted')
  } finally { try { rmdirSync(tmpBlocker) } catch {}; globalThis.fetch = realFetch }
})

test('an interrupted pre-submit intent adopts the untracked participation on restart instead of submitting a duplicate', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'rest-adopt-intent-'))
  const now = Math.floor(Date.now() / 1000)
  // Crash happened right after order_rest succeeded and before post-submit save: intent is on disk with submitting: true.
  writeFileSync(join(dir, 'rest-orders.json'), JSON.stringify([
    { slot: `${G}:${W}#0`, rested_by: null, order: null, offer_id: 'f0', amount: '1000000', fronted: '1000000', part_state: 'pending', submitting: true, rate_num: '1', rate_den: '1', at: now - 10 },
  ]))
  const rested = []
  const cmd = async (name, args) => {
    if (name === 'info') return { server: 'http://op', operator: 'k', server_info: {} }
    if (name === 'order_resting') return { orders: [{ rested_by: 'p_orphan', state: 'participating', amount: '1000000' }], others: [] }
    if (name === 'order_rest') { rested.push(args); return { order: 'r_dup' } }
    return {}
  }
  const realFetch = globalThis.fetch
  globalThis.fetch = async (url) => new Response(JSON.stringify(String(url).includes('/ticker') ? { best_bid: 0 } : { offers: [] }))
  try {
    const cfg = { store_dir: dir, rest: { relay: 'http://relay', interval_seconds: 0, max_new_per_pass: 6,
      pairs: [{ give: G, want: W, rate_num: '1', rate_den: '1', ladder: { levels: 1, first: '1000000' } }] } }
    const desk = await restDesk({ cfg, cmd, log: () => {}, liveRates: () => new Map(), spendable: async () => new Map([[G, 10n ** 9n]]) })
    await desk.tick()
    assert.deepEqual(rested, [], 'adopted intent prevents duplicate submission')
    const rec = desk.records().find((x) => x.slot === `${G}:${W}#0`)
    assert.equal(rec.rested_by, 'p_orphan')
    assert.equal(rec.submitting, undefined)
  } finally { globalThis.fetch = realFetch }
})

test('status timeout, intermediate state, failed info re-read, and false recovery logs all stay conservative', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'rest-conservative-'))
  const now = Math.floor(Date.now() / 1000)
  writeFileSync(join(dir, 'rest-orders.json'), JSON.stringify([
    { slot: `${G}:${W}#0`, rested_by: 'p_slow', order: null, offer_id: 'f0', amount: '600', fronted: '600', rate_num: '1', rate_den: '1', at: now - 3600 },
  ]))
  const rested = []
  let infoCalls = 0
  let failSecondInfo = false
  let sawStatus = false
  let statusMode = 'timeout'
  const logs = []
  const cmd = async (name, args) => {
    if (name === 'info') {
      infoCalls++
      if (failSecondInfo && infoCalls === 2) throw new Error('info unavailable')
      const f = statusMode === 'race_issued' && sawStatus ? '400' : '1000'
      return { server: 'http://op', operator: 'k', server_info: { assets: [{ asset: G, fundable: f }], fills: { refresh_keeps_order: true } } }
    }
    if (name === 'order_resting') return { orders: [{ rested_by: 'p_slow', state: 'participating' }], others: [] }
    if (name === 'order_rest_quote') return { fee: { amount: '0' }, gives: ['c'], change: '0' }
    if (name === 'order_rest') { rested.push(args.amount); return { order: 'r_' + rested.length } }
    return {}
  }
  const realFetch = globalThis.fetch
  globalThis.fetch = async (url) => {
    const u = String(url)
    if (u.includes('/v1/participation_status')) {
      sawStatus = true
      if (statusMode === 'timeout') throw new Error('timed out')
      if (statusMode === 'submitting') return new Response(JSON.stringify({ state: 'submitting' }))
      if (statusMode === 'race_issued') return new Response(JSON.stringify({ state: 'issued' }))
      return new Response(JSON.stringify({ state: 'pending' }))
    }
    return new Response(JSON.stringify(u.includes('/ticker') ? { best_bid: 0 } : { offers: [] }))
  }
  try {
    const cfg = { store_dir: dir, rest: { relay: 'http://relay', interval_seconds: 0, max_new_per_pass: 6,
      pairs: [{ give: G, want: W, rate_num: '1', rate_den: '1', ladder: { levels: 2, growth: 1, first: '600' } }] } }
    // First test: failed second info read after seeing `issued` on bootstrap pass must NOT release reservation against stale 1000!
    statusMode = 'race_issued'; failSecondInfo = true; infoCalls = 0; sawStatus = false
    const deskBoot = await restDesk({ cfg, cmd, log: () => {}, liveRates: () => new Map(), spendable: async () => new Map([[G, 10n ** 9n]]) })
    await deskBoot.tick()
    assert.deepEqual(rested, [], 'failed info re-read keeps reservation conservative')
    // Second test: intermediate `submitting` state keeps reservation.
    failSecondInfo = false; statusMode = 'submitting'; infoCalls = 0; sawStatus = false
    const deskSub = await restDesk({ cfg, cmd, log: () => {}, liveRates: () => new Map(), spendable: async () => new Map([[G, 10n ** 9n]]) })
    await deskSub.tick()
    assert.deepEqual(rested, [], 'submitting state stays conservatively reserved')
    // Third test: timeout, false recovery guard, and post-status info read after issued.
    statusMode = 'timeout'; infoCalls = 0; sawStatus = false
    const desk = await restDesk({ cfg, cmd, log: (...a) => logs.push(a.join(' ')), liveRates: () => new Map(), spendable: async () => new Map([[G, 10n ** 9n]]) })
    await desk.tick()
    assert.deepEqual(rested, [], 'status timeout does not release pending reservation')
    assert.ok(logs.some((l) => l.includes('waits for operator funding')))
    cfg.rest.max_new_per_pass = 0
    await desk.tick()
    assert.ok(!logs.some((l) => l.includes('open again')), 'hitting max_new_per_pass does not emit false recovery')
    cfg.rest.max_new_per_pass = 6
    statusMode = 'race_issued'; infoCalls = 0; sawStatus = false
    await desk.tick()
    assert.equal(infoCalls, 1, 'warmed desk reads info once, strictly after status resolution')
    assert.deepEqual(rested, [], 'fresh info (fundable=400) read after status prevents overcommitting 600')
  } finally { globalThis.fetch = realFetch }
})

test('fetchParticipationStates enforces concurrency, real AbortSignal timeout/budget, and round-robin rotation', async () => {
  const realFetch = globalThis.fetch
  // Keep Node's event loop alive while AbortSignal.timeout fires on the mocked hanging fetch.
  const keepAlive = setTimeout(() => {}, 1000)
  let active = 0, peak = 0
  globalThis.fetch = async (url, init) => {
    const pid = JSON.parse(init.body).participation_id
    active++
    if (active > peak) peak = active
    try {
      if (pid.startsWith('hang')) {
        await new Promise((_, reject) => {
          if (init.signal.aborted) return reject(init.signal.reason || new Error('aborted'))
          init.signal.addEventListener('abort', () => reject(init.signal.reason || new Error('aborted')), { once: true })
        })
      }
      return new Response(JSON.stringify({ state: 'pending' }))
    } finally { active-- }
  }
  try {
    const pids = ['hang1', 'hang2', 'hang3', 'fast1']
    const r1 = await fetchParticipationStates('http://op', pids, { concurrency: 2, budgetMs: 60, reqTimeoutMs: 40, startOffset: 0 })
    assert.ok(peak <= 2, 'concurrency bounded to 2')
    assert.equal(r1.states.get('hang1'), null, 'aborted hang returns null')
    const r2 = await fetchParticipationStates('http://op', pids, { concurrency: 2, budgetMs: 60, reqTimeoutMs: 40, startOffset: 3 })
    assert.equal(r2.states.get('fast1'), 'pending', 'rotation reaches fast1 without starvation')
  } finally { clearTimeout(keepAlive); globalThis.fetch = realFetch }
})

test('refresh reconciliation: lagging resting, released with lagging cancelled, authoritative lost, coin advancement, and deferred refresh listing', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'rest-refresh-lifecycle-'))
  const now = Math.floor(Date.now() / 1000)
  writeFileSync(join(dir, 'rest-orders.json'), JSON.stringify([
    { slot: `${G}:${W}#0`, rested_by: 'r0', order: 'o0', offer_id: 'f0', amount: '600', rate_num: '1', rate_den: '1', at: now,
      refresh_pid: 'p_ref', refresh_fronted: '600', refresh_at: now - 30, refresh_coin: 'c0', refresh_part_state: 'pending' },
  ]))
  let servedState = 'resting'
  let servedCoin = 'c0'
  let partStatus = 'pending'
  let fundable = '1000'
  const refreshed = [], rested = [], posted = []
  const cmd = async (name, args) => {
    if (name === 'info') return { server: 'http://op', operator: 'k', server_info: { assets: [{ asset: G, fundable }], fills: { refresh_keeps_order: true } } }
    if (name === 'order_resting') return { orders: [{ rested_by: 'r0', order: 'o0', state: 'published' }],
      others: [{ order: 'o0', state: servedState, hops: 0, value: '600', coin: servedCoin, asset: G, exit_coin: 'c0_exit', expiry: now + 400000,
        terms: { asset_b: W, rate_num: '1', rate_den: '1', min_lot: '10', maker: 'ff'.repeat(32), refund_key: '11'.repeat(32), expiry: now + 20 * 86400 } }] }
    if (name === 'order_refresh_resting_quote') return { coin: servedCoin, fee: { amount: '0' }, change: '0' }
    if (name === 'order_refresh_resting') { refreshed.push(args.order); return { participation: 'p_ref2' } }
    if (name === 'order_rest_quote') return { fee: { amount: '0' }, gives: ['c'], change: '0' }
    if (name === 'order_rest') { rested.push(args.amount); return { order: 'r1' } }
    return {}
  }
  const realFetch = globalThis.fetch
  globalThis.fetch = async (url, init) => {
    const u = String(url)
    if (u.includes('/v1/participation_status')) {
      if (partStatus === 'error') throw new Error('down')
      return new Response(JSON.stringify({ state: partStatus }))
    }
    if (init && init.method === 'POST' && u.includes('/v1/offers')) { posted.push(u); return new Response(JSON.stringify({ ok: true })) }
    return new Response(JSON.stringify(u.includes('/ticker') ? { best_bid: 0 } : { offers: [] }))
  }
  try {
    const cfg = { store_dir: dir, rest: { relay: 'http://relay', interval_seconds: 0, max_new_per_pass: 6,
      pairs: [{ give: G, want: W, rate_num: '1', rate_den: '1', ladder: { levels: 2, growth: 1, first: '600' } }] } }
    const desk = await restDesk({ cfg, cmd, log: () => {}, liveRates: () => new Map(), spendable: async () => new Map([[G, 5000n]]) })
    // 1) Lagging resting view with pending refresh_pid: no duplicate refresh, 600 stays reserved.
    await desk.tick()
    assert.deepEqual(refreshed, [])
    assert.deepEqual(rested, [])
    // 2) Participation becomes `released` while operator still shows old coin `resting` OR transiently `cancelled`: must NOT duplicate-refresh or cancel!
    partStatus = 'released'; servedState = 'resting'; fundable = '400'
    await desk.tick()
    assert.deepEqual(refreshed, [], 'released refresh still showing old resting coin does not submit a duplicate refresh')
    servedState = 'cancelled'
    await desk.tick()
    assert.equal(desk.records().find((x) => x.order === 'o0').done, undefined, 'released refresh with lagging cancelled stays in flight')
    assert.equal(desk.records().filter((x) => x.slot === `${G}:${W}#0`).length, 1, 'no duplicate replacement for slot #0 during released refresh publish lag')
    assert.deepEqual(rested, [], 'no overcommitment against fundable=400')
    // 3) Coin advances to c1 (refresh published) with fundable=400 (< 600): refresh metadata cleared, new refresh deferred, AND relay listing still posted!
    servedState = 'resting'; servedCoin = 'c1'
    await desk.tick()
    const r0 = desk.records().find((x) => x.order === 'o0')
    assert.equal(r0.refresh_pid, undefined, 'coin advancement clears refresh metadata')
    assert.equal(r0.posted_coin, 'c1', 'deferred refresh still posts valid relay listing')
    assert.ok(posted.length >= 1)
    // 4) Authoritative terminal `lost` with unavailable status endpoint must NOT stay hidden by a persisted refresh_pid!
    r0.refresh_pid = 'p_lost'; r0.refresh_coin = 'c1'; r0.refresh_part_state = 'pending'; r0.refresh_at = now
    servedState = 'lost'; partStatus = 'error'
    await desk.tick()
    assert.equal(r0.done, 'lost', 'authoritative lost overrides persisted refresh_pid even when status endpoint is down')
  } finally { globalThis.fetch = realFetch }
})

test('concurrent tick calls are serialized, locked change is deducted from spendable, and failed relay cancel is retried', async () => {
  const { readFileSync } = await import('node:fs')
  const dir = mkdtempSync(join(tmpdir(), 'rest-concurrency-cancel-'))
  const now = Math.floor(Date.now() / 1000)
  writeFileSync(join(dir, 'rest-orders.json'), JSON.stringify([
    { slot: `${G}:${W}#0`, rested_by: 'r0', order: 'o0', offer_id: 'f0', amount: '1000000', rate_num: '1', rate_den: '1', at: now - 8 * 86400 },
  ]))
  let cancelAttempts = 0
  let savedBeforeRelay = null
  const rested = []
  const cmd = async (name, args) => {
    if (name === 'info') return { server: 'http://op', operator: 'k', server_info: { fills: { order_margin_seconds: 21600 } } }
    if (name === 'order_resting') return { orders: [{ rested_by: 'r0', order: 'o0', state: 'published' }],
      others: [{ order: 'o0', state: 'resting', hops: 0, value: '1000000', coin: 'c0', asset: G, expiry: now + 20 * 86400,
        terms: { asset_b: W, rate_num: '1', rate_den: '1', min_lot: '10000', expiry: now + 21600 + 300 } }] }
    if (name === 'order_cancel_resting_quote') return { coin: 'c0', gets: { amount: '999500' } }
    if (name === 'order_cancel_resting') return {}
    // Quote locks 400000 change beside 999500 order -> total 1399500 locked out of 1500000 spendable, so level #1 (1000000) cannot fit!
    if (name === 'order_rest_quote') return { fee: { amount: '0' }, gives: ['c_big'], change: '400000' }
    if (name === 'order_rest') { rested.push(args.amount); return { order: 'r_new_' + rested.length } }
    return {}
  }
  const realFetch = globalThis.fetch
  globalThis.fetch = async (url, init) => {
    const u = String(url)
    if (init && init.method === 'POST' && u.includes('cancel')) {
      cancelAttempts++
      if (cancelAttempts === 1) {
        savedBeforeRelay = JSON.parse(readFileSync(join(dir, 'rest-orders.json'), 'utf8'))
        return new Response('unknown internal error', { status: 500 })
      }
      return new Response(JSON.stringify({ ok: true }))
    }
    if (u.includes('/v1/offers')) return new Response(JSON.stringify({ offers: [{ offer_id: 'f0' }] }))
    return new Response(JSON.stringify(u.includes('/ticker') ? { best_bid: 0 } : { offers: [] }))
  }
  try {
    const cfg = { store_dir: dir, rest: { relay: 'http://relay', interval_seconds: 0, max_new_per_pass: 6,
      pairs: [{ give: G, want: W, rate_num: '1', rate_den: '1', ladder: { levels: 2, growth: 1, first: '1000000' } }] } }
    const desk = await restDesk({ cfg, cmd, log: () => {}, liveRates: () => new Map(), spendable: async () => new Map([[G, 1500000n]]) })
    // Launch two overlapping tick() calls concurrently: mutual exclusion runs only one.
    await Promise.all([desk.tick(), desk.tick()])
    assert.ok(savedBeforeRelay, 'relay cancel ran')
    const beforeRec = savedBeforeRelay.find((r) => r.order === 'o0')
    assert.equal(beforeRec.done, 'expired')
    assert.equal(beforeRec.back, '999500')
    assert.equal(beforeRec.relay_cancel_pending, true)
    assert.deepEqual(rested, ['999500'], 'locked change (400000) deducted from spendable prevented level 1 and concurrent tick did not double-submit')
    assert.equal(desk.records().find((r) => r.order === 'o0').relay_cancel_pending, true, 'failed relay cancel stays pending for retry')
    // Next pass retries the pending relay cancel and clears the flag.
    await desk.tick()
    assert.equal(cancelAttempts, 2, 'relay cancel retried on next pass')
    assert.equal(desk.records().find((r) => r.order === 'o0').relay_cancel_pending, undefined, 'pending flag cleared after retry succeeds')
  } finally { globalThis.fetch = realFetch }
})

test('deferred refresh of a stale order does not relist it, cancel intent recovers on restart, and funding recovery logs once rested', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'rest-recovery-edge-'))
  const now = Math.floor(Date.now() / 1000)
  // o0 is at depth limit AND off-price (wantsCancel=true, refresh deferred for low fundable): must NOT relist!
  // o1 had a write-ahead cancel_pending when the process crashed right after operator accepted cancel.
  writeFileSync(join(dir, 'rest-orders.json'), JSON.stringify([
    { slot: `${G}:${W}#0`, rested_by: 'r0', order: 'o0', offer_id: 'f0', amount: '1000', rate_num: '1200', rate_den: '1000', at: now },
    { slot: `${G}:${W}#1`, rested_by: 'r1', order: 'o1', offer_id: 'f1', amount: '1000', rate_num: '1000', rate_den: '1000', at: now,
      cancel_pending: { done: 'repriced', back: '999500' } },
  ]))
  let fundable = '100'
  const posted = [], logs = []
  const cmd = async (name) => {
    if (name === 'info') return { server: 'http://op', operator: 'k', server_info: {
      depth_limit: 5, assets: [{ asset: G, fundable }], fills: { refresh_keeps_order: true } } }
    if (name === 'order_resting') return { orders: [], others: [
      { order: 'o0', state: 'resting', hops: 5, value: '1000', coin: 'c0', asset: G, expiry: now + 20 * 86400,
        terms: { asset_b: W, rate_num: '1200', rate_den: '1000', min_lot: '10', maker: 'ff'.repeat(32), refund_key: '11'.repeat(32), expiry: now + 5 * 86400 } },
      { order: 'o1', state: 'cancelled', hops: 0, value: '1000', coin: 'c1', asset: G },
    ] }
    if (name === 'order_rest_quote') return { fee: { amount: '0' }, gives: ['c'], change: '0' }
    if (name === 'order_rest') return { order: 'r_recovered' }
    return {}
  }
  const realFetch = globalThis.fetch
  globalThis.fetch = async (url, init) => {
    const u = String(url)
    if (init && init.method === 'POST' && u.includes('/v1/offers')) { posted.push(u); return new Response(JSON.stringify({ ok: true })) }
    return new Response(JSON.stringify(u.includes('/ticker') ? { best_bid: 0 } : { offers: [] }))
  }
  try {
    const cfg = { store_dir: dir, prices: { spread_bps: 0 }, rest: { relay: 'http://relay', interval_seconds: 0, reprice_bps: 300, max_new_per_pass: 6,
      pairs: [{ give: G, want: W, price: true, ladder: { levels: 2, growth: 1, first: '1000' } }] } }
    const rates = new Map([[`${G}:${W}`, { rate_num: '1000', rate_den: '1000' }]])
    const desk = await restDesk({ cfg, cmd, log: (...a) => logs.push(a.join(' ')), liveRates: () => rates, spendable: async () => new Map([[G, 10n ** 9n]]) })
    await desk.tick()
    assert.deepEqual(posted, [], 'off-price order with deferred refresh is NOT relisted on the relay')
    const r1 = desk.records().find((x) => x.order === 'o1')
    assert.equal(r1.done, 'repriced', 'cancel_pending recovered repriced state on restart')
    assert.equal(r1.back, '999500', 'cancel_pending recovered returned-coin hint on restart')
    assert.equal(r1.relay_cancel_pending, true, 'cancel_pending queued relay cleanup on restart')
    assert.ok(logs.some((l) => l.includes('waits for operator funding')))
    // Funding returns with exact room for o0 refresh (1000) and level 1 rest (999500), dropping remaining room to 500 (< 1000).
    fundable = '1001000'
    await desk.tick()
    assert.ok(logs.some((l) => l.includes('funding room open again')), 'funding recovery logs cleanly after waited asset succeeds')
  } finally { globalThis.fetch = realFetch }
})

test('ambiguous rest and refresh errors reserve room, prevent overlapping equal-sized adoption, skip stale relist, and signal changed', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'rest-ambiguous-'))
  const W2 = 'cc'.repeat(32)
  const now = Math.floor(Date.now() / 1000)
  // Part A: ambiguous rest timeout on pair 1 must stop pair 2 from submitting a second equal-sized ambiguous intent,
  // return changed=true so holdings are reread, and adopt the accepted participation on the right slot next pass.
  const mineOrders = []
  const restCalls = []
  const cmdRest = async (name, args) => {
    if (name === 'info') return { server: 'http://op', operator: 'k', server_info: { assets: [{ asset: G, fundable: '2000000' }] } }
    if (name === 'order_resting') return { orders: mineOrders.slice(), others: [] }
    if (name === 'order_rest_quote') return { fee: { amount: '0' }, gives: ['c'], change: '0' }
    if (name === 'order_rest') {
      restCalls.push(args.want)
      if (restCalls.length === 1) {
        mineOrders.push({ rested_by: 'pid_w1', state: 'participating', amount: args.amount })
        throw new Error('timeout')
      }
      return { order: 'pid_w2' }
    }
    return {}
  }
  const realFetch = globalThis.fetch
  globalThis.fetch = async (url) => new Response(JSON.stringify(String(url).includes('/ticker') ? { best_bid: 0 } : { offers: [] }))
  try {
    const cfg = { store_dir: dir, rest: { relay: 'http://relay', interval_seconds: 0, max_new_per_pass: 6,
      pairs: [
        { give: G, want: W, rate_num: '1', rate_den: '1', ladder: { levels: 1, first: '1000000' } },
        { give: G, want: W2, rate_num: '1', rate_den: '1', ladder: { levels: 1, first: '1000000' } },
      ] } }
    const desk = await restDesk({ cfg, cmd: cmdRest, log: () => {}, liveRates: () => new Map(), spendable: async () => new Map([[G, 10n ** 9n]]) })
    const changed1 = await desk.tick()
    assert.equal(changed1, true, 'ambiguous rest failure returns changed=true so maker rereads holdings')
    assert.deepEqual(restCalls, [W], 'second pair paused while first ambiguous intent awaits reconciliation')
    await desk.tick()
    assert.equal(desk.records().find((x) => x.slot === `${G}:${W}#0`).rested_by, 'pid_w1', 'first slot adopted its own participation')
    assert.equal(desk.records().find((x) => x.slot === `${G}:${W2}#0`).rested_by, 'pid_w2', 'second slot rested cleanly once first reconciled')

    // Part B: ambiguous refresh timeout reserves funding in the same pass, skips relisting old coin, and returns changed=true.
    const dir2 = mkdtempSync(join(tmpdir(), 'rest-ambiguous-ref-'))
    writeFileSync(join(dir2, 'rest-orders.json'), JSON.stringify([
      { slot: `${G}:${W}#0`, rested_by: 'r0', order: 'o0', offer_id: 'f0', amount: '600', rate_num: '1', rate_den: '1', at: now },
    ]))
    const posted = [], rested2 = []
    globalThis.fetch = async (url, init) => {
      const u = String(url)
      if (init && init.method === 'POST' && u.includes('/v1/offers')) { posted.push(u); return new Response(JSON.stringify({ ok: true })) }
      return new Response(JSON.stringify(u.includes('/ticker') ? { best_bid: 0 } : { offers: [] }))
    }
    const cmdRef = async (name, args) => {
      if (name === 'info') return { server: 'http://op', operator: 'k', server_info: { assets: [{ asset: G, fundable: '1000' }], fills: { refresh_keeps_order: true } } }
      if (name === 'order_resting') return { orders: [{ rested_by: 'r0', order: 'o0', state: 'published' }],
        others: [{ order: 'o0', state: 'resting', hops: 0, value: '600', coin: 'c0', asset: G, expiry: now + 400000,
          terms: { asset_b: W, rate_num: '1', rate_den: '1', min_lot: '10', maker: 'ff'.repeat(32), refund_key: '11'.repeat(32), expiry: now + 20 * 86400 } }] }
      if (name === 'order_refresh_resting_quote') return { coin: 'c0', fee: { amount: '0' }, change: '0' }
      if (name === 'order_refresh_resting') throw new Error('timeout')
      if (name === 'order_rest_quote') return { fee: { amount: '0' }, gives: ['c1'], change: '0' }
      if (name === 'order_rest') { rested2.push(args.amount); return { order: 'r1' } }
      return {}
    }
    const cfg2 = { store_dir: dir2, rest: { relay: 'http://relay', interval_seconds: 0, max_new_per_pass: 6,
      pairs: [{ give: G, want: W, rate_num: '1', rate_den: '1', ladder: { levels: 2, growth: 1, first: '600' } }] } }
    const desk2 = await restDesk({ cfg: cfg2, cmd: cmdRef, log: () => {}, liveRates: () => new Map(), spendable: async () => new Map([[G, 5000n]]) })
    const changed2 = await desk2.tick()
    assert.equal(changed2, true, 'ambiguous refresh failure returns changed=true')
    assert.deepEqual(posted, [], 'ambiguous refresh failure does not relist the old coin')
    assert.deepEqual(rested2, [], 'ambiguous refresh failure reserves 600 of 1000 fundable during the same pass')
  } finally { globalThis.fetch = realFetch }
})

test('refresh release grace starts when released is first observed and refresh_coin records the quoted coin', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'rest-release-grace-'))
  const now = Math.floor(Date.now() / 1000)
  // Refresh was submitted 45 minutes ago (past 30-min REFRESH_PUBLISH_GRACE_S from submission),
  // and only just now transitions to `released` while operator still transiently shows `cancelled`.
  writeFileSync(join(dir, 'rest-orders.json'), JSON.stringify([
    { slot: `${G}:${W}#0`, rested_by: 'r0', order: 'o0', offer_id: 'f0', amount: '600', rate_num: '1', rate_den: '1', at: now - 3600,
      refresh_pid: 'p_slow_ref', refresh_fronted: '600', refresh_at: now - 2700, refresh_coin: 'c0', refresh_part_state: 'pending' },
    { slot: `${G}:${W}#1`, rested_by: 'r1', order: 'o1', offer_id: 'f1', amount: '600', rate_num: '1', rate_den: '1', at: now - 3600 },
  ]))
  const rested = []
  const cmd = async (name, args) => {
    if (name === 'info') return { server: 'http://op', operator: 'k', server_info: { fills: { refresh_keeps_order: true } } }
    if (name === 'order_resting') return { orders: [], others: [
      { order: 'o0', state: 'cancelled', hops: 0, value: '600', coin: 'c0', asset: G },
      // o1 snapshot had coin c1_old, while quote returns c1_partfill (simulating partial fill between reads).
      { order: 'o1', state: 'resting', hops: 0, value: '600', coin: 'c1_old', asset: G, expiry: now + 400000,
        terms: { asset_b: W, rate_num: '1', rate_den: '1', min_lot: '10', expiry: now + 20 * 86400 } },
    ] }
    if (name === 'order_refresh_resting_quote') return { coin: 'c1_partfill', fee: { amount: '0' }, change: '0' }
    if (name === 'order_refresh_resting') return { participation: 'p_o1_ref', answer_state: 'pending' }
    if (name === 'order_rest') { rested.push(args); return { order: 'r_dup' } }
    return {}
  }
  const realFetch = globalThis.fetch
  globalThis.fetch = async (url) => {
    const u = String(url)
    if (u.includes('/v1/participation_status')) return new Response(JSON.stringify({ state: 'released' }))
    return new Response(JSON.stringify(u.includes('/ticker') ? { best_bid: 0 } : { offers: [] }))
  }
  try {
    const cfg = { store_dir: dir, rest: { relay: 'http://relay', interval_seconds: 0, max_new_per_pass: 6,
      pairs: [{ give: G, want: W, rate_num: '1', rate_den: '1', ladder: { levels: 2, growth: 1, first: '600' } }] } }
    const desk = await restDesk({ cfg, cmd, log: () => {}, liveRates: () => new Map(), spendable: async () => new Map([[G, 5000n]]) })
    await desk.tick()
    const r0 = desk.records().find((x) => x.order === 'o0')
    assert.equal(r0.done, undefined, 'release grace starts at first observed release, not 45-min-old refresh_at')
    assert.ok(r0.refresh_released_at >= now, 'refresh_released_at persisted')
    assert.deepEqual(rested, [], 'no duplicate replacement submitted')
    const r1 = desk.records().find((x) => x.order === 'o1')
    assert.equal(r1.refresh_coin, 'c1_partfill', 'refresh_coin records the quoted coin rather than stale snapshot coin')
  } finally { globalThis.fetch = realFetch }
})
