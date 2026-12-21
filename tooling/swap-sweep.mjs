// Cancels the swaps a leaf wallet's library still holds coins for long after they should have ended,
// whether or not this process made or remembers them: a maker's own list of open offers is in memory
// and lost at a restart, and a wallet that is no maker kept none (web #780). The maker
// (lsp/leaf-maker.mjs) and a wallet left running (wallet-upkeep.mjs) run one pass of it on every pass
// of their upkeep, from the first.
//
// Looked at: an offer of the wallet's own still `open`, and an acceptance of its own still
// `accepted`. The library says nothing of when either was made, so each is cancelled `ttlMs` (an
// offer's life, `offer_ttl_seconds`) after this process first saw it: one made just before a restart
// can still be taken, and one under way is left its time. Left alone as well: a swap `keep` names
// (an offer the maker still holds open, or one it is completing), and an offer one of whose coins is
// `sending` (its completion's transfer is asked and not answered yet). For an acceptance the
// library's `swap_cancel` settles that itself: it answers `done` when the maker completed it, and
// does not cancel while it cannot tell.
export const OFFER_TTL_MS = 300_000
// A listing reads every swap the store ever held, and the library runs one command at a time: after
// one slower than SLOW_LIST_MS the next waits RELIST_MS. What the last listing found is still
// cancelled when its time comes, on whichever pass that is.
export const SLOW_LIST_MS = 1000
export const RELIST_MS = 600_000

// The coins an offer's text spends (`<prefix>:<hex of its JSON>`): leaf ids, none when it does not read.
export function offerLeaves (text) {
  try {
    const hex = String(text).split(':').pop()
    const o = JSON.parse(new TextDecoder().decode(Uint8Array.from(hex.match(/../g), (b) => parseInt(b, 16))))
    return (o.inputs || []).map((i) => i.leaf_id).filter(Boolean)
  } catch { return [] }
}

// `command(name, args)`: a library command. `took()`: how long the library ran the listing just
// answered (else from the call to its answer, the wait in a queue included).
export function createSwapSweep ({ command, now = () => Date.now(), ttlMs = OFFER_TTL_MS, relistMs = RELIST_MS, slowMs = SLOW_LIST_MS, took = null, keep = () => false, onCancel = () => {}, log = () => {} }) {
  let found = new Map()   // swap -> { role, offer, since }
  let nextList = 0
  let unsupported = false

  async function list () {
    const t0 = now()
    let answer
    try { answer = await command('swaps', {}) } catch (e) {
      // A library without the command: said once, and never asked again.
      if (/no command/.test(String(e && e.message))) { unsupported = true; found = new Map(); log('[swaps] this leaf library lists no swaps: none left open by an earlier run is cancelled') } else log('[swaps] swaps:', e && e.message)
      return
    }
    const ms = (took && took()) ?? now() - t0
    nextList = ms > slowMs ? now() + relistMs : 0
    const next = new Map()
    for (const s of answer || []) {
      if (!s || !s.swap || !((s.role === 'maker' && s.state === 'open') || (s.role === 'taker' && s.state === 'accepted'))) continue
      next.set(s.swap, { role: s.role, offer: s.offer, since: found.has(s.swap) ? found.get(s.swap).since : now() })
    }
    found = next
  }

  // -> how many it cancelled.
  async function pass () {
    if (!unsupported && now() >= nextList) await list()
    const due = [...found].filter(([id, s]) => now() - s.since >= ttlMs && !keep(id))
    if (!due.length) return 0
    // The coins whose transfer is unanswered; null when they could not be read, and no offer is
    // then cancelled.
    let sending = null
    if (due.some(([, s]) => s.role === 'maker')) {
      try { sending = new Set(((await command('coins', { held: true, brief: true })) || []).filter((c) => c && c.state === 'sending').map((c) => c.leaf_id)) } catch (e) { log('[swaps] coins:', e && e.message) }
    }
    let cancelled = 0
    for (const [id, s] of due) {
      if (s.role === 'maker' && (!sending || offerLeaves(s.offer).some((l) => sending.has(l)))) continue
      // Asked again: an acceptance may have arrived while the pass ran.
      if (keep(id)) continue
      const short = String(id).slice(0, 12)
      try {
        const r = await command('swap_cancel', { swap: id })
        if (r && r.done) { found.delete(id); continue }
        // The acceptance stands for now (the library says why): asked again a lifetime later.
        if (r && r.cancelled === false) { s.since = now(); log('[swaps]', short, 'not cancelled yet:', r.note || r.error); continue }
        found.delete(id)
        cancelled++
        log('[swaps] cancelled', short, s.role === 'maker' ? '(an offer nobody took)' : '(an acceptance nobody completed)')
        onCancel(id)
      } catch (e) {
        if (/is done|no swap/.test(String(e && e.message))) { found.delete(id); continue }
        s.since = now()
        log('[swaps] cancel', short, e && e.message)
      }
    }
    return cancelled
  }
  return { pass }
}
