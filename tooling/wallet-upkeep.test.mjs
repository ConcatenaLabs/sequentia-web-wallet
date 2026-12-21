// node --test tooling/wallet-upkeep.test.mjs
import test from 'node:test'
import assert from 'node:assert/strict'
import { createUpkeep, UPKEEP_SYNC_MS, UPKEEP_REFRESH_MS } from './wallet-upkeep.mjs'
import { OFFER_TTL_MS, SLOW_LIST_MS, RELIST_MS } from './swap-sweep.mjs'

test('a wallet left running syncs every minute and refreshes what it received every two', async () => {
  let t = 1_000_000
  const calls = []
  const answers = { sync: { refresh: [{ leaf_id: 'aa', state: 'pending' }] }, refresh_received: { refreshed: ['bb'], left: [] } }
  const u = createUpkeep({ command: async (name) => { if (name !== 'swaps') calls.push([t, name]); return answers[name] }, now: () => t })
  await u.tick()
  assert.deepEqual(calls, [[1_000_000, 'sync'], [1_000_000, 'refresh_received']], 'both at the first tick')
  assert.deepEqual(u.state.sync, { at: 1_000_000, refresh: 1 })
  assert.deepEqual(u.state.refresh, { at: 1_000_000, refreshed: 1, left: 0 })
  t += 15_000; await u.tick()
  assert.equal(calls.length, 2, 'nothing again within the minute')
  t = 1_000_000 + UPKEEP_SYNC_MS; await u.tick()
  assert.deepEqual(calls.slice(2), [[t, 'sync']], 'a sync a minute later, no refresh yet')
  t = 1_000_000 + UPKEEP_REFRESH_MS; await u.tick()
  assert.deepEqual(calls.slice(3), [[t, 'sync'], [t, 'refresh_received']], 'both again two minutes later')
})

test('a refusal is kept and asked again at its next turn', async () => {
  let t = 0
  let fail = true
  const u = createUpkeep({ command: async (name) => { if (fail) throw new Error(`${name} refused`); return {} }, now: () => t })
  await u.tick()
  assert.equal(u.state.sync.error, 'sync refused')
  assert.equal(u.state.refresh.error, 'refresh_received refused')
  fail = false
  t = UPKEEP_REFRESH_MS; await u.tick()
  assert.deepEqual(u.state.sync, { at: t, refresh: 0 })
  assert.deepEqual(u.state.refresh, { at: t, refreshed: 0, left: 0 })
})

// A library whose store outlives the program: swaps an earlier run left open or accepted, which this
// one knows nothing of (web #780).
const offerOf = (...leaves) => 'seqoffer:' + Buffer.from(JSON.stringify({ inputs: leaves.map((leaf_id) => ({ leaf_id })) })).toString('hex')
function store (swaps, coins = [], answer = {}) {
  const cancelled = []
  const command = async (name, args) => {
    if (name === 'swaps') return swaps.map((s) => ({ ...s }))
    if (name === 'coins') return coins
    if (name === 'swap_cancel') {
      const s = swaps.find((x) => x.swap === args.swap)
      if (answer[args.swap]) return answer[args.swap]()
      s.state = 'cancelled'; cancelled.push(args.swap)
      return { swap: args.swap, cancelled: true }
    }
    return {}
  }
  return { command, cancelled, swaps }
}
const left = (swap, role, state, leaf = swap) => ({ swap, role, state, ...(role === 'maker' ? { offer: offerOf(leaf) } : {}) })

test('swaps an earlier run left are cancelled an offer\'s life after this one first sees them', async () => {
  let t = 1_000_000
  const s = store([left('mine', 'maker', 'open'), left('taken', 'taker', 'accepted'), left('over', 'maker', 'done'),
    left('off', 'taker', 'cancelled'), left('home', 'maker', 'returning')])
  const u = createUpkeep({ command: s.command, now: () => t })
  await u.tick()
  t += OFFER_TTL_MS - 1; await u.tick()
  assert.deepEqual(s.cancelled, [], 'each may still be taken or completed')
  // One made since: its own life runs from the pass that first sees it.
  s.swaps.push(left('new', 'taker', 'accepted'))
  t += 1; await u.tick()
  assert.deepEqual(s.cancelled, ['mine', 'taken'])
  t += OFFER_TTL_MS - 1; await u.tick()
  assert.deepEqual(s.cancelled, ['mine', 'taken'], 'the new one is left until its time')
  t += 1; await u.tick()
  assert.deepEqual(s.cancelled, ['mine', 'taken', 'new'])
})

test('a swap under way is not cancelled: an unanswered transfer, or an acceptance the library says stands', async () => {
  let t = 0
  let asked = 0
  const coins = [{ leaf_id: 'c1', state: 'sending' }]
  const s = store([left('sending', 'maker', 'open', 'c1'), left('stands', 'taker', 'accepted'), left('paid', 'taker', 'accepted')], coins, {
    stands: () => { asked++; return { cancelled: false, acceptance_stands: true, unknown: true } },
    paid: () => ({ cancelled: false, done: true }),
  })
  const u = createUpkeep({ command: s.command, now: () => t })
  await u.tick()
  t = OFFER_TTL_MS; await u.tick()
  t += 15_000; await u.tick()
  assert.equal(asked, 1, 'asked again a life later, not at every tick')
  assert.deepEqual(s.cancelled, [])
  coins.length = 0
  t += OFFER_TTL_MS; await u.tick()
  assert.equal(asked, 2)
  assert.deepEqual(s.cancelled, ['sending'], 'cancelled once its coin waits for no answer')
})

test('a library that lists no swaps is asked once, and the rest of the upkeep goes on', async () => {
  let t = 0
  const calls = [], lines = []
  const u = createUpkeep({ command: async (name) => { calls.push(name); if (name === 'swaps') throw new Error('no command swaps'); return {} }, now: () => t, log: (...a) => lines.push(a.join(' ')) })
  await u.tick()
  t = UPKEEP_REFRESH_MS; await u.tick()
  assert.equal(calls.filter((c) => c === 'swaps').length, 1)
  assert.equal(calls.filter((c) => c === 'sync').length, 2)
  assert.equal(calls.filter((c) => c === 'refresh_received').length, 2)
  assert.equal(lines.filter((l) => /lists no swaps/.test(l)).length, 1)
})

test('a slow listing is not read again for ten minutes, and what it found is still cancelled in time', async () => {
  let t = 0
  let reads = 0
  const s = store([left('a', 'maker', 'open')])
  const u = createUpkeep({ command: async (name, args) => { if (name === 'swaps') { reads++; t += SLOW_LIST_MS + 1 } return s.command(name, args) }, now: () => t })
  await u.tick()
  t += OFFER_TTL_MS; await u.tick()
  assert.equal(reads, 1)
  assert.deepEqual(s.cancelled, ['a'])
  t += RELIST_MS; await u.tick()
  assert.equal(reads, 2)
})
