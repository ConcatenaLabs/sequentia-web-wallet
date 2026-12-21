// A payment in the tree that waits for its coins to settle first (leaves.js paying: a receive code's
// `send`, an address's `offboard`) is written down while it waits, so that a page closed meanwhile
// makes it when the wallet is next open, once and only once.
//
// Each record is { id, kind: 'code' | 'address', asset, atoms, to, shown?, bound?, at, state }. Its
// state is what the library was last told (leaves.js `stage`): 'moving' while the money it pays is
// moved in from the chain first (nothing of the payment signed yet; `bound`, the most its fees can
// be, as its review showed), 'asking' while the library is asked to pay it (it may sign), 'waiting'
// after an answer that signed nothing (it waits for a round). A page that opens finds:
//   - 'waiting' or 'moving': nothing of it was signed: asked again (resumable; one 'moving' is moved
//     in first, and made only within its `bound`);
//   - 'asking': the page closed while the library was being asked, and it may have paid: never
//     asked again (dropped, and said in the console); its Activity row says it may have gone, until
//     the library's own record says what it became (instant-history.js).
// A record ends (is removed) once the payment is made or refused, and lapses after PENDING_MOST_MS.

export const PENDING_SENDS_KEY = 'swk.leaves.pendingSends'
// The ends of payments made after the page was closed that did not go (refused, lapsed), or that
// the page cannot tell went (closed while the library was asked): each said once, on Balance.
export const PENDING_ENDS_KEY = 'swk.leaves.pendingEnds'
// The longest a payment waits to be made after its review: the longest leaves.js waits for a
// round (RELEASE_WAIT_MS).
export const PENDING_MOST_MS = 3 * 3600_000

const keyOf = (tag) => PENDING_SENDS_KEY + '.' + tag
const endsKey = (tag) => PENDING_ENDS_KEY + '.' + tag

// The array kept under `key`, its entries that are objects; [] for a missing or unreadable one.
function records (store, key) {
  try { const v = JSON.parse(store.getItem(key) || '[]'); return Array.isArray(v) ? v.filter((r) => r && typeof r === 'object') : [] } catch { return [] }
}
export function pendingSends (store, tag) { return records(store, keyOf(tag)) }
function save (store, tag, list) {
  if (list.length) store.setItem(keyOf(tag), JSON.stringify(list)); else if (store.removeItem) store.removeItem(keyOf(tag)); else store.setItem(keyOf(tag), '[]')
}
// The same, where the store refusing it (full) must not stop what follows: the durable store is
// still written.
function trySave (store, tag, list) {
  try { save(store, tag, list) } catch (e) { console.warn('[send] local record not written:', e?.message ?? e) }
}
// The ids of removed payments kept in the store; none for an unreadable list.
function keptDead (store, tag) {
  try { const v = JSON.parse(store.getItem(keyOf(tag) + '.deleted') || '[]'); return Array.isArray(v) ? v : [] } catch { return [] }
}
// Send IDs are never reused. Retain in-memory tombstones after deletion so an
// older hydration already in flight cannot reinsert a completed payment.
const deleted = new WeakMap()
function dead(store, tag) {
  let tags = deleted.get(store); if (!tags) deleted.set(store, tags = new Map())
  if (!tags.has(tag)) tags.set(tag, new Set(keptDead(store, tag)))
  return tags.get(tag)
}
function saveDead(store, tag, ids = [...dead(store, tag)]) {
  try { store.setItem(keyOf(tag) + '.deleted', JSON.stringify(ids)) } catch (e) { console.warn('[send] removal not written:', e?.message ?? e) }
}
export function putPending (store, tag, rec) {
  const snapshot = { ...rec }
  const cache = () => {
    if (dead(store, tag).has(snapshot.id)) return
    const list = pendingSends(store, tag).filter((r) => r.id !== snapshot.id)
    list.push(snapshot)
    save(store, tag, list)
  }
  // Without IDB preserve the legacy synchronous cache. With IDB, Activity must not see
  // the new stage before its durable commit, even if another event renders the page.
  let available = false
  try { available = !!globalThis.indexedDB } catch {}
  if (!available) cache()
  const entry = { ...snapshot, key: keyOf(tag) + ':' + rec.id, tag }
  return durable('readwrite', (os) => dead(store, tag).has(snapshot.id) ? null : os.put(entry)).then(() => { if (available) cache(); return rec })
}
export function dropPending (store, tag, id) {
  dead(store, tag).add(id)
  saveDead(store, tag)
  trySave(store, tag, pendingSends(store, tag).filter((r) => r.id !== id))
  return durable('readwrite', (os) => os.delete(keyOf(tag) + ':' + id)).then(committed => {
    if (committed) saveDead(store, tag, keptDead(store, tag).filter(x => x !== id))
  })
}
// The stage hook leaves.js calls (payCode / offboard `stage`): writes each stage of `rec` down
// before the library is asked, so a page that closes then finds it as it was.
export function stageWriter (store, tag, rec) {
  return (stage) => { rec.state = stage; return putPending(store, tag, rec) }
}
// What a page that opens does with the records it finds, at `nowMs`: the ones it asks again
// (`resume`, kept in the store until they end), and the ones it drops (`dropped`, each with why:
// 'asking' or 'lapsed', removed from the store here).
export function takePending (store, tag, nowMs = Date.now(), live = new Set()) {
  const resume = [], dropped = []
  for (const r of pendingSends(store, tag)) {
    if (!r.id) continue
    if (live.has(r.id)) { resume.push(r); continue }
    // One being asked may have gone, however long ago: never said to have lapsed unsent.
    if (r.state !== 'waiting' && r.state !== 'moving') dropped.push({ ...r, why: 'asking' })
    else if (nowMs - Number(r.at || 0) > PENDING_MOST_MS) dropped.push({ ...r, why: 'lapsed' })
    else resume.push(r)
  }
  trySave(store, tag, resume)
  const cleanup = Promise.all(dropped.map(d => dropPending(store, tag, d.id).catch(() => {})))
  for (const d of dropped) noteEnd(store, tag, d, d.why === 'asking' ? 'unknown' : 'lapsed', nowMs)
  return { resume: resume.filter(r => !live.has(r.id)), dropped, cleanup }
}

// Whether a refusal says nothing was paid: the library's or the operator's own no. Anything else (no
// answer, a failed read or write) leaves it unknown.
const NOTHING_PAID = new Set(['refused', 'parse', 'planned', 'in_channel', 'settle_first', 'shaped', 'server_refused'])
export function sentNothing (e) { return !!e && NOTHING_PAID.has(e.kind) }

// The same payment (asset, amount, recipient) written down and not ended: a second one asked
// while it is open would pay it twice. -> the record, or null.
export function samePending (store, tag, { asset, atoms, to }) {
  return pendingSends(store, tag).find((r) => r.asset === asset && String(r.atoms) === String(atoms) && r.to === to) || null
}

// The ends to say: `why` is 'refused' or 'lapsed' (nothing left the wallet), or 'unknown' (the
// page closed while the library was asked; it may have gone).
export function pendingEnds (store, tag) { return records(store, endsKey(tag)) }
export function noteEnd (store, tag, rec, why, nowMs = Date.now()) {
  const list = pendingEnds(store, tag).filter((e) => e.id !== rec.id)
  list.push({ id: rec.id, kind: rec.kind, asset: rec.asset, atoms: String(rec.atoms), to: rec.to, why, at: nowMs })
  try { store.setItem(endsKey(tag), JSON.stringify(list.slice(-20))) } catch {}
}
export function markEndTold (store, tag, id) {
  const list = pendingEnds(store, tag).filter((e) => e.id !== id)
  try { if (list.length) store.setItem(endsKey(tag), JSON.stringify(list)); else if (store.removeItem) store.removeItem(endsKey(tag)); else store.setItem(endsKey(tag), '[]') } catch {}
}

// Resolve only on transaction completion: request success precedes the durable commit.
let transactions = Promise.resolve()
function durable (mode, action) {
  const next = transactions.then(() => transact(mode, action))
  transactions = next.catch(() => {})
  return next
}
export let pendingTimeoutMs = 5000
export function setPendingTimeout(ms) { pendingTimeoutMs = ms }
async function transact (mode, action) {
  let db
  try {
    if (!globalThis.indexedDB) return
    try {
      db = await new Promise((resolve, reject) => {
        let done = false
        const timer = setTimeout(() => { done = true; reject(new Error('Pending payment storage open timed out')) }, pendingTimeoutMs)
        const fail = (e) => { done = true; clearTimeout(timer); reject(e) }
        let r
        try { r = indexedDB.open('swk.pendingSends', 1) } catch (e) { fail(e); return }
        r.onupgradeneeded = () => r.result.createObjectStore('sends', { keyPath: 'key' })
        r.onsuccess = () => { if (done) { r.result.close(); return }; done = true; clearTimeout(timer); resolve(r.result) }
        r.onerror = () => fail(r.error)
        r.onblocked = () => fail(new Error('Pending payment storage blocked'))
      })
    } catch { return } // Disabled IDB: caller must successfully persist its local cache.
    return await new Promise((resolve, reject) => {
      const tx = db.transaction('sends', mode, { durability: 'strict' })
      let value
      const timer = setTimeout(() => { try { tx.abort() } catch {}; reject(new Error('Pending payment storage transaction timed out')) }, pendingTimeoutMs)
      tx.oncomplete = () => { clearTimeout(timer); resolve(mode === 'readwrite' ? true : value) }
      tx.onabort = tx.onerror = () => { clearTimeout(timer); reject(tx.error || new Error('Pending payment storage failed')) }
      try {
        const request = action(tx.objectStore('sends'))
        if (request) request.onsuccess = () => { value = request.result }
      } catch (e) { clearTimeout(timer); try { tx.abort() } catch {}; reject(e) }
    })
  } finally { if (db) db.close() }
}

export async function loadPending (store, tag) {
  const disk = await durable('readonly', (os) => os.getAll())
  const merged = new Map(pendingSends(store, tag).map((r) => [r.id, r]))
  for (const { key, tag: wallet, ...rec } of disk || []) {
    if (wallet === tag) merged.set(rec.id, rec)
  }
  const tombstones = dead(store, tag)
  for (const id of tombstones) dropPending(store, tag, id).catch(() => {})
  const list = [...merged.values()].filter(r => !tombstones.has(r.id))
  save(store, tag, list)
  await Promise.all(list.map((rec) => putPending(store, tag, rec)))
  return list
}
