// Periodic SQLite store compaction in the leaf maker (`compactPass`, `compactIdleReason`, and
// `compact_interval_ms`): runs `compact` at normal priority inside an atomic library turn when
// idle between sync and upkeep passes, re-checks eligibility at dispatch time, opts out cleanly on
// `compact_interval_ms: 0`, logs errors non-fatally with interval backoff, stays silent on older
// libraries without the command, and exercises `compact` against the packaged leaf wallet wasm.
import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import net from 'node:net'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { leafLibraryThread, libraryQueue } from '../leaf-node.mjs'
import { btcDesk } from './leaf-maker-btc.mjs'
import {
  compactPass,
  compactIntervalMs,
  compactIdleReason,
  forfeitPass,
  syncLoop,
  passRecord,
  checkConfig,
  COMPACT_INTERVAL_MS,
  MIN_COMPACT_INTERVAL_MS,
  MIN_COMPACT_RETAIN_SECONDS,
} from './leaf-maker.mjs'

const baseConfig = () => ({
  wallet: 'leaf-maker-1',
  mnemonic_file: '/tmp/phrase',
  store_dir: '/tmp/store',
  listen: '127.0.0.1:9979',
  operator: { server: 'https://op.example', node_url: 'https://node.example' },
})

const idleState = (over = {}) => ({
  busy: false,
  forfeiting: false,
  firmInFlight: 0,
  firmOpen: 0,
  completing: 0,
  syncReady: true,
  syncOk: true,
  syncUnderWay: false,
  quoteHeld: false,
  hasHoldings: true,
  btcHardActive: false,
  btcActive: false,
  coins: [{ leaf_id: 'c1', state: 'live' }],
  ...over,
})

test('compactIntervalMs and checkConfig validate compaction options, floors, and opt-out at 0', () => {
  assert.equal(COMPACT_INTERVAL_MS, 6 * 60 * 60 * 1000)
  assert.equal(MIN_COMPACT_INTERVAL_MS, 60_000)
  assert.equal(MIN_COMPACT_RETAIN_SECONDS, 3600)
  assert.equal(compactIntervalMs({}), COMPACT_INTERVAL_MS)
  assert.equal(compactIntervalMs({ compact_interval_ms: 0 }), 0)
  assert.equal(compactIntervalMs({ compact_interval_ms: 86_400_000 }), 86_400_000)

  assert.equal(checkConfig({ ...baseConfig() }).wallet, 'leaf-maker-1')
  assert.equal(checkConfig({ ...baseConfig(), compact_interval_ms: 0 }).compact_interval_ms, 0)
  assert.equal(checkConfig({ ...baseConfig(), compact_interval_ms: 60_000, compact_retain_seconds: 3600, compact_vacuum: false }).compact_vacuum, false)

  assert.throws(() => checkConfig({ ...baseConfig(), compact_interval_ms: -1 }), /compact_interval_ms/)
  assert.throws(() => checkConfig({ ...baseConfig(), compact_interval_ms: 6 }), /compact_interval_ms/)
  assert.throws(() => checkConfig({ ...baseConfig(), compact_interval_ms: 59_999 }), /compact_interval_ms/)
  assert.throws(() => checkConfig({ ...baseConfig(), compact_interval_ms: 1.5 }), /compact_interval_ms/)
  assert.throws(() => checkConfig({ ...baseConfig(), compact_interval_ms: '0' }), /compact_interval_ms/)
  assert.throws(() => checkConfig({ ...baseConfig(), compact_retain_seconds: 0 }), /compact_retain_seconds/)
  assert.throws(() => checkConfig({ ...baseConfig(), compact_retain_seconds: 1 }), /compact_retain_seconds/)
  assert.throws(() => checkConfig({ ...baseConfig(), compact_retain_seconds: 3599 }), /compact_retain_seconds/)
  assert.throws(() => checkConfig({ ...baseConfig(), compact_vacuum: 'true' }), /compact_vacuum/)
})

test('compactIdleReason separates hard guards from soft guards that relax when overdue', () => {
  assert.equal(compactIdleReason(idleState()), null)
  assert.equal(compactIdleReason(null), 'not_ready')
  assert.equal(compactIdleReason(idleState({ busy: true })), 'upkeep')
  assert.equal(compactIdleReason(idleState({ forfeiting: true })), 'forfeits')
  assert.equal(compactIdleReason(idleState({ forfeiting: true }), { allowSoft: true }), 'forfeits')
  assert.equal(compactIdleReason(idleState({ firmInFlight: 1 })), 'firm')
  assert.equal(compactIdleReason(idleState({ firmOpen: 1 })), 'firm')
  assert.equal(compactIdleReason(idleState({ completing: 1 })), 'accept')
  assert.equal(compactIdleReason(idleState({ syncReady: false })), 'not_ready')
  assert.equal(compactIdleReason(idleState({ syncOk: false })), 'not_ready')
  assert.equal(compactIdleReason(idleState({ syncUnderWay: true })), 'sync')
  assert.equal(compactIdleReason(idleState({ hasHoldings: false })), 'not_ready')
  assert.equal(compactIdleReason(idleState({ btcHardActive: true })), 'btc')
  assert.equal(compactIdleReason(idleState({ coins: [{ leaf_id: 'c1', state: 'offered' }] })), 'coin_active')
  assert.equal(compactIdleReason(idleState({ coins: [{ leaf_id: 'c1', state: 'sending' }] })), 'coin_active')
  // Soft guards block normally.
  assert.equal(compactIdleReason(idleState({ quoteHeld: true })), 'quote_hold')
  assert.equal(compactIdleReason(idleState({ btcActive: true })), 'btc')
  assert.equal(compactIdleReason(idleState({ coins: [{ leaf_id: 'c1', state: 'given' }] })), 'round')
  assert.equal(compactIdleReason(idleState({ coins: [{ leaf_id: 'c1', state: 'forfeited' }] })), 'round')

  // Overdue relaxation (`allowSoft: true`) clears quote_hold, soft btc, and round guards
  // while keeping all hard guards active.
  assert.equal(compactIdleReason(idleState({ quoteHeld: true }), { allowSoft: true }), null)
  assert.equal(compactIdleReason(idleState({ btcActive: true }), { allowSoft: true }), null)
  assert.equal(compactIdleReason(idleState({ coins: [{ leaf_id: 'c1', state: 'given' }] }), { allowSoft: true }), null)
  assert.equal(compactIdleReason(idleState({ coins: [{ leaf_id: 'c1', state: 'forfeited' }] }), { allowSoft: true }), null)
  assert.equal(compactIdleReason(idleState({ btcHardActive: true }), { allowSoft: true }), 'btc')
  assert.equal(compactIdleReason(idleState({ coins: [{ leaf_id: 'c1', state: 'offered' }] }), { allowSoft: true }), 'coin_active')
  assert.equal(compactIdleReason(idleState({ firmInFlight: 1 }), { allowSoft: true }), 'firm')
  assert.equal(compactIdleReason(idleState({ syncUnderWay: true }), { allowSoft: true }), 'sync')
})

test('btcDesk hasActiveSwaps guards in-flight recovery and distinguishes soft stuck swaps from parked home_but_paid', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'leaf-maker-btc-active-'))
  const sock = join(dir, 'lightning-rpc')
  const srv = net.createServer((c) => {
    let buf = ''
    c.on('data', (d) => {
      buf += d
      let req; try { req = JSON.parse(buf) } catch { return }
      c.end(JSON.stringify({ jsonrpc: '2.0', id: req.id, result: { channels: [] } }))
    })
  })
  await new Promise((ok) => srv.listen(sock, ok))
  let releaseLookup, markLookup
  try {
    const lookupStarted = new Promise((r) => { markLookup = r })
    const desk = await btcDesk({
      cfg: {
        store_dir: dir,
        btc: {
          rpc: sock,
          unfinal_max_sats: '1000000',
          unfinal_total_sats: '1000000',
          pairs: [{ give: 'BTC', want: 'aa'.repeat(32), rate_num: '1', rate_den: '1', min_give: '1000' }],
        },
      },
      cmd: async () => ({}),
      log: () => {},
      liveRates: () => new Map(),
      lookup: async () => { markLookup(); await new Promise((r) => { releaseLookup = r }); return null },
      opInfo: () => ({}),
    })
    assert.equal(desk.hasActiveSwaps(false), false)
    assert.equal(desk.hasActiveSwaps(true), false)

    // Parked home_but_paid with no pending preimage post does not block compaction.
    desk.swaps.set('s1', { swap: 's1', state: 'locked', home_but_paid: true })
    assert.equal(desk.hasActiveSwaps(false), false)
    assert.equal(desk.hasActiveSwaps(true), false)

    // Settled home_but_paid WITH unposted preimage still has actionable recovery work -> hard active.
    desk.swaps.set('s2', { swap: 's2', state: 'settled', home_but_paid: true, posted: false, own_preimage: '11'.repeat(32) })
    assert.equal(desk.hasActiveSwaps(false), true)
    assert.equal(desk.hasActiveSwaps(true), true)
    desk.swaps.delete('s2')

    // Stuck awaiting_hold or claiming blocks normal compaction (soft), but relaxes when overdue.
    desk.swaps.set('s3', { swap: 's3', state: 'awaiting_hold' })
    assert.equal(desk.hasActiveSwaps(false), true)
    assert.equal(desk.hasActiveSwaps(true), false)
    desk.swaps.set('s3', { swap: 's3', state: 'claiming' })
    assert.equal(desk.hasActiveSwaps(false), true)
    assert.equal(desk.hasActiveSwaps(true), false)

    // Active locking / paying is always hard active.
    desk.swaps.set('s3', { swap: 's3', state: 'locking' })
    assert.equal(desk.hasActiveSwaps(true), true)
    desk.swaps.set('s3', { swap: 's3', state: 'paying' })
    assert.equal(desk.hasActiveSwaps(true), true)

    // In-flight stepNow() recovery is always hard active until it settles.
    desk.swaps.set('s3', { swap: 's3', state: 'offered', give_asset: 'BTC', give: '1000', hash: '22'.repeat(32), expires: Date.now() + 60_000 })
    const stepP = desk.stepNow()
    let lookupTimer
    try {
      await Promise.race([
        lookupStarted,
        new Promise((_, reject) => { lookupTimer = setTimeout(() => reject(new Error('stepNow lookup timed out')), 5000) }),
      ])
    } finally { clearTimeout(lookupTimer) }
    assert.equal(desk.hasActiveSwaps(true), true, 'in-flight stepNow() is hard active')
    releaseLookup()
    await stepP
    assert.equal(desk.hasActiveSwaps(true), false, 'hard active clears once stepNow() finishes')
  } finally {
    if (releaseLookup) releaseLookup()
    await new Promise((ok) => srv.close(ok))
    rmSync(dir, { recursive: true, force: true })
  }
})

test('compactPass waits for intervalMs, skips while busy without resetting due time, and runs when idle', async () => {
  let now = 1_000_000
  let idle = false
  const calls = []
  const logged = []
  const run = compactPass(async (name, args) => {
    calls.push([name, args])
    now += 150
    return {
      bytes_before: 2_000_000,
      bytes_after: 1_200_000,
      bytes_freed: 800_000,
      deleted: { coin: 12, swap: 5, tx: 3 },
      vacuumed: true,
    }
  }, (...a) => logged.push(a.join(' ')), {
    intervalMs: 60_000,
    retainSeconds: 172_800,
    vacuum: true,
    isIdle: () => idle,
    clock: () => now,
    since: now,
  })

  // Never runs immediately at startup.
  idle = true
  assert.equal(await run(), null)
  assert.equal(calls.length, 0)

  // Before interval elapses: skipped.
  now += 59_999
  assert.equal(await run(), null)
  assert.equal(calls.length, 0)

  // Interval elapsed while busy: skipped, but remains due for the next idle check.
  now += 1
  idle = false
  assert.equal(await run(), null)
  assert.equal(calls.length, 0)

  // Immediately runs once idle.
  idle = true
  const rep = await run()
  assert.equal(rep.bytes_freed, 800_000)
  assert.deepEqual(calls, [['compact', { retain_seconds: 172_800, vacuum: true }]])
  assert.equal(logged.length, 1)
  assert.match(logged[0], /^compact: freed 800000 bytes \(2000000 -> 1200000\), deleted 20 rows, vacuumed=true in 150 ms$/)

  // Does not run again until another full interval after completion.
  now += 59_999
  assert.equal(await run(), null)
  assert.equal(calls.length, 1)
  now += 1
  await run()
  assert.equal(calls.length, 2)
})

test('compactPass re-checks eligibility at libraryQueue dispatch time and yields without consuming interval', async () => {
  let markStarted, releaseFirst
  const firstStarted = new Promise((r) => { markStarted = r })
  const executed = []
  const q = libraryQueue(async (job) => {
    executed.push(job.args.name)
    if (job.args.name === 'swap_offer') {
      markStarted()
      await new Promise((r) => { releaseFirst = r })
    }
    return { ok: true, value: { bytes_before: 1000, bytes_after: 800, bytes_freed: 200, deleted: { coin: 1 }, vacuumed: true } }
  }, { followMs: 0 })

  const state = idleState()
  let now = 10_000
  const logged = []
  const atomic = (fn) => q.atomic((call) => fn((name, args) => call('command', { name, args })), false)
  const run = compactPass(null, (...a) => logged.push(a.join(' ')), {
    intervalMs: 10_000,
    idleReason: (allowSoft) => compactIdleReason(state, { allowSoft }),
    atomic,
    clock: () => now,
    since: 0,
  })

  // Start an in-flight command on the queue, then enqueue compaction while state still looks idle.
  const offerP = q.call('command', { name: 'swap_offer', args: {} }, true)
  await firstStarted
  const compactP = run()
  // While waiting in the queue, compaction is running (deduped) but NOT executing (does not block upkeep).
  assert.equal(run.isRunning(), true)
  assert.equal(run.isExecuting(), false)

  // Before the queue dispatches compaction, the firm offer completes and a firm opens.
  state.firmOpen = 1
  releaseFirst()
  await offerP
  assert.equal(await compactP, null)
  assert.deepEqual(executed, ['swap_offer'], 'compact did not execute after maker became busy while queued')
  assert.equal(run.isRunning(), false)
  assert.equal(run.isExecuting(), false)

  // Because it yielded without running, compaction remains immediately due once idle again.
  state.firmOpen = 0
  const rep = await run()
  assert.equal(rep.bytes_freed, 200)
  assert.deepEqual(executed, ['swap_offer', 'compact'])
  assert.equal(logged.length, 1)
  q.stop()
})

test('queued compaction yields to a queued forfeitPass even when overdue', async () => {
  let markStarted, releaseFirst
  const firstStarted = new Promise((r) => { markStarted = r })
  const executed = []
  const q = libraryQueue(async (job) => {
    executed.push(job.args.name)
    if (job.args.name === 'read') {
      markStarted()
      await new Promise((r) => { releaseFirst = r })
    }
    return { ok: true, value: { held: [], bytes_freed: 0, deleted: {}, vacuumed: true } }
  }, { followMs: 0, turnMs: 1 })

  const cmd = (name, args, first) => q.call('command', { name, args }, first)
  const forfeits = forfeitPass(cmd, () => {})
  const atomic = (fn) => q.atomic((call) => fn((name, args) => call('command', { name, args })), false)
  let now = 200_000
  const compact = compactPass(null, () => {}, {
    intervalMs: 10_000,
    softGraceMs: 10_000,
    idleReason: (allowSoft) => compactIdleReason(idleState({ forfeiting: forfeits.isRunning() }), { allowSoft }),
    atomic,
    clock: () => now,
    since: 0,
  })

  const readP = cmd('read', {}, true)
  await firstStarted
  const compactP = compact()
  // Queue a forfeit pass while compaction is waiting in the queue and overdue.
  await new Promise((r) => setTimeout(r, 5))
  const forfeitP = forfeits()
  assert.equal(forfeits.isRunning(), true)
  releaseFirst()
  await Promise.all([readP, compactP, forfeitP])
  assert.deepEqual(executed, ['read', 'hand_over_forfeits'], 'compaction yielded to queued forfeit pass')
  // Once forfeit pass finishes, compaction runs cleanly.
  assert.equal(forfeits.isRunning(), false)
  await compact()
  assert.deepEqual(executed, ['read', 'hand_over_forfeits', 'compact'])
  q.stop()
})

test('syncLoop onEnd triggers due compaction right after a sync pass ends, preventing phase-lock starvation', async () => {
  let now = 100_000
  const rec = passRecord(() => now, now)
  const compacted = []
  const compact = compactPass(async (name, args) => {
    compacted.push([name, args])
    return { bytes_before: 500, bytes_after: 400, bytes_freed: 100, deleted: {}, vacuumed: true }
  }, () => {}, {
    intervalMs: 60_000,
    idleReason: (allowSoft) => {
      const sp = rec.now()
      return compactIdleReason(idleState({ syncReady: sp.passes >= 1, syncUnderWay: sp.under_way_ms != null }), { allowSoft })
    },
    clock: () => now,
    since: now,
  })
  let pendingCompact = null
  const sync = syncLoop(async (name) => {
    // While sync is running, periodic timer attempts fail with syncUnderWay.
    if (name === 'sync') {
      now += 65_000
      assert.equal(await compact(), null, 'compaction skips while sync pass is under way')
      return {}
    }
    return []
  }, () => {}, null, {
    sliceMs: 0,
    record: rec,
    clock: () => now,
    onEnd: () => { pendingCompact = compact() },
  })
  await sync()
  await pendingCompact
  assert.equal(compacted.length, 1, 'compaction ran immediately after sync pass ended')
})

test('compactPass relaxes soft guards once overdue and logs overdue only once even when blockers alternate', async () => {
  let now = 100_000
  const state = idleState({ coins: [{ leaf_id: 'c1', state: 'forfeited' }] })
  const calls = []
  const logged = []
  const run = compactPass(async (name, args) => {
    calls.push([name, args])
    return { bytes_before: 500, bytes_after: 400, bytes_freed: 100, deleted: { swap: 2 }, vacuumed: true }
  }, (...a) => logged.push(a.join(' ')), {
    intervalMs: 60_000,
    softGraceMs: 30_000,
    idleReason: (allowSoft) => compactIdleReason(state, { allowSoft }),
    clock: () => now,
    since: now,
  })

  // At due time: blocked by forfeited round coin.
  now += 60_000
  assert.equal(await run(), null)
  assert.equal(calls.length, 0)
  assert.equal(logged.length, 0)

  // Past grace window while hard guards alternate (firm -> sync -> upkeep -> firm): logs overdue ONCE.
  state.firmOpen = 1
  now += 30_000
  assert.equal(await run(), null)
  state.firmOpen = 0
  state.syncUnderWay = true
  assert.equal(await run(), null)
  state.syncUnderWay = false
  state.busy = true
  assert.equal(await run(), null)
  state.busy = false
  state.firmOpen = 1
  assert.equal(await run(), null)
  assert.equal(calls.length, 0)
  assert.equal(logged.length, 1)
  assert.match(logged[0], /^compact: overdue by 30 s, waiting for idle \(firm\)$/)

  // Once hard guards clear, overdue relaxation runs compaction even while round coin + quote_hold + soft btc are active.
  state.firmOpen = 0
  state.quoteHeld = true
  state.btcActive = true
  const rep = await run()
  assert.equal(rep.bytes_freed, 100)
  assert.equal(calls.length, 1)
})

test('compactPass opts out cleanly when intervalMs is 0 and never overlaps concurrent calls', async () => {
  let called = 0
  const disabled = compactPass(async () => { called++; return {} }, () => {}, {
    intervalMs: 0,
    isIdle: () => { called++; return true },
    clock: () => 999_999_999,
    since: 0,
  })
  assert.equal(await disabled(), null)
  assert.equal(called, 0)

  let release
  let n = 0
  let now = 100_000
  const run = compactPass(async () => {
    n++
    await new Promise((r) => { release = r })
    return { bytes_freed: 0, deleted: {}, vacuumed: true }
  }, () => {}, { intervalMs: 10_000, clock: () => now, since: 0 })

  const p1 = run()
  assert.equal(run.isRunning(), true)
  assert.equal(run.isExecuting(), true)
  assert.equal(await run(), null)
  release()
  await p1
  assert.equal(run.isRunning(), false)
  assert.equal(run.isExecuting(), false)
  assert.equal(n, 1)
})

test('compactPass logs errors non-fatally with interval backoff, logs vacuum_error, and silences older libraries', async () => {
  let now = 100_000
  const logged = []
  let calls = 0
  const failing = compactPass(async () => {
    calls++
    if (calls === 1) throw new Error('store temporarily locked')
    return { bytes_before: 100, bytes_after: 100, bytes_freed: 0, deleted: {}, vacuumed: false, vacuum_error: 'disk full' }
  }, (...a) => logged.push(a.join(' ')), { intervalMs: 10_000, clock: () => now, since: 0 })

  assert.equal(await failing(), null)
  assert.deepEqual(logged, ['compact: store temporarily locked'])

  // Backs off for a full interval after an error rather than spin-retrying.
  now += 5_000
  assert.equal(await failing(), null)
  assert.equal(calls, 1)

  now += 5_000
  const rep = await failing()
  assert.equal(rep.vacuumed, false)
  assert.match(logged[1], /vacuum_error: disk full/)

  // Older library without `compact`: silent and stops retrying.
  const quiet = []
  let oldCalls = 0
  const older = compactPass(async () => {
    oldCalls++
    throw new Error('refused: no command compact')
  }, (...a) => quiet.push(a.join(' ')), { intervalMs: 10_000, clock: () => now, since: 0 })

  assert.equal(await older(), null)
  assert.deepEqual(quiet, [])
  now += 100_000
  assert.equal(await older(), null)
  assert.equal(oldCalls, 1)
})

test('compactPass recovers cleanly from a backwards clock jump', async () => {
  let now = 1_000_000
  let calls = 0
  const run = compactPass(async () => { calls++; return { bytes_freed: 0, deleted: {}, vacuumed: true } }, () => {}, {
    intervalMs: 60_000,
    clock: () => now,
    since: now,
  })
  // Clock jumps backwards by an hour: clamps lastAttempt instead of wedging for an hour.
  now = 500_000
  assert.equal(await run(), null)
  assert.equal(calls, 0)
  now = 560_000
  await run()
  assert.equal(calls, 1)
})

test('leaf-maker.mjs documents and wires periodic idle compaction without disturbing upkeep', () => {
  const src = readFileSync(new URL('./leaf-maker.mjs', import.meta.url), 'utf8')
  assert.match(src.slice(0, src.indexOf('import ')), /"compact_interval_ms"/)
  assert.match(src, /const compactMs = compactIntervalMs\(cfg\)/)
  assert.match(src, /compactIdleReason\(\{/)
  assert.match(src, /desk && desk\.hasActiveSwaps\(true\)/)
  assert.match(src, /desk && desk\.hasActiveSwaps\(false\)/)
  assert.match(src, /const compact = compactPass\(\(name, args\) => cmd\(name, args, false\)/)
  assert.match(src, /forfeiting: forfeits\.isRunning\(\)/)
  assert.match(src, /btcInFlight > 0 \|\| !!\(desk && desk\.hasActiveSwaps\(true\)\)/)
  assert.match(src, /if \(compact\.isExecuting\(\)\) return/)
  assert.match(src, /onEnd: triggerCompact/)
  assert.match(src, /triggerCompact\(\)/)
  assert.match(src, /if \(compactMs > 0\) setInterval\(\(\) => \{ compact\(\)/)
  assert.match(src, /name !== 'compact'/)
})

test('packaged leaves/pkg wasm executes compact cleanly via leafLibraryThread', async () => {
  const genesis = '00'.repeat(31) + '01'
  const opKey = '79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798'
  const srv = createServer((req, res) => {
    const chunks = []
    req.on('data', (c) => chunks.push(c))
    req.on('end', () => {
      res.setHeader('content-type', 'application/json')
      if (req.url === '/v1/info') {
        res.end(JSON.stringify({
          operator: opKey,
          genesis_hash: genesis,
          exit_delay_units: 36,
          finality: { anchor_depth: 1 },
          keepers: [],
          assets: [],
        }))
        return
      }
      const body = JSON.parse(Buffer.concat(chunks).toString() || '{}')
      let result = {}
      if (body.method === 'getblockchaininfo') {
        result = { chain: 'regtest', blocks: 100, headers: 100, initialblockdownload: false, bestblockhash: genesis, mediantime: 1700000000 }
      } else if (body.method === 'getblockhash') {
        result = genesis
      } else if (body.method === 'getblockheader') {
        result = { hash: genesis, height: 100, mediantime: 1700000000, confirmations: 100, time: 1700000000 }
      } else if (body.method === 'getanchorstatus') {
        result = { validateanchor: true, enabled: true }
      }
      res.end(JSON.stringify({ result, error: null, id: body.id }))
    })
  })
  await new Promise((ok) => srv.listen(0, '127.0.0.1', ok))
  const base = `http://127.0.0.1:${srv.address().port}`
  const dir = mkdtempSync(join(tmpdir(), 'leaf-maker-compact-'))
  let lib
  try {
    lib = await leafLibraryThread(dir)
    const w = await lib.create(
      'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about',
      { server: base, node_url: base, node_user: 'u', node_password: 'p' },
    )
    const logged = []
    let now = 100_000
    const run = compactPass(null, (...a) => logged.push(a.join(' ')), {
      intervalMs: 1_000,
      atomic: (fn) => w.atomic((command) => fn((name, args) => command(name, args))),
      clock: () => now,
      since: 0,
    })
    const rep = await run()
    assert.ok(rep && typeof rep === 'object')
    assert.equal(rep.vacuumed, true)
    assert.equal(typeof rep.bytes_before, 'number')
    assert.equal(typeof rep.bytes_after, 'number')
    assert.equal(typeof rep.bytes_freed, 'number')
    assert.equal(typeof rep.deleted, 'object')
    assert.equal(typeof rep.preserved, 'object')
    assert.equal(logged.length, 1)
    assert.match(logged[0], /^compact: freed \d+ bytes \(\d+ -> \d+\), deleted 0 rows, vacuumed=true in \d+ ms$/)
  } finally {
    if (lib) await lib.stop()
    await new Promise((ok) => srv.close(ok))
    rmSync(dir, { recursive: true, force: true })
  }
})
