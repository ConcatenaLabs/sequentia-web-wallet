// btc-ark.js: routes, figures, the board's amount, and the composer's deps.btc on the ark,
// against a stand-in worker that answers as the wallet does.
import { test } from 'node:test'
import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'
import { arkConfig, routeOf, destination, arkFigures, boardAmount, exitReserve, exitEstimateUsable, selectBoardPlan, mountBtcArk, BOARD_MARGIN_SATS, BOARD_FEERATE, BTC_DUST_SATS, EXIT_RESERVE_VBYTES, EXIT_RESERVE_BOARD_VBYTES, EXIT_RESERVE_FLOOR_SATS, RECEIVE_HISTORY_TIMEOUT_MS, BTC_WORDS, exitNoteOf, fmtBtc, towerExcept, ARK_FEE_LIMIT } from './btc-ark.js'
import { decodeBolt11 } from './bolt11.js'
import { forbiddenIn } from './user-trade.js'

// A testnet invoice for 20,000 sat (made by Bark on the testnet4 ark).
const LNTB = 'lntb200u1p4wy0ptsp58klvvgcchzulj3kzftnj037meh8577j75uy903fsyfsupg2ld0sspp5u7vlrjpcpe8z952smk9zn6wefcsz55em92upm0lwsuf26e4hp3gsdq5v3snxgrrdpjkx6eqd9hqxqy9gcqcqz9c9qyysgqhy747ysgx623vxwyt83t875mje9s6kqn4j6flq8f24emqkwy7afhqpw92v23vewqxk8mxulxwg2cr86qyact8tks56v76tlzy45ps3gp87tptd'
const ARK = 'tark1pnglpcr3zqqpqrp6tlztdfmchlyn76tqvxhg8xguspymp8hg4f0jf445aq3yz4p3zqypejs78mq2ctzc8rzmdcclka7j4fe273dlxs87ud70zv3kxdzvl9nq3ywvye'
const TB1 = 'tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx'

test("default mode's BTC words say none of the words default mode never says", () => {
  const extra = ['ark', 'vtxo', 'board', 'offboard', 'sat', 'sats', 'round', 'node', 'room']
  for (const [k, v] of Object.entries(BTC_WORDS)) {
    const text = typeof v === 'function' ? v('0.0001', '0.00001') : v
    assert.deepEqual(forbiddenIn(text), [], k + ': ' + text)
    for (const w of extra) assert.ok(!new RegExp(`(^|[^a-z])${w}([^a-z]|$)`, 'i').test(text), k + ' says ' + w)
  }
})

test('the page names its ark or none', () => {
  assert.deepEqual(arkConfig({ server: 'https://x.test/', esplora: 'https://x.test/testnet4/api', network: 'testnet4' }),
    { server: 'https://x.test', esplora: 'https://x.test/testnet4/api', network: 'testnet4', towers: [], towerDeposits: false })
  // Towers named, deposits only when turned on.
  const c = arkConfig({ server: 'https://s', esplora: 'https://e', network: 'testnet4', towers: ['https://s/btc-watchtower/', 'nope'], tower_deposits: 'yes' })
  assert.deepEqual([c.towers, c.towerDeposits], [['https://s/btc-watchtower'], false])
  assert.equal(arkConfig({ server: 'https://s', esplora: 'https://e', network: 'testnet4', tower_deposits: true }).towerDeposits, true)
  assert.equal(arkConfig(null), null)
  assert.equal(arkConfig({ server: 'x', esplora: 'https://e', network: 'testnet4' }), null)
  assert.equal(arkConfig({ server: 'https://s', esplora: 'https://e', network: 'testnet3' }), null)
  // A plain http server can publish any fee and any lock. Only regtest may name one.
  assert.equal(arkConfig({ server: 'http://s', esplora: 'https://e', network: 'testnet4' }), null)
  assert.equal(arkConfig({ server: 'http://s', esplora: 'https://e', network: 'signet' }), null)
  assert.equal(arkConfig({ server: 'http://s', esplora: 'https://e', network: 'bitcoin' }), null)
  assert.equal(arkConfig({ server: 'http://s', esplora: 'http://e', network: 'regtest' }).server, 'http://s')
})

test('a destination names its route', () => {
  assert.equal(routeOf(LNTB, decodeBolt11), 'invoice')
  assert.equal(routeOf('lightning:' + LNTB, decodeBolt11), 'invoice')
  assert.equal(routeOf(ARK, decodeBolt11), 'ark')
  assert.equal(routeOf(TB1, decodeBolt11), 'chain')
  assert.equal(routeOf('', decodeBolt11), null)
  assert.equal(routeOf('hello', decodeBolt11), null)
  assert.equal(routeOf('lntbgarbage', decodeBolt11), null)   // does not decode
  // The one receive code: BTC goes to its Ark address, else to its address.
  assert.deepEqual(destination(`bitcoin:${TB1}?ark=${ARK}&sequentia=x:00`, decodeBolt11), { route: 'ark', dest: ARK })
  assert.deepEqual(destination(`bitcoin:${TB1}?sequentia=x:00`, decodeBolt11), { route: 'chain', dest: TB1 })
  assert.equal(destination('bitcoin:' + TB1 + '?req-pj=x', decodeBolt11), null)
})

test('one figure: what the ark holds, spendable or on its way', () => {
  const f = arkFigures({ spendable: '9765', pending_board: '99670', claimable_lightning_receive: '0', pending_in_round: '10', total: '109445' })
  assert.deepEqual(f, { total: 109445n, spendable: 9765n, arriving: 99680n, claimable: 0n })
  assert.deepEqual(arkFigures(null), { total: 0n, spendable: 0n, arriving: 0n, claimable: 0n })
  // A Lightning payment the ark can claim is in its figure, and said apart.
  assert.equal(arkFigures({ claimable_lightning_receive: '290484', total: '290484' }).claimable, 290484n)
})

test('a board leaves the funding fee and the ark fee, and keeps to the ark bounds', () => {
  const info = { min_board_sat: '10000', max_vtxo_sat: '5000000' }
  // 200,000 sat in one coin: fee (10.75 + 68 + 43 -> 122 vB) x 2 = 244.
  assert.deepEqual(boardAmount([{ value: 200000, confirmed: true }], info, 330n), { amount: 199756n, chainFee: 244n, inputs: 1 })
  // Unconfirmed coins are not boarded.
  assert.equal(boardAmount([{ value: 200000, confirmed: false }], info, 330n), null)
  // Too little to clear the least board plus its fee and the margin.
  const least = 10000n + 330n + BOARD_MARGIN_SATS + 244n
  assert.equal(boardAmount([{ value: Number(least) - 1, confirmed: true }], info, 330n), null)
  assert.ok(boardAmount([{ value: Number(least), confirmed: true }], info, 330n))
  // More than one coin may hold: the most the ark takes.
  assert.equal(boardAmount([{ value: 9000000, confirmed: true }], info, 330n).amount, 5000000n)
})

test('a board keeps to the bounds the ark\'s server publishes, never to a guess: Second\'s mainnet figures', () => {
  // ark.second.tech's GetArkInfo: largest coin 10,000,000 sat, least board 50,000 sat, no board fee.
  const info = { min_board_sat: '50000', max_vtxo_sat: '10000000', required_board_confirmations: 2 }
  // A board above the largest is cut to it; the rest stays at the address (change).
  assert.equal(boardAmount([{ value: 30_000_000, confirmed: true }], info, 0n).amount, 10_000_000n)
  // So is one from many coins, holding more than the largest in all.
  assert.equal(boardAmount([{ value: 6_000_000, confirmed: true }, { value: 6_000_000, confirmed: true }], info, 0n).amount, 10_000_000n)
  // Below the least board (and the margin over it), no board is attempted: 40,000 and 50,500 sat.
  assert.equal(boardAmount([{ value: 40_000, confirmed: true }], info, 0n), null)
  assert.equal(boardAmount([{ value: 50_500, confirmed: true }], info, 0n), null)
  assert.equal(boardAmount([{ value: 51_244, confirmed: true }], info, 0n).amount, 51_000n)
  // The page's own cap below the largest still holds.
  assert.equal(boardAmount([{ value: 30_000_000, confirmed: true }], info, 0n, BOARD_FEERATE, 2_000_000n).amount, 2_000_000n)
  // Before the server's info is read, nothing is boarded.
  assert.equal(boardAmount([{ value: 30_000_000, confirmed: true }], null, 0n), null)
  // A server that names no largest coin: everything less the fee.
  assert.equal(boardAmount([{ value: 30_000_000, confirmed: true }], { min_board_sat: '50000', max_vtxo_sat: null }, 0n).amount, 29_999_756n)
})

// A stand-in worker: answers 'open' and each command from `answers`, recording what it was asked.
function standIn (answers) {
  const asked = []
  const w = {
    onmessage: null,
    postMessage ({ id, op, args }) {
      asked.push({ op, ...(args.command ? { command: args.command, args: args.args } : {}) })
      let value, error
      try { value = op === 'open' ? true : answers[args.command](args.args) } catch (e) { error = { message: e.message, ...(e && e.refusal ? { refusal: e.refusal } : {}) } }
      setTimeout(() => w.onmessage({ data: error ? { id, ok: false, error } : { id, ok: true, value } }), 0)
    },
    terminate () {},
  }
  return { w, asked }
}

const INFO = { network: 'testnet4', min_board_sat: '10000', max_vtxo_sat: '5000000', vtxo_exit_delta: 72, max_route_delay: 218 }
const SEND_DELTA = 258
const payFee = (fee) => ({ fee: String(fee), max_route_delay: 218, htlc_send_expiry_delta: SEND_DELTA })

test('sends go where the destination says, priced by the wallet first', async () => {
  const { w, asked } = standIn({
    info: () => INFO,
    balance: () => ({ spendable: '50000', total: '50000' }),
    send_fee: () => ({ fee: '0' }),
    send: (a) => ({ sent: a.sats, fee: '0' }),
    pay_fee: () => payFee(200),
    pay: (a) => ({ state: 'complete', preimage: 'ab'.repeat(32), max: a.max_fee_sats }),
    offboard_fee: () => ({ fee: '900' }),
    offboard: () => ({ txid: 'cd'.repeat(32) }),
    history: () => [],
  })
  const ark = mountBtcArk({ makeWorker: () => w, mnemonic: () => 'x', config: arkConfig({ server: 'https://s', esplora: 'https://e', network: 'testnet4' }), decode: decodeBolt11 })
  await ark.open()
  assert.equal(ark.figures().spendable, 50000n)
  const a = await ark.send(ARK, 5000n)
  assert.equal(a.route, 'ark'); assert.equal(a.sent, '5000')
  const b = await ark.send(LNTB)
  assert.equal(b.route, 'invoice'); assert.equal(b.state, 'complete'); assert.equal(b.max, '200')   // the fee quoted is the most it may cost
  const c = await ark.send(TB1, 10000n)
  assert.equal(c.route, 'chain'); assert.equal(c.txid, 'cd'.repeat(32))
  // Too little in the ark: refused before anything is asked to move.
  const n = asked.filter((x) => x.command === 'send' || x.command === 'pay' || x.command === 'offboard').length
  await assert.rejects(ark.send(TB1, 60000n), /not enough here/)
  assert.equal(asked.filter((x) => x.command === 'send' || x.command === 'pay' || x.command === 'offboard').length, n)
  ark.close()
})

test("Max: what the ark can pay a destination, its fee taken off", async () => {
  const { w } = standIn({
    info: () => INFO,
    balance: () => ({ spendable: '50000', total: '50000' }),
    send_fee: () => ({ fee: '0' }),
    // A fee that grows with the amount: 1% plus 500.
    offboard_fee: (a) => ({ fee: String(Math.ceil(Number(a.sats) / 100) + 500) }),
  })
  const ark = mountBtcArk({ makeWorker: () => w, mnemonic: () => 'x', config: arkConfig({ server: 'https://s', esplora: 'https://e', network: 'testnet4' }), decode: decodeBolt11 })
  await ark.open()
  try {
    assert.equal(await ark.max(ARK), 50000n)
    const m = await ark.max(TB1)
    const q = await ark.quote(TB1, m)
    assert.ok(!q.short, 'the most Max offers can be sent')
    assert.ok(50000n - m - q.fee < 2n, 'and nothing is left behind')
    // A code is paid at its Ark part; an invoice names its own amount.
    assert.equal(await ark.max('bitcoin:' + TB1 + '?ark=' + ARK), 50000n)
    assert.equal(await ark.max(LNTB), null)
  } finally { ark.close() }
})

test('a board: the server cosigns before the page signs and sends the funding', async () => {
  const order = []
  const reserve = exitReserve({ fee_rate: 2, coins: [], worth: null })
  const expected = boardAmount([{ value: 200000n, confirmed: true }], INFO, 330n, BOARD_FEERATE, null, reserve)
  const { w } = standIn({
    info: () => INFO,
    balance: () => ({ spendable: '0', total: '0' }),
    exit_estimate: () => ({ fee_rate: 2, coins: [], worth: null }),
    board_address: (a) => { order.push('address'); return { address: 'tb1pboard', key_index: 7, expiry_height: 160000, fee: '330', asked: a.sats } },
    board_psbt: (a) => { order.push('cosign:' + a.psbt + ':' + a.key_index + ':' + a.expiry_height); return { funding_txid: 'ee'.repeat(32), amount: String(expected.amount - 330n) } },
  })
  const ark = mountBtcArk({ makeWorker: () => w, mnemonic: () => 'x', config: arkConfig({ server: 'https://s', esplora: 'https://e', network: 'testnet4' }), decode: decodeBolt11 })
  await ark.open()
  const chain = {
    utxos: async () => [{ value: 200000n, confirmed: true }, { value: 5000n, confirmed: false }],
    buildUnsigned: async (address, sats) => { order.push('build:' + address + ':' + sats); return { psbtHex: '70736274ff', finish: () => { order.push('sign'); return { hex: '0200' } } } },
    broadcast: async (hex) => { order.push('broadcast:' + hex); return 'ee'.repeat(32) },
  }
  const r = await ark.board(chain)
  assert.equal(r.txid, 'ee'.repeat(32))
  assert.deepEqual(order, ['address', 'build:tb1pboard:' + expected.amount, 'cosign:70736274ff:7:160000', 'sign', 'broadcast:0200'])
  // Nothing confirmed: nothing boarded.
  const none = await ark.board({ ...chain, utxos: async () => [{ value: 200000n, confirmed: false }] })
  assert.equal(none, null)
  ark.close()
})

test('a refused cosign signs nothing', async () => {
  let signed = false
  const { w } = standIn({
    info: () => INFO,
    balance: () => ({ spendable: '0', total: '0' }),
    exit_estimate: () => ({ fee_rate: 2, coins: [], worth: null }),
    board_address: () => ({ address: 'tb1pboard', key_index: 1, expiry_height: 1, fee: '330' }),
    board_psbt: () => { throw new Error('error requesting board cosign') },
  })
  const ark = mountBtcArk({ makeWorker: () => w, mnemonic: () => 'x', config: arkConfig({ server: 'https://s', esplora: 'https://e', network: 'testnet4' }), decode: decodeBolt11 })
  await ark.open()
  await assert.rejects(ark.board({
    utxos: async () => [{ value: 200000n, confirmed: true }],
    buildUnsigned: async () => ({ psbtHex: '00', finish: () => { signed = true; return { hex: '00' } } }),
    broadcast: async () => { throw new Error('never') },
  }), /board cosign/)
  assert.equal(signed, false)
  ark.close()
})

// A payment name's invoice, made by Bark's server with the description-hash patch on regtest: it
// commits to sha256 of the name's metadata.
const NAME_INV = 'lnbcrt210u1p40lt9jsp50tfqkazpg4sdstwa4gkck4t4lu3ap3jup92mjqcf0chqez3fw5mqpp5a0yv5yts6l02u95qc8vc4sfy6mlravxrcyk5fy26skyagcr5clrqhp5n2ahg7dp682k35pqu79d53de3gq9m6x4d29395vf9kmgfdwwnt2scqzru9qyysgqa79hgfqk3w72lx6up27weuth397awsntnvsjndnhdcmseqfq9pc8482nsvrhqaw8ccseqtczqj0pezn3mfcccmydqgguaw5uwl7krecp0x2x4h'
const NAME_H = '9abb7479a1d1d568d020e78ada45b98a005de8d56a8b12d1892db684b5ce9ad5'

test('a committed invoice: the ark is asked for the hash, and an invoice without it is refused', async () => {
  let answer = { invoice: NAME_INV, payment_hash: 'eb', expires_at: 1 }
  const { w, asked } = standIn({ info: () => INFO, balance: () => ({ spendable: '0', total: '0' }), invoice: () => answer })
  const ark = mountBtcArk({ makeWorker: () => w, mnemonic: () => 'x', config: arkConfig({ server: 'https://s', esplora: 'https://e', network: 'testnet4' }), decode: decodeBolt11 })
  assert.equal((await ark.invoiceCommitted(21000n, NAME_H.toUpperCase())).invoice, NAME_INV)
  assert.deepEqual(asked.find((x) => x.command === 'invoice').args, { sats: '21000', description_hash: NAME_H })
  // An answer without that hash (a memo, or another hash) never reaches the payer.
  answer = { invoice: LNTB, payment_hash: 'e7', expires_at: 1 }
  await assert.rejects(ark.invoiceCommitted(21000n, NAME_H), /does not commit to the description asked for/)
  answer = { invoice: NAME_INV, payment_hash: 'eb', expires_at: 1 }
  await assert.rejects(ark.invoiceCommitted(21000n, '00'.repeat(32)), /does not commit to the description asked for/)
  await assert.rejects(ark.invoiceCommitted(21000n, 'abcd'), /64 hex characters/)
  ark.close()
})

test("the composer's deps.btc on the ark: pay within the ticket's fee and lock, statuses mapped", async () => {
  const { w, asked } = standIn({
    info: () => INFO,
    balance: () => ({ spendable: '30000', total: '30000' }),
    pay_fee: () => payFee(125),
    pay: (a) => ({ state: 'complete', preimage: 'aa'.repeat(32) }),
    pay_status: () => ({ state: 'none' }),
    invoice: (a) => ({ invoice: LNTB, payment_hash: 'e799f1c8380e4e22d150dd8a29e9d94e202a533b2ab81dbfee8712ad66b70c51', expires_at: 1 }),
    receive_status: () => ({ state: 'paid', preimage: 'bb'.repeat(32) }),
  })
  const ark = mountBtcArk({ makeWorker: () => w, mnemonic: () => 'x', config: arkConfig({ server: 'https://s', esplora: 'https://e', network: 'testnet4' }), decode: decodeBolt11 })
  assert.equal(ark.lightning(), null)   // not before the wallet is open
  await ark.open()
  const btc = ark.lightning()
  assert.equal(await btc.balance(), 30000n)
  // The lock a payment from the ark can take: the send expiry the quote names (258) and the exit after it (72).
  assert.deepEqual(await btc.payRoute(LNTB), { fee: 125n, delay: SEND_DELTA + 72 })
  const d = await btc.decode(LNTB)
  assert.equal(d.sats, 20000n)
  assert.deepEqual(await btc.pay({ invoice: LNTB, maxFeeSats: 125n, maxDelay: 366 }), { state: 'complete', preimage: 'aa'.repeat(32) })
  const p = asked.find((x) => x.command === 'pay')
  assert.deepEqual(p.args, { invoice: LNTB, max_fee_sats: '125', sats: '20000', max_send_expiry: 288, max_delay: 366, wait: true })
  assert.deepEqual(await btc.payStatus('00'), { state: 'none' })
  assert.deepEqual(await btc.invoiceStatus('00'), { status: 'paid', preimage: 'bb'.repeat(32) })
  ark.close()
})

test("a store made before another device boarded takes in the phrase's coins from the server at open", async () => {
  let held = '0'
  const { w, asked } = standIn({
    info: () => INFO,
    balance: () => ({ spendable: held, total: held }),
    // The server's recovery mailbox holds a coin another wallet of the phrase boarded.
    catch_up: () => { held = '299426'; return { recovered: ['ab'.repeat(32) + ':0'], recovered_sat: '299426', spent_elsewhere: [], failed: [], complete: true } },
  })
  const changes = []
  const ark = mountBtcArk({ makeWorker: () => w, mnemonic: () => 'x', config: arkConfig({ server: 'https://s', esplora: 'https://e', network: 'testnet4' }),
    decode: decodeBolt11, onChange: (f) => changes.push(f.spendable) })
  await ark.open()
  assert.equal(ark.figures().spendable, 0n, 'the store alone knows nothing of it')
  for (let i = 0; i < 20 && ark.figures().spendable === 0n; i++) await new Promise((r) => setTimeout(r, 5))
  assert.equal(ark.figures().spendable, 299426n, 'the figure shows the coin once the server is asked')
  assert.deepEqual(asked.filter((x) => x.command).map((x) => x.command).slice(0, 4), ['info', 'balance', 'catch_up', 'balance'])
  assert.deepEqual(changes, [299426n])
  ark.close()
})

test('a board another browser made and never registered is found on the chain at open', async () => {
  let held = '0'
  const { w, asked } = standIn({
    info: () => INFO,
    balance: () => ({ spendable: held, total: held }),
    // Nothing in the mailbox; the phrase's own funding of a board is on the chain.
    catch_up: () => {
      held = '399456'
      return { recovered: [], recovered_sat: '0', spent_elsewhere: [], failed: [], complete: true,
        boards: [{ funding: 'cd'.repeat(32) + ':0', amount: '399756', vtxo: 'ef'.repeat(32) + ':0', outcome: 'adopted' }] }
    },
  })
  const ark = mountBtcArk({ makeWorker: () => w, mnemonic: () => 'x', config: arkConfig({ server: 'https://s', esplora: 'https://e', network: 'testnet4' }),
    decode: decodeBolt11 })
  await ark.open()
  for (let i = 0; i < 20 && ark.figures().spendable === 0n; i++) await new Promise((r) => setTimeout(r, 5))
  assert.equal(ark.figures().spendable, 399456n, 'the board is held once the wallet has looked')
  assert.ok(asked.some((x) => x.command === 'catch_up'))
  ark.close()
})

test('a wallet whose package has no catch_up opens as before', async () => {
  const { w } = standIn({ info: () => INFO, balance: () => ({ spendable: '7', total: '7' }) })
  const ark = mountBtcArk({ makeWorker: () => w, mnemonic: () => 'x', config: arkConfig({ server: 'https://s', esplora: 'https://e', network: 'testnet4' }), decode: decodeBolt11 })
  await ark.open()
  await new Promise((r) => setTimeout(r, 20))
  assert.equal(ark.figures().spendable, 7n)
  ark.close()
})

// A coin of the Bitcoin ark left past its expiry is swept by the server, which takes it in a round
// later only by its own choice: the wallet renews the coins that are due by itself, at open and
// after each sync. (This stand-in has
// no schedule_refreshes, as a package built before it: the refresh runs all the same.)
test('the coins near their expiry are renewed by the wallet itself: at open, and once at a time', async () => {
  let due = 2
  const { w, asked } = standIn({
    info: () => INFO,
    balance: () => ({ spendable: '1000', total: '1000' }),
    catch_up: () => ({ recovered: [], recovered_sat: '0', spent_elsewhere: [], failed: [], complete: true }),
    history: () => [],
    coins: () => ({ coins: [] }),
    refresh: () => { const n = due; due = 0; return { refreshed: n } },
  })
  const logs = []
  const ark = mountBtcArk({ makeWorker: () => w, mnemonic: () => 'x', config: arkConfig({ server: 'https://s', esplora: 'https://e', network: 'testnet4' }), decode: decodeBolt11, log: (...a) => logs.push(a.join(' ')) })
  await ark.open()
  for (let i = 0; i < 40 && !asked.some((x) => x.command === 'refresh'); i++) await new Promise((r) => setTimeout(r, 5))
  const order = asked.filter((x) => x.command).map((x) => x.command)
  assert.ok(order.indexOf('refresh') > order.indexOf('catch_up'), 'renewed after the catch-up at open: ' + order.join(','))
  await new Promise((r) => setTimeout(r, 20))
  assert.ok(logs.some((l) => /renewed 2 coin\(s\) near their expiry/.test(l)), logs.join(' | '))
  // Two asks at once: one refresh.
  const before = asked.filter((x) => x.command === 'refresh').length
  await Promise.all([ark.renewDue(), ark.renewDue()])
  assert.equal(asked.filter((x) => x.command === 'refresh').length, before + 1)
  ark.close()
})

// The renewal of each coin is scheduled with the server, so it runs with the page closed: at open
// (and after each sync), after the wallet renews what is due. A fee over the ceiling found there
// schedules nothing (a scheduled renewal cannot be taken back).
test('a renewal the server runs by itself is scheduled for each coin, after what is due is renewed', async (t) => {
  let fresh = 3
  const { w, asked } = standIn({
    info: () => INFO,
    balance: () => ({ spendable: '1000', total: '1000' }),
    catch_up: () => ({ recovered: [], recovered_sat: '0', spent_elsewhere: [], failed: [], complete: true }),
    history: () => [],
    coins: () => ({ coins: [] }),
    schedule_refreshes: () => { const n = fresh; fresh = 0; return { scheduled: n ? [{ height: 1944, vtxos: ['a', 'b'], amount: '700' }, { height: 2001, vtxos: ['c'], amount: '300' }] : [] } },
    refresh: () => ({ refreshed: 0 }),
  })
  const logs = []
  const ark = mountBtcArk({ makeWorker: () => w, mnemonic: () => 'x', config: arkConfig({ server: 'https://s', esplora: 'https://e', network: 'testnet4' }), decode: decodeBolt11, log: (...a) => logs.push(a.join(' ')) })
  t.after(() => ark.close())
  await ark.open()
  // What is due is renewed first, so the schedule is logged only after that refresh has answered.
  for (let i = 0; i < 40 && !logs.some((l) => /renewal scheduled for 3 coin/.test(l)); i++) await new Promise((r) => setTimeout(r, 5))
  const order = asked.filter((x) => x.command).map((x) => x.command)
  assert.ok(order.indexOf('refresh') > order.indexOf('catch_up'), order.join(','))
  assert.ok(order.indexOf('schedule_refreshes') > order.indexOf('refresh'), order.join(','))
  assert.ok(logs.some((l) => /renewal scheduled for 3 coin\(s\), heights 1944,2001/.test(l)), logs.join(' | '))
  // Nothing new to schedule: nothing logged, the refresh still asked.
  const count = (c) => asked.filter((x) => x.command === c).length
  await ark.renewDue()   // the pass at open, if it is still running
  const s0 = count('schedule_refreshes'), r0 = count('refresh'), n = logs.length
  await ark.renewDue()
  assert.equal(count('schedule_refreshes'), s0 + 1)
  assert.equal(count('refresh'), r0 + 1)
  assert.deepEqual(asked.filter((x) => x.command === 'refresh').at(-1).args.fee_limit, ARK_FEE_LIMIT)
  assert.deepEqual(asked.filter((x) => x.command === 'schedule_refreshes').at(-1).args.fee_limit, ARK_FEE_LIMIT)
  assert.ok(!logs.slice(n).some((l) => /renewal scheduled/.test(l)))
})

// #376: a payment the payee holds read "Paid" at once, and stayed so when it came back.
test('an invoice the payee holds is pending until they take it, and comes back when they do not', async () => {
  const states = { pay: 'pending', status: ['pending', 'pending', 'none'] }
  const { w, asked } = standIn({
    info: () => INFO,
    balance: () => ({ spendable: '50000', total: '50000' }),
    pay_fee: () => payFee(77),
    pay: () => ({ state: states.pay, fee: '77', amount: '500' }),
    pay_status: (a) => ({ state: states.status.shift() || 'none', hash: a.hash }),
  })
  const ark = mountBtcArk({ makeWorker: () => w, mnemonic: () => 'x', config: arkConfig({ server: 'https://s', esplora: 'https://e', network: 'testnet4' }), decode: decodeBolt11 })
  await ark.open()
  const r = await ark.send(LNTB)
  assert.equal(r.state, 'pending', 'held by the payee: not paid')
  assert.match(r.hash, /^[0-9a-f]{64}$/)
  const out = await ark.payOutcome(r.hash, { everyMs: 1 })
  assert.equal(out.state, 'came-back')
  assert.equal(asked.filter((x) => x.command === 'pay_status').length, 3)
  assert.ok(asked.filter((x) => x.command === 'pay_status').every((x) => x.args.drive === true && x.args.hash === r.hash))
  states.status = ['pending', 'complete']
  const done = await ark.payOutcome(r.hash, { everyMs: 1 })
  assert.equal(done.state, 'complete')
  assert.deepEqual(forbiddenIn(BTC_WORDS.payWaiting), [])
  assert.deepEqual(forbiddenIn(BTC_WORDS.payCameBack), [])
  ark.close()
})

// #501: a coin leaves the ark alone only by the wallet's one rule (exit_auto), and default mode
// says what happened and what it cost, in its own words.
test('what default mode says about BTC leaving alone', () => {
  assert.equal(exitNoteOf({ action: 'none', ark: 'answering', progress: null }), null)
  assert.equal(exitNoteOf({ action: 'none', ark: 'unreachable', not_worth: [] }), null)
  assert.equal(fmtBtc(209340n), '0.0020934')
  assert.equal(fmtBtc(100000000n), '1')
  const started = exitNoteOf({ action: 'started', ark: 'unreachable', started: { amount: '209340', cost: '8695' }, progress: { pending: 3 } })
  assert.equal(started.kind, 'started')
  assert.equal(started.text, BTC_WORDS.exitStarted('0.0020934', '0.00008695'))
  assert.equal(exitNoteOf({ action: 'none', ark: 'unreachable', progress: { pending: 1, exits: [{ state: 'waiting_out_its_delay' }] } }, { pendingSats: 98250n }).text, BTC_WORDS.exitMoving('0.0009825'))
  // Before the wallet counts it as leaving, the amount the start priced is said.
  assert.equal(exitNoteOf({ action: 'none', ark: 'unreachable', progress: { exits: [{ state: 'on_its_way' }] } }, { lastAmount: '159840' }).text, BTC_WORDS.exitMoving('0.0015984'))
  // A claim already sent is not 'moving': what arrived is said instead.
  assert.equal(exitNoteOf({ action: 'none', ark: 'unreachable', progress: { pending: 1, exits: [{ state: 'claiming' }] } }, { pendingSats: 98250n }), null)
  const arrived = exitNoteOf({ action: 'none', ark: 'unreachable', progress: { pending: 0, claimed: { amount: '98250' } } }, { lastCost: '8695' })
  assert.equal(arrived.kind, 'arrived'); assert.match(arrived.text, /0\.0009825 BTC arrived at your Bitcoin address.*about 0\.00008695 BTC/)
  const needs = exitNoteOf({ action: 'cannot_start', ark: 'refused', amount: '99670', needed: '1382', available: '0' })
  assert.equal(needs.text, BTC_WORDS.exitNeedsFees('0.0009967', '0.00001382'))
  const small = exitNoteOf({ action: 'none', ark: 'unreachable', not_worth: [{ amount: '2000' }] })
  assert.equal(small.text, BTC_WORDS.exitNotWorth('0.00002'))
  // While the ark answers, a coin too small to leave alone says nothing.
  assert.equal(exitNoteOf({ action: 'none', ark: 'answering', not_worth: [{ amount: '2000' }] }), null)
})

test('the wallet asks its one rule at open and holds what arrives at the address while a coin leaves', async (t) => {
  const { w, asked } = standIn({
    info: () => INFO,
    balance: () => ({ spendable: '0', pending_exit: '209340', total: '209340' }),
    catch_up: () => ({ recovered: [], recovered_sat: '0', spent_elsewhere: [], failed: [], complete: true }),
    schedule_refreshes: () => { throw new Error('the server cannot be reached') },
    refresh: () => { throw new Error('the server cannot be reached') },
    exit_auto: () => ({ action: 'started', ark: 'unreachable', not_worth: [], started: { started: ['a:0'], amount: '209340', cost: '8695' }, progress: { pending: 1 } }),
    exit_estimate: () => ({ coins: [] }),
  })
  const kept = new Map()
  const ark = mountBtcArk({ makeWorker: () => w, mnemonic: () => 'x', config: arkConfig({ server: 'https://s', esplora: 'https://e', network: 'testnet4' }), decode: decodeBolt11,
    store: { get: (k) => kept.get(k) ?? null, set: (k, v) => kept.set(k, v) } })
  t.after(() => ark.close())
  await ark.open()
  for (let i = 0; i < 60 && !ark.exitNote(); i++) await new Promise((r) => setTimeout(r, 5))
  assert.ok(asked.some((x) => x.command === 'exit_auto'))
  assert.equal(ark.exitNote(), BTC_WORDS.exitStarted('0.0020934', '0.00008695'))
  assert.equal(ark.exitHolds(), true)
  assert.equal(kept.get('btcArk.exitCost'), '8695')
  // Asked again at once: not before its time.
  const n = asked.filter((x) => x.command === 'exit_auto').length
  await ark.exitCheck()
  assert.equal(asked.filter((x) => x.command === 'exit_auto').length, n)
})

// A coin gets either a tower or a renewal the server runs, never both (a scheduled renewal cannot be
// cancelled with the ark) and never neither: the plan comes first, and the renewals leave out only
// the coins a tower holds.
test('towers: the plan before the renewals; deposits only when turned on; never both, never neither', async () => {
  assert.deepEqual(towerExcept({ covered: [{ vtxo: 'a' }], no_refresh: ['a', 'b'] }, ['c']).sort(), ['a', 'c'])
  const run = async (cfg, plan, towerAnswers = {}) => {
    const store = new Map()
    const posts = []
    const { w, asked } = standIn({
      info: () => INFO, balance: () => ({ spendable: '1000', total: '1000' }),
      catch_up: () => ({ recovered: [], recovered_sat: '0', spent_elsewhere: [], failed: [], complete: true }),
      history: () => [], coins: () => ({ coins: [] }),
      tower_plan: (a) => { if (plan instanceof Error) throw plan; return plan(a) },
      schedule_refreshes: () => ({ scheduled: [] }), refresh: () => ({ refreshed: 0 }),
    })
    const fetch = async (url, o = {}) => {
      if (url.endsWith('/v1/info')) return { ok: true, json: async () => ({ kind: 'bitcoin-ark-watchtower' }) }
      posts.push({ url, body: JSON.parse(o.body) })
      const code = towerAnswers[url] ?? 200
      return { ok: code === 200, status: code }
    }
    const ark = mountBtcArk({ makeWorker: () => w, mnemonic: () => 'x', decode: decodeBolt11, fetch,
      config: arkConfig({ server: 'https://s', esplora: 'https://e', network: 'testnet4', towers: ['https://t'], ...cfg }),
      store: { get: (k) => store.get(k) ?? null, set: (k, v) => v == null ? store.delete(k) : store.set(k, v) } })
    await ark.open(); await ark.renewDue()
    for (let i = 0; i < 40 && !asked.some((x) => x.command === 'refresh'); i++) await new Promise((r) => setTimeout(r, 5))
    ark.close()
    const order = asked.filter((x) => x.command).map((x) => x.command)
    const sched = asked.filter((x) => x.command === 'schedule_refreshes').map((x) => x.args.except)
    return { order, sched, posts, store, plans: asked.filter((x) => x.command === 'tower_plan').map((x) => x.args) }
  }
  const plan = () => ({ deposit: [{ tower: 'https://t', vtxo: 'b', claim_txid: 'c1', body: { vtxo: 'B' } }], withdraw: [], covered: [], no_refresh: ['b'] })
  // Off (the default): the plan is asked with no tower, nothing is sent, and every coin is renewed.
  const off = await run({}, (a) => { assert.deepEqual(a.towers, []); return { deposit: [], withdraw: [], covered: [], no_refresh: [] } })
  assert.ok(off.order.indexOf('tower_plan') < off.order.indexOf('schedule_refreshes'), off.order.join(','))
  assert.deepEqual(off.sched[0], [])
  assert.equal(off.posts.length, 0)
  // On: the deposit is sent; a coin the tower took is left out of the renewals and kept.
  const on = await run({ tower_deposits: true }, plan)
  assert.deepEqual(on.posts, [{ url: 'https://t/v1/deposit', body: { vtxo: 'B' } }])
  assert.deepEqual(on.sched[0], ['b'])
  assert.deepEqual(JSON.parse(on.store.get('btcArk.towers')), [{ tower: 'https://t', vtxo: 'b', claim_txid: 'c1' }])
  // A deposit the tower refused: the coin is renewed as any other (never neither).
  const refused = await run({ tower_deposits: true }, plan, { 'https://t/v1/deposit': 503 })
  assert.deepEqual(refused.sched[0], [])
  // A plan that fails leaves out the coins a tower holds, and nothing else.
  const failed = await run({}, new Error('busy'))
  assert.deepEqual(failed.sched[0], [])
})


// #522: a refusal of the ark's server is said in default mode's words, never the server's.
import { arkRefused } from './btc-ark.js'
test("the ark's server refusing is recognised, including HTLC send-expiry refusals, and default mode never says 'ark'", async () => {
  const live = `An error occurred while communicating with the server: code: 'Client specified an invalid argument', message: "bad user input: fee rate too low: provided = 7500, minimum = 25000"`
  const sendExpiryRefusals = [
    `refused: a payment from the ark could hold the wallet's coins longer than the 288 blocks and the exit delay it allows`,
    `refused: a payment from the ark may now hold the wallet's coins 400 blocks, more than the 278 the trade allowed`,
    `refused: a payment from the ark may lock for 300 blocks, more than the 288 allowed`,
    `refused: the ark did not name a send expiry within the blocks the wallet allows`,
    `refused: the payment names no send expiry the wallet allows`,
    `refused: the payment names no lock bound the wallet allows`,
    `refused: the wallet's own Ark HTLC coins would stay locked for 500 blocks, more than the 288 allowed`,
    `'max_send_expiry' is not a positive whole number of blocks`,
  ]
  assert.equal(arkRefused(live), true)
  assert.equal(arkRefused('An error occurred: ' + live), true, 'as the faucet passes it on')
  for (const m of sendExpiryRefusals) assert.equal(arkRefused(m), true, m)
  assert.equal(arkRefused('not enough here'), false)
  assert.equal(arkRefused('the payment failed'), false)
  for (const t of [BTC_WORDS.refusedLater, BTC_WORDS.refusedChain('0.0002'), BTC_WORDS.faucetLater, BTC_WORDS.payTooLarge]) {
    assert.deepEqual(forbiddenIn(t), [], t)
    assert.ok(!/server|grpc|fee rate|code:/i.test(t), t)
  }

  // Extract btcFailText directly from index.html and verify default mode never leaks 'ark'.
  const html = readFileSync(new URL('./index.html', import.meta.url), 'utf8')
  const start = html.indexOf('function btcFailText(')
  const end = html.indexOf('\n}\n', start) + 2
  const fnSrc = html.slice(start, end)
  const makeFailText = ({ dev = false, chain = 0n } = {}) => new Function(
    'devMode', 'arkRefused', 'btcOnchainShown', 'btcBalance', 'BTC_WORDS', 'fmtAtoms', 'prettyErr', 'console',
    'return ' + fnSrc
  )(() => dev, arkRefused, (b) => b, chain, BTC_WORDS, (s) => fmtBtc(s), (e) => e?.message ?? String(e), { warn () {} })

  // Also capture the exact Error thrown by ark.send(LNTB) when htlc_send_expiry_delta is missing.
  const { w } = standIn({
    info: () => INFO,
    balance: () => ({ spendable: '50000', total: '50000' }),
    pay_fee: () => ({ fee: '100', max_route_delay: 218 }),
  })
  const ark = mountBtcArk({ makeWorker: () => w, mnemonic: () => 'x', config: arkConfig({ server: 'https://s', esplora: 'https://e', network: 'testnet4' }), decode: decodeBolt11 })
  await ark.open()
  let liveSendErr = null
  try { await ark.send(LNTB) } catch (e) { liveSendErr = e }
  ark.close()
  assert.ok(liveSendErr, 'missing send expiry refused ark.send')

  const extra = ['ark', 'vtxo', 'board', 'offboard', 'sat', 'sats', 'round', 'node', 'room', 'htlc']
  const failInvoice = makeFailText({ dev: false, chain: 20000n })
  const failAddr = makeFailText({ dev: false, chain: 20000n })
  for (const err of [liveSendErr, ...sendExpiryRefusals.map((m) => new Error(m)), new Error('unexpected ark vtxo failure')]) {
    for (const [opts, want] of [[{ invoice: true }, BTC_WORDS.refusedLater], [{ invoice: false }, err.message.includes('unexpected') ? BTC_WORDS.refusedLater : BTC_WORDS.refusedChain('0.0002')]]) {
      const shown = (opts.invoice ? failInvoice : failAddr)(err, opts)
      assert.equal(shown, want)
      assert.deepEqual(forbiddenIn(shown), [], shown)
      for (const word of extra) assert.ok(!new RegExp(`(^|[^a-z])${word}([^a-z]|$)`, 'i').test(shown), `${shown} leaked ${word}`)
    }
  }
  // Developer mode preserves the raw refusal message for diagnostics.
  const devFail = makeFailText({ dev: true })
  assert.match(devFail(liveSendErr, { invoice: true }), /288 blocks/)
})

// #376, seen live in WF1: the payee held the payment past the call's time, and the page said
// "Nothing was sent: the wallet did not answer in time" while the coins were out, then back.
test('a payment whose call times out is followed by its hash, not said unsent', async () => {
  let status = 'pending', payErr = 'the wallet did not answer in time'
  const { w } = standIn({
    info: () => INFO,
    balance: () => ({ spendable: '50000', total: '50000' }),
    pay_fee: () => payFee(77),
    pay: () => { throw new Error(payErr) },
    pay_status: (a) => ({ state: status, hash: a.hash }),
  })
  const ark = mountBtcArk({ makeWorker: () => w, mnemonic: () => 'x', config: arkConfig({ server: 'https://s', esplora: 'https://e', network: 'testnet4' }), decode: decodeBolt11 })
  await ark.open()
  const held = await ark.send(LNTB)
  assert.equal(held.state, 'pending', 'on its way, not "nothing was sent"')
  assert.match(held.hash, /^[0-9a-f]{64}$/)
  status = 'failed'
  payErr = 'connection reset'
  assert.equal((await ark.send(LNTB)).state, 'pending', 'gone out and failed back: followed, and payOutcome says it came back')
  assert.equal((await ark.payOutcome(held.hash, { everyMs: 1 })).state, 'came-back')
  // A refusal (not a timeout) whose hash the wallet never recorded stands as it is.
  status = 'none'
  payErr = 'bad user input: requested expiry is too low'
  await assert.rejects(ark.send(LNTB), /expiry is too low/, 'never sent: the error stands')
  ark.close()
})

test('ark receive quote and settled movement expose net BTC and actual receive fee', async () => {
  const { w, asked } = standIn({
    info: () => INFO,
    balance: () => ({ spendable: '950', total: '950' }),
    receive_fee: () => ({ fee: '50', net: '950' }),
    receive_status: () => ({ state: 'paid', amount: '1000', preimage: 'bb' }),
    history: () => [{ status: 'successful', subsystem: { name: 'bark.lightning_receive' }, metadata: { payment_hash: 'abcd' }, effective_balance: 950 }],
  })
  const ark = mountBtcArk({ makeWorker: () => w, mnemonic: () => 'x', config: arkConfig({ server: 'https://s', esplora: 'https://e', network: 'testnet4' }), decode: decodeBolt11 })
  await ark.open()
  assert.deepEqual(await ark.receiveFee(1000n), { fee: '50', net: '950' })
  assert.deepEqual(asked.find(x => x.command === 'receive_fee').args, { sats: '1000' })
  assert.deepEqual(await ark.lightning().invoiceStatus('ABCD'), { status: 'paid', preimage: 'bb', net: '950', receiveFee: '50' })
  assert.deepEqual(await ark.lightning().invoiceStatus('other'), { status: 'paid', preimage: 'bb' })
  ark.close()
})

test('a paid receive names the net and fee beside the amount paid, and the page shows the net', async () => {
  let state = 'paid'
  let movements = [{ status: 'successful', subsystem: { name: 'bark.lightning_receive' }, metadata: { payment_hash: 'abcd' }, effective_balance: 950 }]
  const { w, asked } = standIn({
    info: () => INFO,
    balance: () => ({ spendable: '950', total: '950' }),
    receive_status: () => ({ state, amount: '1000' }),
    history: () => movements,
  })
  const ark = mountBtcArk({ makeWorker: () => w, mnemonic: () => 'x', config: arkConfig({ server: 'https://s', esplora: 'https://e', network: 'testnet4' }), decode: decodeBolt11 })
  await ark.open()
  assert.deepEqual(await ark.received('ABCD'), { state: 'paid', amount: '1000', net: '950', receiveFee: '50' })
  assert.deepEqual(await ark.received('other'), { state: 'paid', amount: '1000' })
  // A figure above the amount paid is not a net of it.
  movements = [{ ...movements[0], effective_balance: 1001 }]
  assert.deepEqual(await ark.received('abcd'), { state: 'paid', amount: '1000' })
  state = 'pending'
  const before = asked.filter((x) => x.command === 'history').length
  assert.deepEqual(await ark.received('abcd'), { state: 'pending', amount: '1000' })
  assert.equal(asked.filter((x) => x.command === 'history').length, before, 'the history is read only once paid')
  ark.close()
  const html = readFileSync(new URL('./index.html', import.meta.url), 'utf8')
  assert.match(html, /BTC_WORDS\.received\(fmtAtoms\(BigInt\(r\.net \|\| r\.amount \|\| sats\), 8\)\)/)
})

const paidReceive = (history, amount = '1000') => {
  const { w } = standIn({ info: () => INFO, balance: () => ({ spendable: '950', total: '950' }), receive_status: () => ({ state: 'paid', amount, preimage: 'bb' }), history })
  return { w, ark: mountBtcArk({ makeWorker: () => w, mnemonic: () => 'x', config: arkConfig({ server: 'https://s', esplora: 'https://e', network: 'testnet4' }), decode: decodeBolt11 }) }
}
const receipt = (effective_balance, extra = {}) => ({ status: 'successful', subsystem: { name: 'bark.lightning_receive' }, metadata: { payment_hash: 'abcd' }, effective_balance, ...extra })

test('malformed history entries are passed over: a paid receive never throws, and takes a well formed one', async () => {
  const bad = [null, 7, 'x', {}, receipt('12.5'), receipt('abc'), receipt(''), receipt(-950), receipt(0), receipt(1.5), receipt({}), receipt(null), receipt(950, { metadata: { payment_hash: 5 } })]
  let movements = bad
  const { ark } = paidReceive(() => movements)
  await ark.open()
  assert.deepEqual(await ark.received('abcd'), { state: 'paid', amount: '1000', preimage: 'bb' })
  movements = [...bad, receipt('950')]
  assert.equal((await ark.received('abcd')).net, '950')
  assert.equal((await ark.lightning().invoiceStatus('abcd')).receiveFee, '50')
  ark.close()
  for (const amount of ['abc', '-1', '1.5']) {
    const x = paidReceive(() => [receipt(950)], amount)
    await x.ark.open()
    assert.deepEqual(await x.ark.received('abcd'), { state: 'paid', amount, preimage: 'bb' })
    x.ark.close()
  }
})

test('of several successful receives of one hash, the largest figure within the amount paid is the net', async () => {
  const { ark } = paidReceive(() => [receipt(1200), receipt(400), receipt(950), receipt(-5)])
  await ark.open()
  assert.deepEqual(await ark.received('abcd'), { state: 'paid', amount: '1000', preimage: 'bb', net: '950', receiveFee: '50' })
  ark.close()
})

test('a history that does not answer holds "paid" back a few seconds, not the wallet\'s full wait', async (t) => {
  const { w, ark } = paidReceive(() => [])
  await ark.open()
  const post = w.postMessage
  let asked
  const historyAsked = new Promise((resolve) => { asked = resolve })
  t.mock.timers.enable({ apis: ['setTimeout'] })
  w.postMessage = (m) => {
    if (m.args.command === 'history') return asked()
    if (m.args.command === 'receive_status') return queueMicrotask(() => w.onmessage({ data: { id: m.id, ok: true, value: { state: 'paid', amount: '1000' } } }))
    post(m)
  }
  let got = null
  const p = ark.received('abcd').then((r) => { got = r })
  await historyAsked
  t.mock.timers.tick(RECEIVE_HISTORY_TIMEOUT_MS - 1)
  await new Promise((r) => setImmediate(r))
  assert.equal(got, null)
  t.mock.timers.tick(1)
  await p
  assert.deepEqual(got, { state: 'paid', amount: '1000' })
  assert.ok(RECEIVE_HISTORY_TIMEOUT_MS <= 5_000)
  t.mock.timers.reset()
  ark.close()
})

// #450: automatic boarding keeps confirmed BTC at the wallet's Bitcoin address to pay unilateral
// exit CPFP fees even if the ark stops answering.
test('exitReserve floors at BOARD_FEERATE, scales with fast fee rate, and covers existing coins', () => {
  // Empty ark / fallback at 2 sat/vB: 1,700 * 2 = 3,400 + 20% = 4,080 sat.
  assert.equal(exitReserve(null), 4_080n)
  assert.equal(exitReserve({ fee_rate: 2, coins: [], worth: null }), 4_080n)
  // Low est fee_rate (1 sat/vB) is floored at BOARD_FEERATE (2 sat/vB) by default so a bump from
  // 1 to 2 sat/vB never leaves a round coin unfundable; explicit feerate=1 yields 2,040 sat.
  assert.equal(exitReserve({ fee_rate: 1, coins: [], worth: null }), 4_080n)
  assert.equal(exitReserve({ fee_rate: 1, coins: [], worth: null }, 1), 2_040n)
  assert.ok(exitReserve({ fee_rate: 1 }, 1) >= EXIT_RESERVE_FLOOR_SATS)
  assert.ok(exitReserve({ fee_rate: 1 }, 1) > BTC_DUST_SATS)
  // High fast fee rate (10 sat/vB): 1,700 * 10 = 17,000 + 20% = 20,400 sat.
  assert.equal(exitReserve({ fee_rate: 10, coins: [], worth: null }), 20_400n)
  // Fractional fee rate rounds up (2.2 -> 3 -> 1,700*3*1.2 = 6,120).
  assert.equal(exitReserve({ fee_rate: 2.2, coins: [], worth: null }), 6_120n)
  assert.equal(exitReserve({ fee_rate: 0.4, coins: [], worth: null }, 1), 2_040n)
  // Invalid / non-finite fee rates fall back cleanly.
  for (const bad of [0, -5, NaN, Infinity, -Infinity, 'nope', null]) {
    assert.equal(exitReserve({ fee_rate: bad }), 4_080n)
  }
  // Existing coins whose exit fees exceed one round coin: (6,000 + 350*2) * 1.2 = 8,040.
  assert.equal(exitReserve({ fee_rate: 2, worth: { fees: '6000', claim_fee: '500', cost: '6500', transactions: 5, fundable: true } }), 8_040n)
  // Non-integral 20% ceiling: (6,001 + 700) = 6,701; ceil(6,701 / 5) = 1,341 -> 8,042.
  assert.equal(exitReserve({ fee_rate: 2, worth: { fees: '6001', cost: '6501' } }), 8_042n)
  // worth.fees === '0' is honored (does not fall through to worth.cost); floor still applies.
  assert.equal(exitReserve({ fee_rate: 2, worth: { fees: '0', cost: '9000' } }), 4_080n)
  // Missing worth.fees falls back to worth.cost: (6,500 + 700) * 1.2 = 8,640.
  assert.equal(exitReserve({ fee_rate: 2, worth: { cost: '6500' } }), 8_640n)
  // Existing coins where aggregate `worth` was null: sums worth coin costs (6,500 + 700) * 1.2 = 8,640.
  assert.equal(exitReserve({ fee_rate: 2, worth: null, coins: [{ worth: true, cost: '4000' }, { worth: false, cost: '900' }, { worth: true, cost: '2500' }] }), 8_640n)
  // Existing freshly boarded coin cheaper than one round coin: floor (4,080) still holds.
  assert.equal(exitReserve({ fee_rate: 2, worth: { fees: '650', cost: '900' } }), 4_080n)
  // Low est.fee_rate (1 sat/vB) with substantial existing fees rescales upward to BOARD_FEERATE (2):
  // 6,000 * 2 = 12,000 + 350*2 = 12,700; +20% = 15,240.
  assert.equal(exitReserve({ fee_rate: 1, worth: { fees: '6000' } }), 15_240n)
  // Fractional est.fee_rate below floorRate (0.5 and sub-0.001 sat/vB -> floor 2): exact rescaling to 12,000 -> 15,240.
  assert.equal(exitReserve({ fee_rate: 0.5, worth: { fees: '3000' } }), 15_240n)
  assert.equal(exitReserve({ fee_rate: 0.0005, worth: { fees: '3' } }), 15_240n)
})

test('exitEstimateUsable accepts complete estimates and rejects malformed or unpriced-coin responses', () => {
  assert.equal(exitEstimateUsable({ fee_rate: 2, coins: [], worth: null }), true)
  assert.equal(exitEstimateUsable({ fee_rate: 3, coins: [{ worth: true, cost: '4500' }], worth: { fees: '4000', cost: '4500' } }), true)
  // Dust / too-small coin without a cost is a valid non-error skip from bark-wasm.
  assert.equal(exitEstimateUsable({
    fee_rate: 2,
    coins: [{ worth: false, cost: null, why_not: 'This coin is too small to go on the Bitcoin chain by itself; it stays in the ark, where it is renewed.' }],
    worth: null,
  }), true)
  // Malformed or incomplete estimates fail closed.
  assert.equal(exitEstimateUsable(null), false)
  assert.equal(exitEstimateUsable({}), false)
  assert.equal(exitEstimateUsable({ fee_rate: 2 }), false)
  assert.equal(exitEstimateUsable({ fee_rate: 0, coins: [], worth: null }), false)
  assert.equal(exitEstimateUsable({ fee_rate: 1e-12, coins: [], worth: null }), false)
  assert.equal(exitEstimateUsable({ fee_rate: 2, coins: [], worth: {} }), false)
  assert.equal(exitEstimateUsable({ fee_rate: 2, coins: [], worth: { fees: 'invalid', cost: '6500' } }), false)
  assert.equal(exitEstimateUsable({ fee_rate: 2, coins: 'not-an-array', worth: { fees: '4000' } }), false)
  assert.equal(exitEstimateUsable({ fee_rate: 2, worth: null, coins: [{ cost: '20000' }] }), false)
  assert.equal(exitEstimateUsable({ fee_rate: 2, worth: null, coins: [{ worth: true, cost: 'invalid' }] }), false)
  // bark-wasm price() catches Esplora errors and returns Ok with "This coin's exit cannot be priced: ...".
  assert.equal(exitEstimateUsable({
    fee_rate: 2,
    worth: null,
    coins: [{ worth: false, cost: null, why_not: "This coin's exit cannot be priced: esplora 502" }],
  }), false)
  assert.equal(exitEstimateUsable({
    fee_rate: 2,
    worth: null,
    coins: [{ worth: false, cost: '0', why_not: "This coin's exit cannot be priced: timeout" }],
  }), false)
  assert.equal(exitEstimateUsable({
    fee_rate: 2,
    worth: { fees: '3400' },
    coins: [{ worth: true, cost: '3800' }, { worth: false, cost: null, why_not: "This coin's exit cannot be priced: timeout" }],
  }), false)
})

test('boardAmount with reserve matches exact multi-input fees, dust boundaries, caps, and max_vtxo_sat', () => {
  const info = { min_board_sat: '50000', max_vtxo_sat: '10000000' }
  // 1, 2, 3, and 10 confirmed inputs: fee = (85 + 68*n) * 2 = 170 + 136*n.
  for (const [n, expectedFee] of [[1, 306n], [2, 442n], [3, 578n], [10, 1_530n]]) {
    const utxos = Array.from({ length: n }, () => ({ value: 100_000n, confirmed: true }))
    const plan = boardAmount(utxos, info, 330n, BOARD_FEERATE, null, 4_080n)
    assert.equal(plan.chainFee, expectedFee, `n=${n} fee`)
    assert.equal(plan.inputs, n)
    assert.equal(BigInt(n) * 100_000n - plan.amount - plan.chainFee, 4_080n, `n=${n} change`)
  }
  // Exact minimum sum boundary for 1 input, min_board=50000, boardFee=330, margin=1000, fee=306, reserve=4080 -> 55,716.
  assert.equal(boardAmount([{ value: 55_715n, confirmed: true }], info, 330n, BOARD_FEERATE, null, 4_080n), null)
  assert.deepEqual(boardAmount([{ value: 55_716n, confirmed: true }], info, 330n, BOARD_FEERATE, null, 4_080n), { amount: 51_330n, chainFee: 306n, inputs: 1 })
  // Dust boundaries on positive reserve: <= 294 clamps to 295; >= 295 kept verbatim; <= 0 disables change output.
  for (const [r, wantChange] of [[1n, 295n], [293n, 295n], [294n, 295n], [295n, 295n], [296n, 296n]]) {
    const p = boardAmount([{ value: 200_000n, confirmed: true }], info, 0n, BOARD_FEERATE, null, r)
    assert.equal(p.chainFee, 306n)
    assert.equal(200_000n - p.amount - p.chainFee, wantChange, `reserve=${r}`)
  }
  assert.deepEqual(boardAmount([{ value: 200_000n, confirmed: true }], info, 0n, BOARD_FEERATE, null, -1n), { amount: 199_756n, chainFee: 244n, inputs: 1 })
  // Binding cap and binding max_vtxo_sat leave >= reserve as change.
  const capped = boardAmount([{ value: 200_000n, confirmed: true }], info, 0n, BOARD_FEERATE, 100_000n, 4_080n)
  assert.deepEqual(capped, { amount: 100_000n, chainFee: 306n, inputs: 1 })
  assert.equal(200_000n - capped.amount - capped.chainFee, 99_694n)
  const maxed = boardAmount([{ value: 20_000_000n, confirmed: true }], info, 0n, BOARD_FEERATE, null, 4_080n)
  assert.deepEqual(maxed, { amount: 10_000_000n, chainFee: 306n, inputs: 1 })
  assert.equal(20_000_000n - maxed.amount - maxed.chainFee, 9_999_694n)
  // max_vtxo_sat below min (min_board_sat + boardFee + margin) returns null.
  assert.equal(boardAmount([{ value: 200_000n, confirmed: true }], { min_board_sat: '50000', max_vtxo_sat: '51000' }, 330n, BOARD_FEERATE, null, 4_080n), null)
})

test('selectBoardPlan keeps an existing confirmed reserve UTXO untouched on re-board, or creates change when none fits', () => {
  const info = { min_board_sat: '50000', max_vtxo_sat: '10000000' }
  const uRes = { txid: 'aa', vout: 1, value: 4_080n, confirmed: true }
  const uNew = { txid: 'bb', vout: 0, value: 200_000n, confirmed: true }
  // Prior confirmed reserve UTXO stays untouched (zero confirmation gap) and only the new coin is boarded.
  const keepPlan = selectBoardPlan([uRes, uNew], info, 0n, BOARD_FEERATE, null, 4_080n)
  assert.equal(keepPlan.kept, uRes)
  assert.deepEqual(keepPlan.utxos, [uNew])
  assert.equal(keepPlan.reserve, 0n)
  assert.equal(keepPlan.amount, 199_756n)
  assert.equal(keepPlan.chainFee, 244n)
  // If reserve grew past the old reserve UTXO, consolidate both and return the new larger reserve as change.
  const growPlan = selectBoardPlan([uRes, uNew], info, 0n, BOARD_FEERATE, null, 8_040n)
  assert.equal(growPlan.kept, null)
  assert.deepEqual(growPlan.utxos, [uRes, uNew])
  assert.equal(growPlan.reserve, 8_040n)
  assert.equal(growPlan.amount, 195_598n) // 204,080 - 442 - 8,040
  // A large unboarded UTXO (> 2*reserve) is NOT left idle; both are consolidated with reserve as change.
  const uBig = { txid: 'cc', vout: 0, value: 50_000n, confirmed: true }
  const sweepPlan = selectBoardPlan([uBig, uNew], info, 0n, BOARD_FEERATE, null, 4_080n)
  assert.equal(sweepPlan.kept, null)
  assert.equal(sweepPlan.utxos.length, 2)
  assert.equal(sweepPlan.reserve, 4_080n)
  assert.equal(sweepPlan.amount, 245_478n) // 250,000 - 442 - 4,080
})

test('index.html btcDrainUnsigned matches boardAmount fee/change parity and refuses to drop the exit reserve', async () => {
  const html = readFileSync(new URL('./index.html', import.meta.url), 'utf8')
  // Verify the page wires btcDrainUnsigned directly (forwarding the 3rd { utxos, reserve } arg).
  assert.match(html, /btcArk\.board\(\{ utxos: btcGatherUtxos, buildUnsigned: btcDrainUnsigned, cap,/)
  const dustMatch = html.match(/const BTC_DUST = (\d+n);/)
  const rateMatch = html.match(/const BTC_DEFAULT_FEERATE = (\d+);/)
  assert.ok(dustMatch && rateMatch)
  const realDust = BigInt(dustMatch[1].slice(0, -1))
  const realRate = Number(rateMatch[1])
  assert.equal(realDust, BTC_DUST_SATS)
  assert.equal(realRate, BOARD_FEERATE)
  const start = html.indexOf('async function btcDrainUnsigned(')
  const end = html.indexOf('\nasync function btcBroadcastHex(', start)
  assert.ok(start > 0 && end > start)
  const fnSrc = html.slice(start, end)
  const vbytesStart = html.indexOf('function btcVbytes(')
  const vbytesEnd = html.indexOf('\nfunction btcFeeRate(', vbytesStart)
  const vbytesSrc = html.slice(vbytesStart, vbytesEnd)
  let gatherCalls = 0
  let lastOutputs = null
  class FakeTx {
    constructor () { this.inputs = []; this.outputs = []; this.id = '11'.repeat(32); this.hex = '0200' }
    addInput (x) { this.inputs.push(x) }
    addOutputAddress (addr, amt) { this.outputs.push({ addr, amt }); lastOutputs = this.outputs }
    toPSBT () { return new Uint8Array([0x70, 0x73]) }
    sign () {}
    finalize () {}
  }
  const makeDrain = (utxos) => new Function('btc', 'btcGatherUtxos', 'btcAddr', 'BTC_DEFAULT_FEERATE', 'BTC_DUST', `
    let btcChangeNext = 0, _btcDrainLeft = null;
    ${vbytesSrc}
    ${fnSrc}
    return btcDrainUnsigned;
  `)({ Transaction: FakeTx, TEST_NETWORK: {} }, async () => { gatherCalls++; return utxos }, (_i, idx) => 'tb1qchange' + idx, realRate, realDust)

  const info = { min_board_sat: '50000', max_vtxo_sat: '10000000' }
  for (const n of [1, 2, 5]) {
    const utxos = Array.from({ length: n }, (_, i) => ({ txid: String(i).repeat(64).slice(0, 64), vout: i, value: 100_000n, script: new Uint8Array(22), priv: new Uint8Array(32), address: 'tb1qa' + i, confirmed: true }))
    const plan = boardAmount(utxos, info, 330n, BOARD_FEERATE, null, 4_080n)
    const drain = makeDrain([])
    await drain('tb1pboard', plan.amount, { utxos, reserve: 4_080n })
    assert.equal(gatherCalls, 0, 'uses passed UTXO snapshot without re-fetching Esplora')
    assert.equal(lastOutputs.length, 2)
    assert.equal(lastOutputs[0].amt, plan.amount)
    assert.equal(lastOutputs[1].amt, 4_080n, `n=${n} exact change parity`)
  }
  // Kept-UTXO 1-output drain (reserve = 0n): exact feeFor(1) = 244 sat accepted; 1 sat below rejected.
  const oneUtxo = [{ txid: 'aa'.repeat(32), vout: 0, value: 200_000n, script: new Uint8Array(22), priv: new Uint8Array(32), address: 'tb1qa', confirmed: true }]
  const drain = makeDrain(oneUtxo)
  await drain('tb1pboard', 199_756n, { utxos: oneUtxo, reserve: 0n })
  assert.equal(lastOutputs.length, 1)
  assert.equal(lastOutputs[0].amt, 199_756n)
  await assert.rejects(drain('tb1pboard', 199_757n, { utxos: oneUtxo, reserve: 0n }), /insufficient BTC for the move and its fee/)
  // If inputs shrink below board + fee + reserve, throws instead of silently dropping change.
  await assert.rejects(drain('tb1pboard', 199_478n, { utxos: oneUtxo, reserve: 4_080n }), /exit reserve/)
})

test('ark.board keeps the exit reserve, preserves confirmed reserve UTXOs, handles races, and fails closed', async () => {
  // 1. Live exit_estimate with existing ark coins: (9,000 + 350*3) = 10,050; +20% = 12,060; board = 250,000 - 306 - 12,060 = 237,634.
  const builtCalls = []
  const quotedAmounts = []
  let estCalls = 0
  const estAnswer = { fee_rate: 3, worth: { fees: '9000', claim_fee: '600', cost: '9600', transactions: 4, fundable: true }, coins: [{ worth: true, cost: '9600' }] }
  const { w } = standIn({
    info: () => INFO,
    balance: () => ({ spendable: '500000', total: '500000' }),
    exit_estimate: () => { estCalls++; return estAnswer },
    board_address: (a) => { quotedAmounts.push(a.sats); return { address: 'tb1pboard', key_index: 2, expiry_height: 160000, fee: '330' } },
    board_psbt: () => ({ funding_txid: 'cc'.repeat(32), amount: String(237_634n - 330n) }),
  })
  const ark = mountBtcArk({ makeWorker: () => w, mnemonic: () => 'x', config: arkConfig({ server: 'https://s', esplora: 'https://e', network: 'testnet4' }), decode: decodeBolt11 })
  await ark.open()
  try {
    const chain = {
      utxos: async () => [{ value: 250_000n, confirmed: true }],
      buildUnsigned: async (_addr, sats, opts) => { builtCalls.push({ sats, opts }); return { psbtHex: '70736274', finish: () => ({ hex: '0200' }) } },
      broadcast: async () => 'cc'.repeat(32),
    }
    // Concurrent board() calls share one single-flight attempt.
    const [r1, r2] = await Promise.all([ark.board(chain), ark.board(chain)])
    assert.equal(r1.amount, '237634')
    assert.equal(r2.amount, '237634')
    assert.deepEqual(quotedAmounts, ['237634'])
    assert.equal(builtCalls.length, 1)
    assert.equal(builtCalls[0].sats, 237_634n)
    assert.equal(builtCalls[0].opts.reserve, 12_060n)
    assert.equal(estCalls, 1)

    // 2. Steady state: only the reserve UTXO sits at the address -> skips exit_estimate.
    const steady = await ark.board({ ...chain, utxos: async () => [{ value: 12_060n, confirmed: true }] })
    assert.equal(steady, null)
    assert.equal(estCalls, 1, 'steady-state reserve-only tick skips exit_estimate')

    // 3. Re-board when a confirmed reserve UTXO (12,060) already exists alongside a new 250,000 UTXO:
    //    keeps 12,060 untouched & confirmed and boards 250,000 - 244 = 249,756.
    builtCalls.length = 0
    const uRes = { txid: 'aa', vout: 1, value: 12_060n, confirmed: true }
    const uNew = { txid: 'bb', vout: 0, value: 250_000n, confirmed: true }
    const { w: wKeep } = standIn({
      info: () => INFO,
      balance: () => ({ spendable: '500000', total: '500000' }),
      exit_estimate: () => estAnswer,
      board_address: () => ({ address: 'tb1pboard', key_index: 3, expiry_height: 160000, fee: '330' }),
      board_psbt: () => ({ funding_txid: 'dd'.repeat(32), amount: String(249_756n - 330n) }),
    })
    const arkKeep = mountBtcArk({ makeWorker: () => wKeep, mnemonic: () => 'x', config: arkConfig({ server: 'https://s', esplora: 'https://e', network: 'testnet4' }), decode: decodeBolt11 })
    await arkKeep.open()
    try {
      const rk = await arkKeep.board({
        utxos: async () => [uRes, uNew],
        buildUnsigned: async (_addr, sats, opts) => { builtCalls.push({ sats, opts }); return { psbtHex: '70736274', finish: () => ({ hex: '0200' }) } },
        broadcast: async () => 'dd'.repeat(32),
      })
      assert.equal(rk.amount, '249756')
      assert.equal(builtCalls[0].opts.reserve, 0n)
      assert.deepEqual(builtCalls[0].opts.utxos, [uNew])
    } finally { arkKeep.close() }
  } finally { ark.close() }

  // 4. RPC/Esplora exit_estimate failure fails closed even when cached balance is 0.
  for (const total of ['0', '500000']) {
    let signed = false
    const { w: wErr, asked: askedErr } = standIn({
      info: () => INFO,
      balance: () => ({ spendable: total, total }),
      exit_estimate: () => { throw new Error('esplora unavailable') },
      board_address: () => { throw new Error('board_address must not be called') },
    })
    const arkErr = mountBtcArk({ makeWorker: () => wErr, mnemonic: () => 'x', config: arkConfig({ server: 'https://s', esplora: 'https://e', network: 'testnet4' }), decode: decodeBolt11 })
    await arkErr.open()
    try {
      const res = await arkErr.board({
        utxos: async () => [{ value: 250_000n, confirmed: true }],
        buildUnsigned: async () => { signed = true; return { psbtHex: '00', finish: () => ({ hex: '00' }) } },
        broadcast: async () => { throw new Error('never') },
      })
      assert.equal(res, null)
      assert.equal(signed, false)
      assert.equal(askedErr.filter((x) => x.command === 'board_address').length, 0)
    } finally { arkErr.close() }
  }

  // 5. Malformed or per-coin-unpriced exit_estimate fails closed.
  for (const badEst of [
    {},
    { fee_rate: 2, worth: null, coins: [{ worth: false, cost: null, why_not: "This coin's exit cannot be priced: 502" }] },
    { fee_rate: 2, worth: null, coins: [{ worth: true, cost: 'bad' }] },
  ]) {
    const { w: wBad, asked: askedBad } = standIn({
      info: () => INFO,
      balance: () => ({ spendable: '500000', total: '500000' }),
      exit_estimate: () => badEst,
      board_address: () => { throw new Error('board_address must not be called') },
    })
    const arkBad = mountBtcArk({ makeWorker: () => wBad, mnemonic: () => 'x', config: arkConfig({ server: 'https://s', esplora: 'https://e', network: 'testnet4' }), decode: decodeBolt11 })
    await arkBad.open()
    try {
      const res = await arkBad.board({
        utxos: async () => [{ value: 250_000n, confirmed: true }],
        buildUnsigned: async () => { throw new Error('never') },
        broadcast: async () => { throw new Error('never') },
      })
      assert.equal(res, null)
      assert.equal(askedBad.filter((x) => x.command === 'board_address').length, 0)
    } finally { arkBad.close() }
  }

  // 6. Reload with an in-progress unilateral exit (balance.pending_exit > 0) sets exitHolds during
  //    open() before exitCheck() runs, preventing board() from draining confirmed exit funds.
  const { w: wPend, asked: askedPend } = standIn({
    info: () => INFO,
    balance: () => ({ spendable: '0', total: '0', pending_exit: '500000' }),
    exit_estimate: () => ({ fee_rate: 2, coins: [], worth: null }),
    board_address: () => { throw new Error('board_address must not be called while exit pending') },
  })
  const arkPend = mountBtcArk({ makeWorker: () => wPend, mnemonic: () => 'x', config: arkConfig({ server: 'https://s', esplora: 'https://e', network: 'testnet4' }), decode: decodeBolt11 })
  await arkPend.open()
  try {
    assert.equal(arkPend.exitHolds(), true)
    const res = await arkPend.board({
      utxos: async () => [{ value: 250_000n, confirmed: true }],
      buildUnsigned: async () => { throw new Error('never') },
      broadcast: async () => { throw new Error('never') },
    })
    assert.equal(res, null)
    assert.equal(askedPend.filter((x) => x.command === 'board_address').length, 0)
  } finally { arkPend.close() }

  // 7. Race: exitHolds turns true during buildUnsigned -> aborts before board_psbt/sign/broadcast.
  let signedRace = false, broadcastRace = false
  const { w: wRace, asked: askedRace } = standIn({
    info: () => INFO,
    balance: () => ({ spendable: '100000', total: '100000', pending_exit: '0' }),
    exit_estimate: () => ({ fee_rate: 2, coins: [], worth: null }),
    exit_auto: () => ({ action: 'cannot_start', ark: 'unreachable', amount: '100000', needed: '5000', available: '0' }),
    board_address: () => ({ address: 'tb1pboard', key_index: 1, expiry_height: 160000, fee: '330' }),
    board_psbt: () => { throw new Error('board_psbt must not be called once exitHolds turns true') },
  })
  const arkRace = mountBtcArk({ makeWorker: () => wRace, mnemonic: () => 'x', config: arkConfig({ server: 'https://s', esplora: 'https://e', network: 'testnet4' }), decode: decodeBolt11 })
  await arkRace.open()
  try {
    const res = await arkRace.board({
      utxos: async () => [{ value: 250_000n, confirmed: true }],
      buildUnsigned: async () => {
        await arkRace.exitCheck(true)
        assert.equal(arkRace.exitHolds(), true)
        return { psbtHex: '70736274', finish: () => { signedRace = true; return { hex: '0200' } } }
      },
      broadcast: async () => { broadcastRace = true; return 'ff'.repeat(32) },
    })
    assert.equal(res, null)
    assert.equal(signedRace, false)
    assert.equal(broadcastRace, false)
    assert.equal(askedRace.filter((x) => x.command === 'board_psbt').length, 0)
  } finally { arkRace.close() }

  // 8. Race: exitHolds turns true while board_psbt is in flight -> aborts cleanly without signing,
  //    broadcasting, or setting a spurious boardHeld fee note.
  let signedAfterPsbt = false, broadcastAfterPsbt = false
  let triggerExitDuringPsbt = null
  const { w: wPsbt } = standIn({
    info: () => INFO,
    balance: () => ({ spendable: '100000', total: '100000', pending_exit: '0' }),
    exit_estimate: () => ({ fee_rate: 2, coins: [], worth: null }),
    exit_auto: () => ({ action: 'cannot_start', ark: 'unreachable', amount: '100000', needed: '5000', available: '0' }),
    board_address: () => ({ address: 'tb1pboard', key_index: 1, expiry_height: 160000, fee: '330' }),
    board_psbt: () => { if (triggerExitDuringPsbt) triggerExitDuringPsbt(); return { funding_txid: 'ee'.repeat(32), amount: '100' } },
  })
  const origPost = wPsbt.postMessage.bind(wPsbt)
  let releasePsbt = null
  wPsbt.postMessage = (msg) => {
    if (msg.args && msg.args.command === 'board_psbt') {
      releasePsbt = () => origPost(msg)
      if (triggerExitDuringPsbt) triggerExitDuringPsbt()
      return
    }
    origPost(msg)
  }
  const arkPsbt = mountBtcArk({ makeWorker: () => wPsbt, mnemonic: () => 'x', config: arkConfig({ server: 'https://s', esplora: 'https://e', network: 'testnet4' }), decode: decodeBolt11 })
  await arkPsbt.open()
  try {
    triggerExitDuringPsbt = () => {
      triggerExitDuringPsbt = null
      arkPsbt.exitCheck(true).then(() => releasePsbt && releasePsbt())
    }
    const res = await arkPsbt.board({
      utxos: async () => [{ value: 250_000n, confirmed: true }],
      buildUnsigned: async () => ({ psbtHex: '70736274', finish: () => { signedAfterPsbt = true; return { hex: '0200' } } }),
      broadcast: async () => { broadcastAfterPsbt = true; return 'ff'.repeat(32) },
    })
    assert.equal(res, null)
    assert.equal(signedAfterPsbt, false)
    assert.equal(broadcastAfterPsbt, false)
    assert.equal(arkPsbt.feeNote(), null)
  } finally { arkPsbt.close() }

  // 9. Post-quote consolidation fallback: keeping 8,160 untouched leaves 51,400 - 244 = 51,156 which
  //    passes min=51,000 at fee 0 but fails min=51,330 at fee 330; board() retries once consolidating
  //    both UTXOs -> 59,560 - 442 - 4,080 = 55,038 with 4,080 reserve change.
  const info50k = { ...INFO, min_board_sat: '50000' }
  const quoteLog = []
  let builtFallback = null
  const uKeep = { txid: '11', vout: 0, value: 8_160n, confirmed: true }
  const uEdge = { txid: '22', vout: 0, value: 51_400n, confirmed: true }
  const { w: wCons } = standIn({
    info: () => info50k,
    balance: () => ({ spendable: '0', total: '0', pending_exit: '0' }),
    exit_estimate: () => ({ fee_rate: 2, coins: [], worth: null }),
    board_address: (a) => { quoteLog.push(a.sats); return { address: 'tb1pboard', key_index: 4, expiry_height: 160000, fee: '330' } },
    board_psbt: () => ({ funding_txid: 'ab'.repeat(32), amount: String(55_038n - 330n) }),
  })
  const arkCons = mountBtcArk({ makeWorker: () => wCons, mnemonic: () => 'x', config: arkConfig({ server: 'https://s', esplora: 'https://e', network: 'testnet4' }), decode: decodeBolt11 })
  await arkCons.open()
  try {
    const r = await arkCons.board({
      utxos: async () => [uKeep, uEdge],
      buildUnsigned: async (_a, sats, opts) => { builtFallback = { sats, opts }; return { psbtHex: '70736274', finish: () => ({ hex: '0200' }) } },
      broadcast: async () => 'ab'.repeat(32),
    })
    assert.deepEqual(quoteLog, ['51156', '55038'])
    assert.equal(r.amount, '55038')
    assert.equal(builtFallback.sats, 55_038n)
    assert.equal(builtFallback.opts.reserve, 4_080n)
    assert.deepEqual(builtFallback.opts.utxos, [uKeep, uEdge])
  } finally { arkCons.close() }

  // 10. Unsupported exit_estimate fallback: permits ONLY exact zero total & pending_exit; rejects
  //     missing, malformed, negative, or non-zero balance fields.
  const okBalance = { spendable: '0', total: '0', pending_exit: '0' }
  const { w: wCompat } = standIn({
    info: () => INFO,
    balance: () => okBalance,
    exit_estimate: () => { throw new Error("unknown command 'exit_estimate'") },
    board_address: () => ({ address: 'tb1pboard', key_index: 5, expiry_height: 160000, fee: '330' }),
    board_psbt: () => ({ funding_txid: 'cd'.repeat(32), amount: String(195_614n - 330n) }),
  })
  const arkCompat = mountBtcArk({ makeWorker: () => wCompat, mnemonic: () => 'x', config: arkConfig({ server: 'https://s', esplora: 'https://e', network: 'testnet4' }), decode: decodeBolt11 })
  await arkCompat.open()
  try {
    const r = await arkCompat.board({
      utxos: async () => [{ value: 200_000n, confirmed: true }],
      buildUnsigned: async (_a, sats, opts) => { assert.equal(sats, 195_614n); assert.equal(opts.reserve, 4_080n); return { psbtHex: '70736274', finish: () => ({ hex: '0200' }) } },
      broadcast: async () => 'cd'.repeat(32),
    })
    assert.equal(r.amount, '195614')
  } finally { arkCompat.close() }

  for (const badBal of [
    { total: '0' },
    { total: '0', pending_exit: 'invalid' },
    { total: '-1', pending_exit: '0' },
    { total: '100', pending_exit: '0' },
    { total: '0', pending_exit: '100' },
  ]) {
    const { w: wBadBal, asked: askedBadBal } = standIn({
      info: () => INFO,
      balance: () => badBal,
      exit_estimate: () => { throw new Error("unknown command 'exit_estimate'") },
      board_address: () => { throw new Error('must not board with invalid/non-zero balance') },
    })
    const arkBadBal = mountBtcArk({ makeWorker: () => wBadBal, mnemonic: () => 'x', config: arkConfig({ server: 'https://s', esplora: 'https://e', network: 'testnet4' }), decode: decodeBolt11 })
    await arkBadBal.open()
    try {
      const r = await arkBadBal.board({
        utxos: async () => [{ value: 200_000n, confirmed: true }],
        buildUnsigned: async () => { throw new Error('never') },
        broadcast: async () => { throw new Error('never') },
      })
      assert.equal(r, null)
      assert.equal(askedBadBal.filter((x) => x.command === 'board_address').length, 0)
    } finally { arkBadBal.close() }
  }
})
