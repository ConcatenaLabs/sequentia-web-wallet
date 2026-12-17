// The rows History draws for the replay's sends that are not applied, and what the paints read: a
// row's figures are the wallet's own net change for the send (own-txs.js rowFigures), never a count
// of its outputs made here; the plan and the rows are computed once per sync and per send.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import { rowFigures, storeChange, OWN_TX_MAX_AGE_MS } from './own-txs.js'

// `cache`: declare the page's `_replayCache` before its functions.
const run = (src, ctx, cache = false) => { const sb = { Map, Set, String, Object, ...ctx }; vm.createContext(sb); vm.runInContext((cache ? 'var _replayCache = null;\n' : '') + src, sb); return sb }
const fn1 = (sig) => { const i = html.indexOf(sig); return html.slice(i, html.indexOf('\n}\n', i) + 3) }
const line1 = (sig) => { const i = html.indexOf(sig); return html.slice(i, html.indexOf('\n', i) + 1) }

const html = readFileSync(new URL('./index.html', import.meta.url), 'utf8')
const realTxs = JSON.parse(readFileSync(new URL('./test-fixtures/replay-txs.json', import.meta.url), 'utf8'))
const policy = realTxs[0].vout[0].asset

test('the page draws no row from a fresh wallet object or from the outputs it reads', () => {
  assert.doesNotMatch(html, /function replayRowAmounts\(/)
  assert.doesNotMatch(html, /new Wollet\(network, wollet\.descriptor\(\)\)/)
  assert.match(html, /import \{[^}]*rowFigures[^}]*\} from '\.\/own-txs\.js'/)
})

test('a row\'s badge and words come from the wallet\'s own figures: SWAP, OUT, IN, SELF; else SENT, and in words what is not shown', () => {
  const draw = html.slice(html.indexOf('  for(const q of unapplied.slice().reverse()){'), html.indexOf('  // A speed-up is drawn right under the transaction it speeds up'))
  assert.match(draw, /const p = rc\.rows\.get\(q\.id\) \|\| \{ readable: false \};/)
  assert.match(draw, /const dir = !p\.known \? 'SENT' : p\.self \? 'SELF' : p\.out\.length && p\.in\.length \? 'SWAP' : p\.in\.length \? 'IN' : 'OUT';/)
  // A trade's line and a payment to oneself's line, in the words of a held row.
  assert.match(draw, /if\(dir==='SWAP'\) mid\.appendChild\(el\('div','kind', swapLine\(legs\)\)\);/)
  assert.match(draw, /else if\(dir==='SELF'\) mid\.appendChild\(el\('div','kind', p\.fee && BigInt\(p\.fee\.atoms\) > 0n \? 'To yourself: only the fee left the wallet' : 'To yourself: nothing left the wallet'\)\);/)
  // Each badge in its held row's colour, and every leg in and out among the row's assets.
  assert.match(draw, /item\.appendChild\(el\('span','badge dir '\+\(dir==='OUT'\?'b-out':dir==='IN'\?'b-in':dir==='SWAP'\?'b-swap':'b-iss'\), dir\)\);/)
  assert.match(draw, /tagRow\(item, 0, p\.readable \? \[\.\.\.legs\.map\(l=>l\.hex\), p\.fee && p\.fee\.hex\] : \[\]\);/)
  assert.ok(html.includes("if(type==='self' && !k) mid.appendChild(el('div','kind','To yourself: only the fee left the wallet'));"), 'the held row uses the same words')
  assert.ok(html.includes("if(type==='swap') mid.appendChild(el('div','kind', swapLine(r.legs)));"), 'the held row uses the same line')
  // The legs in and out, signed as a held row's legs are.
  assert.match(draw, /const legs = p\.known \? \[\.\.\.p\.out\.map\(o=>\(\{ hex:o\.hex, atoms:'-'\+o\.atoms, out:true \}\)\), \.\.\.p\.in\.map\(o=>\(\{ hex:o\.hex, atoms:o\.atoms, out:false \}\)\)\] : \[\];/)
  assert.match(draw, /if\(!p\.readable\) mid\.appendChild\(el\('div','sub','What it pays cannot be read here\.'\)\);/)
  // "its fee is shown" only when it is; "zero fee" only for a fee read as zero.
  assert.match(draw, /else if\(!p\.known\) mid\.appendChild\(el\('div','sub', p\.fee \? 'What it pays is not known here; its fee is shown\.' : 'What it pays is not known here\.'\)\);/)
  assert.match(draw, /histAmounts\(legs, p\.fee \? \[p\.fee\] : \[\], \{ out: !!p\.fee \}\)/)
  const send = realTxs.find((x) => x.name === 'an ordinary send'), conf = realTxs.find((x) => x.name === 'a confidential send')
  assert.equal(rowFigures(send.hex, { [policy]: '-788' }).self, true)
  assert.equal(rowFigures(send.hex, {}).known, false)
  assert.deepEqual(rowFigures(conf.hex, { [policy]: String(-(10000000 + 516)) }).out, [{ hex: policy, atoms: '10000000' }])
  assert.equal(rowFigures(conf.hex, null).known, false)
  assert.equal(rowFigures('00', null).readable, false)
})

// The page's replay functions with the wallet and the clock stubbed; `view(n)` is what the n-th read
// of the replay gives (null: the read throws).
const pageReplay = ({ view, now = () => 0, ring = [], change = new Map() } = {}) => {
  let calls = 0, t = 0
  const sb = run(fn1('function noteOwnTx(') + line1('function keepChange(') + line1('function replayView(') + fn1('function replayCached(') + '\nthis.rc = replayCached; this.note = noteOwnTx; this.keep = keepChange;' +
    ' this.cache = () => _replayCache; this.setCache = (v) => { _replayCache = v };', {
    rowFigures, storeChange, OWN_TX_MAX_AGE_MS, _replayChange: change, _ownTxRing: ring, Infinity, Math,
    Date: { now: () => now() },
    ownTx: (x) => x, Transaction: class {}, wollet: { psetDetails: () => ({ balance: () => ({ balances: () => ({ toJSON: () => ({}) }) }) }) },
    replayNow: () => { calls++; const v = view(calls); if (v === null) throw new Error('unreadable'); return v } }, true)
  sb.calls = () => calls
  return sb
}

test('a replay that cannot be read is not kept and drops no stored change', () => {
  const change = new Map([['a', { x: '-5' }]])
  const ok = { entries: [{ id: 'a', hex: '00' }], plan: [{ id: 'a', why: 'spent', by: 'z' }] }
  const sb = pageReplay({ change, view: (n) => (n === 1 ? null : ok) })
  const one = sb.rc()
  assert.deepEqual([...one.ids], [])
  assert.equal(sb.cache(), null, 'nothing kept')
  assert.deepEqual(change.get('a'), { x: '-5' }, 'the stored change stays')
  const two = sb.rc()
  assert.equal(sb.calls(), 2, 'the next paint reads it again')
  assert.deepEqual([...two.ids], ['a'])
})

test('a second note of the same send empties what the paints read', () => {
  const hex = 'ab'
  const sb = pageReplay({ ring: [{ hex, at: 0 }], view: () => ({ entries: [], plan: [] }) })
  sb.setCache({ until: Infinity })
  sb.note({ toString: () => hex, txid: () => ({ toString: () => 'id' }) })
  assert.equal(sb.cache(), null)
})

test('the cache is read again when its EARLIEST send passes its hour, not its latest', () => {
  let clock = 1_000_000
  const ring = [{ hex: '00', at: clock }, { hex: '01', at: clock + 30 * 60_000 }]
  const sb = pageReplay({ ring, now: () => clock, view: () => ({ entries: [{ id: 'a', hex: '00' }], plan: [{ id: 'a', why: 'spent', by: 'z' }] }) })
  sb.rc(); clock += OWN_TX_MAX_AGE_MS; sb.rc()
  assert.equal(sb.calls(), 2, 'the first send is an hour old: read again')
})

test('a send past its hour is not painted from the cache: it is read again then', () => {
  let clock = 1_000_000
  const ring = [{ hex: '00', at: clock }]
  const sb = pageReplay({ ring, now: () => clock, view: () => ({ entries: [{ id: 'a', hex: '00' }], plan: [{ id: 'a', why: 'spent', by: 'z' }] }) })
  sb.rc(); clock += OWN_TX_MAX_AGE_MS - 1; sb.rc()
  assert.equal(sb.calls(), 1, 'within the hour: read once')
  clock += 2; sb.rc()
  assert.equal(sb.calls(), 2, 'past it: read again')
})

test('the stored change follows storeChange: an empty answer never replaces the signed set\'s', () => {
  const change = new Map()
  const sb = pageReplay({ change, view: () => ({ entries: [], plan: [] }) })
  const tx = { txid: () => ({ toString: () => 't' }) }
  sb.keep(tx, { toJSON: () => ({ x: '-9' }) })
  sb.keep(tx, { toJSON: () => ({}) })
  assert.deepEqual(change.get('t'), { x: '-9' })
  assert.match(html, /\(id, change\) => storeChange\(_replayChange, id, change\)/)
  assert.match(fn1('function noteOwnTx('), /storeChange\(_replayChange, id, wollet\.psetDetails\(finalized\)\.balance\(\)\.balances\(\)\.toJSON\(\)\)/)
  assert.doesNotMatch(html, /_replayChange\.set\(/)
})

test('the paints read the plan and the rows computed once: a second read computes nothing, a sync or a send empties it', () => {
  const sb = pageReplay({ view: () => ({ entries: [{ id: 'a', hex: '00' }, { id: 'b', hex: '00' }], plan: [{ id: 'a', why: 'spent' }, { id: 'b', why: 'apply' }] }) })
  const one = sb.rc(); sb.rc(); sb.rc()
  assert.equal(sb.calls(), 1)
  assert.deepEqual([...one.ids], ['a'])
  assert.deepEqual(one.rows.get('a'), { readable: false })
  sb.setCache(null); sb.rc(); assert.equal(sb.calls(), 2)
  // What empties it: every sync, every send noted, every replay applied, every swap of the wallet.
  assert.match(html, /_replayCache = null;   \/\/ what the paints read is computed again once, after this sync/)
  assert.match(fn1('function noteOwnTx('), /^function noteOwnTx\(finalized, applied = false\)\{\n  _replayCache = null;/)
  assert.match(html, /wollet = w; _replayCache = null;/)
  // The plan is computed at the first paint that needs it; History and the balance read the cache.
  const hist = html.slice(html.indexOf('  const rc = live ? replayCached()'), html.indexOf('  // A speed-up is drawn right under the transaction it speeds up'))
  assert.doesNotMatch(hist, /replayView\(|replayNow\(|new Wollet\(|txos\(\)/)
  assert.match(fn1('function notAppliedNow('), /return replayCached\(\)\.ids;/)
})

test('a chain of three under a spent send: the row names the send at the root and the transaction that spends its coins', () => {
  const sb = run(fn1('function parentWords(') + '\nthis.words = parentWords;', {})
  const X = 'x'.repeat(64), A = 'a'.repeat(64), B = 'b'.repeat(64), C = 'c'.repeat(64)
  const plan = [{ id: A, why: 'spent', by: X, byHeight: null }, { id: B, why: 'parent', by: A }, { id: C, why: 'parent', by: B }]
  assert.equal(sb.words(plan[2], plan), 'Another transaction is spending the coins of aaaaaaaa…, on which this payment is built: xxxxxxxx…')
  assert.equal(sb.words(plan[1], plan), 'Another transaction is spending the coins of aaaaaaaa…, on which this payment is built: xxxxxxxx…')
  plan[0].byHeight = 7
  assert.equal(sb.words(plan[2], plan), 'Replaced by xxxxxxxx… in a block: it spent the coins of aaaaaaaa…, on which this payment is built')
})

test('the wallet\'s own payment is named by what it is: its fee bump faster, a replacement new, else later or earlier', () => {
  const sb = run(fn1('function ownKindOf(') + '\nthis.kind = ownKindOf;', {})
  const at = new Map([['a', 0], ['b', 1], ['c', 2]])
  assert.equal(sb.kind('a', 'b', at, { b: { kind: 'bump', of: 'a' } }), 'faster')
  assert.equal(sb.kind('a', 'b', at, { b: { kind: 'replace', of: 'a' } }), 'new')
  assert.equal(sb.kind('a', 'c', at, {}), 'later')
  assert.equal(sb.kind('c', 'a', at, {}), 'earlier')
  assert.equal(sb.kind('a', 'x', at, {}), null, 'not one of the page\'s sends')
})

test('the balance leaves a pending send the replay does not apply out of its pending figure, as History does', () => {
  const sb = run(fn1('function replayCached(') + '\n' + fn1('function notAppliedNow(') + '\nthis.na = notAppliedNow;', { _scannedOnce: true, rowFigures, _replayChange: new Map(), _ownTxRing: [], OWN_TX_MAX_AGE_MS, Infinity, Math, Date,
    replayView: () => ({ entries: [], plan: [{ id: 'a', why: 'spent' }, { id: 'b', why: 'held' }, { id: 'c', why: 'apply' }, { id: 'd', why: 'parent' }, { id: 'e', why: 'replay' }] }) }, true)
  assert.deepEqual([...sb.na()].sort(), ['a', 'd', 'e'])
  const bal = fn1('function renderBalance(')
  assert.match(bal, /const na=notAppliedNow\(\), pend=livePending\(\)\.filter\(p => !na\.has\(p\.txid\)\);/)
})

test('a send noted after it was applied keeps the wallet\'s own count of it when the kit refuses the signed set\'s details; one noted before it is applied does not walk the history', () => {
  const change = new Map()
  const sb = pageReplay({ change, view: () => ({ entries: [], plan: [] }) })
  const id = 'f'.repeat(64)
  let walks = 0
  const fin = { extractTx: () => fin, toString: () => 'ab', txid: () => ({ toString: () => id }) }
  sb.wollet = { psetDetails: () => { throw new Error('Output #0 is not blinded') },
    transactions: () => { walks++; return [{ txid: () => ({ toString: () => id }), balance: () => ({ toJSON: () => ({ x: '-652' }) }) }] } }
  // Noted before it is applied (the Send card, Speed up): no walk, nothing kept here.
  sb.note(fin)
  assert.equal(walks, 0); assert.equal(change.has(id), false)
  // Applied, then noted (the direct paths and the modules): the wallet's own count of it.
  sb.note({ extractTx: () => fin, toString: () => 'ab2', txid: () => ({ toString: () => id }) }, true)
  assert.equal(walks, 1); assert.deepEqual(change.get(id), { x: '-652' })
  // Which call sites say "applied": every one that applies first; the two that apply after do not.
  for (const site of ["      noteOwnTx(finalized, true);   // survive a stale scan Update clobbering the applied spend", "      try{ noteOwnTx(tx, true); }catch{}",
    "  noteOwnTx(finalized, true);", "    noteOwnTx(finalized, true);", 'function noteAppliedOwnTx(finalized){ noteOwnTx(finalized, true); }']) assert.ok(html.includes(site), site)
  assert.equal((html.match(/noteOwnTx: noteAppliedOwnTx/g) || []).length, 4, 'the modules apply before they note')
  assert.ok(html.includes("      noteOwnTx(finalized);\n      if(review && review.kind)"), 'the Send card notes, then applies through the replay')
  assert.ok(html.includes("        noteOwnTx(finalized); noteTxKind(child, { kind:'speedup', of:id });"), 'Speed up notes, then applies through the replay')
})

test('after a sync with no update, the page asks the explorer only for spenders in no block, and names one it no longer shows', async () => {
  const p = goneSpender({ x1: 200, x2: 404 })
  p.plan = [{ id: 'a', why: 'spent', by: 'x1', byHeight: null }, { id: 'b', why: 'spent', by: 'x2', byHeight: null },
    { id: 'c', why: 'spent', by: 'x3', byHeight: 7 }, { id: 'd', why: 'replay', by: 'x4' }, { id: 'e', why: 'spent', by: 'x1', byHeight: null }]
  assert.equal(await p.sb.spenderGone(), 'x2')
  assert.deepEqual(p.asked, ['E/tx/x1', 'E/tx/x2'], 'each spender in no block once; not one in a block, not one of our own')
  const block = html.slice(html.indexOf('        if(!update) await readForGoneSpender();'), html.indexOf('        // A wallet that cannot be read now'))
  assert.match(block, /^        if\(!update\) await readForGoneSpender\(\);/)
})

// The page's guard for a gone spender, its own text, with the replay, the explorer and the read from
// empty stubbed: `answers` id -> HTTP status, or 'throw'; `held` what the read from empty leaves.
function goneSpender (answers) {
  const p = { asked: [], reads: 0, plan: [], throwRead: false, unreadable: false }
  p.sb = run(fn1('function goneCandidates(') + line1('const _goneRead') + fn1('async function spenderGone(') + fn1('async function readForGoneSpender(') +
    '\nthis.spenderGone = spenderGone; this.read = readForGoneSpender; this.goneRead = () => [..._goneRead];', {
    ESPLORA: 'E', console: { warn () {} }, isStaleTipError: () => false,
    replayView: () => (p.unreadable ? null : { entries: [], plan: p.plan }),
    fetch: async (u) => { p.asked.push(u); const a = answers[u.split('/').pop()]; if (a === 'throw') throw new Error('net'); return { status: a ?? 200 } },
    rebuildFromEmpty: async () => { p.reads++; if (p.throwRead) throw new Error('cut') } })
  p.sync = () => p.sb.read()
  return p
}
const spentBy = (x) => [{ id: 'a', why: 'spent', by: x, byHeight: null }]

test('the same 404 twice: one read from empty (the read left the spender held)', async () => {
  const p = goneSpender({ x: 404 }); p.plan = spentBy('x')
  await p.sync(); await p.sync(); await p.sync()
  assert.equal(p.reads, 1)
  assert.deepEqual([...p.sb.goneRead()], ['x'])
  assert.equal(p.asked.length, 1, 'not asked again while it is guarded')
})

test('the spender leaves the plan and comes back: read again', async () => {
  const p = goneSpender({ x: 404 }); p.plan = spentBy('x')
  await p.sync(); assert.equal(p.reads, 1)
  p.plan = []; await p.sync(); assert.deepEqual([...p.sb.goneRead()], [])
  p.plan = spentBy('x'); await p.sync(); assert.equal(p.reads, 2)
})

test('a read that throws keeps nothing: tried again at the next sync', async () => {
  const p = goneSpender({ x: 404 }); p.plan = spentBy('x'); p.throwRead = true
  await p.sync(); assert.deepEqual([...p.sb.goneRead()], [])
  p.throwRead = false; await p.sync(); assert.equal(p.reads, 2)
  await p.sync(); assert.equal(p.reads, 2)
})

test('a 200, then a 404 at a later sync: read once', async () => {
  const answers = { x: 200 }
  const p = goneSpender(answers); p.plan = spentBy('x')
  await p.sync(); assert.equal(p.reads, 0)
  answers.x = 404; await p.sync(); await p.sync()
  assert.equal(p.reads, 1)
})

test('a read that leaves the spender gone (not held) guards nothing', async () => {
  const p = goneSpender({ x: 404 }); p.plan = spentBy('x')
  p.sb.rebuildFromEmpty = async () => { p.reads++; p.plan = [] }
  await p.sync(); assert.equal(p.reads, 1); assert.deepEqual([...p.sb.goneRead()], [])
})

test('only a 404 is gone: a 502, a thrown request and a 200 are not', async () => {
  for (const a of [502, 'throw', 200, 500, 429]) {
    const p = goneSpender({ x: a }); p.plan = spentBy('x')
    assert.equal(await p.sb.spenderGone(), null, String(a))
    await p.sync(); assert.equal(p.reads, 0, String(a))
  }
  // A request for every spender, even after one of them failed.
  const p = goneSpender({ x: 'throw', y: 404 }); p.plan = [...spentBy('x'), { id: 'b', why: 'spent', by: 'y', byHeight: null }]
  assert.equal(await p.sb.spenderGone(), 'y')
  // The request is not answered from the browser's cache.
  assert.match(fn1('async function spenderGone('), /fetch\(ESPLORA\+'\/tx\/'\+id, \{ cache:'no-store' \}\)/)
})

test('two gone spenders are each read once, with no redundant re-reads (#887)', async () => {
  const p = goneSpender({ x: 404, y: 404 })
  p.plan = [{ id: 'a', why: 'spent', by: 'x', byHeight: null }, { id: 'b', why: 'spent', by: 'y', byHeight: null }]
  await p.sync()
  assert.equal(p.reads, 1)
  assert.deepEqual([...p.sb.goneRead()], ['x'])
  assert.deepEqual(p.asked, ['E/tx/x'])
  await p.sync()
  assert.equal(p.reads, 2)
  assert.deepEqual([...p.sb.goneRead()].sort(), ['x', 'y'])
  assert.deepEqual(p.asked, ['E/tx/x', 'E/tx/y'])
  await p.sync(); await p.sync()
  assert.equal(p.reads, 2, 'neither gone spender triggers a redundant re-read')
  assert.deepEqual(p.asked, ['E/tx/x', 'E/tx/y'], 'neither is asked about again while guarded')
})

test('an unreadable replay does not prune the gone-spender guard (#887)', async () => {
  const p = goneSpender({ x: 404 }); p.plan = spentBy('x')
  await p.sync()
  assert.equal(p.reads, 1)
  assert.deepEqual([...p.sb.goneRead()], ['x'])
  p.unreadable = true
  await p.sync()
  assert.equal(p.reads, 1)
  assert.deepEqual([...p.sb.goneRead()], ['x'], 'guard stays intact while the replay cannot be read')
  p.unreadable = false
  await p.sync()
  assert.equal(p.reads, 1, 'still guarded once the replay is readable again')
  assert.equal(p.asked.length, 1, 'not asked again after the unreadable sync')
})
