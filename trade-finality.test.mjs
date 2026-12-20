import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createEngine, UNCERTAIN_MS, tradeNeedsFollow, tradeStateWord, USER_WORDS, forbiddenIn } from './user-trade.js'
import { makeUserOnchain } from './user-onchain.js'
import { makeRestrictedHost } from './restricted-host.js'
import { tradeChainStatus, tradeAnchorFinal } from './trade-finality.js'

function fixture (record, overrides = {}) {
  const store = { value: JSON.stringify([record]), getItem () { return this.value }, setItem (k, v) { this.value = v } }
  const s = { t: 0, swaps: [{ swap: 's', state: 'done' }], coins: [], parts: [], calls: [] }
  const deps = { store, now: () => s.t, leaves: { command (cmd) {
    s.calls.push(cmd)
    if (cmd === 'swaps') return s.swaps
    if (cmd === 'coins') return s.coins
    if (cmd === 'participations') return s.parts
    if (cmd === 'sync') return {}
    if (cmd === 'info') return { server_info: { depth_limit: 10 } }
    throw Error(cmd)
  } }, ...overrides }
  s.reload = () => { s.engine = createEngine(deps) }
  s.reload()
  s.record = () => s.engine.records()[0]
  return s
}

for (const follow of ['advance', 'resume']) test(`done swap then returned is Undone via ${follow}, including after reload`, async () => {
  const s = fixture({ id: 't', source: 'leaf-maker', state: 'sent', swap: 's', ticket: {} })
  await s.engine.advance(s.record())
  assert.equal(s.record().state, 'settled')
  s.reload()
  s.swaps[0].state = 'returned'
  await s.engine[follow](s.record())
  assert.equal(s.record().state, 'undone')
  assert.equal(tradeStateWord(s.record()), USER_WORDS.undoneBack)
  assert.deepEqual(forbiddenIn(tradeStateWord(s.record())), [])
})

test('an unfinished swap returning is followed until its coin is home', async () => {
  const s = fixture({ id: 't', source: 'leaf-maker', state: 'sent', swap: 's', ticket: {} })
  s.swaps[0].state = 'returning'
  await s.engine.advance(s.record())
  assert.equal(tradeStateWord(s.record()), USER_WORDS.undone)
  s.swaps[0].state = 'returned'
  await s.engine.resume()
  assert.equal(s.record().undoneBack, true)
})

test('settled swap stops reading swaps after a released refresh, also after reload', async () => {
  const pid = 'ab'.repeat(32)
  const s = fixture({ id: 't', source: 'leaf-maker', state: 'sent', swap: 's', ticket: {}, settleTargets: [{ leaf_id: 'c' }] })
  s.coins = [{ leaf_id: 'c', state: 'live', hops: 1 }]
  await s.engine.advance(s.record())
  assert.equal(s.record().state, 'settled')
  s.coins[0] = { leaf_id: 'c', state: 'given', refresh_waiting: pid }
  s.parts = [{ participation: pid, state: 'pending' }]
  await s.engine.resume()
  assert.notEqual(s.record().swapWatchDone, true)
  s.parts[0].state = 'released'
  await s.engine.resume()
  assert.equal(s.record().swapWatchDone, true)
  s.reload(); s.calls = []
  await s.engine.resume(); await s.engine.advance(s.record())
  assert.deepEqual(s.calls, [])
})

for (const source of ['onchain-fill', 'restricted']) {
  function adapter (s, finality) {
    const ctx = { finality,
      esplora: async () => s.tx,
      esploraFetch: async () => ({ ok: !!s.tx, status: s.tx ? 200 : 404, json: async () => s.tx }) }
    return source === 'restricted' ? makeRestrictedHost(ctx) : makeUserOnchain(ctx)
  }
  test(`${source}: first block, anchor reorg to mempool, then final`, async () => {
    const chain = { tx: { status: { confirmed: true, final: false } } }
    const host = adapter(chain)
    const s = fixture({ id: 't', source, state: 'sent', txid: 'tx', ticket: {} }, { [source === 'restricted' ? 'restricted' : 'onchain']: host })
    await s.engine.resume()
    assert.equal(s.record().state, 'sent')
    chain.tx.status = { confirmed: false }
    s.reload(); await s.engine.resume()
    assert.equal(s.record().chainState, 'pending')
    chain.tx.status = { confirmed: true, certified: true, anchor_buried: false }
    await s.engine.resume(); assert.equal(s.record().state, 'sent')
    chain.tx.status.anchor_buried = true
    await s.engine.resume(); assert.equal(s.record().state, 'settled')
  })
  for (const initial of ['sent', 'confirming']) test(`${source}: absent signed ${initial} trade stays live until confirmed cancellation`, async () => {
    let cancelled = false
    const chain = { tx: null }
    const host = adapter(chain)
    host.cancelled = async () => cancelled
    const s = fixture({ id: 't', source, state: initial, uncertain: true, txid: 'tx', ticket: {} }, { [source === 'restricted' ? 'restricted' : 'onchain']: host })
    await s.engine.resume(); s.t += 2 * UNCERTAIN_MS; s.reload(); await s.engine.resume()
    assert.equal(s.record().state, initial)
    assert.notEqual(tradeStateWord(s.record()), USER_WORDS.returned)
    cancelled = true
    s.t = s.record().chainNextCheck
    await s.engine.resume()
    assert.equal(s.record().state, 'returned')
  })
  test(`${source}: old first-block settled record is revalidated after reload`, async () => {
    const chain = { tx: { status: { confirmed: false } } }
    const host = adapter(chain)
    const s = fixture({ id: 't', source, state: 'settled', settledAt: 1, txid: 'tx', ticket: {} }, { [source === 'restricted' ? 'restricted' : 'onchain']: host })
    await s.engine.resume()
    assert.equal(s.record().state, 'sent')
    assert.equal(s.record().settledAt, undefined)
    chain.tx.status = { confirmed: true, final: true }
    await s.engine.resume()
    assert.equal(s.record().state, 'settled')
    assert.equal(s.record().chainFinal, true)
  })
  test(`${source}: supplied finality check overrides confirmation and fails closed`, async () => {
    const chain = { tx: { status: { confirmed: true } } }
    let final = false
    const host = adapter(chain, async () => { if (final === 'error') throw Error('offline'); return final })
    assert.equal(await host.status('tx'), 'pending')
    final = 'error'; await assert.rejects(host.status('tx'), /offline/)
    final = true; assert.equal(await host.status('tx'), 'final')
  })
}

test('explicit finality overrides legacy confirmation; live node evidence enforces burial', async () => {
  assert.equal(await tradeChainStatus({ confirmed: true }), 'final')
  assert.equal(await tradeChainStatus({ confirmed: true, final: null }), 'pending')
  assert.equal(await tradeChainStatus({ confirmed: true, poscertified: null }), 'pending')
  assert.equal(await tradeChainStatus({ confirmed: true, certified: true }), 'pending')
  assert.equal(await tradeChainStatus({ confirmed: false, final: true }), 'pending')
  const e = { ok: true, on_active_chain: true, anchor_height: 10, anchor_status: 'ok', poscertified: true, anchordepth: 1 }
  assert.equal(tradeAnchorFinal(e, 2), false)
  assert.equal(tradeAnchorFinal(e, 1), true)
  assert.equal(tradeAnchorFinal({ ...e, on_active_chain: false }, 0), false)
  assert.equal(tradeAnchorFinal({ ...e, poscertified: false }, 0), false)
  assert.equal(tradeAnchorFinal(e, null), false)
})

test('composer and resume keep exposed history followed and retire released proceeds', () => {
  assert.equal(tradeNeedsFollow({ state: 'settled', swap: 's' }), true)
  assert.equal(tradeNeedsFollow({ state: 'settled', swap: 's', swapWatchDone: true }), false)
  assert.equal(tradeNeedsFollow({ state: 'undone', swap: 's', undoneBack: false }), true)
  assert.equal(tradeNeedsFollow({ state: 'undone', swap: 's', undoneBack: true }), false)
  assert.equal(tradeNeedsFollow({ state: 'settled', source: 'onchain-fill', settledAt: Date.now() }), true)
  assert.equal(tradeNeedsFollow({ state: 'settled', source: 'onchain-fill', chainFinal: true }), false)
})

test('unknown burial depth fails closed and explicit non-final skips anchor lookup', async () => {
  const e = { ok: true, anchor_height: 1, anchor_status: 'ok', poscertified: true, anchordepth: 0 }
  assert.equal(tradeAnchorFinal(e), false)
  assert.equal(tradeAnchorFinal(e, null), false)
  let calls = 0
  assert.equal(await tradeChainStatus({ confirmed: true, final: false }, () => { calls++; return true }), 'pending')
  assert.equal(calls, 0)
})

for (const source of ['onchain-fill', 'restricted']) {
  const dep = source === 'restricted' ? 'restricted' : 'onchain'
  test(source + ': legacy age gate, pruned history and transient backoff', async () => {
    let calls = 0
    const host = { status: async () => { calls++; return 'unknown' } }
    const s = fixture({ id: 't', source, state: 'settled', settledAt: 1, txid: 'tx' }, { [dep]: host })
    s.t = 2 * 86400_000
    await s.engine.resume()
    assert.equal(calls, 0)
    s.t = 1000
    await s.engine.resume()
    assert.equal(s.record().state, 'settled')
    assert.equal(s.record().chainFinal, true)
    const err = fixture({ id: 't', source, state: 'sent', txid: 'tx' }, { [dep]: { status: async () => { calls++; throw Error('anchor offline') } } })
    calls = 0
    await err.engine.resume()
    err.reload()
    await err.engine.resume()
    assert.equal(calls, 1)
    assert.equal(err.record().chainNextCheck, 30_000)
    err.t = 30_000
    await err.engine.resume()
    assert.equal(err.record().chainNextCheck, 150_000)
  })
  test(source + ': production outspend proof resolves only conflicting confirmed spends', async () => {
    let spend = { spent: false }
    const paths = []
    const read = async path => { paths.push(path); return path.includes('/outspend/') ? spend : null }
    const ctx = { esplora: read, esploraFetch: async path => {
      const value = await read(path)
      return { ok: !!value, status: value ? 200 : 404, json: async () => value }
    } }
    const host = source === 'restricted' ? makeRestrictedHost(ctx) : makeUserOnchain(ctx)
    const s = fixture({ id: 't', source, state: 'sent', txid: 'fill', ownInputs: [{ txid: 'own', vout: 2 }] }, { [dep]: host })
    await s.engine.resume()
    assert.equal(s.record().state, 'sent')
    assert.equal(s.record().chainNextCheck, 30_000)
    assert.ok(paths.includes('/tx/own/outspend/2'))
    const count = paths.length
    await s.engine.resume()
    assert.equal(paths.length, count)
    spend = { spent: true, txid: 'other', status: { confirmed: true } }
    s.t = 30_000
    await s.engine.resume()
    assert.equal(s.record().state, 'returned')
  })
}

test('swap identity survives storage and unrelated equal-value refresh cannot retire it', async () => {
  const s = fixture({ id: 't', state: 'settled', swap: 's', settledAt: 1, before: ['old'],
    settleTargets: [{ leaf_id: 'mine', asset: 'a', value: '5' }] })
  s.coins = [{ leaf_id: 'other', state: 'given', asset: 'a', value: '5', refresh_waiting: 'ab'.repeat(32) }]
  s.parts = [{ participation: 'ab'.repeat(32), state: 'released' }]
  await s.engine.resume()
  assert.notEqual(s.record().swapWatchDone, true)
  assert.equal(s.record().settleTargets[0].leaf_id, 'mine')
  s.reload()
  assert.equal(s.record().settleTargets[0].leaf_id, 'mine')
  s.coins[0].leaf_id = 'mine'
  await s.engine.resume()
  assert.equal(s.record().swapWatchDone, true)
})

test('untrackable and expired swap history retires after one check', async () => {
  for (const targets of [[], [{ leaf_id: 'mine' }]]) {
    const s = fixture({ id: 't', state: 'settled', swap: 's', settledAt: 1, settleTargets: targets })
    s.t = 8 * 86400_000
    await s.engine.resume()
    assert.equal(s.record().swapWatchDone, true)
    s.calls = []
    await s.engine.resume()
    assert.deepEqual(s.calls, [])
  }
})
