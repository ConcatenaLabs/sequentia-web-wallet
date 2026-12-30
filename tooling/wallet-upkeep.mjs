// What a wallet left running does by itself, as the page keeps one in user mode (leaves.js): it
// syncs every UPKEEP_SYNC_MS, which refreshes a coin the operator names as all that holds a node
// back (the change of the wallet's own payment among them), and gives up what it received out of
// round in the operator's next round (`refresh_received`) at most every UPKEEP_REFRESH_MS. A coin
// paid to the wallet out of round, and the change of its own payment, rest on the payer's old
// lowest node until they are refreshed: until then the operator's fronted value for that node
// stays out. The page refreshes them; a wallet that only trades never would.
//
// Each tick also cancels an offer of the wallet's own that nobody took (swap-sweep.mjs), `offerTtlMs`
// after this run first saw it. An acceptance no maker completed is left: taking its coins back pays a
// fee.
//
//   const u = createUpkeep({ command: (name, args) => w.command(name, args), log })
//   setInterval(createUpkeepRunner({ tick: u.tick, serial }), 15_000) // at most one tick queued/running
//   u.state                                      // { sync, refresh }: when each last ran, and what it answered
import { createSwapSweep, OFFER_TTL_MS } from './swap-sweep.mjs'

export const UPKEEP_SYNC_MS = 60_000
export const UPKEEP_REFRESH_MS = 120_000
export const UPKEEP_COMPACT_MS = 6 * 3600_000
export const MIN_COMPACT_INTERVAL_MS = 60_000
export const MIN_COMPACT_RETAIN_SECONDS = 3600

const UNSUPPORTED_CMD_RE = /\bno command\b/i

export function validateCompactOptions ({
  compactIntervalMs,
  compactVacuum,
  compactRetainSeconds,
} = {}) {
  if (compactIntervalMs != null && (!Number.isSafeInteger(compactIntervalMs) || (compactIntervalMs !== 0 && compactIntervalMs < MIN_COMPACT_INTERVAL_MS))) {
    throw new Error(`compact_interval_ms must be 0 or an integer >= ${MIN_COMPACT_INTERVAL_MS}`)
  }
  if (compactRetainSeconds != null && (!Number.isSafeInteger(compactRetainSeconds) || compactRetainSeconds < MIN_COMPACT_RETAIN_SECONDS)) {
    throw new Error(`compact_retain_seconds must be an integer >= ${MIN_COMPACT_RETAIN_SECONDS}`)
  }
  if (compactVacuum != null && typeof compactVacuum !== 'boolean') {
    throw new Error('compact_vacuum must be a boolean')
  }
  const intervalMs = compactIntervalMs == null ? UPKEEP_COMPACT_MS : compactIntervalMs
  const args = {}
  if (compactRetainSeconds != null) args.retain_seconds = compactRetainSeconds
  if (typeof compactVacuum === 'boolean') args.vacuum = compactVacuum
  return { intervalMs, args }
}

// Schedules `tick` onto `serial` with at most one run in flight or queued, so
// a slow round or anchor stall never piles up overlapping ticks behind a
// periodic timer.
export function createUpkeepRunner ({ tick, serial }) {
  let queued = false
  return function trigger () {
    if (queued) return false
    queued = true
    let done = false
    const release = () => {
      if (done) return
      done = true
      queued = false
    }
    try {
      Promise.resolve(serial(async () => {
        try {
          return await tick()
        } finally {
          release()
        }
      })).then(release, release)
    } catch {
      release()
      return false
    }
    return true
  }
}

export function createUpkeep ({
  command,
  now = () => Date.now(),
  log = () => {},
  offerTtlMs = OFFER_TTL_MS,
  compactIntervalMs,
  compactVacuum,
  compactRetainSeconds,
  isIdle = () => true,
  yieldIdle = () => new Promise((r) => setImmediate(r)),
}) {
  const { intervalMs: compactEvery, args: compactArgs } = validateCompactOptions({
    compactIntervalMs,
    compactVacuum,
    compactRetainSeconds,
  })
  const state = { sync: null, refresh: null, compact: null }
  const sweep = createSwapSweep({ command, now, log, ttlMs: offerTtlMs })
  let lastCompact = now()
  let compactUnsupported = false

  async function tick () {
    const t = now()
    if (!state.sync || t - state.sync.at >= UPKEEP_SYNC_MS) {
      try {
        const v = await command('sync', {})
        const asked = (v && v.refresh) || []
        state.sync = { at: t, refresh: asked.length }
        if (asked.length) log(`[upkeep] sync asked for ${asked.length} refresh(es):`, JSON.stringify(asked.map((r) => ({ leaf_id: r.leaf_id, state: r.state, error: r.error }))))
      } catch (e) { state.sync = { at: t, error: String(e && e.message) }; log('[upkeep] sync:', e && e.message) }
    }
    if (!state.refresh || t - state.refresh.at >= UPKEEP_REFRESH_MS) {
      try {
        const v = await command('refresh_received', {})
        const n = ((v && v.refreshed) || []).length
        state.refresh = { at: t, refreshed: n, left: ((v && v.left) || []).length }
        if (n) log(`[upkeep] ${n} coin(s) received out of round given up in the next round`)
      } catch (e) { state.refresh = { at: t, error: String(e && e.message) }; log('[upkeep] refresh_received:', e && e.message) }
    }
    try { await sweep.pass() } catch (e) { log('[upkeep] swaps:', e && e.message) }
    if (compactEvery > 0 && !compactUnsupported && !(state.sync && state.sync.error)) {
      const checkTime = now()
      if (checkTime < lastCompact) {
        lastCompact = checkTime
      } else if (checkTime - lastCompact >= compactEvery && isIdle()) {
        await yieldIdle()
        const ct = now()
        if (ct < lastCompact) {
          lastCompact = ct
        } else if (ct - lastCompact >= compactEvery && !(state.sync && state.sync.error) && isIdle()) {
          lastCompact = ct
          try {
            const v = await command('compact', { ...compactArgs })
            const obj = v && typeof v === 'object' ? v : null
            const freed = obj && typeof obj.bytes_freed === 'number' ? obj.bytes_freed : null
            const vacErr = obj && obj.vacuum_error ? String(obj.vacuum_error) : null
            state.compact = {
              at: ct,
              ...(obj && typeof obj.bytes_before === 'number' ? { bytes_before: obj.bytes_before } : {}),
              ...(obj && typeof obj.bytes_after === 'number' ? { bytes_after: obj.bytes_after } : {}),
              ...(freed !== null ? { bytes_freed: freed } : {}),
              ...(obj && typeof obj.vacuumed === 'boolean' ? { vacuumed: obj.vacuumed } : {}),
              ...(vacErr ? { vacuum_error: vacErr } : {}),
            }
            const vacNote = vacErr ? ` (vacuum_error: ${vacErr})` : ''
            log(`[upkeep] compacted store${freed !== null ? ` (freed ${freed} bytes)` : ''}${vacNote}`)
          } catch (e) {
            const msg = String(e && e.message)
            if (UNSUPPORTED_CMD_RE.test(msg)) {
              compactUnsupported = true
              state.compact = { at: ct, unsupported: true }
              log('[upkeep] compact unsupported by library; disabling periodic compaction')
            } else {
              state.compact = { at: ct, error: msg }
              log('[upkeep] compact:', msg)
            }
          }
        }
      }
    }
  }
  return { tick, state }
}
