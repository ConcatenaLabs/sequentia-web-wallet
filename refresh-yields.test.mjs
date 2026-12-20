// Upkeep yields to the person (D95): what the wallet received is refreshed in a round only when the
// library's rule says so (`refresh_needed`: a coin one reassignment short of the limit, more than
// half of what the wallet may hold out of round over every asset, a coin near its expiry, or the
// person gone two minutes). The page asks it on a timer of its own and at once on every receipt,
// and counts the idle time; nothing else has to run the upkeep for a coin that arrives later.
//   node --test refresh-yields.test.mjs
import test from 'node:test'
import assert from 'node:assert/strict'
import { mountLeaves, refreshNeededArgs, JOINED_KEY, MODE_KEY, REFRESH_IDLE_MS, upkeepSelection } from './leaves.js'

test('the idle seconds the page hands the library', () => {
  assert.deepEqual(refreshNeededArgs(10_000, 5_000, 130_000), { idle_seconds: 120 })
  assert.deepEqual(refreshNeededArgs(0, 50_000, 60_000), { idle_seconds: 10 })
  assert.deepEqual(refreshNeededArgs(70_000, 0, 60_000), { idle_seconds: 0 })
})

function memStore () {
  const m = new Map()
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) }
}
function fakeWorker (answer) {
  const w = { posted: [] }
  w.postMessage = (m) => { w.posted.push(m); queueMicrotask(() => w.onmessage({ data: answer(m) })) }
  return w
}

// A wallet whose library holds a received coin from `arrivesAt` (ms of the fake clock) and needs a
// refresh by its idle rule, or at once with `deep`. `withRule: false` stands for a library without
// `refresh_needed`. The page's timer asks every 200 ms of real time; the upkeep is never nudged.
async function mounted ({ arrivesAt = 0, deep = false, withRule = true, neededOverride, pending = false } = {}) {
  const store = memStore()
  store.setItem(JOINED_KEY + '.t', '1')
  store.setItem(MODE_KEY + '.t', 'user')
  const clock = { t: 1_000_000 }
  const runs = []
  let given = false
  const w = fakeWorker((m) => {
    if (m.op === 'exists') return { id: m.id, ok: true, value: true }
    if (m.op === 'open') return { id: m.id, ok: true, value: {} }
    const c = m.args.command
    const a = m.args.args || {}
    runs.push([c, a, clock.t])
    // Once given up in a refresh the coin is no longer a live received coin: nothing more is needed.
    const held = clock.t >= 1_000_000 + arrivesAt && !given
    if (c === 'refresh_received') given = true
    if (c === 'refresh_needed') {
      if (!withRule) return { id: m.id, ok: false, error: { kind: 'parse', message: 'no command refresh_needed' } }
      if (neededOverride) return { id: m.id, ok: true, value: { result: neededOverride, start: {} } }
      const reasons = !held ? [] : deep ? [{ rule: 'depth', coins: ['r1'] }] : a.idle_seconds >= 120 ? [{ rule: 'idle' }] : []
      return { id: m.id, ok: true, value: { result: { needed: reasons.length > 0, reasons }, start: {} } }
    }
    const result = c === 'schedule' ? { now: 1, due: false, next_sync_at: null }
      : c === 'coins' ? (held ? [{ leaf_id: 'r1', asset: 'a', state: 'live', kind: 'transfer' }, { leaf_id: 'reserve', asset: 'a', state: 'live', kind: 'batch' }] : pending ? [{ leaf_id: 'r1', asset: 'a', state: 'pending', kind: 'transfer' }] : [])
      : c === 'balance' ? { arca: { a: { live: held ? '100' : '0' } } }
      : c === 'info' ? { operator: 'ee'.repeat(32), server_info: { assets: [], depth_limit: 5 } }
      : c === 'refresh_received' ? { refreshed: ['r1'] }
      : c === 'care' ? { claims: [], planned: [], cancelled: [], not_yet_planned: 0 }
      : []
    return { id: m.id, ok: true, value: { result, start: {} } }
  })
  const api = mountLeaves({ makeWorker: () => w, store, walletTag: () => 't', mnemonic: () => 'abandon', el: () => ({}), now: () => clock.t,
    pinned: () => ({ server: 'https://op', node_url: 'https://node', operator: 'ee'.repeat(32) }), tickMs: 3_600_000, mailboxPollMs: 3_600_000,
    refreshNeedMs: 200 }, null, null)
  await api.start()
  const wait = (ms) => new Promise((r) => setTimeout(r, ms))
  return { api, runs, clock, wait }
}
const count = (runs, c) => runs.filter(([x]) => x === c).length

test('a coin arriving after open, the person active, waits; left alone two minutes, it is refreshed, with no upkeep nudged', async () => {
  const { api, runs, clock, wait } = await mounted({ arrivesAt: 130_000 })
  try {
    // The person asks something every 30 s of the clock, past the coin's arrival.
    for (let i = 0; i < 8; i++) {
      clock.t += 30_000
      await api.command('balance', {})
      await wait(500)
    }
    assert.ok(count(runs, 'refresh_needed') >= 4, 'the rule is asked on the page\'s own timer: ' + count(runs, 'refresh_needed'))
    assert.equal(count(runs, 'refresh_received'), 0, 'nothing given up while the person is active')
    // Left alone past REFRESH_IDLE_MS: the timer asks again and the library says idle.
    clock.t += REFRESH_IDLE_MS + 1000
    await wait(800)
    assert.equal(count(runs, 'refresh_received'), 1, runs.map(([c]) => c).join(','))
    const asked = runs.filter(([c]) => c === 'refresh_needed').pop()
    assert.ok(asked[1].idle_seconds >= 120, JSON.stringify(asked[1]))
  } finally { api.stop() }
})

test('a coin the library needs refreshed now (one hop from the limit) goes at once, the person busy or not', async () => {
  const { api, runs, clock, wait } = await mounted({ arrivesAt: 60_000, deep: true })
  try {
    clock.t += 60_000
    await api.command('balance', {})
    await wait(800)
    assert.equal(count(runs, 'refresh_received'), 1, runs.map(([c]) => c).join(','))
  } finally { api.stop() }
})

test('a library without the rule: refreshed on the pace alone, as before', async () => {
  const { api, runs, wait } = await mounted({ withRule: false })
  try {
    await wait(800)
    assert.ok(count(runs, 'refresh_received') >= 1, runs.map(([c]) => c).join(','))
  } finally { api.stop() }
})

test('background selection honors give_up and reserves across shape and refresh', () => {
  const coins = ['a', 'b'].map(leaf_id => ({ leaf_id, asset: 'x', state: 'live', kind: 'transfer' }))
  assert.deepEqual(upkeepSelection({ give_up: ['b'], reasons: [{ rule: 'idle' }] }, coins), { leaves: ['b'], shape: [] })
  assert.deepEqual(upkeepSelection({ give_up: [], reasons: [{ rule: 'idle' }] }, coins).leaves, [])
  assert.equal(upkeepSelection({ give_up: ['a', 'b'], reasons: [{ rule: 'idle' }] }, coins).leaves.length, 1)
  const mixed = upkeepSelection({ give_up: ['a'], reasons: [{ rule: 'shape', coins: ['b'] }] }, coins)
  assert.equal(mixed.leaves.length + mixed.shape.length, 1)
  assert.equal(upkeepSelection({ give_up: ['a', 'b'], reasons: [{ rule: 'expiry', coins: ['a', 'b'] }] }, coins).leaves.length, 2)
})

for (const mode of ['idle', 'urgent', 'stop']) test(`receipt schedules ${mode} upkeep with fake timers`, async t => {
  const deep = mode === 'urgent'
  const flush = async () => { for (let i = 0; i < 100; i++) await Promise.resolve() }
  const { api, runs, clock } = await mounted({ arrivesAt: 130_000, deep })
  for (const key of ['needTimer', 'timer', 'upkeepTimer', 'mailTimer', 'historyTimer', 'chanTimer']) { clearTimeout(api.state[key]); api.state[key] = null }
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const advance = async ms => { clock.t += ms; t.mock.timers.tick(ms); await flush(); t.mock.timers.tick(0); await flush() }
  try {
    await advance(0)
    clock.t += 130_000
    await api.command('balance', {})
    await advance(0)
    if (mode === 'stop') {
      assert.ok(api.state.idleRefreshTimer)
      api.stop()
      const before = count(runs, 'refresh_needed')
      await advance(REFRESH_IDLE_MS * 2)
      assert.equal(count(runs, 'refresh_needed'), before)
      assert.equal(count(runs, 'refresh_received'), 0)
      return
    }
    if (!deep) {
      assert.equal(count(runs, 'refresh_received'), 0)
      await advance(REFRESH_IDLE_MS)
    }
    assert.equal(count(runs, 'refresh_received'), 1)
    api.stop()
    const before = count(runs, 'refresh_needed')
    await advance(REFRESH_IDLE_MS * 2)
    assert.equal(count(runs, 'refresh_needed'), before)
  } finally { api.stop() }
})

test('only immediately spendable coins count toward the reserve', () => {
  const coin = { leaf_id: 'a', asset: 'x', state: 'live', kind: 'transfer' }
  for (const extra of [{ channel: true }, { order: true }, { locked: true }, { state: 'given' }, { spent_elsewhere_until: 123 }]) {
    assert.deepEqual(upkeepSelection({ give_up: ['a'] }, [coin, { ...coin, leaf_id: 'b', ...extra }]).leaves, [])
  }
  for (const place of ['arriving', 'resting', 'held']) {
    assert.deepEqual(upkeepSelection({ give_up: ['a'] }, [coin, { ...coin, leaf_id: 'b' }],
      { places: { coins: [{ leaf_id: 'b', place }] } }).leaves, [])
  }
  assert.equal(upkeepSelection({ needed: true }, []).leaves, null)
  assert.deepEqual(upkeepSelection({ give_up: [] }, []).leaves, [])
})

test('empty explicit selection does not consume the refresh pace; legacy empty coins refresh all', async () => {
  for (const explicit of [true, false]) {
    const { api, runs, wait } = await mounted({ arrivesAt: 999999, neededOverride: { needed: true, reasons: [{ rule: 'idle' }], ...(explicit ? { give_up: [] } : {}) } })
    try {
      await wait(300)
      if (explicit) {
        assert.equal(api.state.refreshedAt, undefined)
        assert.equal(count(runs, 'refresh_received'), 0)
      } else assert.deepEqual(runs.find(([c]) => c === 'refresh_received')[1], {})
    } finally { api.stop() }
  }
})

test('first reload seeds live receipts; pending to live schedules arrival upkeep', async t => {
  const { api, runs, clock } = await mounted({ arrivesAt: 130000, pending: true })
  try {
    assert.deepEqual([...api.state.seenLiveReceived], [])
    for (const key of ['needTimer', 'timer', 'upkeepTimer', 'mailTimer', 'historyTimer', 'chanTimer']) { clearTimeout(api.state[key]); api.state[key] = null }
    t.mock.timers.enable({ apis: ['setTimeout'] })
    clock.t += 130000
    await api.command('balance', {})
    assert.ok(api.state.seenLiveReceived.has('r1'))
    const before = count(runs, 'refresh_needed')
    for (let j = 0; j < 3; j++) { t.mock.timers.tick(0); for (let i = 0; i < 200; i++) await Promise.resolve() }
    assert.ok(count(runs, 'refresh_needed') > before)
  } finally { api.stop() }
})

test('initial existing live receipts seed the snapshot without arrival upkeep', async () => {
  const { api } = await mounted()
  try {
    assert.deepEqual([...api.state.seenLiveReceived], ['r1'])
    // Isolate receipt detection from the upkeep deferred by startup.
    api.state.upkeepLater = false
    clearTimeout(api.state.upkeepTimer)
    api.state.upkeepTimer = null
    await api.command('balance', {})
    assert.equal(api.state.upkeepTimer, null)
    assert.ok(api.state.idleRefreshTimer)
  } finally { api.stop() }
})
