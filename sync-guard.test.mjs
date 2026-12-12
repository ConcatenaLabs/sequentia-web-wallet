// The sync's guard on reads from empty (index.html, after a scan): it keeps only the causes of coins
// counted twice now; a cause a complete read from empty left behind is not read for again while it
// stays; a cause dropped at a sync is read for again when it comes back. Run on the page's own text.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import { doubleCountCauses, doubleCounted } from './own-txs.js'

const html = readFileSync(new URL('./index.html', import.meta.url), 'utf8')
const from = html.indexOf('        // A wallet that cannot be read now (own-txs.js heldView throws)')
const to = html.indexOf('\n      }catch(e){\n        // The chain went back below', from)
const guard = html.slice(from, to)

const page = () => {
  const sb = { reads: 0, now: [], after: [], _rebuiltFor: new Set(), wollet: {}, _ownTxRing: [], Transaction: class {},
    console: { warn () {} }, isStaleTipError: () => false }
  // An unreadable wallet goes through the real doubleCountCauses (own-txs.js), not a stub.
  sb.doubleCountCauses = (w, ring, toTx) => (sb.unreadable ? doubleCountCauses({ transactions () { throw new Error('busy') }, utxos () { return [] } }, ring, toTx) : (sb.reading ? sb.after : sb.now).slice())
  sb.rebuildFromEmpty = async () => { sb.reads++; sb.reading = true }
  vm.createContext(sb)
  vm.runInContext('this.sync = async () => { this.reading = false;\n' + guard + '\n}', sb)
  return sb
}

test('the guard\'s text is the sync\'s, whole', () => {
  assert.ok(from > 0 && to > from)
  assert.match(guard, /for\(const c of \[\.\.\._rebuiltFor\]\) if\(!causes\.includes\(c\)\) _rebuiltFor\.delete\(c\);/)
  assert.match(guard, /_rebuiltFor\.clear\(\); for\(const c of after\) _rebuiltFor\.add\(c\);/)
})

test('a cause a read left behind is not read for again while its coin stays counted twice with the same spenders', async () => {
  const p = page()
  p.now = ['A|t1']; p.after = ['A|t1']
  await p.sync(); assert.equal(p.reads, 1); assert.deepEqual([...p._rebuiltFor], ['A|t1'])
  await p.sync(); await p.sync(); assert.equal(p.reads, 1)
})

test('a cause whose coin is no longer counted twice is dropped, and read for again when it comes back', async () => {
  const p = page()
  p.now = ['A|t1', 'B|t2']; p.after = ['A|t1', 'B|t2']
  await p.sync(); assert.equal(p.reads, 1); assert.deepEqual([...p._rebuiltFor].sort(), ['A|t1', 'B|t2'])
  // A is counted once at this sync, B still twice: A drops out, nothing is read.
  p.now = ['B|t2']
  await p.sync(); assert.equal(p.reads, 1); assert.deepEqual([...p._rebuiltFor], ['B|t2'])
  // A counted twice again: read for again.
  p.now = ['A|t1', 'B|t2']
  await p.sync(); assert.equal(p.reads, 2)
})

test('a coin whose spenders changed is another cause: the old one drops out, the new one is read for', async () => {
  const p = page()
  p.now = ['A|t1']; p.after = ['A|t1']
  await p.sync(); assert.equal(p.reads, 1)
  p.now = ['A|t1,t3']; p.after = ['A|t1,t3']
  await p.sync(); assert.equal(p.reads, 2); assert.deepEqual([...p._rebuiltFor], ['A|t1,t3'])
})

test('a read that cures the coin keeps nothing; a read that throws adds nothing', async () => {
  const p = page()
  p.now = ['A|t1']; p.after = []
  await p.sync(); assert.equal(p.reads, 1); assert.deepEqual([...p._rebuiltFor], [])
  p.rebuildFromEmpty = async () => { p.reads++; throw new Error('cut') }
  await p.sync(); assert.equal(p.reads, 2); assert.deepEqual([...p._rebuiltFor], [])
})

test('after a read from empty the guard holds exactly the causes it left: one the read cured is not kept', async () => {
  const p = page()
  p.now = ['A|t1']; p.after = ['A|t1']
  await p.sync(); assert.deepEqual([...p._rebuiltFor], ['A|t1'])
  // A new cause comes; the read it starts cures A and leaves B.
  p.now = ['A|t1', 'B|t2']; p.after = ['B|t2']
  await p.sync(); assert.equal(p.reads, 2); assert.deepEqual([...p._rebuiltFor], ['B|t2'])
})

test('a wallet that cannot be read for its causes skips the step: no read, nothing dropped, the sync goes on', async () => {
  const p = page()
  p.now = ['A|t1']; p.after = ['A|t1']
  await p.sync(); assert.equal(p.reads, 1)
  p.unreadable = true
  await p.sync()
  assert.equal(p.reads, 1); assert.deepEqual([...p._rebuiltFor], ['A|t1'])
  p.unreadable = false; p.now = ['A|t1']
  await p.sync(); assert.equal(p.reads, 1)
})

test('doubleCountCauses throws on a wallet that cannot be read; doubleCounted answers empty', () => {
  const w = { transactions () { throw new Error('busy') }, utxos () { return [] } }
  assert.throws(() => doubleCountCauses(w, [], null), /busy/)
  assert.deepEqual(doubleCounted(w), [])
})
