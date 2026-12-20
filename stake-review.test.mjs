// The Stake tab's review says what is signed: a stake and its lock (and, in developer mode, the
// key it pays). It
// was titled as a payment and named neither, so a person asked to approve a stake saw
// only an amount and a fee. index.html is a static page with no build step: this reads
// the handler's source, as index-free-identifiers.test.mjs does.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const html = readFileSync(new URL('./index.html', import.meta.url), 'utf8')
const start = html.indexOf("$('btnStake').onclick")
const handler = html.slice(start, html.indexOf('\n});', start))

test('the stake review is titled as a stake, not a payment', () => {
  assert.ok(start > 0, 'the Stake button handler is in index.html')
  assert.match(handler, /reviewBroadcast\(pset, 'Confirm Sequentia stake'/)
  assert.doesNotMatch(handler, /'Confirm Sequentia payment'/)
})

test('the stake review names what it does and the lock; the staker key in developer mode only', () => {
  for (const row of ["'What it does'", "'Lock', STAKE_PERIOD_LABEL"]) assert.ok(handler.includes(row), row)
  assert.match(handler, /if\(devMode\(\)\) extra\.push\(\['Staker key', pubkey\]\);/)
  assert.match(handler, /\{rows:\[\{atoms, hex:POLICY_HEX, ref\}\], extra, feeAssetHex:feeHex\}/)
})

test('the stake is made from coins on the chain, moved out of the Ark first, its fee in tSEQ or another held asset', () => {
  assert.match(handler, /await ensureOnChain\(feeHex===POLICY_HEX \? \[\{ hex:POLICY_HEX, atoms: atoms \+ fee \}\]/)
  assert.match(handler, /applyFee\(network\.txBuilder\(\)\.addStakeOutput\(pubkey, csv, atoms\), feeHex\)/)
  assert.match(handler, /DEFAULT_WORDS\.stakeFeeOther/)
  assert.match(html, /onchainQuiet: \(\)=> _ownTxRing\.some\([^\n]*\|\| Date\.now\(\) < _keepOnChainUntil/, 'the upkeep leaves the moved coins on the chain')
})

test('the lock is stated as it lasts: a new stake 2,532 units of 512 s, about 15 days; an older one 43,200 blocks, about 30', () => {
  assert.match(html, /const STAKE_CSV = stakeRecords\.TIME_CSV;/)
  assert.match(html, /const STAKE_PERIOD_LABEL = 'about 15 days \(the network minimum\)';/)
  assert.equal(Math.round(2532 * 512 / 86400), 15)
  assert.match(html, /const HEIGHT_PERIOD_LABEL = 'about 30 days \(43,200 blocks\)';/)
  assert.match(html, /const BLOCK_SECONDS = 60;/)
  assert.equal(Math.round(43200 * 60 / 86400), 30)
  assert.doesNotMatch(html, /~15 days/)
})
