// Every configuration of the replay's sends, and the plan checked against four properties
// (own-txs.js replayPlan). A configuration: up to `sends` sends in the order they were sent, over
// `outside` coins (x0, x1, …) that are not the replay's; each send spends a non-empty set of at most
// `maxInputs` coins, chosen among the outside coins and the two outputs (:0, :1) of every earlier
// send, or is a second copy of an earlier send (the same send noted twice); any subset of the sends is held by the wallet; any subset of the outside coins is spent by a
// transaction the wallet holds. The outside coins are interchangeable, so they are taken in the order
// of first use (x1 is never used before x0), and an outside spender is put only on a coin some send
// spends: neither changes what is checked.
//
// The properties, for every configuration:
//  (i)   no two applied sends spend a coin in common, and none spends a coin a held transaction spends;
//  (ii)  every send of the replay an applied send is built on is applied or held;
//  (iii) nothing left out could be added (with the sends it is built on that are left out) without
//        breaking (i) or (ii), or displacing a NEWER applied send (or one a newer applied send is
//        built on);
//  (iv)  the result depends on nothing but the configuration: the same twice, and with the held
//        transactions given in another order.
//
//   node tooling/replay-plan-enumerate.mjs [sends=5] [maxInputs=2] [workers=4]   (prints the count)
import { fileURLToPath, pathToFileURL } from 'node:url'
import { availableParallelism } from 'node:os'

const OUT = ['x0', 'x1', 'x2']

// The checks for one configuration: null when all four hold, else the property that fails.
export function verify (plan, entries, heldSet, xs) {
  const held = [...new Set(heldSet.map((i) => entries[i].id))].map((id) => ({ id, ins: entries.find((e) => e.id === id).ins, height: null }))
  for (const c of xs) held.push({ id: 'X' + c, ins: [c + ':0'], height: null })
  const p = plan(held, entries)
  const again = plan(held, entries), other = plan(held.slice().reverse(), entries)
  const sig = (q) => q.map((x) => (x.apply ? 1 : 0)).join('')
  if (sig(p) !== sig(again) || sig(p) !== sig(other)) return 'iv'
  // A send noted twice is one send: applied at most once, held when either copy is.
  const ids = entries.map((e) => e.id), first = (id) => ids.indexOf(id)
  const appliedTimes = new Map(); entries.forEach((e, i) => { if (p[i].apply) appliedTimes.set(e.id, (appliedTimes.get(e.id) || 0) + 1) })
  if ([...appliedTimes.values()].some((n) => n > 1)) return 'i'
  const applied = new Set([...appliedTimes.keys()].map(first))
  const heldIdx = new Set(held.map((h) => first(h.id)))
  const heldCoins = new Set(held.flatMap((h) => h.ins))
  const idx = new Map(entries.map((e, i) => [e.id, first(e.id)]))
  const parents = (i) => [...new Set(entries[i].ins.map((c) => c.split(':')[0]).filter((t) => idx.has(t)).map((t) => idx.get(t)))]
  const seen = new Set()
  for (const i of applied) for (const c of entries[i].ins) { if (seen.has(c) || heldCoins.has(c)) return 'i'; seen.add(c) }
  for (const i of applied) for (const j of parents(i)) if (!applied.has(j) && !heldIdx.has(j)) return 'ii'
  const blocked = (i) => entries[i].ins.some((c) => heldCoins.has(c))
  for (let s = 0; s < entries.length; s++) {
    if (s !== first(ids[s]) || applied.has(s) || heldIdx.has(s) || blocked(s)) continue
    // s and the sends it is built on that are left out, if they can stand together.
    const G = new Set(); let ok = true
    const add = (i) => { if (G.has(i) || applied.has(i) || heldIdx.has(i)) return; if (blocked(i)) { ok = false; return } G.add(i); for (const j of parents(i)) add(j) }
    add(s); if (!ok) continue
    const gc = new Set(); for (const g of G) for (const c of entries[g].ins) { if (gc.has(c)) ok = false; gc.add(c) }
    // A send whose coins collide with those of a send it is built on can never be valid.
    const anc = new Set(); const up = (i) => { for (const j of parents(i)) if (!anc.has(j) && !heldIdx.has(j)) { anc.add(j); up(j) } }; up(s)
    for (const a of anc) if (!G.has(a)) for (const c of entries[a].ins) if (gc.has(c)) ok = false
    if (!ok) continue
    // What adding it would displace: the applied sends sharing a coin with it, and those built on them.
    const C = new Set([...applied].filter((a) => entries[a].ins.some((c) => gc.has(c))))
    for (let ch = true; ch;) { ch = false; for (const a of applied) if (!C.has(a) && parents(a).some((j) => C.has(j))) { C.add(a); ch = true } }
    if (!C.size || Math.max(...C) < s) return 'iii'
  }
  return null
}

const subsetsUpTo = (arr, k) => { const r = []; const go = (i, cur) => { if (cur.length) r.push(cur.slice()); if (cur.length === k) return; for (let j = i; j < arr.length; j++) { cur.push(arr[j]); go(j + 1, cur); cur.pop() } }; go(0, []); return r }
// Every shape (the sends and what each spends), in canonical order of the outside coins.
export function * shapes (sends, maxInputs, prefix = []) {
  if (prefix.length) yield prefix
  if (prefix.length === sends) return
  const avail = [...OUT.map((c) => c + ':0'), ...[...new Set(prefix.map((e) => e.id))].flatMap((id) => [id + ':0', id + ':1'])]
  // A second copy of an earlier send, as a send noted twice would be.
  for (const e of prefix) if (prefix.filter((x) => x.id === e.id).length === 1 && prefix.indexOf(e) === prefix.findIndex((x) => x.id === e.id)) yield * shapes(sends, maxInputs, [...prefix, { id: e.id, ins: e.ins }])
  for (const s of subsetsUpTo(avail, maxInputs)) {
    const next = [...prefix, { id: 's' + prefix.length, ins: s }]
    // The outside coins in order of first use must be x0, x1, x2: any other order is the same
    // configuration with the coins renamed.
    const order = []; for (const e of next) for (const c of e.ins) if (c[0] === 'x' && !order.includes(c)) order.push(c)
    if (order.some((c, k) => c !== OUT[k] + ':0')) continue
    yield * shapes(sends, maxInputs, next)
  }
}

// Every configuration of one shape: every held subset of its sends, every outside spender of a used coin.
export function checkShape (plan, entries, out) {
  const n = entries.length
  const used = OUT.filter((c) => entries.some((e) => e.ins.includes(c + ':0')))
  for (let hm = 0; hm < (1 << n); hm++) for (let xm = 0; xm < (1 << used.length); xm++) {
    const heldSet = []; for (let i = 0; i < n; i++) if (hm & (1 << i)) heldSet.push(i)
    const fail = verify(plan, entries, heldSet, used.filter((_, j) => xm & (1 << j)))
    out.configs++
    if (fail) { out.failures++; if (out.examples.length < 3) out.examples.push({ fail, entries: entries.map((e) => e.ins.join('+')).join(' | '), heldSet }) }
  }
}

export function enumerate (plan, sends, maxInputs, only = null) {
  const out = { configs: 0, failures: 0, examples: [] }
  let k = 0
  for (const sh of shapes(sends, maxInputs)) { if (!only || only(k++)) checkShape(plan, sh, out) }
  return out
}

// Run directly: split across worker threads by shape, and print the count.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { Worker, isMainThread, workerData, parentPort } = await import('node:worker_threads')
  const own = await import(pathToFileURL(fileURLToPath(new URL('../own-txs.js', import.meta.url))).href)
  if (!isMainThread) {
    const { sends, maxInputs, w, of } = workerData
    parentPort.postMessage(enumerate(own.replayPlan, sends, maxInputs, (k) => k % of === w))
  } else {
    const sends = Number(process.argv[2] || 5), maxInputs = Number(process.argv[3] || 2), of = Number(process.argv[4] || Math.min(4, availableParallelism()))
    const t0 = Date.now()
    const parts = await Promise.all(Array.from({ length: of }, (_, w) => new Promise((res, rej) => {
      const wk = new Worker(fileURLToPath(import.meta.url), { workerData: { sends, maxInputs, w, of }, argv: [String(sends), String(maxInputs)] })
      wk.once('message', res); wk.once('error', rej)
    })))
    const total = parts.reduce((a, p) => ({ configs: a.configs + p.configs, failures: a.failures + p.failures, examples: [...a.examples, ...p.examples] }), { configs: 0, failures: 0, examples: [] })
    console.log(`sends <= ${sends}, inputs <= ${maxInputs}, outside coins <= 3: ${total.configs} configurations, ${total.failures} failing, ${Math.round((Date.now() - t0) / 1000)} s on ${of} workers`)
    for (const e of total.examples) console.log('  ', JSON.stringify(e))
    process.exit(total.failures ? 1 : 0)
  }
}
