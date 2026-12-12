// replayPlan proved by enumeration (tooling/replay-plan-enumerate.mjs says what a configuration is
// and the four properties checked): every configuration of up to four sends of at most two inputs,
// and of up to three sends of at most three, over up to three outside coins, with every subset of the
// sends held and every outside spender. Five sends: `node tooling/replay-plan-enumerate.mjs 5 2`.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { replayPlan } from './own-txs.js'
import { enumerate } from './tooling/replay-plan-enumerate.mjs'

for (const [sends, maxInputs] of [[3, 3], [4, 2]]) {
  test(`replayPlan holds (i) to (iv) on every configuration of up to ${sends} sends of at most ${maxInputs} inputs`, (t) => {
    const r = enumerate(replayPlan, sends, maxInputs)
    t.diagnostic(`replayPlan: ${r.configs} configurations of up to ${sends} sends, ${maxInputs} inputs: ${r.failures} failing`)
    assert.ok(r.configs > (sends === 4 ? 2_000_000 : 200_000), 'every configuration was reached')
    assert.equal(r.failures, 0, JSON.stringify(r.examples))
  })
}
