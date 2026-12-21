// node --test tooling/wallet-upkeep.test.mjs
import test from 'node:test'
import assert from 'node:assert/strict'
import { createUpkeep, UPKEEP_SYNC_MS, UPKEEP_REFRESH_MS } from './wallet-upkeep.mjs'
import { createSwapSweep, OFFER_TTL_MS, SLOW_LIST_MS, RELIST_MS } from './swap-sweep.mjs'
import { libraryQueue } from './leaf-node.mjs'

test('a wallet left running syncs every minute and refreshes what it received every two', async () => {
  let t = 1_000_000
  const calls = []
  const answers = { sync: { refresh: [{ leaf_id: 'aa', state: 'pending' }] }, refresh_received: { refreshed: ['bb'], left: [] } }
  const u = createUpkeep({ command: async (name) => { if (name !== 'swaps') calls.push([t, name]); return answers[name] }, now: () => t })
  await u.tick()
  assert.deepEqual(calls, [[1_000_000, 'sync'], [1_000_000, 'refresh_received']], 'both at the first tick')
  assert.deepEqual(u.state.sync, { at: 1_000_000, refresh: 1 })
  assert.deepEqual(u.state.refresh, { at: 1_000_000, refreshed: 1, left: 0 })
  t += 15_000; await u.tick()
  assert.equal(calls.length, 2, 'nothing again within the minute')
  t = 1_000_000 + UPKEEP_SYNC_MS; await u.tick()
  assert.deepEqual(calls.slice(2), [[t, 'sync']], 'a sync a minute later, no refresh yet')
  t = 1_000_000 + UPKEEP_REFRESH_MS; await u.tick()
  assert.deepEqual(calls.slice(3), [[t, 'sync'], [t, 'refresh_received']], 'both again two minutes later')
})

test('a refusal is kept and asked again at its next turn', async () => {
  let t = 0
  let fail = true
  const u = createUpkeep({ command: async (name) => { if (fail) throw new Error(`${name} refused`); return {} }, now: () => t })
  await u.tick()
  assert.equal(u.state.sync.error, 'sync refused')
  assert.equal(u.state.refresh.error, 'refresh_received refused')
  fail = false
  t = UPKEEP_REFRESH_MS; await u.tick()
  assert.deepEqual(u.state.sync, { at: t, refresh: 0 })
  assert.deepEqual(u.state.refresh, { at: t, refreshed: 0, left: 0 })
})

// A library whose store outlives the program: swaps an earlier run left open or accepted, which this
// one knows nothing of (web #780).
const offerOf = (...leaves) => 'seqoffer:' + Buffer.from(JSON.stringify({ inputs: leaves.map((leaf_id) => ({ leaf_id })) })).toString('hex')
function store (swaps, coins = [], answer = {}) {
  const cancelled = []
  const command = async (name, args) => {
    if (name === 'swaps') return swaps.map((s) => ({ ...s }))
    if (name === 'coins') return coins
    if (name === 'swap_cancel') {
      const s = swaps.find((x) => x.swap === args.swap)
      if (answer[args.swap]) return answer[args.swap]()
      s.state = 'cancelled'; cancelled.push(args.swap)
      return { swap: args.swap, cancelled: true }
    }
    return {}
  }
  return { command, cancelled, swaps }
}
const left = (swap, role, state, leaf = swap) => ({ swap, role, state, ...(role === 'maker' ? { offer: offerOf(leaf) } : {}) })

test('offers an earlier run left are cancelled an offer\'s life after this one first sees them; an acceptance never', async () => {
  let t = 1_000_000
  const s = store([left('mine', 'maker', 'open'), left('taken', 'taker', 'accepted'), left('over', 'maker', 'done'),
    left('off', 'taker', 'cancelled'), left('home', 'maker', 'returning')])
  const u = createUpkeep({ command: s.command, now: () => t })
  await u.tick()
  t += OFFER_TTL_MS - 1; await u.tick()
  assert.deepEqual(s.cancelled, [], 'it may still be taken')
  // One made since: its own life runs from the pass that first sees it.
  s.swaps.push(left('new', 'maker', 'open'))
  t += 1; await u.tick()
  assert.deepEqual(s.cancelled, ['mine'])
  t += OFFER_TTL_MS - 1; await u.tick()
  assert.deepEqual(s.cancelled, ['mine'], 'the new one is left until its time')
  t += 1; await u.tick()
  assert.deepEqual(s.cancelled, ['mine', 'new'])
  t += 10 * OFFER_TTL_MS; await u.tick()
  assert.deepEqual(s.cancelled, ['mine', 'new'], 'the acceptance is the person\'s to take back: it costs a fee')
  assert.equal(s.swaps.find((x) => x.swap === 'taken').state, 'accepted')
})

test('an offer under way is not cancelled: an unanswered transfer, or one the library says stands', async () => {
  let t = 0
  let asked = 0
  const coins = [{ leaf_id: 'c1', state: 'sending' }]
  const s = store([left('sending', 'maker', 'open', 'c1'), left('stands', 'maker', 'open'), left('paid', 'maker', 'open')], coins, {
    stands: () => { asked++; return { cancelled: false, acceptance_stands: true, unknown: true } },
    paid: () => ({ cancelled: false, done: true }),
  })
  const u = createUpkeep({ command: s.command, now: () => t })
  await u.tick()
  t = OFFER_TTL_MS; await u.tick()
  t += 15_000; await u.tick()
  assert.equal(asked, 1, 'asked again a life later, not at every tick')
  assert.deepEqual(s.cancelled, [])
  coins.length = 0
  t += OFFER_TTL_MS; await u.tick()
  assert.equal(asked, 2)
  assert.deepEqual(s.cancelled, ['sending'], 'cancelled once its coin waits for no answer')
})

test('a cancel the library refuses does not stop the offers after it', async () => {
  let t = 0
  const lines = []
  const s = store([left('a', 'maker', 'open'), left('broken', 'maker', 'open'), left('b', 'maker', 'open'), left('c', 'maker', 'open')], [],
    { broken: () => { throw new Error('the operator cannot be reached') } })
  const u = createUpkeep({ command: s.command, now: () => t, log: (...a) => lines.push(a.join(' ')) })
  await u.tick()
  t = OFFER_TTL_MS; await u.tick()
  assert.deepEqual(s.cancelled, ['a', 'b', 'c'])
  assert.equal(lines.filter((l) => /cancel broken the operator cannot be reached/.test(l)).length, 1)
})

// The sweep over the maker's real queue (leaf-node.mjs libraryQueue), where a taker's command goes
// ahead of the upkeep's. `during(name)` runs while the library runs a command.
function queued (swaps, coins = []) {
  const ran = [], keeping = new Set(), hooks = { during: null }
  const lib = store(swaps, coins)
  const q = libraryQueue(async (job) => {
    const { name, args } = job.args
    ran.push(name)
    if (hooks.during) await hooks.during(name)
    return { ok: true, value: await lib.command(name, args) }
  }, { followMs: 0 })
  const command = (name, args, first = false) => q.call('command', { name, args }, first)
  const atomic = (fn) => q.atomic((call) => fn((name, args) => call('command', { name, args })))
  let t = 0
  const sweep = createSwapSweep({ command, atomic, now: () => t, keep: (id) => keeping.has(id) })
  return { ...lib, ran, keeping, hooks, q, command, sweep, due: () => { t += OFFER_TTL_MS } }
}
// An acceptance as the maker answers it: the swap is named at once, then its command goes first.
const accept = (m, id) => { m.keeping.add(id); return m.command('swap_complete', { swap: id }, true) }

test('an acceptance that jumps the queue ahead of the sweep\'s cancel is seen in the cancel\'s own turn', async () => {
  const m = queued([left('mine', 'maker', 'open')])
  await m.sweep.pass()
  m.due()
  let finish, taken
  const running = new Promise((r) => { finish = r })
  m.hooks.during = (name) => (name === 'slice' ? running : null)
  const slice = m.command('slice', {})
  const pass = m.sweep.pass()          // its listing waits behind the slice
  m.hooks.during = (name) => {
    // The listing runs; the sweep's turn is queued only after it, behind the acceptance.
    if (name === 'swaps') taken = accept(m, 'mine')
  }
  finish()
  await Promise.all([slice, pass])
  await taken
  assert.deepEqual(m.cancelled, [])
  assert.ok(!m.ran.includes('swap_cancel'), m.ran.join(' '))
})

test('an acceptance that arrives while the cancel\'s turn reads the coins stops the cancel, and enters no turn', async () => {
  const m = queued([left('mine', 'maker', 'open')])
  await m.sweep.pass()
  m.due()
  let taken
  m.hooks.during = (name) => { if (name === 'coins' && !taken) taken = accept(m, 'mine') }
  assert.equal(await m.sweep.pass(), 0)
  await taken
  assert.deepEqual(m.ran.slice(-2), ['coins', 'swap_complete'])
  assert.deepEqual(m.cancelled, [])
})

test('no command runs between the look at the coins and the cancel; a coin sending since the listing keeps it', async () => {
  const coins = []
  const m = queued([left('a', 'maker', 'open'), left('b', 'maker', 'open')], coins)
  await m.sweep.pass()
  m.due()
  const others = []
  m.hooks.during = (name) => {
    if (name === 'coins') others.push(m.command('firm', {}, true))
    // b's completion is asked while a is cancelled: its own turn reads the coins again.
    if (name === 'swap_cancel') coins.push({ leaf_id: 'b', state: 'sending' })
  }
  await m.sweep.pass()
  await Promise.all(others)
  assert.deepEqual(m.ran.slice(1), ['swaps', 'coins', 'swap_cancel', 'firm', 'coins', 'firm'])
  assert.deepEqual(m.cancelled, ['a'])
})

test('a library that lists no swaps is asked once, and the rest of the upkeep goes on', async () => {
  let t = 0
  const calls = [], lines = []
  const u = createUpkeep({ command: async (name) => { calls.push(name); if (name === 'swaps') throw new Error('no command swaps'); return {} }, now: () => t, log: (...a) => lines.push(a.join(' ')) })
  await u.tick()
  t = UPKEEP_REFRESH_MS; await u.tick()
  assert.equal(calls.filter((c) => c === 'swaps').length, 1)
  assert.equal(calls.filter((c) => c === 'sync').length, 2)
  assert.equal(calls.filter((c) => c === 'refresh_received').length, 2)
  assert.equal(lines.filter((l) => /lists no swaps/.test(l)).length, 1)
})

test('a slow listing is not read again for ten minutes, and what it found is still cancelled in time', async () => {
  let t = 0
  let reads = 0
  const s = store([left('a', 'maker', 'open')])
  const u = createUpkeep({ command: async (name, args) => { if (name === 'swaps') { reads++; t += SLOW_LIST_MS + 1 } return s.command(name, args) }, now: () => t })
  await u.tick()
  t += OFFER_TTL_MS; await u.tick()
  assert.equal(reads, 1)
  assert.deepEqual(s.cancelled, ['a'])
  t += RELIST_MS; await u.tick()
  assert.equal(reads, 2)
})
