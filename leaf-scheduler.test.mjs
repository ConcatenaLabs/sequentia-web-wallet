// Priority queue, bounded sync/deposits/history slicing, coalescing, and
// cancellation safety for the leaf wallet worker (web wallet #694).
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  PRIORITY_IDLE, PRIORITY_BACKGROUND, PRIORITY_NORMAL, PRIORITY_FOREGROUND,
  SYNC_SLICE_MS, DEPOSITS_SLICE_MS, HISTORY_SLICE_MS,
  createPriorityQueue, runSliced,
  LeafClient, LeafError, mountLeaves, JOINED_KEY,
} from './leaves.js'

const OP = 'ee'.repeat(32)
const ASSET = '75'.repeat(32)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
function memStore () {
  const m = new Map()
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) }
}
async function until (pred, ms = 5000) {
  const t0 = Date.now()
  while (!pred()) {
    if (Date.now() - t0 > ms) throw new Error('timed out after ' + ms + ' ms')
    await sleep(5)
  }
}

// ---------------------------------------------------------------------------
// 1. createPriorityQueue unit tests
// ---------------------------------------------------------------------------

test('priority queue runs one command at a time and always serves higher priorities first (FIFO within priority)', async () => {
  let active = 0
  let maxActive = 0
  const started = []
  const gates = new Map()
  const q = createPriorityQueue({
    send: (op, args) => new Promise((resolve, reject) => {
      active++
      maxActive = Math.max(maxActive, active)
      started.push(args.name)
      gates.set(args.name, {
        ok: (v) => { active--; resolve(v) },
        no: (e) => { active--; reject(e) },
      })
    }),
  })

  // First job enters worker immediately.
  const p0 = q.enqueue('run', { name: 'idle-0' }, { prio: PRIORITY_IDLE })
  await until(() => gates.has('idle-0'))
  // Queue a mix of priorities behind the active idle slice.
  const pIdle1 = q.enqueue('run', { name: 'idle-1' }, { prio: PRIORITY_IDLE })
  const pBg1 = q.enqueue('run', { name: 'bg-1' }, { prio: PRIORITY_BACKGROUND })
  const pNorm1 = q.enqueue('run', { name: 'norm-1' }, { prio: PRIORITY_NORMAL })
  const pFg1 = q.enqueue('run', { name: 'fg-1' }, { prio: PRIORITY_FOREGROUND })
  const pBg2 = q.enqueue('run', { name: 'bg-2' }, { prio: PRIORITY_BACKGROUND })
  const pFg2 = q.enqueue('run', { name: 'fg-2' }, { prio: PRIORITY_FOREGROUND })

  assert.equal(q.hasWaiting(PRIORITY_FOREGROUND), true)
  assert.equal(q.waitingCount(), 6)

  // Release each job as it starts.
  for (const expected of ['idle-0', 'fg-1', 'fg-2', 'norm-1', 'bg-1', 'bg-2', 'idle-1']) {
    await until(() => gates.has(expected))
    gates.get(expected).ok(expected)
  }

  const results = await Promise.all([p0, pIdle1, pBg1, pNorm1, pFg1, pBg2, pFg2])
  assert.deepEqual(results, ['idle-0', 'idle-1', 'bg-1', 'norm-1', 'fg-1', 'bg-2', 'fg-2'])
  assert.deepEqual(started, ['idle-0', 'fg-1', 'fg-2', 'norm-1', 'bg-1', 'bg-2', 'idle-1'])
  assert.equal(maxActive, 1, 'at most one command in flight at a time')
})

test('priority queue supports raise(), cancel(), error isolation, and failAll()', async () => {
  const started = []
  const gates = new Map()
  const q = createPriorityQueue({
    send: (op, args) => new Promise((resolve, reject) => {
      started.push(args.name)
      gates.set(args.name, { ok: resolve, no: reject })
    }),
  })

  const p0 = q.enqueue('run', { name: 'in-flight' }, { prio: PRIORITY_BACKGROUND })
  await until(() => gates.has('in-flight'))

  const tRaise = {}
  const tCancel = {}
  const pRaised = q.enqueue('run', { name: 'raised' }, { prio: PRIORITY_BACKGROUND, ticket: tRaise })
  const pCancelled = q.enqueue('run', { name: 'cancelled' }, { prio: PRIORITY_NORMAL, ticket: tCancel })
  const pFgLater = q.enqueue('run', { name: 'fg-later' }, { prio: PRIORITY_FOREGROUND })
  const pFailing = q.enqueue('run', { name: 'failing' }, { prio: PRIORITY_BACKGROUND })
  const pAfterFail = q.enqueue('run', { name: 'after-fail' }, { prio: PRIORITY_IDLE })

  // Raise 'raised' to foreground: preserves its earlier seq so it runs ahead of fg-later.
  assert.equal(q.raise(tRaise, PRIORITY_FOREGROUND), true)
  assert.equal(q.raise(tRaise, PRIORITY_NORMAL), false, 'never lowers priority')
  // Cancel 'cancelled' before it runs.
  assert.equal(q.cancel(tCancel, new Error('aborted')), true)
  await assert.rejects(pCancelled, /aborted/)

  const failingRejects = assert.rejects(pFailing, /boom/)
  gates.get('in-flight').ok('ok0')
  await until(() => gates.has('raised'))
  gates.get('raised').ok('ok-raised')
  await until(() => gates.has('fg-later'))
  gates.get('fg-later').ok('ok-fg')
  await until(() => gates.has('failing'))
  gates.get('failing').no(new Error('boom'))
  await until(() => gates.has('after-fail'))
  gates.get('after-fail').ok('ok-after')

  assert.equal(await p0, 'ok0')
  assert.equal(await pRaised, 'ok-raised')
  assert.equal(await pFgLater, 'ok-fg')
  await failingRejects
  assert.equal(await pAfterFail, 'ok-after')
  assert.deepEqual(started, ['in-flight', 'raised', 'fg-later', 'failing', 'after-fail'])

  // failAll rejects both in-flight and queued jobs and blocks subsequent enqueues.
  const pHang = q.enqueue('run', { name: 'hang' }, { prio: PRIORITY_NORMAL })
  await until(() => gates.has('hang'))
  const pQueued = q.enqueue('run', { name: 'queued' }, { prio: PRIORITY_IDLE })
  const hangRejects = assert.rejects(pHang, /worker died/)
  const queuedRejects = assert.rejects(pQueued, /worker died/)
  q.failAll(new Error('worker died'))
  await hangRejects
  await queuedRejects
  await assert.rejects(q.enqueue('run', { name: 'after-crash' }), /worker died/)
})

// ---------------------------------------------------------------------------
// 2. LeafClient priority scheduling over a serialized worker
// ---------------------------------------------------------------------------

test('LeafClient holds at most one message in the worker so foreground calls preempt queued background calls', async () => {
  const order = []
  let inWorker = 0
  let maxInWorker = 0
  const pending = []
  const w = {
    postMessage (m) {
      inWorker++
      maxInWorker = Math.max(maxInWorker, inWorker)
      order.push(m.args.command)
      pending.push(() => {
        inWorker--
        w.onmessage({ data: { id: m.id, ok: true, value: { result: m.args.command, start: {} } } })
      })
    },
  }
  const client = new LeafClient(() => w)
  const p1 = client.run('restore_history', { budget_ms: 250 }, { prio: PRIORITY_IDLE })
  await until(() => pending.length === 1)
  // Enqueue background calls first, then foreground calls.
  const p2 = client.run('sync', { budget_ms: 100 }, { prio: PRIORITY_BACKGROUND })
  const p3 = client.run('deposits', { budget_ms: 100 }, { prio: PRIORITY_IDLE })
  const p4 = client.run('send_quote', {}, { prio: PRIORITY_FOREGROUND })
  const p5 = client.run('send', {}, { prio: PRIORITY_FOREGROUND })
  assert.equal(pending.length, 1, 'only one command posted to worker at a time')

  while (pending.length) {
    pending.shift()()
    await sleep(2)
  }
  await Promise.all([p1, p2, p3, p4, p5])
  assert.equal(maxInWorker, 1)
  assert.deepEqual(order, ['restore_history', 'send_quote', 'send', 'sync', 'deposits'])
})

// ---------------------------------------------------------------------------
// 3. runSliced unit tests
// ---------------------------------------------------------------------------

test('runSliced enforces budget_ms, maxSlices, pause/resume, priority promotion, and stop safety', async () => {
  // Normal multi-slice completion with budget clamping.
  const seenBudgets = []
  let n = 0
  const out = await runSliced({
    baseArgs: { deposits: false, budget_ms: 5000 },
    budgetMs: 100,
    step: async (a) => {
      seenBudgets.push(a.budget_ms)
      n++
      return n < 3 ? { more: true, slice: n } : { done: true, slices: n }
    },
  })
  assert.deepEqual(out, { done: true, slices: 3 })
  assert.deepEqual(seenBudgets, [100, 100, 100])

  // Single-shot (legacy) library completes in one step.
  let legacyCalls = 0
  const legacy = await runSliced({
    budgetMs: 100,
    step: async () => { legacyCalls++; return { mailbox: { accepted: [] } } },
  })
  assert.equal(legacyCalls, 1)
  assert.deepEqual(legacy, { mailbox: { accepted: [] } })

  // maxSlices guard stops runaway `more: true`.
  await assert.rejects(
    runSliced({ maxSlices: 3, step: async () => ({ more: true }) }),
    /maximum number of slices/
  )

  // Stopped mid-way dispatches zero further slices.
  let stopped = false
  let ranBeforeStop = 0
  await assert.rejects(
    runSliced({
      isStopped: () => stopped,
      step: async () => {
        ranBeforeStop++
        if (ranBeforeStop === 2) stopped = true
        return { more: true }
      },
    }),
    /stopped/
  )
  assert.equal(ranBeforeStop, 2)

  // Pause while foreground holds wallet; wakes immediately when promoted to foreground.
  let paused = true
  let prio = PRIORITY_BACKGROUND
  let wake = null
  let sliceCalls = 0
  const p = runSliced({
    getPriority: () => prio,
    shouldPause: () => paused,
    waitResume: () => new Promise((r) => { wake = r }),
    step: async () => { sliceCalls++; return { done: true } },
  })
  await sleep(10)
  assert.equal(sliceCalls, 0, 'paused while background and shouldPause is true')
  prio = PRIORITY_FOREGROUND
  wake()
  assert.deepEqual(await p, { done: true })
  assert.equal(sliceCalls, 1)
})

// ---------------------------------------------------------------------------
// 4. End-to-end mountLeaves integration tests
// ---------------------------------------------------------------------------

// Realistic serialized worker modeling multi-slice `sync`, multi-slice `deposits`,
// and multi-slice `restore_history`, plus interactive foreground commands.
function slicedRestoredWorker ({
  syncSlices = 6,
  depositSlices = 4,
  historyLeft = 8,
  sliceMs = 30,
  syncFailAtSlice = null,
  depositsOwed = false,
} = {}) {
  const w = {
    order: [],
    syncBudgets: [],
    depositBudgets: [],
    historyBudgets: [],
    syncSliceCursor: 0,
    completedSyncs: 0,
    depositSliceCursor: 0,
    completedDeposits: 0,
    historyLeft,
    historySlices: 0,
    syncArrivals: [],
    inWorker: 0,
    maxInWorker: 0,
    handed: 0,
  }
  let chain = Promise.resolve()
  w.postMessage = (m) => {
    w.inWorker++
    w.maxInWorker = Math.max(w.maxInWorker, w.inWorker)
    chain = chain.then(async () => {
      try {
        if (m.op === 'exists') return w.onmessage({ data: { id: m.id, ok: true, value: !depositsOwed } })
        if (m.op === 'create') return w.onmessage({ data: { id: m.id, ok: true, value: { result: { operator: OP, server_info: { assets: [{ asset: ASSET, min_leaf: '100' }] } }, start: {} } } })
        if (m.op === 'open') return w.onmessage({ data: { id: m.id, ok: true, value: {} } })
        const c = m.args.command
        const a = m.args.args || {}
        w.order.push(c)

        if (c === 'sync') {
          w.syncBudgets.push(a.budget_ms)
          await sleep(sliceMs)
          w.syncSliceCursor++
          if (syncFailAtSlice != null && w.syncSliceCursor === syncFailAtSlice) {
            w.syncSliceCursor = 0
            return w.onmessage({ data: { id: m.id, ok: false, error: { kind: 'unreachable', message: 'node timeout' } } })
          }
          if (w.syncSliceCursor < syncSlices) {
            return w.onmessage({ data: { id: m.id, ok: true, value: { result: { more: true, next: 'participations', slice: w.syncSliceCursor }, start: {} } } })
          }
          w.syncSliceCursor = 0
          w.completedSyncs++
          const accepted = w.syncArrivals.splice(0)
          return w.onmessage({ data: { id: m.id, ok: true, value: { result: { mailbox: { accepted, refused: [], waiting: [] }, schedule: { now: 1000 }, slices: syncSlices }, start: {} } } })
        }

        if (c === 'deposits') {
          w.depositBudgets.push(a.budget_ms)
          await sleep(sliceMs)
          w.depositSliceCursor++
          if (w.depositSliceCursor < depositSlices) {
            return w.onmessage({ data: { id: m.id, ok: true, value: { result: { deposits: [{ leaf_id: 'd' + w.depositSliceCursor }], more: true }, start: {} } } })
          }
          w.depositSliceCursor = 0
          w.completedDeposits++
          return w.onmessage({ data: { id: m.id, ok: true, value: { result: { deposits: [{ leaf_id: 'done' }] }, start: {} } } })
        }

        if (c === 'restore') {
          return w.onmessage({ data: { id: m.id, ok: true, value: { result: { restored: [], history: w.historyLeft > 0 ? { loading: true, left: w.historyLeft } : null, deposits: depositsOwed ? { owed: true } : null }, start: {} } } })
        }

        if (c === 'restore_history') {
          w.historyBudgets.push(a.budget_ms)
          await sleep(sliceMs)
          const checked = Math.min(1, w.historyLeft)
          w.historyLeft -= checked
          w.historySlices++
          return w.onmessage({ data: { id: m.id, ok: true, value: { result: { checked, left: w.historyLeft, loading: w.historyLeft > 0, ms: sliceMs }, start: {} } } })
        }

        let result = []
        if (c === 'info') result = { operator: OP, server_info: { assets: [{ asset: ASSET, min_leaf: '100' }] } }
        else if (c === 'schedule') result = { now: 1000, due: false, next_sync_at: null, receive_requests: [] }
        else if (c === 'balance') result = { arca: { [ASSET]: { live: '50000' } }, sequentia_onchain: {}, history: w.historyLeft > 0 ? { loading: true, left: w.historyLeft } : null }
        else if (c === 'coin_places') result = { coins: [] }
        else if (c === 'care') result = { claims: [], planned: [], cancelled: [], not_yet_planned: 0 }
        else if (c === 'receive') { const owner = 'k' + (++w.handed); result = { request: 'SQR1' + owner, details: { owner, until: 10_000_000 } } }
        else if (c === 'send_quote') { await sleep(5); result = { fee: '10', route: 'leaf' } }
        else if (c === 'send') { await sleep(5); result = { transfer: 'tx1', route: 'leaf' } }
        else if (c === 'take_quote') { await sleep(5); result = { fee: '12' } }
        else if (c === 'take') { await sleep(5); result = { filled: true } }
        else if (c === 'coins') result = [{ leaf_id: 'c1', asset: ASSET, value: '50000', state: 'live' }]

        w.onmessage({ data: { id: m.id, ok: true, value: { result, start: {} } } })
      } finally {
        w.inWorker--
      }
    })
  }
  return w
}

test('foreground trade ticket, quote, send, and receive preempt a multi-slice background sync after 1 slice', async () => {
  const w = slicedRestoredWorker({ syncSlices: 8, historyLeft: 0, sliceMs: 35 })
  w.syncArrivals.push({ leaf_id: 'arr1', asset: ASSET, value: '500', kind: 'mailbox' })
  const store = memStore()
  store.setItem(JOINED_KEY + '.t', '1')
  store.setItem('swk.leaves.restored.t', '1')
  const events = []
  const api = mountLeaves({
    makeWorker: () => w, store, walletTag: () => 't', mnemonic: () => 'abandon', el: () => ({}),
    pinned: () => ({ server: 'https://op', node_url: 'https://node', operator: OP }),
    serverInfo: async () => ({ operator: OP }),
    onEvent: (n, d) => events.push([n, d]),
    tickMs: 3_600_000,
  }, null, null)

  try {
    await api.start()
    w.order.length = 0

    // Kick off a background sync (8 slices * 35 ms = ~280 ms total if uninterrupted).
    const bgSync = api.syncNow()
    await until(() => w.order.includes('sync'))

    // While slice 1 is running, run a multi-step trade ticket inside api.hold() with
    // a 30 ms network gap between steps!
    const holdRes = await api.hold(async () => {
      const coins = await api.pay('coins', {})
      await sleep(30) // simulates network fetch to maker/operator between worker commands
      const tq = await api.pay('take_quote', { order: 'o1' })
      const tk = await api.pay('take', { order: 'o1', shown: tq })
      return { coins, tq, tk }
    })
    assert.equal(holdRes.tk.filled, true)

    // Deterministic ordering assertions: foreground preempted mid-sync and zero sync slices
    // sneaked in during the hold's async gap.
    const firstTakeIdx = w.order.indexOf('take_quote')
    const lastTakeIdx = w.order.indexOf('take')
    const syncsBeforeHold = w.order.slice(0, firstTakeIdx).filter((c) => c === 'sync').length
    const syncsDuringHold = w.order.slice(firstTakeIdx, lastTakeIdx + 1).filter((c) => c === 'sync').length

    assert.ok(syncsBeforeHold >= 1 && syncsBeforeHold <= 2, `foreground preempted after 1-2 slices (saw ${syncsBeforeHold} of 8)`)
    assert.equal(syncsDuringHold, 0, 'zero background sync slices sneaked in during the hold network gap')
    assert.equal(w.completedSyncs, 0, 'foreground trade finished before the 8-slice background sync completed')

    // Now let the background sync finish all 8 slices.
    await bgSync
    assert.equal(w.completedSyncs, 1)
    assert.equal(w.syncBudgets.length, 8)
    assert.ok(w.syncBudgets.every((b) => b === SYNC_SLICE_MS), 'every sync slice used SYNC_SLICE_MS')
    assert.equal(w.maxInWorker, 1, 'worker never received concurrent overlapping commands')
    // Arrival from the completed sync fired exactly once (never on intermediate `more: true` slices).
    const arrived = events.filter(([n]) => n === 'leafArrived')
    assert.equal(arrived.length, 1)
    assert.equal(arrived[0][1].leaf_id, 'arr1')
  } finally { api.stop() }
})

test('concurrent background syncs coalesce into one, and a foreground caller promotes and wakes a paused sync', async () => {
  const w = slicedRestoredWorker({ syncSlices: 5, historyLeft: 0, sliceMs: 25 })
  const store = memStore()
  store.setItem(JOINED_KEY + '.t', '1')
  store.setItem('swk.leaves.restored.t', '1')
  const api = mountLeaves({
    makeWorker: () => w, store, walletTag: () => 't', mnemonic: () => 'abandon', el: () => ({}),
    pinned: () => ({ server: 'https://op', node_url: 'https://node', operator: OP }),
    serverInfo: async () => ({ operator: OP }),
    tickMs: 3_600_000,
  }, null, null)

  try {
    await api.start()
    w.order.length = 0
    w.completedSyncs = 0
    w.syncBudgets.length = 0

    // Fire 3 overlapping background syncs at once -> must coalesce into 1 sync (5 slices total).
    const s1 = api.syncNow()
    const s2 = api.pay('sync', {})
    const s3 = api.own('sync', {})
    await Promise.all([s1, s2, s3])
    assert.equal(w.completedSyncs, 1, 'three overlapping background syncs coalesced into one')
    assert.equal(w.syncBudgets.length, 5)

    // Now test promotion + wakeup without deadlock: start a background sync, enter api.hold()
    // (which pauses background slices), then request sync FROM INSIDE api.hold()!
    w.completedSyncs = 0
    w.syncBudgets.length = 0
    const bg = api.pay('sync', {})
    await until(() => w.syncBudgets.length >= 1)
    const fgSyncRes = await api.hold(async () => {
      return await api.pay('sync', {})
    })
    await bg
    assert.equal(w.completedSyncs, 1, 'foreground caller joined & promoted the paused background sync')
    assert.equal(fgSyncRes.slices, 5)
  } finally { api.stop() }
})

test('coalescing a full sync onto an active deposits:false sync still runs sliced deposits afterward', async () => {
  const w = slicedRestoredWorker({ syncSlices: 3, depositSlices: 3, historyLeft: 0, sliceMs: 20 })
  const store = memStore()
  store.setItem(JOINED_KEY + '.t', '1')
  store.setItem('swk.leaves.restored.t', '1')
  const api = mountLeaves({
    makeWorker: () => w, store, walletTag: () => 't', mnemonic: () => 'abandon', el: () => ({}),
    pinned: () => ({ server: 'https://op', node_url: 'https://node', operator: OP }),
    serverInfo: async () => ({ operator: OP }),
    tickMs: 3_600_000,
  }, null, null)

  try {
    await api.start()
    w.completedSyncs = 0
    w.completedDeposits = 0
    w.depositBudgets.length = 0

    // Start a sync without deposits, then concurrently ask for a full sync (with deposits).
    const noDep = api.pay('sync', { deposits: false })
    await until(() => w.syncBudgets.length >= 1)
    const withDep = api.pay('sync', {})
    await Promise.all([noDep, withDep])
    assert.equal(w.completedSyncs, 1)
    assert.equal(w.completedDeposits, 1, 'sliced deposits ran after the deposits:false sync finished')
    assert.deepEqual(w.depositBudgets, [DEPOSITS_SLICE_MS, DEPOSITS_SLICE_MS, DEPOSITS_SLICE_MS])
  } finally { api.stop() }
})

test('freshly restored wallet completes owed deposits, multi-slice sync, and full history while serving foreground quotes/sends with single-slice latency', async () => {
  const w = slicedRestoredWorker({ syncSlices: 5, depositSlices: 4, historyLeft: 6, sliceMs: 30, depositsOwed: true })
  const store = memStore()
  let clock = 1_000_000
  const api = mountLeaves({
    makeWorker: () => w, store, walletTag: () => 't', mnemonic: () => 'abandon', el: () => ({}),
    now: () => clock,
    pinned: () => ({ server: 'https://op', node_url: 'https://node', operator: OP }),
    serverInfo: async () => ({ operator: OP }),
    tickMs: 3_600_000,
  }, null, null)

  try {
    await api.start()
    assert.equal(api.isOpen(), true)
    assert.equal(api.stillRestoring(), true)
    assert.equal(api.state.depositsOwed, true)

    // Let upkeep pass the quiet window so deposits + openSync start in background.
    clock += 60_000
    // Trigger upkeep and interleave foreground quotes and sends while deposits, sync, and history run!
    await api.hold(async () => {}) // wakes deferred upkeep
    clock += 60_000
    let preemptedDuringBackground = 0
    for (let i = 0; i < 6; i++) {
      await sleep(20)
      const beforeDone = w.completedDeposits === 0 || w.completedSyncs === 0 || w.historyLeft > 0
      const q = await api.sendQuote('req', 1000n, ASSET)
      assert.equal(q.fee, '10')
      if (beforeDone && (w.completedDeposits === 0 || w.completedSyncs === 0 || w.historyLeft > 0)) {
        preemptedDuringBackground++
      }
      clock += 25_000
    }
    const paid = await api.payCode('req', 1000n, ASSET)
    assert.equal(paid.transfer, 'tx1')
    clock += 60_000

    // Wait for all background catch-up work (deposits, openSync, and all 6 history slices) to finish.
    await until(() => w.completedDeposits >= 1 && w.completedSyncs >= 1 && w.historyLeft === 0, 8000)

    assert.equal(api.state.depositsOwed, false, 'owed deposits completed')
    assert.equal(api.stillRestoring(), false, 'full history completed')
    assert.ok(w.depositBudgets.every((b) => b === DEPOSITS_SLICE_MS), 'deposits ran in bounded slices')
    assert.ok(w.syncBudgets.every((b) => b === SYNC_SLICE_MS), 'sync ran in bounded slices')
    assert.ok(w.historyBudgets.every((b) => b === HISTORY_SLICE_MS), 'history ran in bounded slices')
    assert.ok(preemptedDuringBackground >= 1, 'foreground quotes ran ahead of unfinished background passes')
    const firstQuoteIdx = w.order.indexOf('send_quote')
    const lastHistoryIdx = w.order.lastIndexOf('restore_history')
    assert.ok(firstQuoteIdx >= 0 && firstQuoteIdx < lastHistoryIdx, 'foreground quotes interleaved before history completed')
  } finally { api.stop() }
})

test('mid-sync error clears activeSync cleanly and api.stop() cancels queued calls with zero further slices', async () => {
  // Error recovery: slice 2 of first sync fails; subsequent sync succeeds cleanly.
  const w1 = slicedRestoredWorker({ syncSlices: 4, historyLeft: 0, sliceMs: 15, syncFailAtSlice: 2 })
  const store1 = memStore()
  store1.setItem(JOINED_KEY + '.t', '1')
  store1.setItem('swk.leaves.restored.t', '1')
  const api1 = mountLeaves({
    makeWorker: () => w1, store: store1, walletTag: () => 't', mnemonic: () => 'abandon', el: () => ({}),
    pinned: () => ({ server: 'https://op', node_url: 'https://node', operator: OP }),
    serverInfo: async () => ({ operator: OP }),
    tickMs: 3_600_000,
  }, null, null)
  try {
    await api1.start()
    await assert.rejects(api1.pay('sync', {}), /node timeout/)
    assert.equal(api1.state.activeSync, null, 'activeSync cleared after error')
  } finally { api1.stop() }

  // Cancellation safety: api.stop() during slice 1 of a 10-slice sync immediately rejects
  // queued commands (failAll) and dispatches zero further slices.
  const w2 = slicedRestoredWorker({ syncSlices: 10, depositSlices: 10, historyLeft: 10, sliceMs: 30 })
  const store2 = memStore()
  store2.setItem(JOINED_KEY + '.t', '1')
  store2.setItem('swk.leaves.restored.t', '1')
  const api2 = mountLeaves({
    makeWorker: () => w2, store: store2, walletTag: () => 't', mnemonic: () => 'abandon', el: () => ({}),
    pinned: () => ({ server: 'https://op', node_url: 'https://node', operator: OP }),
    serverInfo: async () => ({ operator: OP }),
    tickMs: 3_600_000,
  }, null, null)
  await api2.start()
  const syncP = api2.pay('sync', {}).catch((e) => e)
  await until(() => w2.syncBudgets.length === 1)
  const queuedP = api2.own('coins', {}).catch((e) => e)
  const postedBeforeStop = w2.order.length
  api2.stop()
  const [syncErr, queuedErr] = await Promise.all([syncP, queuedP])
  assert.equal(syncErr && syncErr.kind, 'stopped')
  assert.equal(queuedErr && queuedErr.kind, 'stopped')
  const countAtStop = w2.syncBudgets.length
  await sleep(120)
  assert.equal(w2.syncBudgets.length, countAtStop, 'zero further sync slices after stop()')
  assert.equal(w2.order.length, postedBeforeStop, 'queued command was cancelled and never posted to worker')
  assert.equal(w2.completedSyncs, 0)
})

test('NORMAL-priority roundWait sync joining an in-flight deposits:false sync inside api.hold() completes without deadlock', async () => {
  const order = []
  let takes = 0
  let syncSlices = 0
  let depositSlices = 0
  let roundDone = false
  let releaseSyncSlice1
  const syncSlice1Entered = new Promise((r) => { releaseSyncSlice1 = r })
  let holdSyncSlice1
  const syncSlice1Gate = new Promise((r) => { holdSyncSlice1 = r })
  let chain = Promise.resolve()

  const w = {
    postMessage (m) {
      chain = chain.then(async () => {
        if (m.op === 'exists') return w.onmessage({ data: { id: m.id, ok: true, value: true } })
        if (m.op === 'open') return w.onmessage({ data: { id: m.id, ok: true, value: {} } })
        const c = m.args.command
        order.push(c)
        if (c === 'sync') {
          syncSlices++
          if (syncSlices === 1) {
            releaseSyncSlice1()
            await syncSlice1Gate
            return w.onmessage({ data: { id: m.id, ok: true, value: { result: { more: true, slice: 1 }, start: {} } } })
          }
          roundDone = true
          return w.onmessage({ data: { id: m.id, ok: true, value: { result: { mailbox: { accepted: [] }, schedule: { now: 1000 } }, start: {} } } })
        }
        if (c === 'deposits') {
          depositSlices++
          if (depositSlices < 2) {
            return w.onmessage({ data: { id: m.id, ok: true, value: { result: { deposits: [{ leaf_id: 'd1' }], more: true }, start: {} } } })
          }
          return w.onmessage({ data: { id: m.id, ok: true, value: { result: { deposits: [{ leaf_id: 'd2' }] }, start: {} } } })
        }
        if (c === 'take') {
          takes++
          if (takes === 1) {
            return w.onmessage({ data: { id: m.id, ok: false, error: { kind: 'planned', asset: ASSET, release: ['big'], message: 'planned' } } })
          }
          return w.onmessage({ data: { id: m.id, ok: true, value: { result: { filled: true }, start: {} } } })
        }
        const result = c === 'info' ? { operator: OP, server_info: { assets: [] } }
          : c === 'schedule' ? { now: 1000, due: false, next_sync_at: null }
          : c === 'balance' ? { arca: {}, sequentia_onchain: {} }
          : c === 'coins' ? [{ leaf_id: 'big', state: roundDone ? 'spent' : 'given' }]
          : c === 'plan_release' ? { plans: [], participations: [] }
          : c === 'care' ? { claims: [], planned: [], cancelled: [] }
          : []
        w.onmessage({ data: { id: m.id, ok: true, value: { result, start: {} } } })
      })
    },
  }

  const store = memStore()
  store.setItem(JOINED_KEY + '.t', '1')
  store.setItem('swk.leaves.restored.t', '1')
  const api = mountLeaves({
    makeWorker: () => w, store, walletTag: () => 't', mnemonic: () => 'abandon', el: () => ({}),
    pinned: () => ({ server: 'https://op', node_url: 'https://node', operator: OP }),
    serverInfo: async () => ({ operator: OP }),
    sleep: async () => {},
    tickMs: 3_600_000,
  }, null, null)

  try {
    await api.start()
    // Start a background sync with deposits: false and pause it on slice 1.
    const bgCatchUp = api.pay('sync', { deposits: false })
    await syncSlice1Entered

    // Inside api.hold(), S.asked is 1; api.pay('take') increments S.asked to 2, gets `planned`,
    // runs `plan_release`, enters roundWait() (S.asked stays 1!), and waitReleased runs a NORMAL
    // sync that joins the in-flight deposits:false sync and then runs deposits at NORMAL priority.
    const tradeP = api.hold(() => api.pay('take', { order: 'o1' }))
    await until(() => api.state.releasing != null || order.includes('plan_release') || api.state.asked >= 2)
    holdSyncSlice1()

    const res = await tradeP
    await bgCatchUp
    assert.deepEqual(res, { filled: true })
    assert.equal(depositSlices, 2, 'multi-slice deposits ran to completion at NORMAL priority without deadlocking')
    assert.equal(takes, 2)
  } finally { api.stop() }
})

test('runDeposits aggregates deposits across slices into the complete list', async () => {
  const w = slicedRestoredWorker({ depositSlices: 3, historyLeft: 0, sliceMs: 10 })
  const store = memStore()
  store.setItem(JOINED_KEY + '.t', '1')
  store.setItem('swk.leaves.restored.t', '1')
  const api = mountLeaves({
    makeWorker: () => w, store, walletTag: () => 't', mnemonic: () => 'abandon', el: () => ({}),
    pinned: () => ({ server: 'https://op', node_url: 'https://node', operator: OP }),
    serverInfo: async () => ({ operator: OP }),
    tickMs: 3_600_000,
  }, null, null)
  try {
    await api.start()
    const res = await api.own('deposits', {})
    assert.deepEqual(res.deposits.map((d) => d.leaf_id), ['d1', 'd2', 'done'])
  } finally { api.stop() }
})

test('overlapping upkeep() and background syncNow() serialize deposits, care, boardArrivals, and watch_bond', async () => {
  let clock = 1_000_000
  let releaseDeposit
  const depositGate = new Promise((r) => { releaseDeposit = r })
  let depositEntered
  const depositStarted = new Promise((r) => { depositEntered = r })
  let watchBondInFlight = 0
  let maxWatchBondConcurrent = 0
  let watchBondCount = 0
  let careCount = 0
  let chain = Promise.resolve()

  const w = {
    postMessage (m) {
      chain = chain.then(async () => {
        if (m.op === 'exists') return w.onmessage({ data: { id: m.id, ok: true, value: false } })
        if (m.op === 'create') return w.onmessage({ data: { id: m.id, ok: true, value: { result: { operator: OP, server_info: { assets: [] } }, start: {} } } })
        const c = m.args.command
        if (c === 'restore') {
          return w.onmessage({ data: { id: m.id, ok: true, value: { result: { restored: [], deposits: { owed: true } }, start: {} } } })
        }
        if (c === 'deposits') {
          depositEntered()
          await depositGate
          return w.onmessage({ data: { id: m.id, ok: true, value: { result: { deposits: [] }, start: {} } } })
        }
        if (c === 'care') careCount++
        if (c === 'watch_bond') {
          watchBondCount++
          watchBondInFlight++
          maxWatchBondConcurrent = Math.max(maxWatchBondConcurrent, watchBondInFlight)
          await sleep(25)
          watchBondInFlight--
        }
        const result = c === 'info' ? { operator: OP, server_info: { assets: [] } }
          : c === 'schedule' ? { now: 1000, due: false, next_sync_at: null }
          : c === 'balance' ? { arca: {}, sequentia_onchain: {} }
          : c === 'care' ? { claims: [], planned: [], cancelled: [] }
          : c === 'sync' ? { mailbox: { accepted: [] } }
          : c === 'refresh_needed' ? { needed: false, reasons: [] }
          : []
        w.onmessage({ data: { id: m.id, ok: true, value: { result, start: {} } } })
      })
    },
  }

  const store = memStore()
  const api = mountLeaves({
    makeWorker: () => w, store, walletTag: () => 't', mnemonic: () => 'abandon', el: () => ({}),
    now: () => clock,
    pinned: () => ({ server: 'https://op', node_url: 'https://node', operator: OP }),
    serverInfo: async () => ({ operator: OP }),
    tickMs: 3_600_000,
  }, null, null)

  try {
    await api.start()
    clock += 200_000
    // Wake upkeep via hold release, then also poke boardSoon() and two overlapping syncNow() calls
    // while deposits is still in flight.
    await api.hold(async () => {})
    clock += 200_000
    await depositStarted
    assert.equal(api.state.bgBusy, true, 'upkeep holds bgBusy during owed deposits')
    api.boardSoon()
    const s1 = api.syncNow()
    const s2 = api.syncNow()
    await sleep(20)
    releaseDeposit()
    await Promise.all([s1, s2])
    await until(() => !api.state.bgBusy && !api.state.depositsOwed)
    assert.equal(careCount, 1, 'care ran once, not duplicated across overlapping upkeep/syncNow')
    assert.equal(watchBondCount, 1, 'watch_bond ran once')
    assert.equal(maxWatchBondConcurrent, 1, 'watch_bond never ran concurrently')
  } finally { api.stop() }
})

test('post-payment reloadAfter updates balance while autoSync holds bgBusy', async () => {
  let balanceNow = '10000'
  let coinsNow = [{ leaf_id: 'c1', asset: ASSET, value: '10000', state: 'live' }]
  let pauseSyncSlice1
  const syncSlice1Entered = new Promise((r) => { pauseSyncSlice1 = r })
  let releaseSyncSlice1
  const syncSlice1Gate = new Promise((r) => { releaseSyncSlice1 = r })
  let syncSliceCount = 0
  let chain = Promise.resolve()

  const w = {
    postMessage (m) {
      chain = chain.then(async () => {
        if (m.op === 'exists') return w.onmessage({ data: { id: m.id, ok: true, value: true } })
        if (m.op === 'open') return w.onmessage({ data: { id: m.id, ok: true, value: {} } })
        const c = m.args.command
        if (c === 'sync') {
          syncSliceCount++
          if (syncSliceCount === 1) {
            pauseSyncSlice1()
            await syncSlice1Gate
            return w.onmessage({ data: { id: m.id, ok: true, value: { result: { more: true, slice: 1 }, start: {} } } })
          }
          return w.onmessage({ data: { id: m.id, ok: true, value: { result: { mailbox: { accepted: [] }, schedule: { now: 1000 } }, start: {} } } })
        }
        if (c === 'send') {
          balanceNow = '4000'
          coinsNow = [{ leaf_id: 'c2', asset: ASSET, value: '4000', state: 'live' }]
          return w.onmessage({ data: { id: m.id, ok: true, value: { result: { transfer: 'tx-paid', route: 'leaf' }, start: {} } } })
        }
        const result = c === 'info' ? { operator: OP, server_info: { assets: [{ asset: ASSET, min_leaf: '100' }] } }
          : c === 'schedule' ? { now: 1000, due: false, next_sync_at: null }
          : c === 'balance' ? { arca: { [ASSET]: { live: balanceNow } }, sequentia_onchain: {} }
          : c === 'coin_places' ? { coins: [] }
          : c === 'coins' ? coinsNow
          : c === 'care' ? { claims: [], planned: [], cancelled: [] }
          : []
        w.onmessage({ data: { id: m.id, ok: true, value: { result, start: {} } } })
      })
    },
  }

  const store = memStore()
  store.setItem(JOINED_KEY + '.t', '1')
  store.setItem('swk.leaves.restored.t', '1')
  const api = mountLeaves({
    makeWorker: () => w, store, walletTag: () => 't', mnemonic: () => 'abandon', el: () => ({}),
    pinned: () => ({ server: 'https://op', node_url: 'https://node', operator: OP }),
    serverInfo: async () => ({ operator: OP }),
    tickMs: 3_600_000,
  }, null, null)

  try {
    await api.start()
    assert.equal(api.leafAtoms(ASSET), 10000n)

    // Simulate autoSync holding bgBusy while paused mid-sync.
    api.state.bgBusy = true
    const pausedSync = api.pay('sync', {})
    await syncSlice1Entered

    // User makes a foreground payment (`payCode` uses answerFirst + reloadAfter(0, NORMAL)).
    const payP = api.payCode('req', 6000n, ASSET)
    releaseSyncSlice1()
    await payP

    // Even while bgBusy is still true, the post-payment reloadAfter runs at NORMAL priority
    // and updates both balance and coins consistently!
    await until(() => api.leafAtoms(ASSET) === 4000n && api.coins()[0]?.leaf_id === 'c2')
    assert.equal(api.leafAtoms(ASSET), 4000n)
    assert.equal(api.coins()[0].leaf_id, 'c2')

    api.state.bgBusy = false
    await pausedSync
  } finally { api.stop() }
})

test('a background reload that yields after reading balance does not commit stale balance beside older coins', async () => {
  let balanceNow = '9000'
  let coinsNow = [{ leaf_id: 'old-coin', asset: ASSET, value: '9000', state: 'live' }]
  let holdNextBalance = false
  let balanceEntered, releaseBalance
  let chain = Promise.resolve()

  const w = {
    postMessage (m) {
      chain = chain.then(async () => {
        if (m.op === 'exists') return w.onmessage({ data: { id: m.id, ok: true, value: true } })
        if (m.op === 'open') return w.onmessage({ data: { id: m.id, ok: true, value: {} } })
        const c = m.args.command
        if (c === 'balance' && holdNextBalance) {
          holdNextBalance = false
          const snap = balanceNow
          balanceEntered()
          await new Promise((r) => { releaseBalance = r })
          return w.onmessage({ data: { id: m.id, ok: true, value: { result: { arca: { [ASSET]: { live: snap } }, sequentia_onchain: {} }, start: {} } } })
        }
        if (c === 'send') {
          balanceNow = '2000'
          coinsNow = [{ leaf_id: 'new-coin', asset: ASSET, value: '2000', state: 'live' }]
          return w.onmessage({ data: { id: m.id, ok: true, value: { result: { transfer: 'tx2', route: 'leaf' }, start: {} } } })
        }
        const result = c === 'info' ? { operator: OP, server_info: { assets: [{ asset: ASSET, min_leaf: '100' }] } }
          : c === 'schedule' ? { now: 1000, due: false, next_sync_at: null }
          : c === 'balance' ? { arca: { [ASSET]: { live: balanceNow } }, sequentia_onchain: {} }
          : c === 'coin_places' ? { coins: [] }
          : c === 'coins' ? coinsNow
          : c === 'care' ? { claims: [], planned: [], cancelled: [] }
          : c === 'sync' ? { mailbox: { accepted: [] } }
          : []
        w.onmessage({ data: { id: m.id, ok: true, value: { result, start: {} } } })
      })
    },
  }

  const store = memStore()
  store.setItem(JOINED_KEY + '.t', '1')
  store.setItem('swk.leaves.restored.t', '1')
  const api = mountLeaves({
    makeWorker: () => w, store, walletTag: () => 't', mnemonic: () => 'abandon', el: () => ({}),
    pinned: () => ({ server: 'https://op', node_url: 'https://node', operator: OP }),
    serverInfo: async () => ({ operator: OP }),
    tickMs: 3_600_000,
  }, null, null)

  try {
    await api.start()
    assert.equal(api.leafAtoms(ASSET), 9000n)
    // Next background sync triggers background reload(); pause it right inside its `balance` read
    // after changing the backend's stale value to 7777 so we can detect any torn commit.
    balanceNow = '7777'
    holdNextBalance = true
    const entered = new Promise((r) => { balanceEntered = r })
    const syncP = api.syncNow()
    await entered
    // Foreground payment arrives while background reload's `balance` is in flight!
    const payP = api.payCode('req', 7000n, ASSET)
    releaseBalance()
    await payP
    await syncP
    // Wait for post-payment reload to settle: state must never show stale 7777 paired with old-coin,
    // and must settle cleanly on (2000, new-coin).
    await until(() => api.leafAtoms(ASSET) === 2000n && api.coins()[0]?.leaf_id === 'new-coin')
    assert.equal(api.leafAtoms(ASSET), 2000n)
    assert.equal(api.coins()[0].leaf_id, 'new-coin')
  } finally { api.stop() }
})

test('background care chain stays at background priority and yields to foreground commands arriving mid-chain', async () => {
  const order = []
  let holdInfoOnce = true
  let infoEntered, releaseInfo
  let chain = Promise.resolve()

  const w = {
    postMessage (m) {
      chain = chain.then(async () => {
        if (m.op === 'exists') return w.onmessage({ data: { id: m.id, ok: true, value: true } })
        if (m.op === 'open') return w.onmessage({ data: { id: m.id, ok: true, value: {} } })
        const c = m.args.command
        order.push(c)
        if (c === 'info' && holdInfoOnce && order.includes('sync')) {
          holdInfoOnce = false
          infoEntered()
          await new Promise((r) => { releaseInfo = r })
        }
        const result = c === 'info' ? { operator: OP, server_info: { assets: [] } }
          : c === 'schedule' ? { now: 1000, due: false, next_sync_at: null }
          : c === 'balance' ? { arca: {}, sequentia_onchain: {} }
          : c === 'care' ? { claims: [], planned: [], cancelled: [] }
          : c === 'sync' ? { mailbox: { accepted: [] } }
          : c === 'send_quote' ? { fee: '7' }
          : []
        w.onmessage({ data: { id: m.id, ok: true, value: { result, start: {} } } })
      })
    },
  }

  const store = memStore()
  store.setItem(JOINED_KEY + '.t', '1')
  store.setItem('swk.leaves.restored.t', '1')
  const api = mountLeaves({
    makeWorker: () => w, store, walletTag: () => 't', mnemonic: () => 'abandon', el: () => ({}),
    pinned: () => ({ server: 'https://op', node_url: 'https://node', operator: OP }),
    serverInfo: async () => ({ operator: OP }),
    tickMs: 3_600_000,
  }, null, null)

  try {
    await api.start()
    order.length = 0
    const entered = new Promise((r) => { infoEntered = r })
    // Background syncNow triggers careIfDue(), which starts with `info` (infoAgain) before `care`.
    const bgP = api.syncNow()
    await entered
    // Foreground quote arrives while careIfDue's `info` is in flight: `care` must NOT be bumped
    // ahead of foreground commands (`send_quote` runs before `care`).
    const qP = api.sendQuote('req', 100n, ASSET)
    releaseInfo()
    const q = await qP
    await bgP
    assert.equal(q.fee, '7')
    const quoteIdx = order.indexOf('send_quote')
    const careIdx = order.indexOf('care')
    assert.ok(quoteIdx >= 0 && careIdx >= 0 && quoteIdx < careIdx, `send_quote (${quoteIdx}) ran ahead of background care (${careIdx}): ${order.join(', ')}`)
  } finally { api.stop() }
})

test('foreground api.command("deposits") and api.pay("deposits") run at foreground priority without stalling', async () => {
  const w = slicedRestoredWorker({ depositSlices: 3, historyLeft: 0, sliceMs: 10 })
  const store = memStore()
  store.setItem(JOINED_KEY + '.t', '1')
  store.setItem('swk.leaves.restored.t', '1')
  const api = mountLeaves({
    makeWorker: () => w, store, walletTag: () => 't', mnemonic: () => 'abandon', el: () => ({}),
    pinned: () => ({ server: 'https://op', node_url: 'https://node', operator: OP }),
    serverInfo: async () => ({ operator: OP }),
    tickMs: 3_600_000,
  }, null, null)

  try {
    await api.start()
    const r1 = await api.command('deposits', {})
    assert.deepEqual(r1.deposits.map((d) => d.leaf_id), ['d1', 'd2', 'done'])
    const r2 = await api.hold(() => api.pay('deposits', {}))
    assert.deepEqual(r2.deposits.map((d) => d.leaf_id), ['d1', 'd2', 'done'])
    assert.equal(w.completedDeposits, 2)
  } finally { api.stop() }
})

test('sendQuote followed by holdReads() fires zero balance reads while held, then reloads once released', async () => {
  const w = slicedRestoredWorker({ syncSlices: 1, historyLeft: 0, sliceMs: 5 })
  const store = memStore()
  store.setItem(JOINED_KEY + '.t', '1')
  store.setItem('swk.leaves.restored.t', '1')
  const api = mountLeaves({
    makeWorker: () => w, store, walletTag: () => 't', mnemonic: () => 'abandon', el: () => ({}),
    pinned: () => ({ server: 'https://op', node_url: 'https://node', operator: OP }),
    serverInfo: async () => ({ operator: OP }),
    tickMs: 3_600_000,
  }, null, null)

  try {
    await api.start()
    w.order.length = 0
    const q = await api.sendQuote('req', 100n, ASSET)
    assert.equal(q.fee, '10')
    api.holdReads(120_000)
    const balanceBeforeHold = w.order.filter((c) => c === 'balance').length
    await sleep(300)
    const balanceDuringHold = w.order.filter((c) => c === 'balance').length
    assert.equal(balanceDuringHold, balanceBeforeHold, 'zero balance reads fired while holdReads is active')

    // Releasing the hold immediately lets the deferred reload complete.
    api.holdReads(0)
    await until(() => w.order.filter((c) => c === 'balance').length > balanceBeforeHold)
    assert.ok(w.order.includes('coins'), 'deferred reload ran to completion once holdReads ended')
  } finally { api.stop() }
})
