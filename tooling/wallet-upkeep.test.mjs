// node --test tooling/wallet-upkeep.test.mjs
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  createUpkeep,
  createUpkeepRunner,
  validateCompactOptions,
  UPKEEP_SYNC_MS,
  UPKEEP_REFRESH_MS,
  UPKEEP_COMPACT_MS,
  MIN_COMPACT_INTERVAL_MS,
  MIN_COMPACT_RETAIN_SECONDS,
} from './wallet-upkeep.mjs'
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

test('createUpkeepRunner drops overlapping triggers while a tick is queued or running and recovers on throw', async () => {
  let busy = Promise.resolve()
  const serial = (f) => { const p = busy.then(f, f); busy = p.catch(() => {}); return p }
  let releaseBlocker
  const blockerP = new Promise((r) => { releaseBlocker = r })
  const blocker = serial(() => blockerP)

  let runs = 0
  let releaseTick
  let failNext = false
  const trigger = createUpkeepRunner({
    serial,
    tick: async () => {
      runs++
      if (failNext) {
        failNext = false
        throw new Error('boom')
      }
      await new Promise((r) => { releaseTick = r })
    },
  })

  // Queued behind blocker: subsequent triggers must not pile up.
  assert.equal(trigger(), true)
  assert.equal(trigger(), false)
  assert.equal(trigger(), false)
  releaseBlocker()
  await blocker
  // Wait for tick to start running; triggers while running must still be dropped.
  while (!releaseTick) await new Promise((r) => setImmediate(r))
  assert.equal(runs, 1)
  assert.equal(trigger(), false)
  releaseTick()
  await busy

  // Next trigger runs after completion, and a throwing tick still releases the guard.
  failNext = true
  assert.equal(trigger(), true)
  await busy
  assert.equal(runs, 2)
  releaseTick = null
  assert.equal(trigger(), true)
  while (!releaseTick) await new Promise((r) => setImmediate(r))
  assert.equal(runs, 3)
  releaseTick()
  await busy
})

test('createUpkeepRunner releases guard on sync tick throw, sync serial throw, and rejected serial without clobbering newer runs', async () => {
  // 1. Synchronous throw inside tick
  let busy = Promise.resolve()
  const serial = (f) => { const p = busy.then(f, f); busy = p.catch(() => {}); return p }
  let calls = 0
  const tSyncTick = createUpkeepRunner({
    serial,
    tick: () => { calls++; throw new Error('sync tick boom') },
  })
  assert.equal(tSyncTick(), true)
  await busy
  assert.equal(tSyncTick(), true)
  await busy
  assert.equal(calls, 2)

  // 2. Synchronous throw from serial itself
  let failSerial = true
  let ran = 0
  const tSyncSerial = createUpkeepRunner({
    serial: (fn) => {
      if (failSerial) { failSerial = false; throw new Error('serial sync boom') }
      return Promise.resolve().then(fn)
    },
    tick: async () => { ran++ },
  })
  assert.equal(tSyncSerial(), false)
  assert.equal(tSyncSerial(), true)
  await new Promise((r) => setImmediate(r))
  assert.equal(ran, 1)

  // 3. serial rejects without invoking callback
  let rejectNext = true
  let ran3 = 0
  const tRejSerial = createUpkeepRunner({
    serial: (fn) => {
      if (rejectNext) { rejectNext = false; return Promise.reject(new Error('queue full')) }
      return Promise.resolve().then(fn)
    },
    tick: async () => { ran3++ },
  })
  assert.equal(tRejSerial(), true)
  await new Promise((r) => setImmediate(r))
  assert.equal(ran3, 0)
  assert.equal(tRejSerial(), true)
  await new Promise((r) => setImmediate(r))
  assert.equal(ran3, 1)

  // 4. Delayed outer rejection from run 1 does not release run 2's guard
  let rejectOuter1
  let releaseTick2
  let runCount = 0
  const tNoClobber = createUpkeepRunner({
    serial: (fn) => {
      runCount++
      if (runCount === 1) {
        return fn().then(() => new Promise((_, rej) => { rejectOuter1 = rej }))
      }
      return fn()
    },
    tick: async () => {
      if (runCount === 1) return
      await new Promise((r) => { releaseTick2 = r })
    },
  })
  assert.equal(tNoClobber(), true)
  await new Promise((r) => setImmediate(r))
  // Run 1's inner finally already released the guard; start run 2 while run 1's outer promise is still pending.
  assert.equal(tNoClobber(), true)
  while (!releaseTick2) await new Promise((r) => setImmediate(r))
  rejectOuter1(new Error('late outer reject'))
  await new Promise((r) => setImmediate(r))
  // Run 2 is still running, so a third trigger must still be dropped.
  assert.equal(tNoClobber(), false)
  releaseTick2()
  await new Promise((r) => setImmediate(r))
  assert.equal(tNoClobber(), true)
})

test('periodic compaction validates options strictly, gates on yield+idle+sync, logs vacuum_error, and handles opt-out/unsupported/backoff', async () => {
  // Option validation parity with leaf-maker
  assert.deepEqual(validateCompactOptions(), { intervalMs: UPKEEP_COMPACT_MS, args: {} })
  assert.deepEqual(validateCompactOptions({ compactIntervalMs: null, compactVacuum: null, compactRetainSeconds: null }), { intervalMs: UPKEEP_COMPACT_MS, args: {} })
  assert.deepEqual(validateCompactOptions({ compactIntervalMs: 0, compactVacuum: false, compactRetainSeconds: MIN_COMPACT_RETAIN_SECONDS }), { intervalMs: 0, args: { retain_seconds: MIN_COMPACT_RETAIN_SECONDS, vacuum: false } })
  for (const bad of [-1, NaN, Infinity, '60000', 'abc', 1, 1.5, MIN_COMPACT_INTERVAL_MS - 1, true]) {
    assert.throws(() => validateCompactOptions({ compactIntervalMs: bad }), /compact_interval_ms/)
  }
  for (const bad of [-1, 0, MIN_COMPACT_RETAIN_SECONDS - 1, 3600.5, '3600', false]) {
    assert.throws(() => validateCompactOptions({ compactRetainSeconds: bad }), /compact_retain_seconds/)
  }
  for (const bad of ['false', 'true', 1, 0, {}]) {
    assert.throws(() => validateCompactOptions({ compactVacuum: bad }), /compact_vacuum/)
  }

  let t = 1_000_000
  let idle = false
  let failSync = false
  let flipBusyOnYield = false
  const logs = []
  const compactCalls = []
  const u = createUpkeep({
    command: async (name, args) => {
      if (name === 'sync' && failSync) throw new Error('sync down')
      if (name === 'compact') {
        compactCalls.push([t, args])
        if (compactCalls.length === 1) return { bytes_before: 1000, bytes_after: 400, bytes_freed: 600, vacuumed: true }
        if (compactCalls.length === 2) return { bytes_freed: 0, vacuumed: false, vacuum_error: 'disk full' }
        return null
      }
      return {}
    },
    now: () => t,
    log: (...a) => logs.push(a.join(' ')),
    compactIntervalMs: UPKEEP_COMPACT_MS,
    compactVacuum: false,
    compactRetainSeconds: 3600,
    isIdle: () => idle,
    yieldIdle: async () => { if (flipBusyOnYield) idle = false },
  })
  await u.tick()
  assert.equal(compactCalls.length, 0, 'not due on initial tick')
  t += UPKEEP_COMPACT_MS
  await u.tick()
  assert.equal(compactCalls.length, 0, 'skipped while busy')
  // Arriving busy during the macrotask yield cancels compaction
  idle = true
  flipBusyOnYield = true
  await u.tick()
  assert.equal(compactCalls.length, 0, 'skipped when request arrives during yield')
  // Failed sync blocks compaction
  flipBusyOnYield = false
  idle = true
  failSync = true
  t += UPKEEP_SYNC_MS
  await u.tick()
  assert.equal(compactCalls.length, 0, 'skipped after failed sync')
  // Healthy sync + idle runs compaction
  failSync = false
  t += UPKEEP_SYNC_MS
  await u.tick()
  assert.deepEqual(compactCalls, [[1_000_000 + UPKEEP_COMPACT_MS + UPKEEP_SYNC_MS * 2, { retain_seconds: 3600, vacuum: false }]])
  assert.deepEqual(u.state.compact, {
    at: 1_000_000 + UPKEEP_COMPACT_MS + UPKEEP_SYNC_MS * 2,
    bytes_before: 1000,
    bytes_after: 400,
    bytes_freed: 600,
    vacuumed: true,
  })
  // Backward clock re-anchors without compacting
  const anchorBefore = 1_000_000 + UPKEEP_COMPACT_MS + UPKEEP_SYNC_MS * 2
  t = anchorBefore - 5000
  await u.tick()
  assert.equal(compactCalls.length, 1, 'backward clock re-anchors')
  t = anchorBefore - 5000 + UPKEEP_COMPACT_MS - 1
  await u.tick()
  assert.equal(compactCalls.length, 1, 'waits full interval from re-anchored clock')
  // Second run reports vacuum_error cleanly
  t += 1
  await u.tick()
  assert.equal(compactCalls.length, 2)
  assert.deepEqual(u.state.compact, { at: t, bytes_freed: 0, vacuumed: false, vacuum_error: 'disk full' })
  assert.ok(logs.some((l) => l.includes('vacuum_error: disk full')))
  // Third run handles non-object / null result cleanly
  t += UPKEEP_COMPACT_MS
  await u.tick()
  assert.equal(compactCalls.length, 3)
  assert.deepEqual(u.state.compact, { at: t })

  // Opt-out via compactIntervalMs: 0
  let disabledCalls = 0
  let td = 0
  const uOff = createUpkeep({
    command: async (name) => { if (name === 'compact') disabledCalls++; return {} },
    now: () => td,
    compactIntervalMs: 0,
  })
  td = UPKEEP_COMPACT_MS * 10
  await uOff.tick()
  assert.equal(disabledCalls, 0)
  assert.equal(uOff.state.compact, null)

  // Older library without compact command disables further retries after first refusal
  let unsupCalls = 0
  let tu = 0
  const uUnsup = createUpkeep({
    command: async (name) => { if (name === 'compact') { unsupCalls++; throw new Error('no command compact') } return {} },
    now: () => tu,
    compactIntervalMs: MIN_COMPACT_INTERVAL_MS,
  })
  tu = MIN_COMPACT_INTERVAL_MS
  await uUnsup.tick()
  assert.equal(unsupCalls, 1)
  assert.deepEqual(uUnsup.state.compact, { at: MIN_COMPACT_INTERVAL_MS, unsupported: true })
  tu = MIN_COMPACT_INTERVAL_MS * 5
  await uUnsup.tick()
  assert.equal(unsupCalls, 1, 'does not keep retrying unsupported compact')

  // Ordinary transient error does NOT disable retries; backs off for one full interval
  let errCalls = 0
  let te = 0
  let failCompact = true
  const uErr = createUpkeep({
    command: async (name) => {
      if (name === 'compact') {
        errCalls++
        if (failCompact) throw new Error('sqlite busy')
        return { bytes_freed: 128, vacuumed: true }
      }
      return {}
    },
    now: () => te,
    compactIntervalMs: MIN_COMPACT_INTERVAL_MS,
  })
  te = MIN_COMPACT_INTERVAL_MS
  await uErr.tick()
  assert.equal(errCalls, 1)
  assert.deepEqual(uErr.state.compact, { at: MIN_COMPACT_INTERVAL_MS, error: 'sqlite busy' })
  te = MIN_COMPACT_INTERVAL_MS * 2 - 1
  failCompact = false
  await uErr.tick()
  assert.equal(errCalls, 1)
  te = MIN_COMPACT_INTERVAL_MS * 2
  await uErr.tick()
  assert.equal(errCalls, 2)
  assert.deepEqual(uErr.state.compact, { at: te, bytes_freed: 128, vacuumed: true })
})
