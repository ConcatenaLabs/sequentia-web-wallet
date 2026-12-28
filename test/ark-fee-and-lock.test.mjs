// A board or a renewal the wallet makes by itself pays at most a share of the amount, a floor, and
// an absolute cap. A payment from the ark is sized on the wallet's own lock and the exit after it.
// A maker whose gone offer cost a respend is left out, and the trade comes back at once when no
// other maker prices it.
//   node --test test/ark-fee-and-lock.test.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import { arkConfig, arkFeeMost, arkFeeWithin, arkPayHold, renewalCosts, mountBtcArk, boardAmount, exitReserve, BOARD_FEERATE, fmtBtc, ARK_FEE_FLOOR_SATS, ARK_FEE_MOST_SATS, ARK_FEE_LIMIT, ARK_HTLC_SEND_MOST_BLOCKS, BTC_WORDS } from '../btc-ark.js'
import { installClaimLogging } from '../btc-ark/claim-logging.js'
import { createEngine } from '../user-trade.js'
import { decodeBolt11 } from '../bolt11.js'

const LNTB = 'lntb200u1p4wy0ptsp58klvvgcchzulj3kzftnj037meh8577j75uy903fsyfsupg2ld0sspp5u7vlrjpcpe8z952smk9zn6wefcsz55em92upm0lwsuf26e4hp3gsdq5v3snxgrrdpjkx6eqd9hqxqy9gcqcqz9c9qyysgqhy747ysgx623vxwyt83t875mje9s6kqn4j6flq8f24emqkwy7afhqpw92v23vewqxk8mxulxwg2cr86qyact8tks56v76tlzy45ps3gp87tptd'
const INFO = { network: 'testnet4', min_board_sat: '10000', max_vtxo_sat: '5000000', vtxo_exit_delta: 72, max_route_delay: 218 }
const X = 'aa'.repeat(32), Y = 'bb'.repeat(32)

function memoryStore () {
  const m = new Map()
  return { m, get: (k) => m.get(k) ?? null, set: (k, v) => { if (v == null) m.delete(k); else m.set(k, v) } }
}

function standIn (answers) {
  const asked = []
  const w = {
    onmessage: null,
    postMessage ({ id, op, args }) {
      asked.push({ op, ...(args.command ? { command: args.command, args: args.args } : {}) })
      let value, error
      try { value = op === 'open' ? true : answers[args.command](args.args) } catch (e) {
        error = { message: typeof e === 'string' ? e : (e && e.message) ? e.message : String(e) }
        if (e && typeof e === 'object' && e.refusal && typeof e.refusal === 'object') error.refusal = e.refusal
      }
      setTimeout(() => w.onmessage({ data: error ? { id, ok: false, error } : { id, ok: true, value } }), 0)
    },
    terminate () {},
  }
  return { w, asked }
}

function refreshMove (id, fee, { status = 'successful', inputs = ['v1'], outputs = ['v2'], at = null } = {}) {
  const m = { id, status, subsystem: { name: 'bark.round', kind: 'refresh' }, offchain_fee: fee, input_vtxos: inputs, output_vtxos: outputs }
  if (at) m.time = { created_at: at }
  return m
}

const coinsOf = (amount = '1000000', id = 'v1') => () => ({ coins: [{ id, amount: String(amount) }] })

// Open, then let the pass that open starts and one more both finish.
async function settled (ark) {
  await ark.open()
  await ark.renewDue()
  await new Promise((r) => setTimeout(r, 40))
  await ark.renewDue()
}

function mount (answers, store = memoryStore(), log = () => {}) {
  const { w, asked } = standIn({
    info: () => INFO,
    balance: () => ({ spendable: '1000', total: '1000' }),
    catch_up: () => ({ recovered: [], recovered_sat: '0', spent_elsewhere: [], failed: [], complete: true }),
    tower_plan: () => ({ deposit: [], withdraw: [], covered: [] }),
    exit_auto: () => ({ action: 'none', ark: 'answering' }),
    coins: coinsOf(),
    history: () => [],
    refresh: () => ({ refreshed: 0 }),
    schedule_refreshes: () => ({ scheduled: [] }),
    ...answers,
  })
  const ark = mountBtcArk({
    makeWorker: () => w, mnemonic: () => 'x', decode: decodeBolt11, log, store,
    config: arkConfig({ server: 'https://s', esplora: 'https://e', network: 'testnet4' }),
  })
  return { ark, asked, store }
}

test('a board or renewal fee stays within a share, a floor, and an absolute cap', () => {
  assert.deepEqual(ARK_FEE_LIMIT, { bps: 100, floor_sats: 1000, cap_sats: 100000 })
  assert.equal(arkFeeMost(1_000_000n), 10_000n)
  assert.equal(arkFeeMost('1000000'), 10_000n)
  // Upward rounding matches bark-wasm's `ceil(amount * bps / 10000)` to the sat.
  assert.equal(arkFeeMost(1_000_001n), 10_001n)
  assert.equal(arkFeeWithin(10_001n, 1_000_001n), true)
  assert.equal(arkFeeWithin(10_002n, 1_000_001n), false)
  assert.equal(arkFeeMost(100_001n), 1_001n)
  assert.equal(arkFeeWithin(1_001n, 100_001n), true)
  assert.equal(arkFeeWithin(1_002n, 100_001n), false)
  assert.equal(arkFeeMost(9_999_901n), 100_000n)
  // Below the share the floor applies: 0.05% of 5_000 sat is 50, and the floor is 1_000.
  assert.equal(arkFeeMost(5_000n), ARK_FEE_FLOOR_SATS)
  assert.equal(arkFeeWithin(1_000n, 5_000n), true)
  assert.equal(arkFeeWithin(1_001n, 5_000n), false)
  // Above the cap the share is cut: 1% of 20_000_000 sat is 200_000, and the cap is 100_000.
  assert.equal(arkFeeMost(20_000_000n), ARK_FEE_MOST_SATS)
  assert.equal(arkFeeWithin(100_000n, 20_000_000n), true)
  assert.equal(arkFeeWithin(100_001n, 20_000_000n), false)
  assert.equal(arkFeeWithin(330n, 1_000_000n), true)
  assert.equal(arkFeeWithin('10000', 1_000_000n), true)
  assert.equal(arkFeeWithin(10_001n, 1_000_000n), false)
  assert.equal(arkFeeWithin(990_000n, 1_000_000n), false)
  assert.equal(arkFeeWithin(0n, 1_000_000n), true)
  assert.equal(arkFeeWithin('0', 1_000_000n), true)
  assert.equal(arkFeeWithin(-1n, 1_000_000n), false)
  assert.equal(arkFeeWithin('-5', 1_000_000n), false)
  assert.equal(arkFeeWithin('nope', 1_000_000n), false)
  assert.equal(arkFeeWithin(null, 1_000_000n), false)
  assert.equal(arkFeeWithin(1n, null), false)
})

test('what a renewal cost is read from the wallet\'s own record, and a fee it cannot price is left out', () => {
  const coins = [{ id: 'v1', amount: '1000000' }, { id: 'v2', amount: '400000' }]
  const priced = renewalCosts([refreshMove('m1', '150')], { coins })
  assert.deepEqual(priced, [{ id: 'm1', fee: 150n, amount: 1_000_000n }])
  // The schedule names the amount when the coins are already spent.
  const scheduled = renewalCosts([refreshMove('m2', '400', { inputs: ['v2', 'v1'] })], {
    scheduled: [{ vtxos: ['v1', 'v2'], amount: '1400000' }], coins: [],
  })
  assert.deepEqual(scheduled, [{ id: 'm2', fee: 400n, amount: 1_400_000n }])
  // Otherwise the coins it made, plus the fee it took out of them.
  const made = renewalCosts([refreshMove('m3', '80', { inputs: ['gone'], outputs: ['out'] })], {
    coins: [{ id: 'out', amount: '999920' }],
  })
  assert.deepEqual(made, [{ id: 'm3', fee: 80n, amount: 1_000_000n }])
  const skip = renewalCosts([
    refreshMove('failed', '990000', { status: 'failed' }),
    refreshMove('canceled', '990000', { status: 'canceled' }),
    refreshMove('seen', '990000'),
    refreshMove('nofee', null),
    refreshMove('badfee', 'nope'),
    { id: 'other', status: 'successful', subsystem: { name: 'bark.round', kind: 'board' }, offchain_fee: '990000', input_vtxos: ['v1'] },
    refreshMove('noamount', '990000', { inputs: ['missing'], outputs: ['also-missing'] }),
  ], { coins, seen: new Set(['seen']) })
  assert.deepEqual(skip, [])
})

test('the ark server is https, except on regtest', () => {
  assert.equal(arkConfig({ server: 'https://s', esplora: 'http://e', network: 'testnet4' }).server, 'https://s')
  for (const network of ['testnet4', 'signet', 'bitcoin']) {
    assert.equal(arkConfig({ server: 'http://s', esplora: 'https://e', network }), null, network)
    assert.ok(arkConfig({ server: 'https://s', esplora: 'https://e', network }), network)
  }
  const reg = arkConfig({ server: 'http://127.0.0.1:7070/', esplora: 'http://127.0.0.1:3002', network: 'regtest' })
  assert.equal(reg.server, 'http://127.0.0.1:7070')
})

test('a quoted board fee over the ceiling signs nothing, and nothing more is boarded', async (t) => {
  let addresses = 0
  const { w, asked } = standIn({
    info: () => INFO,
    balance: () => ({ spendable: '0', total: '0' }),
    exit_estimate: () => ({ fee_rate: 2, coins: [], worth: null }),
    board_address: () => { addresses++; return { address: 'tb1pboard', key_index: 1, expiry_height: 1, fee: '990000' } },
    board_psbt: () => { throw new Error('cosign was asked') },
  })
  const ark = mountBtcArk({ makeWorker: () => w, mnemonic: () => 'x', decode: decodeBolt11, config: arkConfig({ server: 'https://s', esplora: 'https://e', network: 'testnet4' }) })
  t.after(() => ark.close())
  await ark.open()
  let signed = false, broadcast = false
  const chain = {
    utxos: async () => [{ value: 200000n, confirmed: true }],
    buildUnsigned: async () => ({ psbtHex: '00', finish: () => { signed = true; return { hex: '00' } } }),
    broadcast: async () => { broadcast = true; return 'ee' },
  }
  await assert.rejects(ark.board(chain), /quotes 990000 sat fee/)
  assert.equal(signed, false)
  assert.equal(broadcast, false)
  assert.equal(addresses, 1)
  assert.equal(asked.filter((x) => x.command === 'board_psbt').length, 0)
  const amount = boardAmount([{ value: 200000n, confirmed: true }], INFO, 0n, BOARD_FEERATE, null, exitReserve(null)).amount
  assert.equal(ark.feeNote(), BTC_WORDS.boardFeeHeld(fmtBtc(amount), fmtBtc(990000n)))
  assert.equal(await ark.board(chain), null)
  assert.equal(addresses, 1, 'a second board asks the server nothing')
})

test('a cosigned board that took more than the ceiling is not signed or broadcast', async (t) => {
  const { w } = standIn({
    info: () => INFO,
    balance: () => ({ spendable: '0', total: '0' }),
    exit_estimate: () => ({ fee_rate: 2, coins: [], worth: null }),
    board_address: () => ({ address: 'tb1pboard', key_index: 1, expiry_height: 1, fee: '330' }),
    board_psbt: () => ({ funding_txid: 'ee'.repeat(32), amount: '100' }),
  })
  const ark = mountBtcArk({ makeWorker: () => w, mnemonic: () => 'x', decode: decodeBolt11, config: arkConfig({ server: 'https://s', esplora: 'https://e', network: 'testnet4' }) })
  t.after(() => ark.close())
  await ark.open()
  let signed = false, broadcast = false
  await assert.rejects(ark.board({
    utxos: async () => [{ value: 200000n, confirmed: true }],
    buildUnsigned: async () => ({ psbtHex: '70736274', finish: () => { signed = true; return { hex: '00' } } }),
    broadcast: async () => { broadcast = true; return 'ee' },
  }), /took \d+ sat fee/)
  assert.equal(signed, false)
  assert.equal(broadcast, false)
  assert.match(ark.feeNote(), /more than the wallet pays by itself/)
})

test('a board fee inside the ceiling is signed and broadcast', async (t) => {
  const order = []
  const { w } = standIn({
    info: () => INFO,
    balance: () => ({ spendable: '0', total: '0' }),
    exit_estimate: () => ({ fee_rate: 2, coins: [], worth: null }),
    board_address: () => { order.push('address'); return { address: 'tb1pboard', key_index: 7, expiry_height: 160000, fee: '330' } },
    board_psbt: () => {
      order.push('cosign')
      const plan = boardAmount([{ value: 200000n, confirmed: true }], INFO, 330n, BOARD_FEERATE, null, exitReserve(null))
      return { funding_txid: 'ee'.repeat(32), amount: String(plan.amount - 330n) }
    },
  })
  const ark = mountBtcArk({ makeWorker: () => w, mnemonic: () => 'x', decode: decodeBolt11, config: arkConfig({ server: 'https://s', esplora: 'https://e', network: 'testnet4' }) })
  t.after(() => ark.close())
  await ark.open()
  const chain = {
    utxos: async () => [{ value: 200000n, confirmed: true }],
    buildUnsigned: async (_address, sats) => { order.push('build:' + sats); return { psbtHex: '70736274', finish: () => { order.push('sign'); return { hex: '0200' } } } },
    broadcast: async () => { order.push('broadcast'); return 'ee'.repeat(32) },
  }
  const plan = boardAmount(await chain.utxos(), INFO, 330n, BOARD_FEERATE, null, exitReserve(null))
  assert.equal(arkFeeWithin(330n, plan.amount), true)
  const r = await ark.board(chain)
  assert.equal(r.txid, 'ee'.repeat(32))
  assert.deepEqual(order, ['address', 'build:' + plan.amount, 'cosign', 'sign', 'broadcast'])
  assert.equal(ark.feeNote(), null)
})

test('a renewal that already cost more than the ceiling schedules and renews nothing more, and the hold survives a reload', async (t) => {
  const moves = [refreshMove('m1', '990000')]
  let refreshN = 0, scheduleN = 0
  const store = memoryStore()
  const { ark, asked } = mount({
    history: () => moves.map((m) => ({ ...m })),
    refresh: () => { refreshN++; return { refreshed: 1 } },
    schedule_refreshes: () => { scheduleN++; return { scheduled: [{ height: 9, vtxos: ['v1'], amount: '1000000' }] } },
  }, store)
  t.after(() => ark.close())
  await settled(ark)
  assert.equal(refreshN, 0, 'the due coin is not renewed once a renewal has cost too much')
  assert.equal(scheduleN, 0, 'nothing further is scheduled')
  assert.equal(asked.filter((x) => x.command === 'refresh' || x.command === 'schedule_refreshes').length, 0)
  assert.match(ark.feeNote(), /more than the wallet pays by itself/)
  const held = JSON.parse(store.get('btcArk.renewHeld'))
  assert.equal(held.fee, '990000')
  assert.equal(held.amount, '1000000')
  assert.equal(held.id, 'm1')
  assert.equal(held.preflight, undefined)
  assert.match(ark.feeNote(), /charged/)
  assert.deepEqual(JSON.parse(store.get('btcArk.renewSeen')), ['m1'])
  ark.close()
  const again = mount({
    history: () => moves.map((m) => ({ ...m })),
    refresh: () => { refreshN++; return { refreshed: 1 } },
    schedule_refreshes: () => { scheduleN++; return { scheduled: [] } },
  }, store)
  t.after(() => again.ark.close())
  await settled(again.ark)
  assert.equal(refreshN, 0)
  assert.equal(scheduleN, 0)
  assert.equal(again.ark.feeNote(), BTC_WORDS.renewFeeHeld(fmtBtc(1_000_000n), fmtBtc(990_000n)))
})

test('a renewal inside the ceiling still renews what is due and then schedules the rest', async (t) => {
  const { ark, asked } = mount({
    history: () => [refreshMove('m1', '150')],
    refresh: () => ({ refreshed: 0 }),
    schedule_refreshes: () => ({ scheduled: [] }),
  })
  t.after(() => ark.close())
  await settled(ark)
  const order = asked.filter((x) => x.command === 'refresh' || x.command === 'schedule_refreshes').map((x) => x.command)
  assert.ok(order.includes('refresh') && order.includes('schedule_refreshes'), order.join(','))
  assert.ok(order.indexOf('schedule_refreshes') > order.indexOf('refresh'), order.join(','))
  assert.equal(ark.feeNote(), null)
})

test('a fee over the ceiling found on the renewal just made schedules nothing in that pass', async (t) => {
  let moves = []
  let refreshN = 0, scheduleN = 0
  const { ark } = mount({
    history: () => moves.map((m) => ({ ...m })),
    refresh: () => { refreshN++; moves = [refreshMove('m9', '990000')]; return { refreshed: 1 } },
    schedule_refreshes: () => { scheduleN++; return { scheduled: [{ height: 1, vtxos: ['v1'], amount: '1000000' }] } },
  })
  t.after(() => ark.close())
  await settled(ark)
  assert.equal(refreshN, 1, 'the first renewal of a session is priced as it commits')
  assert.equal(scheduleN, 0)
  assert.match(ark.feeNote(), /more than the wallet pays by itself/)
  await ark.renewDue()
  assert.equal(refreshN, 1, 'the next pass renews nothing')
  assert.equal(scheduleN, 0)
})

test('a later renewal inside the ceiling ends the hold, and the earlier one does not set it again', async (t) => {
  const moves = [
    refreshMove('bad', '990000', { at: '2026-01-01T00:00:00Z' }),
    refreshMove('fail', '990000', { status: 'failed', at: '2026-01-01T00:00:00Z' }),
    refreshMove('drop', '990000', { status: 'canceled', at: '2026-01-01T00:00:00Z' }),
  ]
  let refreshN = 0, scheduleN = 0
  const store = memoryStore()
  const { ark } = mount({
    history: () => moves.map((m) => ({ ...m })),
    refresh: () => { refreshN++; return { refreshed: 0 } },
    schedule_refreshes: () => { scheduleN++; return { scheduled: [] } },
  }, store)
  t.after(() => ark.close())
  await settled(ark)
  assert.equal(refreshN, 0)
  assert.equal(scheduleN, 0)
  const held = JSON.parse(store.get('btcArk.renewHeld'))
  assert.equal(held.id, 'bad')
  assert.equal(held.at, Date.parse('2026-01-01T00:00:00Z'))
  moves.push(refreshMove('good', '150', { at: '2026-01-02T00:00:00Z' }))
  await ark.renewDue()
  assert.ok(refreshN >= 1, 'a later renewal within the ceiling ends the hold')
  assert.ok(scheduleN >= 1)
  assert.equal(ark.feeNote(), null)
  assert.equal(store.get('btcArk.renewHeld'), null)
  // The earlier over-ceiling renewal stays judged: it does not set the hold again.
  await ark.renewDue()
  assert.equal(ark.feeNote(), null)
})

test('a renewal record that cannot be read suspends renewal', async (t) => {
  const fails = [
    ['history', () => { throw new Error('the record is busy') }, () => ({ coins: [{ id: 'v1', amount: '1000000' }] })],
    ['coins', () => [refreshMove('m1', '150')], () => { throw new Error('the coins are busy') }],
    ['history shape', () => ({ items: [] }), () => ({ coins: [] })],
    ['coins shape', () => [], () => ({})],
  ]
  for (const [name, history, coins] of fails) {
    let refreshN = 0, scheduleN = 0
    const { ark, asked } = mount({
      history, coins,
      refresh: () => { refreshN++; return { refreshed: 1 } },
      schedule_refreshes: () => { scheduleN++; return { scheduled: [{ height: 1, vtxos: ['v1'], amount: '1000000' }] } },
    })
    t.after(() => ark.close())
    await settled(ark)
    assert.equal(refreshN, 0, name)
    assert.equal(scheduleN, 0, name)
    assert.equal(asked.filter((x) => x.command === 'refresh' || x.command === 'schedule_refreshes').length, 0, name)
    assert.equal(ark.feeNote(), null, name)
  }
})

test('an older renewal that becomes priceable later leaves the hold, and a strictly newer one within the ceiling ends it', async (t) => {
  const early = refreshMove('1', '990000', { inputs: ['v1'], at: '2026-01-01T00:00:00Z' })
  const laterOver = refreshMove('3', '20000', { inputs: ['v3'], at: '2026-01-03T00:00:00Z' })
  const older = refreshMove('2', '150', { inputs: ['v-old'], outputs: ['gone'], at: '2026-01-02T00:00:00Z' })
  const moves = [laterOver, older, early]
  let coins = [{ id: 'v1', amount: '1000000' }, { id: 'v3', amount: '1000000' }]
  let refreshN = 0, scheduleN = 0
  const store = memoryStore()
  const { ark } = mount({
    history: () => moves.map((m) => ({ ...m, time: m.time && { ...m.time } })),
    coins: () => ({ coins: coins.map((c) => ({ ...c })) }),
    refresh: () => { refreshN++; return { refreshed: 0 } },
    schedule_refreshes: () => { scheduleN++; return { scheduled: [] } },
  }, store)
  t.after(() => ark.close())
  await settled(ark)
  assert.equal(refreshN, 0)
  assert.equal(scheduleN, 0)
  const held = JSON.parse(store.get('btcArk.renewHeld'))
  assert.equal(held.fee, '990000')
  assert.equal(held.amount, '1000000')
  assert.equal(held.id, '3')
  assert.equal(held.at, Date.parse('2026-01-03T00:00:00Z'))
  assert.equal(held.seq, '3')
  coins = coins.concat([{ id: 'v-old', amount: '1000000' }])
  await ark.renewDue()
  assert.equal(refreshN, 0, 'an older in-budget renewal does not end the hold')
  assert.equal(scheduleN, 0)
  const still = JSON.parse(store.get('btcArk.renewHeld'))
  assert.equal(still.id, '3')
  assert.equal(still.at, held.at)
  assert.match(ark.feeNote(), /more than the wallet pays by itself/)
  moves.push(refreshMove('4', '150', { inputs: ['v1'], at: '2026-01-04T00:00:00Z' }))
  await ark.renewDue()
  assert.ok(refreshN >= 1, 'a strictly newer renewal within the ceiling ends the hold')
  assert.ok(scheduleN >= 1)
  assert.equal(ark.feeNote(), null)
  assert.equal(store.get('btcArk.renewHeld'), null)
})

test('a renewal ordered only by its id ends the hold when its id is greater, and an older id does not', async (t) => {
  const over = refreshMove(8, '990000', { inputs: ['v8'] })
  const older = refreshMove(3, '150', { inputs: ['v-old'], outputs: ['gone'] })
  const moves = [over, older]
  let coins = [{ id: 'v8', amount: '1000000' }]
  let refreshN = 0, scheduleN = 0
  const store = memoryStore()
  const { ark } = mount({
    history: () => moves.map((m) => ({ ...m })),
    coins: () => ({ coins: coins.map((c) => ({ ...c })) }),
    refresh: () => { refreshN++; return { refreshed: 0 } },
    schedule_refreshes: () => { scheduleN++; return { scheduled: [] } },
  }, store)
  t.after(() => ark.close())
  await settled(ark)
  const held = JSON.parse(store.get('btcArk.renewHeld'))
  assert.equal(held.seq, '8')
  assert.equal(held.at, undefined)
  coins = coins.concat([{ id: 'v-old', amount: '1000000' }])
  await ark.renewDue()
  assert.equal(refreshN, 0)
  assert.equal(scheduleN, 0)
  assert.equal(JSON.parse(store.get('btcArk.renewHeld')).seq, '8')
  moves.push(refreshMove(9, '150', { inputs: ['v8'] }))
  await ark.renewDue()
  assert.ok(refreshN >= 1)
  assert.ok(scheduleN >= 1)
  assert.equal(store.get('btcArk.renewHeld'), null)
  assert.equal(ark.feeNote(), null)
})

test('a persisted hold with no ordering marker stays while renewals are judged', async (t) => {
  const store = memoryStore()
  store.set('btcArk.renewHeld', JSON.stringify({ fee: '990000', amount: '1000000' }))
  let refreshN = 0, scheduleN = 0
  const { ark } = mount({
    history: () => [refreshMove(9, '150', { at: '2026-06-01T00:00:00Z' })],
    refresh: () => { refreshN++; return { refreshed: 0 } },
    schedule_refreshes: () => { scheduleN++; return { scheduled: [] } },
  }, store)
  t.after(() => ark.close())
  await settled(ark)
  assert.equal(refreshN, 0)
  assert.equal(scheduleN, 0)
  assert.match(ark.feeNote(), /more than the wallet pays by itself/)
  const held = JSON.parse(store.get('btcArk.renewHeld'))
  assert.equal(held.fee, '990000')
  assert.equal(held.at, undefined)
  assert.equal(held.seq, undefined)
})

test('a payment is held to the wallet\'s own lock and the exit, including a delta only the fee answer carries', () => {
  assert.equal(ARK_HTLC_SEND_MOST_BLOCKS, 288)
  assert.equal(arkPayHold({ vtxo_exit_delta: 72, max_route_delay: 218 }), null)
  assert.equal(arkPayHold({ vtxo_exit_delta: 72, max_route_delay: 218, htlc_send_expiry_delta: 288 }), 288 + 72)
  assert.equal(arkPayHold({ vtxo_exit_delta: 72, htlc_send_expiry_delta: 289 }), null)
  assert.equal(arkPayHold({ vtxo_exit_delta: 72, max_route_delay: 218, htlc_send_expiry_delta: 258 }), 258 + 72)
  assert.equal(arkPayHold({ vtxo_exit_delta: 72 }, { max_route_delay: 218, htlc_send_expiry_delta: '258' }), 258 + 72)
  // The fee answer wins over a longer delta on info.
  assert.equal(arkPayHold({ vtxo_exit_delta: 72, htlc_send_expiry_delta: 1000, max_route_delay: 10 }, { max_route_delay: 40, htlc_send_expiry_delta: 200 }), 200 + 72)
  assert.equal(arkPayHold({ vtxo_exit_delta: 72, htlc_send_expiry_delta: 1000 }), null)
  assert.equal(arkPayHold({ vtxo_exit_delta: 72 }, { htlc_send_expiry_delta: 1000, max_route_delay: 10 }), null)
  assert.equal(arkPayHold({ vtxo_exit_delta: 72 }, { htlc_send_expiry_delta: 0, max_route_delay: 0 }), null)
  assert.equal(arkPayHold({ vtxo_exit_delta: 72, max_route_delay: 300 }), null)
  assert.equal(arkPayHold({ vtxo_exit_delta: 72, htlc_send_expiry_delta: 258, max_route_delay: 300 }), null)
  assert.equal(arkPayHold({ max_route_delay: 218 }), null)
  assert.equal(arkPayHold({ vtxo_exit_delta: 0, max_route_delay: 218 }), null)
  assert.equal(arkPayHold(null), null)
})

test('a payment is refused when the fee answer\'s lock is longer than the wallet allows, and paid when it fits', async (t) => {
  let feeAnswer = { fee: '125', max_route_delay: 218, htlc_send_expiry_delta: 1000 }
  let paid = 0
  const { w, asked } = standIn({
    info: () => INFO,
    balance: () => ({ spendable: '30000', total: '30000' }),
    pay_fee: (a) => {
      assert.equal(a.sats, '20000')
      if (feeAnswer instanceof Error) throw feeAnswer
      return feeAnswer
    },
    pay: () => { paid++; return { state: 'complete', preimage: 'aa'.repeat(32) } },
  })
  const ark = mountBtcArk({ makeWorker: () => w, mnemonic: () => 'x', decode: decodeBolt11, config: arkConfig({ server: 'https://s', esplora: 'https://e', network: 'testnet4' }) })
  t.after(() => ark.close())
  await ark.open()
  const btc = ark.lightning()
  await assert.rejects(btc.payRoute(LNTB), /longer than the 288 blocks/)
  assert.equal(paid, 0)
  // A large allowance would have paid on the onward route alone. The published send delta refuses it.
  const refused = await btc.pay({ invoice: LNTB, maxFeeSats: 125n, maxDelay: 2000 })
  assert.equal(refused.state, 'failed')
  assert.match(refused.reason, /longer than it allows/)
  assert.equal(paid, 0)
  assert.equal(asked.filter((x) => x.command === 'pay').length, 0)
  // A quote that names no send expiry is refused the same way, and the payment is not created.
  feeAnswer = { fee: '125', max_route_delay: 218 }
  await assert.rejects(btc.payRoute(LNTB), /longer than the 288 blocks/)
  const missing = await btc.pay({ invoice: LNTB, maxFeeSats: 125n })
  assert.equal(missing.state, 'failed')
  assert.match(missing.reason, /longer than it allows/)
  await assert.rejects(ark.send(LNTB), /longer than the 288 blocks/)
  assert.equal(asked.filter((x) => x.command === 'pay').length, 0)
  // The same answer with a send delta inside the ceiling is the lock the trade is sized on.
  feeAnswer = { fee: '10', max_route_delay: 40, htlc_send_expiry_delta: 200 }
  assert.deepEqual(await btc.payRoute(LNTB), { fee: 10n, delay: 200 + 72 })
  const ok = await btc.pay({ invoice: LNTB, maxFeeSats: 10n, maxDelay: 278 })
  assert.deepEqual(ok, { state: 'complete', preimage: 'aa'.repeat(32) })
  assert.equal(paid, 1)
  assert.equal(asked.filter((x) => x.command === 'pay').at(-1).args.max_delay, 278)
  assert.equal(asked.filter((x) => x.command === 'pay').at(-1).args.max_send_expiry, 278 - INFO.vtxo_exit_delta)
  assert.equal(asked.filter((x) => x.command === 'pay').at(-1).args.sats, '20000')
  // A large maxDelay still caps max_send_expiry at ARK_HTLC_SEND_MOST_BLOCKS (288).
  const capped = await btc.pay({ invoice: LNTB, maxFeeSats: 10n, maxDelay: 500 })
  assert.equal(capped.state, 'complete')
  assert.equal(paid, 2)
  assert.equal(asked.filter((x) => x.command === 'pay').at(-1).args.max_send_expiry, ARK_HTLC_SEND_MOST_BLOCKS)
  // Omitting maxDelay is a direct send. The fee quote still names the lock, and the payment is made.
  const direct = await btc.pay({ invoice: LNTB, maxFeeSats: 10n })
  assert.equal(direct.state, 'complete')
  assert.equal(paid, 3)
  assert.equal(asked.filter((x) => x.command === 'pay').at(-1).args.max_delay, 200 + INFO.vtxo_exit_delta)
  assert.equal(asked.filter((x) => x.command === 'pay').at(-1).args.max_send_expiry, ARK_HTLC_SEND_MOST_BLOCKS)
  // Invalid or non-positive maxDelay, null included, or one leaving no positive send expiry after exit, fails closed.
  for (const badDelay of [null, 0, -1, -200, NaN, Infinity, 1.5, 'nope', '', true, false, INFO.vtxo_exit_delta, INFO.vtxo_exit_delta - 1]) {
    const bad = await btc.pay({ invoice: LNTB, maxFeeSats: 10n, maxDelay: badDelay })
    assert.equal(bad.state, 'failed', 'maxDelay=' + String(badDelay))
    assert.match(bad.reason, /^refused:/, 'maxDelay=' + String(badDelay))
  }
  assert.equal(paid, 3)
  // A quote that names no send expiry, and a fee answer that fails, both refuse the pay.
  feeAnswer = { fee: '10', max_route_delay: 300 }
  const long = await btc.pay({ invoice: LNTB, maxFeeSats: 10n, maxDelay: 2000 })
  assert.equal(long.state, 'failed')
  assert.equal(paid, 3)
  feeAnswer = new Error('the server did not answer')
  const down = await btc.pay({ invoice: LNTB, maxFeeSats: 10n, maxDelay: 366 })
  assert.equal(down.state, 'failed')
  assert.equal(paid, 3)
})

// A maker that answers "the offer is gone". `respend` is what a cancel spends of the coin. `always`
// keeps refusing. `makers` is who quotes.
function goneStandIn ({ again = 'same', respend = 0n, always = false, refusals = 1, whose = 'maker' } = {}) {
  const coins = [{ leaf_id: 'dead', asset: X, value: '3000000', state: 'live', kind: 'transfer' }]
  const swaps = new Map()
  const calls = []
  const posts = []
  let n = 0, refusedN = 0
  const lib = {
    command (cmd, a) {
      calls.push(cmd)
      switch (cmd) {
        case 'coins': return coins.map((c) => ({ ...c }))
        case 'plans': return { plans: [] }
        case 'swap_read': {
          const [, id, gets, gives] = a.offer.split(':')
          return { swap: id, gets: { asset: Y, value: gets }, gives: { asset: X, value: gives }, pays: { asset: X, margins: '192' },
            change: { asset: X, value: '1000' }, dates: { expiry: 1800000000 }, hops: 1 }
        }
        case 'info': return { server_info: { depth_limit: 5 } }
        case 'swap_accept': {
          const [, id] = a.offer.split(':')
          swaps.set(id, { swap: id, role: 'taker', state: 'accepted' })
          const c = coins.find((x) => x.state === 'live')
          c.state = 'offered'; c.note = 'swap ' + id
          return { swap: id, accept: 'swap-accept:' + id }
        }
        case 'swaps': return [...swaps.values()].map((s) => ({ ...s }))
        case 'sync': return {}
        case 'swap_cancel': {
          const s = swaps.get(a.swap)
          s.state = 'cancelled'
          const d = coins.find((x) => x.note === 'swap ' + a.swap)
          if (respend > 0n) {
            const v = BigInt(d.value) - respend
            d.state = 'spent'
            coins.push({ leaf_id: 'self' + (++n), asset: X, value: String(v), state: 'live', kind: 'transfer' })
            return { swap: a.swap, cancelled: true, respent: [d.leaf_id] }
          }
          d.state = 'spent'
          coins.push({ leaf_id: 'round' + (++n), asset: X, value: '3000000', state: 'live', kind: 'batch' })
          return { swap: a.swap, cancelled: true, spent_elsewhere: [d.leaf_id], freed: [] }
        }
        default: throw new Error('no command ' + cmd)
      }
    },
  }
  const made = new Map()
  const offer = (give) => {
    const id = 'o' + (++n)
    const want = (BigInt(give) * 4n + 2n) / 3n
    const o = { swap: id, offer: `swap-offer:${id}:${give}:${want}`, give: String(give), want: String(want), expires_at: 4102444800 }
    made.set(id, o)
    return o
  }
  const fetchJson = async (url, init) => {
    if (url.endsWith('/v1/quotes')) return { quotes: [{ give_asset: Y, want_asset: X, rate_num: '4', rate_den: '3', max_give: '1000000', min_give: '10000' }] }
    const b = init && init.body ? JSON.parse(init.body) : {}
    posts.push([url.split('/v1/')[1], b])
    if (url.endsWith('/v1/firm')) return offer(b.give)
    if (url.endsWith('/v1/release')) return {}
    if (url.endsWith('/v1/accept')) {
      const s = swaps.get(b.swap)
      if (refusedN < refusals || s.gone || always) {
        if (!s.gone) refusedN++
        if (!s.gone) {
          const first = made.get(b.swap)
          s.gone = { error: 'refused: the operator refused the swap\'s completion', swap: b.swap, gone: true, code: 'double_spend', whose,
            ...(again === 'same' ? { offer: offer(first.give) } : {}) }
        }
        const e = new Error(s.gone.error); e.status = 409; e.body = s.gone; throw e
      }
      s.state = 'done'
      coins.find((x) => x.note === 'swap ' + b.swap).state = 'spent'
      coins.push({ leaf_id: 'got-' + b.swap, asset: Y, value: '1', state: 'live', kind: 'transfer' })
      return { swap: b.swap, state: 'done' }
    }
    return {}
  }
  const store = { m: {}, getItem (k) { return this.m[k] ?? null }, setItem (k, v) { this.m[k] = v } }
  return { lib, fetchJson, store, calls, posts, swaps }
}

const admitted = () => ({ pairs: { chains: { g: { pairs: [{ pay: X, receive: Y, sources: ['leaf-maker'] }] } } }, genesis: 'g' })

test('a maker whose gone offer cost a respend is not taken again, and the trade comes back at once', async () => {
  const s = goneStandIn({ again: 'same', respend: 500n, always: true, whose: 'maker' })
  const t = 1_000_000
  const eng = createEngine({ leaves: s.lib, fetchJson: s.fetchJson, makers: () => ['http://m'], admitted, store: s.store, now: () => t })
  const q = await eng.quote({ payAsset: X, receiveAsset: Y, amount: '400000' })
  assert.ok(q.ok, q.why)
  const rec = await eng.confirm(q.choice, q.ticket)
  assert.equal(rec.state, 'sent')
  const firms = s.posts.filter(([p]) => p === 'firm').length
  const accepts = () => s.posts.filter(([p]) => p === 'accept')
  assert.equal(accepts().length, 1)
  let r = null
  for (let i = 0; i < 6; i++) r = await eng.advance(eng.records()[0])
  assert.equal(r.state, 'returned', JSON.stringify(r))
  assert.equal(r.whyKind, null)
  assert.match(r.error, /no other maker priced it after an offer was gone/)
  assert.equal(r.gave.length, 1, 'one respend, not one for each answer')
  assert.deepEqual(r.avoid, [rec.maker])
  assert.equal(r.cancelFees, '500')
  assert.equal(t - rec.sentAt, 0, 'the clock stood still')
  assert.equal(s.calls.filter((c) => c === 'swap_cancel').length, 1)
  assert.equal(accepts().length, 1, 'the replacement is not accepted')
  assert.equal(s.posts.filter(([p]) => p === 'firm').length, firms, 'the maker is not asked for another offer')
  assert.ok(s.posts.some(([p, b]) => p === 'release' && b.swap && b.swap !== rec.swap), 'the replacement is let go of')
  assert.equal([...s.swaps.values()].filter((x) => x.state === 'done').length, 0)
})

test('another maker still prices a trade whose first maker\'s gone offer cost a respend', async () => {
  const s = goneStandIn({ again: 'same', respend: 500n, whose: 'maker', refusals: 1 })
  const t = 1_000_000
  const eng = createEngine({ leaves: s.lib, fetchJson: s.fetchJson, makers: () => ['http://m', 'http://n'], admitted, store: s.store, now: () => t })
  const q = await eng.quote({ payAsset: X, receiveAsset: Y, amount: '400000' })
  const rec = await eng.confirm(q.choice, q.ticket)
  const r = await eng.advance(eng.records()[0])
  assert.deepEqual(r.avoid, [rec.maker])
  assert.notEqual(r.maker, rec.maker)
  assert.equal(r.cancelFees, '500')
  assert.equal(s.calls.filter((c) => c === 'swap_cancel').length, 1)
  const done = await eng.advance(eng.records()[0])
  assert.equal(done.state, 'settled', JSON.stringify(done))
  assert.equal(done.gave.length, 1)
})

function feeRefusalError ({ code = 'fee_over_limit', what = 'refresh', fee = '990000', amount = '1000000', ceiling = '10000', height = null, offboarded } = {}) {
  const words = fee != null
    ? `refused: the server's fee of ${fee} sat to ${what === 'offboard' ? 'offboard' : 'refresh'} ${amount} sat${height != null ? ' at height ' + height : ''} is more than the ${ceiling} sat allowed; nothing was signed or sent for it`
    : `refused: the server's fee to ${what === 'offboard' ? 'offboard' : 'refresh'} ${amount} sat cannot be calculated, and no more than ${ceiling} sat is allowed; nothing was signed or sent for it`
  const err = new Error(words)
  err.refusal = {
    code, what, fee, amount, ceiling,
    limit: { bps: 100, floor_sats: '1000', cap_sats: '100000' },
    vtxos: ['v1'], height,
    ...(offboarded !== undefined ? { offboarded } : {}),
  }
  return err
}

test('worker error serialization forwards Error.refusal across postMessage and call() reconstructs it', async (t) => {
  const ref = feeRefusalError({ what: 'scheduled_refresh', height: 900000 })
  const source = readFileSync(new URL('../btc-ark/worker.js', import.meta.url), 'utf8').replace(/^import .*$/gm, '')
  const liveInfo = { ...INFO, htlc_send_expiry_delta: 200, max_route_delay: 40 }
  let livePayFee = { fee: '10', htlc_send_expiry_delta: 200, max_route_delay: 40 }
  const w = { onmessage: null, postMessage: null, terminate () {} }
  const context = vm.createContext({
    console: { error () {}, debug () {}, warn () {}, log () {} },
    WebAssembly,
    installClaimLogging,
    init: async () => {},
    setLogLevel: () => {},
    BtcArk: {
      open: async () => ({
        close () {},
        free () {},
        run: async (cmd, rawArgs) => {
          if (cmd === 'info') return JSON.stringify(liveInfo)
          if (cmd === 'balance') return JSON.stringify({ spendable: '30000', total: '30000' })
          if (cmd === 'pay_fee') return JSON.stringify(livePayFee)
          if (cmd === 'pay') return JSON.stringify({ state: 'complete', preimage: 'aa'.repeat(32), got: JSON.parse(rawArgs) })
          if (cmd === 'schedule_refreshes') throw ref
          return JSON.stringify({})
        },
      }),
    },
    self: { postMessage: (msg) => { const cloned = structuredClone(msg); setTimeout(() => w.onmessage && w.onmessage({ data: cloned }), 0) } },
  })
  vm.runInContext(source, context)
  w.postMessage = (data) => context.self.onmessage({ data: structuredClone(data) })
  assert.deepEqual(structuredClone(context.errorOf(ref)), { message: ref.message, refusal: ref.refusal })
  assert.deepEqual(structuredClone(context.errorOf('plain text')), { message: 'plain text' })
  assert.deepEqual(structuredClone(context.errorOf(new Error('boom'))), { message: 'boom' })

  const ark = mountBtcArk({
    makeWorker: () => w, mnemonic: () => 'x', decode: decodeBolt11,
    config: arkConfig({ server: 'https://s', esplora: 'https://e', network: 'testnet4' }),
  })
  t.after(() => ark.close())
  await ark.open()
  await assert.rejects(ark.run('schedule_refreshes', { except: [], fee_limit: ARK_FEE_LIMIT }), (err) => {
    assert.equal(err.message, ref.message)
    assert.deepEqual(err.refusal, ref.refusal)
    return true
  })
  // Also verify real worker assertSendExpiry blocks send + exit > max_delay across postMessage.
  livePayFee = { fee: '10', htlc_send_expiry_delta: 205, max_route_delay: 40 }
  await assert.rejects(ark.run('pay', { invoice: LNTB, sats: '20000', max_send_expiry: 206, max_delay: 276 }), /did not name a send expiry/)
  const okPay = await ark.run('pay', { invoice: LNTB, sats: '20000', max_send_expiry: 206, max_delay: 277 })
  assert.equal(okPay.state, 'complete')
  // max_delay left out still requires the send expiry within max_send_expiry. A passed max_delay
  // that is not a positive whole number of blocks, null included, is refused. So is a cap that is not.
  livePayFee = { fee: '10', htlc_send_expiry_delta: 200, max_route_delay: 40 }
  const omitted = await ark.run('pay', { invoice: LNTB, sats: '20000', max_send_expiry: 206 })
  assert.equal(omitted.state, 'complete')
  livePayFee = { fee: '10', htlc_send_expiry_delta: 207, max_route_delay: 40 }
  await assert.rejects(ark.run('pay', { invoice: LNTB, sats: '20000', max_send_expiry: 206 }), /did not name a send expiry/)
  livePayFee = { fee: '10', htlc_send_expiry_delta: 200, max_route_delay: 40 }
  for (const bad of [null, 0, -1, NaN, 1.5, '206', true, false]) {
    await assert.rejects(ark.run('pay', { invoice: LNTB, sats: '20000', max_send_expiry: 206, max_delay: bad }), /no lock bound/)
  }
  for (const badCap of [0, -1, null, 1.5, '206', true, false]) {
    await assert.rejects(ark.run('pay', { invoice: LNTB, sats: '20000', max_send_expiry: badCap, max_delay: 280 }), /no send expiry/)
  }
  await assert.rejects(ark.run('pay', { invoice: LNTB, sats: '20000', max_delay: 280 }), /no send expiry/)
})

test('pre-flight fee_limit is passed to refresh and schedule_refreshes, and a refresh refusal holds immediately without scheduling', async (t) => {
  let refreshN = 0, scheduleN = 0
  const moves = []
  const store = memoryStore()
  const { ark, asked } = mount({
    history: () => moves.map((m) => ({ ...m, time: m.time && { ...m.time } })),
    refresh: (a) => {
      assert.deepEqual(a.fee_limit, ARK_FEE_LIMIT)
      refreshN++
      throw feeRefusalError({ what: 'refresh', fee: '990000', amount: '1000000', ceiling: '10000', offboarded: [] })
    },
    schedule_refreshes: () => { scheduleN++; return { scheduled: [] } },
  }, store)
  t.after(() => ark.close())
  await settled(ark)
  assert.equal(refreshN, 1)
  assert.equal(scheduleN, 0, 'schedule_refreshes never runs after refresh refused')
  assert.equal(asked.filter((x) => x.command === 'schedule_refreshes').length, 0)
  assert.equal(ark.feeNote(), BTC_WORDS.renewFeeAsked(fmtBtc(1_000_000n), fmtBtc(990_000n)))
  assert.doesNotMatch(ark.feeNote(), /charged/)
  assert.doesNotMatch(ark.feeNote(), /(^|[^a-z])(ark|vtxo|offboard)([^a-z]|$)/i)
  const held = JSON.parse(store.get('btcArk.renewHeld'))
  assert.equal(held.preflight, true)
  assert.equal(held.fee, '990000')
  assert.equal(held.amount, '1000000')
  assert.equal(held.ceiling, '10000')
  assert.equal(held.what, 'refresh')
  // Reloading keeps the hold without touching refresh or schedule_refreshes.
  ark.close()
  let okRefresh = 0, okSchedule = 0
  const again = mount({
    history: () => moves.map((m) => ({ ...m, time: m.time && { ...m.time } })),
    refresh: (a) => { assert.deepEqual(a.fee_limit, ARK_FEE_LIMIT); okRefresh++; return { refreshed: 0 } },
    schedule_refreshes: (a) => { assert.deepEqual(a.fee_limit, ARK_FEE_LIMIT); okSchedule++; return { scheduled: [] } },
  }, store)
  t.after(() => again.ark.close())
  await settled(again.ark)
  assert.equal(okRefresh, 0)
  assert.equal(okSchedule, 0)
  // A strictly newer in-ceiling renewal clears the pre-flight refusal hold.
  moves.push(refreshMove(1, '150', { at: '2026-03-01T00:00:00Z' }))
  await again.ark.renewDue()
  assert.equal(okRefresh, 1)
  assert.equal(okSchedule, 1)
  assert.equal(again.ark.feeNote(), null)
})

test('a schedule_refreshes pre-flight refusal and a fee_not_priced refusal both hold renewals across reloads', async (t) => {
  let refreshN = 0, scheduleN = 0
  const store = memoryStore()
  const { ark } = mount({
    refresh: (a) => { assert.deepEqual(a.fee_limit, ARK_FEE_LIMIT); refreshN++; return { refreshed: 0 } },
    schedule_refreshes: (a) => {
      assert.deepEqual(a.fee_limit, ARK_FEE_LIMIT)
      scheduleN++
      throw feeRefusalError({ what: 'scheduled_refresh', fee: '55000', amount: '1000000', ceiling: '10000', height: 1944 })
    },
  }, store)
  t.after(() => ark.close())
  await settled(ark)
  assert.equal(refreshN, 1)
  assert.equal(scheduleN, 1)
  assert.equal(ark.feeNote(), BTC_WORDS.renewFeeAsked(fmtBtc(1_000_000n), fmtBtc(55_000n)))
  assert.equal(JSON.parse(store.get('btcArk.renewHeld')).preflight, true)
  await ark.renewDue()
  assert.equal(refreshN, 1, 'held on subsequent passes')
  assert.equal(scheduleN, 1)

  // fee_not_priced (fee: null) holds renewals across reloads without formatting 0 BTC in feeNote().
  const unpricedStore = memoryStore()
  let r2 = 0, s2 = 0
  const m2 = mount({
    refresh: () => { r2++; throw feeRefusalError({ code: 'fee_not_priced', what: 'refresh', fee: null, amount: '1000000', ceiling: '10000' }) },
    schedule_refreshes: () => { s2++; return { scheduled: [] } },
  }, unpricedStore)
  t.after(() => m2.ark.close())
  await settled(m2.ark)
  assert.equal(r2, 1)
  assert.equal(s2, 0)
  assert.equal(m2.ark.feeNote(), null, 'never formats a 0 BTC fee when fee was unpriceable')
  m2.ark.close()
  const m3 = mount({
    refresh: () => { r2++; return { refreshed: 0 } },
    schedule_refreshes: () => { s2++; return { scheduled: [] } },
  }, unpricedStore)
  t.after(() => m3.ark.close())
  await settled(m3.ark)
  assert.equal(r2, 1, 'unpriced hold survives reload')
  assert.equal(s2, 0)
})

test('an oversized-coin offboard refused inside refresh holds renewals immediately and skips schedule_refreshes', async (t) => {
  let moves = []
  let refreshN = 0, scheduleN = 0
  const store = memoryStore()
  const refusedOffboard = feeRefusalError({ what: 'offboard', fee: '200000', amount: '6000000', ceiling: '60000' }).refusal
  const { ark } = mount({
    history: () => moves.map((m) => ({ ...m })),
    refresh: () => {
      refreshN++
      // Even when a normal coin was refreshed within limit in the same call, the refused offboard holds.
      moves = [refreshMove(1, '150', { at: '2026-04-01T00:00:00Z' })]
      return {
        refreshed: 1, amount: '1000000', fee: '150',
        offboarded: [{ vtxo: 'vbig', amount: '6000000', error: 'refused: fee over limit', refused: refusedOffboard }],
      }
    },
    schedule_refreshes: () => { scheduleN++; return { scheduled: [] } },
  }, store)
  t.after(() => ark.close())
  await settled(ark)
  assert.equal(refreshN, 1)
  assert.equal(scheduleN, 0, 'never proceeds to schedule_refreshes')
  assert.equal(ark.feeNote(), BTC_WORDS.renewFeeAsked(fmtBtc(6_000_000n), fmtBtc(200_000n)))
  assert.equal(JSON.parse(store.get('btcArk.renewHeld')).preflight, true)
  assert.doesNotMatch(ark.feeNote(), /charged/)
  assert.doesNotMatch(ark.feeNote(), /(^|[^a-z])(ark|vtxo|offboard)([^a-z]|$)/i)
  await ark.renewDue()
  assert.equal(refreshN, 1, 'held on next pass too')
  assert.equal(scheduleN, 0)
})

test('a refresh error or timeout re-runs judgeRenewals and aborts before schedule_refreshes', async (t) => {
  let moves = []
  let historyAfter = 0, scheduleN = 0
  const store = memoryStore()
  const { ark } = mount({
    history: () => { historyAfter++; return moves.map((m) => ({ ...m })) },
    refresh: () => {
      // Movement recorded right before the worker call timed out.
      moves = [refreshMove(1, '990000', { at: '2026-05-01T00:00:00Z' })]
      throw new Error('the wallet did not answer in time')
    },
    schedule_refreshes: () => { scheduleN++; return { scheduled: [] } },
  }, store)
  t.after(() => ark.close())
  await ark.open()
  await ark.renewDue()
  assert.equal(scheduleN, 0, 'never falls through to schedule_refreshes on refresh error/timeout')
  assert.ok(historyAfter >= 2, 'judgeRenewals re-ran after the refresh failure')
  assert.equal(ark.feeNote(), BTC_WORDS.renewFeeHeld(fmtBtc(1_000_000n), fmtBtc(990_000n)))
  assert.match(ark.feeNote(), /charged/)
  assert.equal(JSON.parse(store.get('btcArk.renewHeld')).preflight, undefined)
})

test('DESC-sorted history evicts oldest movement IDs first, and clearedAt/clearedSeq prevents >200 rotated movements from re-triggering renewHeld', async (t) => {
  // Movement 1 was over ceiling, movement 2 cleared it, then 210 newer in-ceiling movements
  // rotate both 1 and 2 out of the 200-entry renewSeen window. Bark returns history newest-first.
  const ts = (n) => new Date(Date.UTC(2026, 0, 1) + n * 60_000).toISOString()
  const moves = [
    refreshMove(2, '150', { at: ts(2) }),
    refreshMove(1, '990000', { at: ts(1) }),
  ]
  // Step 1: initial hold on movement 1, then cleared on movement 2.
  let activeMoves = [moves[1]]
  let refreshN = 0, scheduleN = 0
  const store = memoryStore()
  const { ark } = mount({
    history: () => activeMoves.map((m) => ({ ...m, time: m.time && { ...m.time } })),
    refresh: () => { refreshN++; return { refreshed: 0 } },
    schedule_refreshes: () => { scheduleN++; return { scheduled: [] } },
  }, store)
  t.after(() => ark.close())
  await settled(ark)
  assert.equal(refreshN, 0)
  assert.ok(store.get('btcArk.renewHeld'))
  activeMoves = [...moves]
  await ark.renewDue()
  assert.equal(store.get('btcArk.renewHeld'), null)
  const cleared = JSON.parse(store.get('btcArk.renewCleared'))
  assert.equal(cleared.clearedSeq, '2')
  assert.equal(cleared.clearedAt, Date.parse(ts(2)))

  // Step 2: 210 newer in-ceiling movements arrive in Bark's DESC order (212 down to 1).
  const fullDesc = []
  for (let id = 212; id >= 3; id--) fullDesc.push(refreshMove(id, '150', { at: ts(id) }))
  fullDesc.push(moves[0], moves[1])
  activeMoves = fullDesc
  await ark.renewDue()
  const seen = JSON.parse(store.get('btcArk.renewSeen'))
  assert.equal(seen.length, 200)
  assert.equal(seen[0], '13', 'oldest kept is 13 (movements 1..12 evicted first)')
  assert.equal(seen.at(-1), '212', 'newest 212 is retained at the tail')
  assert.ok(!seen.includes('1') && !seen.includes('2'))
  assert.equal(store.get('btcArk.renewHeld'), null, 'evicted ancient movement 1 does not re-trigger hold')
  assert.equal(ark.feeNote(), null)

  // Step 3: Even after another pass and a full reload with movement 1 outside renewSeen, no re-hold.
  await ark.renewDue()
  assert.equal(store.get('btcArk.renewHeld'), null)
  ark.close()
  let afterReloadRefresh = 0
  const reloaded = mount({
    history: () => activeMoves.map((m) => ({ ...m, time: m.time && { ...m.time } })),
    refresh: () => { afterReloadRefresh++; return { refreshed: 0 } },
    schedule_refreshes: () => ({ scheduled: [] }),
  }, store)
  t.after(() => reloaded.ark.close())
  await settled(reloaded.ark)
  assert.ok(afterReloadRefresh >= 1, 'reloaded wallet still renews normally')
  assert.equal(reloaded.ark.feeNote(), null)

  // Step 4: A genuinely newer over-ceiling movement (213 > clearedSeq 2) still triggers renewHeld.
  activeMoves = [refreshMove(213, '880000', { at: ts(213) }), ...fullDesc]
  const before = afterReloadRefresh
  await reloaded.ark.renewDue()
  assert.equal(afterReloadRefresh, before)
  assert.equal(reloaded.ark.feeNote(), BTC_WORDS.renewFeeHeld(fmtBtc(1_000_000n), fmtBtc(880_000n)))
})

test('a malformed board_psbt net greater than plan.amount refuses with null fee and never formats a negative BTC fee', async (t) => {
  const { w } = standIn({
    info: () => INFO,
    balance: () => ({ spendable: '0', total: '0' }),
    exit_estimate: () => ({ fee_rate: 2, coins: [], worth: null }),
    board_address: () => ({ address: 'tb1pboard', key_index: 1, expiry_height: 1, fee: '330' }),
    board_psbt: () => ({ funding_txid: 'ee'.repeat(32), amount: '999999999' }),
  })
  const ark = mountBtcArk({ makeWorker: () => w, mnemonic: () => 'x', decode: decodeBolt11, config: arkConfig({ server: 'https://s', esplora: 'https://e', network: 'testnet4' }) })
  t.after(() => ark.close())
  await ark.open()
  let signed = false, broadcast = false
  const chain = {
    utxos: async () => [{ value: 200000n, confirmed: true }],
    buildUnsigned: async () => ({ psbtHex: '70736274', finish: () => { signed = true; return { hex: '00' } } }),
    broadcast: async () => { broadcast = true; return 'ee' },
  }
  await assert.rejects(ark.board(chain), /took an unreadable fee/)
  assert.equal(signed, false)
  assert.equal(broadcast, false)
  assert.equal(ark.feeNote(), null, 'never formats a negative BTC fee in default mode')
  assert.equal(await ark.board(chain), null, 'boarding stays held for the session')
})

test('sequence-only movements also preserve clearedSeq across >200 DESC rotations', async (t) => {
  let activeMoves = [refreshMove(1, '990000')]
  let refreshN = 0
  const store = memoryStore()
  const { ark } = mount({
    history: () => activeMoves.map((m) => ({ ...m })),
    refresh: () => { refreshN++; return { refreshed: 0 } },
    schedule_refreshes: () => ({ scheduled: [] }),
  }, store)
  t.after(() => ark.close())
  await settled(ark)
  assert.equal(refreshN, 0)
  activeMoves = [refreshMove(2, '150'), refreshMove(1, '990000')]
  await ark.renewDue()
  assert.equal(store.get('btcArk.renewHeld'), null)
  assert.equal(JSON.parse(store.get('btcArk.renewCleared')).clearedSeq, '2')
  const desc = []
  for (let id = 215; id >= 3; id--) desc.push(refreshMove(id, '150'))
  desc.push(refreshMove(2, '150'), refreshMove(1, '990000'))
  activeMoves = desc
  const before = refreshN
  await ark.renewDue()
  assert.equal(refreshN, before + 1)
  assert.equal(store.get('btcArk.renewHeld'), null)
  assert.equal(ark.feeNote(), null)
})

test('an offboard that failed without a fee refusal stops the renewal pass and sets no fee hold', async (t) => {
  let scheduleN = 0
  const store = memoryStore()
  const { ark, asked } = mount({
    refresh: () => ({ refreshed: 0, offboarded: [{ error: 'failed' }] }),
    schedule_refreshes: () => { scheduleN++; return { scheduled: [] } },
  }, store)
  t.after(() => ark.close())
  await settled(ark)
  assert.equal(scheduleN, 0, 'schedule_refreshes is not called when an offboard did not succeed')
  assert.equal(asked.filter((x) => x.command === 'schedule_refreshes').length, 0)
  assert.equal(store.get('btcArk.renewHeld'), null)
  assert.equal(ark.feeNote(), null)
})

test('a refusal whose record could not be read afterwards keeps its hold until a later renewal is newer than that record', async (t) => {
  const before = [refreshMove(1, '100', { at: '2026-06-01T00:00:00Z' })]
  const coinA = refreshMove(2, '150', { at: '2026-06-02T00:00:00Z' })
  let moves = before.slice()
  let phase = 'before'
  let refreshN = 0, scheduleN = 0, threw = false, sawPending = false, readAfter = false, armed = false
  const store = memoryStore()
  const refusedOffboard = feeRefusalError({ what: 'offboard', fee: '200000', amount: '6000000', ceiling: '60000' }).refusal
  const { ark } = mount({
    history: () => {
      if (phase === 'fail-once') {
        phase = 'after'
        threw = true
        throw new Error('the record is busy')
      }
      if (phase === 'after') {
        const raw = store.get('btcArk.renewHeld')
        const held = raw && JSON.parse(raw)
        if (held && held.boundaryPending) sawPending = true
        if (threw) readAfter = true
      }
      return moves.map((m) => ({ ...m, time: m.time && { ...m.time } }))
    },
    refresh: () => {
      refreshN++
      if (!armed) {
        armed = true
        moves = [coinA, ...before]
        phase = 'fail-once'
        return {
          refreshed: 1, amount: '1000000', fee: '150',
          offboarded: [{ vtxo: 'vbig', amount: '6000000', error: 'refused: fee over limit', refused: refusedOffboard }],
        }
      }
      return { refreshed: 0 }
    },
    schedule_refreshes: () => { scheduleN++; return { scheduled: [] } },
  }, store)
  t.after(() => ark.close())
  await ark.open()
  await ark.renewDue()
  await ark.renewDue()
  assert.equal(threw, true, 'the record read after the refusal failed')
  assert.equal(sawPending, true, 'the next readable record still had the boundary to establish')
  assert.equal(readAfter, true)
  assert.equal(refreshN, 1)
  assert.equal(scheduleN, 0, 'nothing is scheduled while the hold stands')
  const held = JSON.parse(store.get('btcArk.renewHeld'))
  assert.equal(held.preflight, true)
  assert.notEqual(held.boundaryPending, true)
  assert.equal(held.seq, '2')
  assert.equal(held.at, Date.parse('2026-06-02T00:00:00Z'))
  assert.equal(ark.feeNote(), BTC_WORDS.renewFeeAsked(fmtBtc(6_000_000n), fmtBtc(200_000n)))
  // A renewal strictly newer than the record, once it can be read, ends the hold.
  moves = [refreshMove(3, '150', { at: '2026-06-03T00:00:00Z' }), coinA, ...before]
  await ark.renewDue()
  assert.equal(store.get('btcArk.renewHeld'), null)
  assert.ok(scheduleN >= 1)
  assert.equal(ark.feeNote(), null)
})
