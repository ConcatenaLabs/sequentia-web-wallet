// pset-scope.js is the browser extension's src/psetscope.js, vendored: one header line naming the
// source commit, then the upstream file unchanged. These checks fail when the body is edited here,
// or differs from that commit upstream (read from GitHub, skipped without the network). To update
// it, vendor the file again from a new commit and set BODY_SHA256 to the new body's hash. The
// rule itself is tested upstream (the extension's test/psetscope.test.mjs); here, that its words
// carry none of this wallet's default-mode developer words.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { SCOPE_WORDS, scopeWords, scopePlan, readAllow } from './pset-scope.js'
import { forbiddenIn } from './user-trade.js'

const BODY_SHA256 = '2095594de8fab7fa66d820c1c6c4afd6a1ac9e3582c4bf8c24f3b8080e100f25'
const HEADER = /^\/\/ Vendored from ConcatenaLabs\/sequentia-extension (\S+) at ([0-9a-f]{40}), unchanged below this line/

function vendored () {
  const text = readFileSync(new URL('./pset-scope.js', import.meta.url), 'utf8')
  const nl = text.indexOf('\n')
  const m = HEADER.exec(text.slice(0, nl))
  assert.ok(m, 'pset-scope.js names its source file and commit on its first line')
  return { src: m[1], commit: m[2], body: text.slice(nl + 1) }
}

test('the vendored signature scope is unchanged here', () => {
  const { body } = vendored()
  assert.equal(createHash('sha256').update(body).digest('hex'), BODY_SHA256,
    'pset-scope.js was edited here: change it in sequentia-extension and vendor it again')
})

test('the vendored signature scope matches its commit upstream', async (t) => {
  const { src, commit, body } = vendored()
  let r
  try { r = await fetch(`https://raw.githubusercontent.com/ConcatenaLabs/sequentia-extension/${commit}/${src}`, { signal: AbortSignal.timeout(20000) }) } catch (e) { t.skip('GitHub unreachable: ' + e.message); return }
  assert.equal(r.status, 200)
  assert.equal(await r.text(), body)
})

test('its words carry none of default mode\'s developer words', () => {
  const texts = Object.values(SCOPE_WORDS).map((w) => (typeof w === 'function' ? w('ADDRESS') : w))
  for (const s of [{ otherOutputsFree: true, otherInputsFree: true }, { otherOutputsFree: true }, { otherInputsFree: true }]) texts.push(scopeWords(s))
  for (const t of texts) assert.deepEqual(forbiddenIn(t), [], t)
})

test('a resting order\'s signature counts only its coin and its one payment', () => {
  const G = 'a'.repeat(64), U = 'b'.repeat(64)
  const p = scopePlan({
    inputs: [{ mine: true, asset: G, atoms: 1000n }],
    outputs: [{ mine: true, asset: U, atoms: 4000n, fee: false, script: '00' }, { mine: true, asset: G, atoms: 5n, fee: false, script: '01' }],
    sighash: [0x83], allow: readAllow('single|anyonecanpay'),
  })
  assert.deepEqual(p.covered, [0])
  assert.deepEqual(p.deltas, { [G]: -1000n, [U]: 4000n })
})
