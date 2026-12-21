// DOM-free tests for trade-chain.js (#789): chain-money hooks, move-fee ledger,
// bring-in host, and planned-coin release with zero DOM or page globals.
import test from 'node:test'
import assert from 'node:assert/strict'
import { MOVES_KEY, MOVES_KEPT_MS, createMoveLedger, createBringHost, makeChainHooks } from './trade-chain.js'
import { page as harnessPage } from './tooling/chain-money-harness.mjs'

const X = '75'.repeat(32)
const R = '99'.repeat(32)

function memStore () {
  const m = new Map()
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => m.set(k, String(v)),
    removeItem: (k) => m.delete(k),
  }
}

test('trade-chain.js has no DOM or window references', async () => {
  const { readFileSync } = await import('node:fs')
  const src = readFileSync(new URL('./trade-chain.js', import.meta.url), 'utf8')
  assert.doesNotMatch(src, /\b(window|document|localStorage|sessionStorage)\b/)
})

test('createMoveLedger records moves per wallet tag, sums fees since timestamp, and expires old moves', () => {
  const store = memStore()
  let nowMs = 1_000_000
  let currentTag = 'w1'
  const ledger = createMoveLedger({ store, tag: () => currentTag, now: () => nowMs })

  ledger.noteMove(X, { fee: '120', spent: '50000', txid: 'aa'.repeat(32) })
  nowMs += 5_000
  ledger.noteMove(X, { fee: '80', spent: '20000', txid: 'bb'.repeat(32) })

  assert.equal(ledger.movedFees(X, 1_000_000), 200n)
  assert.equal(ledger.movedFees(X, 1_002_000), 80n)
  assert.ok(store.getItem(`${MOVES_KEY}.w1`), 'stored under tagged MOVES_KEY')

  // Wallet isolation and empty-tag default key parity with leaves.js
  currentTag = ''
  ledger.noteMove(X, { fee: '15', spent: '1000', txid: 'ee'.repeat(32) })
  assert.ok(store.getItem(`${MOVES_KEY}.default`), 'empty tag falls back to .default key')
  currentTag = 'w2'
  assert.equal(ledger.movedFees(X, 0), 0n)

  // Expiry after MOVES_KEPT_MS
  currentTag = 'w1'
  nowMs += MOVES_KEPT_MS + 1
  ledger.noteMove(X, { fee: '55', spent: '10000', txid: 'cc'.repeat(32) })
  assert.equal(ledger.movedFees(X, 0), 55n)
})

test('makeChainHooks computes chain, movable, stays, frozen, margins, and waits cleanly without DOM', () => {
  let dev = false
  let room = null
  let way = 0n
  const fakeLeaves = {
    isOpen: () => true,
    bringIn: async (asset, opts) => ({ asset, opts }),
    movedFees: (asset, since) => (asset === X && since >= 0 ? 45n : 0n),
    releaseFor: (asset, ids) => ({ releasing: ids.length, asset }),
    stillRestoring: () => true,
    anchorDepth: () => 0,
    settleMinutes: () => 7,
    onchainLessBoards: (_h, n) => n - 100n,
    frozenOnchain: (h) => (h === X ? 500n : 0n),
    boardable: (h, n) => h === X && n >= 1000n,
    leafAtoms: () => 400n,
    arriving: () => 50n,
  }
  const opening = async () => null
  const hooks = makeChainHooks({
    availableFor: (h) => (h === X ? 5_000n : h === R ? 2_000n : 300n),
    leaves: () => fakeLeaves,
    devMode: () => dev,
    isOampAsset: (h) => h === R,
    arkRoom: () => room,
    feeMarginAtoms: () => 200n,
    onItsWay: () => way,
    opening,
  })

  assert.equal(hooks.chainHeld(X), 4_900n)
  assert.equal(hooks.chainSpendable(X), 4_400n)
  assert.equal(hooks.chainMovable(X), 4_400n)
  assert.equal(hooks.chainStays(X), null)
  assert.equal(hooks.bringMargin(X), 200n)
  assert.equal(hooks.bringWant(X, 1_000n), 850n) // 1000 + 200 - (400 - 50)
  assert.equal(hooks.tradeBringMinutes(X), hooks.bringMinutes())
  assert.equal(hooks.bringWait(X), hooks.bringMinutes())

  way = 100n
  assert.equal(hooks.tradeBringMinutes(X), Math.max(hooks.bringMinutes(), 7))
  assert.equal(hooks.bringWait(X), hooks.bringMinutes() + 7)
  assert.equal(hooks.bringWant(X, 1_000n, false), 750n)
  assert.equal(hooks.bringWant(X, 1_000n, true), 850n)

  // Room cap
  room = 1_500n
  assert.equal(hooks.chainMovable(X), 1_500n)

  // Unserved asset stays 'unserved'
  assert.equal(hooks.chainStays('aa'.repeat(32)), 'unserved')

  // Engine hooks: restricted asset returns null for chain(), BTC excluded from movable
  const eh = hooks.engineHooks()
  assert.equal(eh.anchorDepth(), 0)
  assert.equal(eh.restoring(), true)
  assert.equal(eh.chain(R), null)
  assert.deepEqual(eh.chain(X), {
    atoms: 4_900n,
    movable: 1_500n,
    margin: 200n,
    minutes: Math.max(hooks.bringMinutes(), 7),
    stays: null,
    frozen: 500n,
  })
  assert.equal(eh.movedFees(X, 10), 45n)
  assert.deepEqual(eh.release(X, ['l1', 'l2']), { releasing: 2, asset: X })

  const ch = hooks.composerHooks()
  assert.equal(ch.onItsWay(X), 100n)
  assert.equal(ch.opening, opening)

  // Developer mode disables chain bring-in hooks
  dev = true
  assert.equal(eh.chain(X), null)
  assert.equal(eh.bringIn(X, 100n), null)
})

test('createBringHost boards on-chain coins, records move fees, and releases planned leaves without DOM', async () => {
  const store = memStore()
  let nowMs = 500_000
  const calls = []
  const state = {
    open: true,
    stopped: false,
    busy: false,
    info: { server_info: { assets: [{ asset: X, min_leaf: '1000', max_leaf: '10000000' }] } },
    balance: null,
  }
  let onchain = 50_000n
  const host = createBringHost({
    state,
    store,
    tag: () => 'ext1',
    now: () => nowMs,
    sleep: async (ms) => { nowMs += ms },
    run: async (cmd, args) => {
      calls.push([cmd, args])
      if (cmd === 'balance') return { sequentia_onchain: onchain > 0n ? { [X]: String(onchain) } : {}, arca: { [X]: { live: '0', pending: '0' } } }
      if (cmd === 'board_quote') return { fee: { asset: X, amount: '50' } }
      if (cmd === 'board') {
        const spent = BigInt(args.amount) + 50n
        onchain -= spent
        return { value: String(args.amount), fee: '50', spent: String(spent), txid: 'dd'.repeat(32) }
      }
      if (cmd === 'plan_release') return { ok: true }
      return {}
    },
  })

  const res = await host.bringIn(X, { want: 10_000n, since: nowMs, until: nowMs + 60_000 })
  assert.ok(res && res.boarded)
  assert.equal(host.movedFees(X, 500_000), 50n)
  assert.equal(host.bringing(), false)

  const rel = host.releaseFor(X, ['leaf-a'])
  assert.deepEqual(rel, { releasing: 1, asset: X })
  await new Promise((r) => setImmediate(r))
  assert.ok(calls.some(([c]) => c === 'plan_release'))
})

test('tooling/chain-money-harness page() runs all extracted index.html chain helpers', () => {
  const fakeLeaves = {
    isOpen: () => true,
    bringIn: async () => null,
    onchainLessBoards: (_h, n) => n,
    frozenOnchain: () => 0n,
    boardable: (h, n) => h === X && n >= 1000n,
    leafAtoms: () => 0n,
    arriving: () => 0n,
    anchorDepth: () => 0,
    settleMinutes: () => 5,
  }
  const p = harnessPage(fakeLeaves, 'XT', { [X]: 50_000n })
  assert.equal(p.chainHeld(X), 50_000n)
  assert.equal(p.chainSpendable(X), 50_000n)
  assert.equal(p.chainMovable(X), 50_000n)
  assert.equal(p.chainStays(X), null)
  assert.equal(p.bringMargin(X), 16_000n)
  assert.equal(p.bringWant(X, 10_000n), 26_000n)
  assert.equal(p.bringMinutes(), 5)
  assert.equal(p.bringWait(X), 5)
})

test('bringIn cancelled or expired during board_quote never dispatches board and releases lock', async () => {
  for (const mode of ['cancel', 'expire']) {
    const store = memStore()
    let nowMs = 500_000
    let stopped = false
    const calls = []
    const state = {
      open: true,
      stopped: false,
      busy: false,
      info: { server_info: { assets: [{ asset: X, min_leaf: '1000', max_leaf: '10000000' }] } },
      balance: null,
    }
    const host = createBringHost({
      state,
      store,
      tag: () => 'c1',
      now: () => nowMs,
      sleep: async (ms) => { nowMs += ms },
      run: async (cmd) => {
        calls.push(cmd)
        if (cmd === 'balance') return { sequentia_onchain: { [X]: '50000' }, arca: { [X]: { live: '0', pending: '0' } } }
        if (cmd === 'board_quote') {
          if (mode === 'cancel') stopped = true
          else nowMs += 120_000
          return { fee: { asset: X, amount: '50' } }
        }
        if (cmd === 'board') throw new Error('board must not be dispatched after ' + mode)
        return {}
      },
    })
    const res = await host.bringIn(X, { want: 10_000n, since: nowMs, until: nowMs + 60_000, stop: () => stopped })
    assert.equal(res, null, `${mode}: resolves null`)
    assert.equal(calls.filter((c) => c === 'board').length, 0, `${mode}: no board dispatched`)
    assert.equal(calls.filter((c) => c === 'board_quote').length, 1, `${mode}: stops after first quote`)
    assert.equal(host.bringing(), false, `${mode}: bringWaits decremented`)
    assert.equal(state.bringLocks.size, 0, `${mode}: lock released`)
  }
})
