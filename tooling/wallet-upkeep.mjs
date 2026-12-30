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

const UNSUPPORTED_CMD_RE = /\b(no command|unknown command)\b/i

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
  compactIntervalMs = UPKEEP_COMPACT_MS,
  compactVacuum = true,
  compactRetainSeconds = null,
  isIdle = () => true,
}) {
  const state = { sync: null, refresh: null, compact: null }
  const sweep = createSwapSweep({ command, now, log, ttlMs: offerTtlMs })
  const compactEvery = Number(compactIntervalMs)
  const compactArgs = { vacuum: Boolean(compactVacuum) }
  if (compactRetainSeconds != null) compactArgs.retain_seconds = compactRetainSeconds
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
    if (Number.isFinite(compactEvery) && compactEvery > 0 && !compactUnsupported) {
      const ct = now()
      if (ct < lastCompact) {
        lastCompact = ct
      } else if (ct - lastCompact >= compactEvery && isIdle()) {
        lastCompact = ct
        try {
          const v = await command('compact', compactArgs)
          const freed = v && typeof v.bytes_freed === 'number' ? v.bytes_freed : null
          state.compact = {
            at: ct,
            ...(v && typeof v.bytes_before === 'number' ? { bytes_before: v.bytes_before } : {}),
            ...(v && typeof v.bytes_after === 'number' ? { bytes_after: v.bytes_after } : {}),
            ...(freed !== null ? { bytes_freed: freed } : {}),
            ...(v && typeof v.vacuumed === 'boolean' ? { vacuumed: v.vacuumed } : {}),
          }
          log(`[upkeep] compacted store${freed !== null ? ` (freed ${freed} bytes)` : ''}`)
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
  return { tick, state }
}
