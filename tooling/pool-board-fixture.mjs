// The pool board's answer (`/pools`) in its real shape, for every staking test and drive.
//
// tooling/fixtures/pool-board-listpools.json is the payload the pool board's own test calls
// "shaped exactly like the node's listpools answer" (sequentia-pool-board,
// test_pool_board_server.py, SAMPLE), with the `generated_at` stamp the board adds. Its first pool
// is a declared pool with a policy in force; its second, a staker producing for itself.
//
// `boardOf` makes a board from copies of those two entries, changing only fields they already
// carry (a value of `undefined` removes one, as the node leaves out `policy_in_force` while no
// policy binds). So no test or drive ever feeds the wallet a shape the board does not send.
import { readFileSync } from 'node:fs'

export const BOARD = JSON.parse(readFileSync(new URL('./fixtures/pool-board-listpools.json', import.meta.url), 'utf8'))
const [DECLARED, SELF] = BOARD.pools

// A pool like the board's declared one (or, with `self: true`, like its undeclared staker),
// with `changes` applied to fields it already has.
export function poolLike (changes = {}, { self = false } = {}) {
  const base = structuredClone(self ? SELF : DECLARED)
  for (const [k, v] of Object.entries(changes)) {
    if (!(k in base)) throw new Error(`the board's pools carry no field "${k}"`)
    if (v === undefined) delete base[k]
    else base[k] = v
  }
  return base
}

// A board of these pools: the fixture's own top-level fields, with the network weight and the
// counts made to agree with the pools.
export function boardOf (pools) {
  const b = structuredClone(BOARD)
  b.pools = pools
  b.network_weight = pools.reduce((t, p) => t + Number(p.weight), 0)
  b.declared_pools = pools.filter((p) => p.declared).length
  b.stakers = pools.length
  for (const p of pools) p.network_share = b.network_weight ? Number(p.weight) / b.network_weight : 0
  return b
}
