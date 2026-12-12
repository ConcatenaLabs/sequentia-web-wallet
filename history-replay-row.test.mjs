// The rows History draws for the replay's sends that are not applied, and what the paints read: a
// row's figures are the wallet's own net change for the send (own-txs.js rowFigures), never a count
// of its outputs made here; the plan and the rows are computed once per sync and per send.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import { rowFigures } from './own-txs.js'

const run = (src, ctx) => { const sb = { Map, Set, String, ...ctx }; vm.createContext(sb); vm.runInContext(src, sb); return sb }
const fn1 = (sig) => { const i = html.indexOf(sig); return html.slice(i, html.indexOf('\n}\n', i) + 3) }

const html = readFileSync(new URL('./index.html', import.meta.url), 'utf8')
const realTxs = JSON.parse(readFileSync(new URL('./test-fixtures/replay-txs.json', import.meta.url), 'utf8'))
const policy = realTxs[0].vout[0].asset

test('the page draws no row from a fresh wallet object or from the outputs it reads', () => {
  assert.doesNotMatch(html, /function replayRowAmounts\(/)
  assert.doesNotMatch(html, /new Wollet\(network, wollet\.descriptor\(\)\)/)
  assert.match(html, /import \{[^}]*rowFigures[^}]*\} from '\.\/own-txs\.js'/)
})

test('a row says SELF or OUT only from the wallet\'s own figures; else SENT, and in words what is not shown', () => {
  const draw = html.slice(html.indexOf('  for(const q of unapplied.slice().reverse()){'), html.indexOf('  // A speed-up is drawn right under the transaction it speeds up'))
  assert.match(draw, /const p = rc\.rows\.get\(q\.id\) \|\| \{ readable: false \};/)
  assert.match(draw, /const dir = p\.known \? \(p\.self \? 'SELF' : 'OUT'\) : 'SENT';/)
  assert.match(draw, /if\(!p\.readable\) mid\.appendChild\(el\('div','sub','Its bytes cannot be read here, so what it pays is not shown\.'\)\);/)
  assert.match(draw, /else if\(!p\.known\) mid\.appendChild\(el\('div','sub','What it pays is not known here; its fee is shown\.'\)\);/)
  assert.match(draw, /histAmounts\(p\.known \? p\.out\.map\(o=>\(\{ hex:o\.hex, atoms:o\.atoms, out:true \}\)\) : \[\]/)
  // What the rows give for each case, from the page's own figures.
  const send = realTxs.find((x) => x.name === 'an ordinary send'), conf = realTxs.find((x) => x.name === 'a confidential send')
  assert.equal(rowFigures(send.hex, { [policy]: '-788' }).self, true)
  assert.deepEqual(rowFigures(conf.hex, { [policy]: String(-(10000000 + 516)) }).out, [{ hex: policy, atoms: '10000000' }])
  assert.equal(rowFigures(conf.hex, null).known, false)
  assert.equal(rowFigures('00', null).readable, false)
})

test('the wallet\'s own change is kept for each send: from the signed set when noted, from applyTransaction when replayed', () => {
  const note = fn1('function noteOwnTx(')
  assert.match(note, /_replayChange\.set\(tx\.txid\(\)\.toString\(\), wollet\.psetDetails\(finalized\)\.balance\(\)\.balances\(\)\.toJSON\(\)\)/)
  assert.match(html, /function reapplyOwnTxs\(w = wollet\)\{ reapplyUnseen\(w, _ownTxRing, \(hex\) => new Transaction\(hex\), Date\.now\(\), undefined, \(id, change\) => \{ if\(change\) _replayChange\.set\(id, change\); \}\); _replayCache = null; \}/)
})

test('the paints read the plan and the rows computed once: a second read computes nothing, a sync or a send empties it', () => {
  let calls = 0
  const sb = run(fn1('function replayCached(') + '\nthis.rc = replayCached; this.reset = () => { _replayCache = null };', {
    rowFigures, _replayChange: new Map(), replayView: () => { calls++; return { entries: [{ id: 'a', hex: '00' }, { id: 'b', hex: '00' }], plan: [{ id: 'a', why: 'spent' }, { id: 'b', why: 'apply' }] } } })
  vm.runInContext('var _replayCache = null;', sb)
  const one = sb.rc(); sb.rc(); sb.rc()
  assert.equal(calls, 1)
  assert.deepEqual([...one.ids], ['a'])
  assert.deepEqual(one.rows.get('a'), { readable: false })
  sb.reset(); sb.rc(); assert.equal(calls, 2)
  // What empties it: every sync, every send noted, every replay applied, every swap of the wallet.
  assert.match(html, /_replayCache = null;   \/\/ what the paints read is computed again once, after this sync/)
  assert.match(fn1('function noteOwnTx('), /_replayCache = null;\n\}/)
  assert.match(html, /wollet = w; _replayCache = null;/)
  // No paint computes the plan or makes a wallet object: History and the balance read the cache.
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
  const sb = run(fn1('function replayCached(') + '\n' + fn1('function notAppliedNow(') + '\nthis.na = notAppliedNow;', { _scannedOnce: true, rowFigures, _replayChange: new Map(),
    replayView: () => ({ entries: [], plan: [{ id: 'a', why: 'spent' }, { id: 'b', why: 'held' }, { id: 'c', why: 'apply' }, { id: 'd', why: 'parent' }, { id: 'e', why: 'replay' }] }) })
  vm.runInContext('var _replayCache = null;', sb)
  assert.deepEqual([...sb.na()].sort(), ['a', 'd', 'e'])
  const bal = fn1('function renderBalance(')
  assert.match(bal, /const na=notAppliedNow\(\), pend=livePending\(\)\.filter\(p => !na\.has\(p\.txid\)\);/)
})
