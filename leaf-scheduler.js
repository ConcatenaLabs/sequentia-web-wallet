// Priority queue and bounded slice runner for the leaf wallet worker.
//
// The wasm library in leaves/worker.js runs one blocking command at a time and
// executes messages in FIFO order. Keeping at most one command in flight at the
// worker and holding the rest in a priority queue here ensures interactive user
// asks (quotes, sends, receive codes, trade steps) jump ahead of queued
// background work (sync slices, history slices, deposits, upkeep) as soon as
// the single active slice returns.

export const PRIORITY_IDLE = 0
export const PRIORITY_BACKGROUND = 1
export const PRIORITY_NORMAL = 2
export const PRIORITY_FOREGROUND = 3

// Bounded budgets per slice for background/resumable library commands.
// `sync` and `deposits` stop at the first safe point past `budget_ms` and answer
// `{ more: true }` until the final slice; `restore_history` checks coins within
// `HISTORY_SLICE_MS` (past it only by the coin it was checking).
export const SYNC_SLICE_MS = 100
export const SYNC_MAX_SLICES = 1000
export const DEPOSITS_SLICE_MS = 100
export const DEPOSITS_MAX_SLICES = 1000
export const HISTORY_SLICE_MS = 250
export const HISTORY_GAP_MS = 150
export const HISTORY_BUSY_MS = 2_000
export const HISTORY_IDLE_MS = 60_000

export function createPriorityQueue ({ send }) {
  const waiting = []
  let running = null
  let failed = null
  let seq = 0

  function pickNext () {
    let best = 0
    for (let i = 1; i < waiting.length; i++) {
      const a = waiting[i], b = waiting[best]
      if (a.prio > b.prio || (a.prio === b.prio && a.seq < b.seq)) best = i
    }
    return best
  }

  function pump () {
    if (running || failed || !waiting.length) return
    const job = waiting.splice(pickNext(), 1)[0]
    running = job
    Promise.resolve()
      .then(() => send(job.op, job.args))
      .then(
        (value) => {
          if (running === job) running = null
          if (!job.settled) { job.settled = true; job.ok(value) }
          pump()
        },
        (err) => {
          if (running === job) running = null
          if (!job.settled) { job.settled = true; job.no(err) }
          pump()
        }
      )
  }

  return {
    enqueue (op, args = {}, { prio = PRIORITY_NORMAL, ticket = null } = {}) {
      if (failed) return Promise.reject(failed)
      return new Promise((ok, no) => {
        const job = { op, args, prio, seq: seq++, ok, no, settled: false }
        if (ticket) ticket.job = job
        waiting.push(job)
        pump()
      })
    },
    raise (ticket, prio) {
      const job = ticket && ticket.job
      if (!job || !(prio > job.prio) || !waiting.includes(job)) return false
      job.prio = prio
      return true
    },
    cancel (ticket, err) {
      const job = ticket && ticket.job
      if (!job) return false
      const idx = waiting.indexOf(job)
      if (idx < 0) return false
      waiting.splice(idx, 1)
      if (!job.settled) { job.settled = true; job.no(err) }
      return true
    },
    hasWaiting (minPrio = PRIORITY_FOREGROUND) {
      return waiting.some((j) => j.prio >= minPrio)
    },
    hasActive (minPrio = PRIORITY_FOREGROUND) {
      return waiting.some((j) => j.prio >= minPrio) || !!(running && running.prio >= minPrio)
    },
    waitingCount (minPrio = -Infinity) {
      let n = 0
      for (const j of waiting) if (j.prio >= minPrio) n++
      return n
    },
    runningJob () {
      return running ? { op: running.op, args: running.args, prio: running.prio } : null
    },
    failAll (err) {
      failed = err
      const queued = waiting.splice(0)
      for (const j of queued) {
        if (!j.settled) { j.settled = true; j.no(err) }
      }
      if (running) {
        const r = running
        running = null
        if (!r.settled) { r.settled = true; r.no(err) }
      }
    },
  }
}

// Runs a resumable library command (`sync`, `deposits`) in bounded `budget_ms`
// slices until the answer no longer reports `more: true`. Between slices, a
// background/idle pass pauses while foreground work holds the wallet and yields
// cleanly so waiting foreground commands run first. Libraries that ignore
// `budget_ms` and return a complete answer on the first call finish in one step.
export async function runSliced ({
  step,
  baseArgs = {},
  budgetMs = SYNC_SLICE_MS,
  maxSlices = SYNC_MAX_SLICES,
  getPriority = () => PRIORITY_BACKGROUND,
  shouldPause = () => false,
  waitResume = null,
  isStopped = () => false,
  onTicket = null,
  onSlice = null,
  sliceLimitError = 'sliced command exceeded the maximum number of slices',
  stoppedError = () => Object.assign(new Error('the wallet is stopped'), { kind: 'stopped' }),
}) {
  const effectiveBudget = baseArgs && baseArgs.budget_ms != null
    ? Math.max(0, Math.min(Number(baseArgs.budget_ms) || 0, budgetMs))
    : budgetMs
  const sliceArgs = { ...baseArgs, budget_ms: effectiveBudget }
  let slices = 0
  for (;;) {
    if (isStopped()) throw stoppedError()
    while (getPriority() <= PRIORITY_BACKGROUND && shouldPause()) {
      if (isStopped()) throw stoppedError()
      if (waitResume) await waitResume()
      else break
    }
    if (isStopped()) throw stoppedError()
    if (slices >= maxSlices) throw Object.assign(new Error(sliceLimitError), { kind: 'refused' })
    slices++
    const ticket = {}
    if (onTicket) onTicket(ticket)
    let answer
    try {
      answer = await step(sliceArgs, { prio: getPriority(), ticket })
    } finally {
      if (onTicket) onTicket(null)
    }
    if (onSlice) onSlice(answer, slices)
    if (!answer || answer.more !== true) return answer
    if (isStopped()) throw stoppedError()
    // Yield a microtask turn before enqueueing the next slice so any foreground
    // continuation woken by the completed slice enters the queue first.
    await Promise.resolve()
  }
}
