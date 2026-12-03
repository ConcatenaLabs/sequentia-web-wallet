// pset-scope.js is the browser extension's src/psetscope.js, vendored: one header line naming the
// source commit, then the upstream file unchanged. It holds the words of a site's transaction in
// this page's dialog; every fact in it is the wallet kit's (Wollet.signingScope). These checks fail
// when the body is edited here, and when it differs from the extension's default branch (read from
// GitHub, skipped without the network): a change upstream turns this red until it is vendored
// again, with BODY_SHA256 set to the new body's hash.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { SCOPE_WORDS, scopeWords, approvalLines } from './pset-scope.js'
import { forbiddenIn } from './user-trade.js'

const BODY_SHA256 = '85e487d5bfa378b531155106eaf055d69c2c55f09596b3779a337c12bffebfd4'
const HEADER = /^\/\/ Vendored from ConcatenaLabs\/sequentia-extension (\S+) at ([0-9a-f]{40}), unchanged below this line/

function vendored () {
  const text = readFileSync(new URL('./pset-scope.js', import.meta.url), 'utf8')
  const nl = text.indexOf('\n')
  const m = HEADER.exec(text.slice(0, nl))
  assert.ok(m, 'pset-scope.js names its source file and commit on its first line')
  return { src: m[1], commit: m[2], body: text.slice(nl + 1) }
}

test('the vendored words are unchanged here', () => {
  const { body } = vendored()
  assert.equal(createHash('sha256').update(body).digest('hex'), BODY_SHA256,
    'pset-scope.js was edited here: change it in sequentia-extension and vendor it again')
})

test('the vendored words are the extension\'s default branch', async (t) => {
  const { src, body } = vendored()
  let r
  try { r = await fetch(`https://raw.githubusercontent.com/ConcatenaLabs/sequentia-extension/master/${src}`, { signal: AbortSignal.timeout(20000) }) } catch (e) { t.skip('GitHub unreachable: ' + e.message); return }
  assert.equal(r.status, 200)
  assert.equal(await r.text(), body, 'the extension changed src/psetscope.js: vendor it again')
})

test('its words carry none of default mode\'s developer words', () => {
  const texts = Object.values(SCOPE_WORDS).map((w) => (typeof w === 'function' ? w('ADDRESS', 'ASSET') : w))
  for (const s of [{ output: 0, thisInputOnly: true }, { output: 0 }, { output: null, thisInputOnly: true }]) texts.push(scopeWords(s))
  for (const t of texts) assert.deepEqual(forbiddenIn(t), [], t)
})

test('a resting order reads as the extension reads it', () => {
  const G = 'a'.repeat(64), U = 'b'.repeat(64)
  const rows = approvalLines({
    signedTxid: 't', lockTime: 0, digest: 'd', covered: [0], coversAllOutputs: false, coversAllInputs: false, issuances: [], fees: [],
    balance: { [G]: '-1000', [U]: '4000' },
    signed: [{ index: 0, asset: G, value: '1000', sighash: 0x83, output: 0, thisInputOnly: true }],
    outputs: [{ index: 0, script: '00', mine: true, mineUnopened: false, fee: false, asset: U, value: '4000' }],
  }, { amount: (a, h) => a + (h === G ? ' G' : ' U'), address: () => null, ticker: (h) => (h === G ? 'G' : 'U') })
  assert.deepEqual(rows.filter(([k]) => k === 'You send' || k === 'You receive'), [['You send', '1000 G'], ['You receive', '4000 U']])
})
