// Cancels the swaps a leaf wallet's library still holds coins for long after they should have ended,
// whether or not this process made or remembers them: a maker's own list of open offers is in memory
// and lost at a restart, and a wallet that is no maker kept none (web #780). The maker
// (lsp/leaf-maker.mjs) and a wallet left running (wallet-upkeep.mjs) run one pass of it on every pass
// of their upkeep, from the first.
//
// Looked at: an offer of the wallet's own still `open`, and nothing else. Cancelling one costs
// nothing: its coins were only held. An acceptance of its own still `accepted` is left alone: taking
// those coins back is a respend, which pays a fee, and nothing unattended spends one.
//
// The library says nothing of when an offer was made, so each is cancelled `ttlMs` (an offer's life,
// `offer_ttl_seconds`) after this process first saw it: one made just before a restart can still be
// taken. Left alone as well: a swap `keep` names (an offer the maker still holds open, or one it is
// completing), and an offer one of whose coins is `sending` (its completion's transfer is asked and
// not answered yet). Both are asked in the same turn of the library as the cancel (cancelOffer).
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

// Cancels the offer `swap`, whose coins are `leaves`, in one turn of the library. `atomic(fn)` runs
// fn(command) with no other command between its own, so no acceptance is completed between the look
// at the coins and the cancel; and `keep(swap)` is asked again after that look, with nothing awaited
// before `swap_cancel`, so one that arrived while the coins were read is seen. An offer whose coins
// do not read is left while any coin is `sending`.
// -> swap_cancel's answer, or { held: 'kept' | 'sending' | 'unread', error? } when it was not asked.
export function cancelOffer ({ atomic, swap, leaves = [], keep = () => false }) {
  return atomic(async (command) => {
    if (keep(swap)) return { held: 'kept' }
    let coins
    try { coins = await command('coins', { held: true, brief: true }) } catch (e) { return { held: 'unread', error: e } }
    if ((coins || []).some((c) => c && c.state === 'sending' && (c.held_for === swap || !leaves.length || leaves.includes(c.leaf_id)))) return { held: 'sending' }
    if (keep(swap)) return { held: 'kept' }
    return command('swap_cancel', { swap })
  })
}

// `command(name, args)`: a library command. `atomic(fn)`: cancelOffer's turn; without one the caller
// must itself run nothing else during a pass (wallet-upkeep.mjs's ticks run between trades). `took()`: how long the library ran the listing just
// answered (else from the call to its answer, the wait in a queue included).
export function createSwapSweep ({ command, atomic = (fn) => fn(command), now = () => Date.now(), ttlMs = OFFER_TTL_MS, relistMs = RELIST_MS, slowMs = SLOW_LIST_MS, took = null, keep = () => false, onCancel = () => {}, log = () => {} }) {
  let found = new Map()   // swap -> { offer, since }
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
      if (!s || !s.swap || s.role !== 'maker' || s.state !== 'open') continue
      next.set(s.swap, { offer: s.offer, since: found.has(s.swap) ? found.get(s.swap).since : now() })
    }
    found = next
  }

  // -> how many it cancelled.
  async function pass () {
    if (!unsupported && now() >= nextList) await list()
    const due = [...found].filter(([id, s]) => now() - s.since >= ttlMs && !keep(id))
    let cancelled = 0
    for (const [id, s] of due) {
      const short = String(id).slice(0, 12)
      try {
        const r = await cancelOffer({ atomic, swap: id, leaves: offerLeaves(s.offer), keep })
        // Left for now, and looked at again at the next pass.
        if (r && r.held) { if (r.held === 'unread') log('[swaps] coins:', r.error && r.error.message); continue }
        if (r && r.done) { found.delete(id); continue }
        // The library says why it stands for now: asked again a lifetime later.
        if (r && r.cancelled === false) { s.since = now(); log('[swaps]', short, 'not cancelled yet:', r.note || r.error); continue }
        found.delete(id)
        cancelled++
        log('[swaps] cancelled', short, '(an offer nobody took)')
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
