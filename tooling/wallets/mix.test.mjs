// The reliability run's plan, the time each operation is held to, and its verdict.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { runInNewContext } from 'node:vm'
import { Page } from '../cdp-page.mjs'
import { WebWallet } from './web.mjs'
import { Receive } from './receive.mjs'
import { availableMb, boundOf, memoryFor, plan, summarize, unfinished } from './mix.mjs'

const W = [{ name: 'w', kind: 'web' }, { name: 'b', kind: 'browser' }, { name: 'm', kind: 'mobile' }]

test('wallet windows attach by target id and a hidden page fails the visibility check', async () => {
  const browser = new Page('unused', { profile: 'unused', separateWindows: true })
  browser.send = async (method, params) => {
    assert.equal(method, 'Target.createTarget')
    assert.deepEqual(params, { url: 'about:blank', newWindow: true })
    return { targetId: 'wallet' }
  }
  browser.target = async (pick) => {
    assert.ok(!pick({ id: 'other' }) && pick({ id: 'wallet' }))
    return new Page('unused', { profile: 'unused' })
  }
  const page = await browser.tab('about:blank')
  assert.equal(page.targetId, 'wallet')
  const document = { visibilityState: 'visible' }
  page.eval = (expr) => runInNewContext(expr, { document })
  await page.assertVisible('web')
  document.visibilityState = 'hidden'
  await assert.rejects(page.assertVisible('web'), /web.*visibilityState.*hidden/)
  browser.send = async () => { throw new Error('unsupported') }
  await assert.rejects(browser.tab('about:blank'), /separate wallet window.*unsupported/)
})

test('the web balance reads arriving under the matching ticker and keeps figure counted only', async () => {
  const row = (ticker, total, arriving) => ({
    querySelector: (sel) => ({ '.tk': { textContent: ticker }, '.bt-t': { innerText: total }, '.bt-arriving': arriving && { textContent: arriving } })[sel]
  })
  const rows = [row('GOLD', 'Total 1,234.5 GOLD'), row('USDX', 'Arriving', '1,000.25 USDX arriving, in about a minute')]
  const document = { querySelectorAll: (sel) => sel === '.bt-row' ? rows : [] }
  const w = new WebWallet(null, { name: 'w' })
  w.page = { eval: (expr) => runInNewContext(expr, { document }) }
  const quiet = { quiet: true }
  assert.deepEqual(await w.balance('USDX', quiet), { counted: 0, arriving: 1000.25 })
  assert.equal(await w.figure('USDX', quiet), 0)
  assert.deepEqual(await w.balance('GOLD', quiet), { counted: 1234.5, arriving: 0 })
  assert.deepEqual(await w.balance('EURX', quiet), { counted: 0, arriving: 0 })
})

test('a receive meets its bound at first sighting and still records the later round', () => {
  const start = Date.parse('2026-11-18T06:27:22Z')
  const r = new Receive({ counted: 5, arriving: 0 }, 1)
  r.observe({ counted: 5, arriving: 1 }, start + 43000)
  r.observe({ counted: 5, arriving: 1 }, start + 75000)
  assert.equal(r.outcome, 'pending')
  assert.equal(r.timing(start, 60).counted_seconds, null)
  r.observe({ counted: 6, arriving: 0 }, start + 109000)
  assert.equal(r.outcome, 'settled')
  const timing = r.timing(start, 60)
  assert.deepEqual(timing, {
    arriving_at: '2026-11-18T06:28:05.000Z', arriving_seconds: 43,
    counted_at: '2026-11-18T06:29:11.000Z', counted_seconds: 109,
    seconds: 43, bound: 60, within: true
  })
  const summary = summarize([{ op: 'receive', outcome: r.outcome, ...timing }])
  assert.equal(summary.all.within, 1)
  assert.equal(summary.all.kinds.receive.median, 43)
})

test('a debit while a payment is arriving keeps its first sighting and lets it settle', () => {
  for (const [after, final] of [[9.7, 10.7], [4, 5]]) {
    const r = new Receive({ counted: 10, arriving: 0 }, 1 - 1e-9)
    r.observe({ counted: 10, arriving: 1 }, 1000)
    r.observe({ counted: after, arriving: 1 }, 2000)
    assert.equal(r.outcome, 'pending')
    r.observe({ counted: final, arriving: 0 }, 3000)
    assert.equal(r.timing(0, 60).arriving_at, new Date(1000).toISOString())
    assert.equal(r.counted, 3000)
    assert.equal(r.outcome, 'settled')
  }
})

test('a payment that vanishes from arriving without a credit stays pending', () => {
  const r = new Receive({ counted: 10, arriving: 0 }, 1)
  r.observe({ counted: 10, arriving: 1 }, 1000)
  r.observe({ counted: 10, arriving: 0 }, 2000)
  assert.equal(r.counted, null)
  assert.equal(r.outcome, 'pending')
})

test('an old arrival settling adds nothing and a direct credit after a debit sets both times', () => {
  const r = new Receive({ counted: 4, arriving: 1 }, 1)
  r.observe({ counted: 5, arriving: 0 }, 1000)
  r.observe({ counted: 2, arriving: 0.1 }, 2000)
  r.observe({ counted: 2, arriving: 0 }, 3000)
  assert.equal(r.timing(0, 60).arriving_at, null)
  r.observe({ counted: 3, arriving: 0 }, 61000)
  const timing = r.timing(0, 60)
  assert.equal(timing.arriving_seconds, 61)
  assert.equal(timing.counted_seconds, 61)
  assert.equal(timing.within, false)
  assert.equal(r.timing(0, null).within, null)
})

test('the receiver can show a payment before Sent, and pre-click changes are excluded', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setInterval'] })
  const r = new Receive({ counted: 1, arriving: 0 }, 1)
  const { promise, resolve } = Promise.withResolvers()
  const watching = r.duringSend(promise, async () => ({ counted: 2, arriving: Date.now() >= 2000 ? 1 : 0 }))
  t.mock.timers.tick(1000)
  await Promise.resolve()
  t.mock.timers.tick(1000)
  await Promise.resolve()
  resolve({ clickedAt: 1500 })
  await watching
  assert.equal(r.arriving, 2000)
  assert.equal(r.counted, null)
})

test('a pre-click debit resets the previous counted balance', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setInterval'] })
  const r = new Receive({ counted: 10, arriving: 0 }, 1)
  const { promise, resolve } = Promise.withResolvers()
  const watching = r.duringSend(promise, async () => ({ counted: 4, arriving: 0 }))
  t.mock.timers.tick(1000)
  await Promise.resolve()
  resolve({ clickedAt: 1500 })
  await watching
  assert.equal(r.prevCounted, 4)
  r.observe({ counted: 4, arriving: 1 }, 2000)
  assert.equal(r.low, 4)
  assert.equal(r.outcome, 'pending')
})

test('each stated time is the bound its operation is held to', () => {
  assert.equal(boundOf('Send 1 USDX? It arrives in seconds.'), 60)
  assert.equal(boundOf('It arrives after the next block, in about a minute.'), 180)
  assert.equal(boundOf('Sent 500000 EURX. It will appear on Balance once it confirms (about a minute).'), 180)
  assert.equal(boundOf('It arrives in a few minutes.'), 600)
  assert.equal(boundOf('It arrives within 10 minutes.'), 600)
  assert.equal(boundOf('It arrives in about 8 minutes.'), 960)
  assert.equal(boundOf('It arrives after a Bitcoin block.'), 3600)
  assert.equal(boundOf('Send 1 USDX?'), null)
})

test('the plan makes the records asked for, every kind, and the same plan from the same seed', () => {
  const p = plan(W, 500, 1)
  const recs = p.reduce((n, o) => n + (o.op === 'payment' ? 2 : 1), 0)
  assert.ok(recs >= 500 && recs <= 501)
  const kinds = new Set(p.map((o) => o.op + (o.how ? ':' + o.how : '')))
  for (const k of ['trade', 'faucet', 'payment:code', 'payment:invoice', 'payment:address', 'payment:closed']) assert.ok(kinds.has(k), k)
  assert.deepEqual(plan(W, 500, 1), p)
  // A closed phone is only ever the receiver, and the phone asks the faucet only for what it lacks.
  assert.ok(p.filter((o) => o.how === 'closed').every((o) => o.to === 'm' && o.from !== 'm'))
  assert.ok(p.filter((o) => o.op === 'faucet' && o.wallet === 'm').length === 4)
  // Every traded asset both ways against USDX, BTC included, in every wallet.
  for (const w of ['w', 'b', 'm']) for (const a of ['GOLD', 'BTC']) {
    assert.ok(p.some((o) => o.op === 'trade' && o.wallet === w && o.pay === 'USDX' && o.get === a), w + ' buys ' + a)
    assert.ok(p.some((o) => o.op === 'trade' && o.wallet === w && o.pay === a && o.get === 'USDX'), w + ' sells ' + a)
  }
})

test('the verdict counts within the stated time and leaves out what the drive could not do', () => {
  const s = summarize([
    { op: 'payment', kind: 'web', outcome: 'settled', within: true, seconds: 2 },
    { op: 'receive', kind: 'browser', outcome: 'settled', within: false, seconds: 90, bound: 60, said: 'x' },
    { op: 'trade', kind: 'mobile', outcome: 'refused', seconds: 9, said: 'Nobody could confirm a price for this just now.' },
    { op: 'trade', kind: 'mobile', outcome: 'failed', seconds: 0, said: 'drive: no GOLD', drive_error: true },
    { op: 'trade', kind: 'mobile', outcome: 'refused', seconds: 0, said: 'no GOLD shown to sell', drive_skip: true },
    { op: 'payment', kind: 'browser', outcome: 'failed', seconds: 602, said: 'x → no answer in 10 min', within: null }
  ])
  assert.equal(s.all.n, 4)
  assert.equal(s.all.ended, 3)
  assert.equal(s.all.timed, 2)
  assert.equal(s.all.pct, 50)
  // The refusal for no price is the wallet's: counted as missed where refusals count.
  assert.equal(s.all.refusedByWallet, 2)
  assert.equal(s.all.pctAsked, 25)
  assert.equal(s.driveErrors, 1)
  assert.equal(s.wallets.mobile.n, 1)
})

test('a pending receive is a cause and its late arrival adds no operation', () => {
  const s = summarize([
    { op: 'receive', outcome: 'pending', within: true, said: 'showed it arriving but never counted it' },
    { op: 'arrival', outcome: 'settled', drive_skip: true }
  ])
  assert.equal(s.all.n, 1)
  assert.equal(s.all.ended, 0)
  assert.deepEqual(Object.keys(s.all.kinds), ['receive'])
  assert.equal(s.all.kinds.receive.n, 1)
  assert.deepEqual(s.causes, [['pending receive: showed it arriving but never counted it', 1]])
})

test('memory: the available figure is read, and a start waits until there is enough', async () => {
  assert.equal(availableMb('MemTotal:       32001024 kB\nMemAvailable:    9216000 kB\n'), 9000)
  assert.equal(availableMb('nothing'), null)
  const seen = [8000, 8500, 9100]; const said = []
  const a = await memoryFor(9000, (s) => said.push(s), { read: () => seen.shift(), wait: async () => {} })
  assert.equal(a, 9100)
  assert.equal(said.length, 1)
  assert.match(said[0], /8000 MB available, waiting for 9000 MB/)
})

test('a resumed run gives each payment watched when the drive stopped a line of the drive', () => {
  const lines = [
    { id: 1, op: 'payment', from: 'w', to: 'b', how: 'code', outcome: 'settled', said: 'x → Sent 1 USDX' },
    { id: 1, op: 'receive', from: 'w', to: 'b', how: 'code', outcome: 'settled' },
    { id: 2, op: 'payment', from: 'b', to: 'm', how: 'code', outcome: 'settled', said: 'x → Sent 1 USDX' },
    { id: 3, op: 'payment', from: 'm', to: 'w', how: 'code', outcome: 'refused', said: 'x → Nothing was sent' },
    { id: 4, op: 'payment', from: 'w', to: 'm', how: 'address', outcome: 'failed', said: 'x → no answer in 10 min' },
    { id: 5, op: 'trade', outcome: 'received' }
  ]
  const u = unfinished(lines)
  assert.deepEqual(u.map((l) => l.id), [2, 4])
  assert.ok(u.every((l) => l.op === 'receive' && l.drive_error === true))
  // Not counted: the verdict leaves them out.
  assert.equal(summarize([...lines, ...u]).driveErrors, 2)
})

// The reliability run of 2026-11-18: two phone trades were recorded as refused "no ticket in 5 min".
// In one the app had said "That amount is too small to trade." within a minute, which the drive
// did not read; in the other it was never asked a price. Every answer Ambra mobile's Swap gives in
// place of a ticket is read as the wallet's words.
test('every refusal Ambra mobile\'s Swap shows is read as its answer, and no ticket line is', async () => {
  const { PHONE_REFUSAL } = await import('./ambra-mobile.mjs')
  for (const w of [
    'That amount is too small to trade.',
    'Enter how much you pay.',
    'You have no USDX to trade.',
    'Your USDX is on its way: it is ready to trade in a minute or two. Nothing has moved.',
    'Your USDX is held by an order you placed, and can be traded once it is filled or cancelled. Nothing has moved.',
    'Your wallet is still opening: try again in a moment. Nothing has moved.',
    'Nobody could confirm a price for this just now. Nothing has moved: try again in a moment.',
    'Your wallet is still finishing something it started, so it could not get a price in time. Nothing has moved: try again in a moment.',
    'Not offered right now: nobody offers GOLD for USDX in one step.',
    'GOLD for USDX is not offered.',
    'Only 1 USDX of your USDX can be traded now, too little for any offer: the rest is on its way, ready in a minute or two. Nothing has moved.',
  ]) assert.ok(PHONE_REFUSAL.test(w), w)
  for (const t of ['Up to 3 USDX can be traded now.', 'You pay\n3 USDX', 'You receive\nabout 0.0007 GOLD', 'Fees\nincluded above', 'Price\n1 GOLD = 3800 USDX', 'Goes through within about 2 minutes']) {
    assert.ok(!PHONE_REFUSAL.test(t), t)
  }
})
