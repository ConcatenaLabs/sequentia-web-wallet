// Existence reads in index.html must query /tx/<id> rather than /tx/<id>/status (#888):
// Sequentia's explorer answers 200 { confirmed: false } on /tx/<id>/status for any unknown id;
// only /tx/<id> and /tx/<id>/hex answer 404.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'

const html = readFileSync(new URL('./index.html', import.meta.url), 'utf8')
const fn1 = (sig) => { const i = html.indexOf(sig); assert.ok(i >= 0, 'missing ' + sig); return html.slice(i, html.indexOf('\n}\n', i) + 3) }

// Realistic Sequentia explorer fetch mock: /tx/<id>/status ALWAYS answers 200 { confirmed: false }
// for unknown ids; /tx/<id> answers 404 for unknown ids and 200 { txid, status } for known ids.
function makeExplorerFetch (known, { fail = new Set(), btcKnown = {} } = {}) {
  const asked = []
  const fetchFn = async (url, opts) => {
    asked.push({ url, method: (opts && opts.method) || 'GET' })
    if (opts && opts.method === 'POST') return { ok: true, status: 200, text: async () => 'ok' }
    if (url.startsWith('BTC/')) {
      const m = url.match(/^BTC\/tx\/([^/]+)\/status$/)
      if (m && m[1] in btcKnown) return { ok: true, status: 200, json: async () => btcKnown[m[1]] }
      return { ok: false, status: 404, json: async () => null }
    }
    if ([...fail].some((f) => url.includes(f))) return { ok: false, status: 502, json: async () => null }
    let m
    if ((m = url.match(/\/tx\/([^/]+)\/status$/))) {
      const st = known[m[1]] || { confirmed: false }
      return { ok: true, status: 200, json: async () => st }
    }
    if ((m = url.match(/\/tx\/([^/]+)$/))) {
      if (!(m[1] in known)) return { ok: false, status: 404, json: async () => null }
      return { ok: true, status: 200, json: async () => ({ txid: m[1], status: known[m[1]] }) }
    }
    return { ok: false, status: 404, json: async () => null }
  }
  return { fetch: fetchFn, asked }
}

test('lnRebroadcastFunding (Sequentia-side) checks /tx/<id>: keeps and rebroadcasts unknown funding, clears only once seen, leaves BTC untouched', async () => {
  const src = fn1('async function lnRebroadcastFunding(') + '\nthis.run = lnRebroadcastFunding;'
  const runCase = async ({ pending, known = {}, fail = new Set(), btcKnown = {} }) => {
    const ex = makeExplorerFetch(known, { fail, btcKnown })
    const cleared = [], broadcasts = []
    const sb = {
      ESPLORA: 'SEQ', T4_API: 'BTC',
      fetch: ex.fetch,
      lnPendingFunding: () => pending,
      lnClearFunding: (id) => cleared.push(id),
      broadcastClient: null,
      client: { broadcastTx: async (tx) => broadcasts.push(tx.hex) },
      Transaction: class { constructor (hex) { this.hex = hex } },
      console: { info () {}, warn () {} },
    }
    vm.createContext(sb)
    vm.runInContext(src, sb)
    await sb.run()
    return { cleared, broadcasts, asked: ex.asked }
  }

  // Unknown on Sequentia: /tx/<id>/status would lie 200 {confirmed:false}, /tx/<id> answers 404.
  // Must NOT clear the kept copy, MUST rebroadcast.
  const unknown = await runCase({ pending: { txid: 'aa'.repeat(32), hex: 'deadbeef', chain: 'seq' } })
  assert.deepEqual(unknown.cleared, [], 'unknown funding copy is kept')
  assert.deepEqual(unknown.broadcasts, ['deadbeef'], 'unknown funding is rebroadcast')
  assert.deepEqual(unknown.asked.map((a) => a.url), [`SEQ/tx/${'aa'.repeat(32)}`])

  // Known on Sequentia: /tx/<id> answers 200 -> clears kept copy, no rebroadcast.
  const seen = await runCase({ pending: { txid: 'bb'.repeat(32), hex: 'cafe', chain: 'seq' }, known: { ['bb'.repeat(32)]: { confirmed: false } } })
  assert.deepEqual(seen.cleared, ['bb'.repeat(32)])
  assert.deepEqual(seen.broadcasts, [])

  // Transient 502 on Sequentia: keeps copy, does not clear, does not spam broadcast.
  const err = await runCase({ pending: { txid: 'cc'.repeat(32), hex: 'beef', chain: 'seq' }, fail: new Set(['cc'.repeat(32)]) })
  assert.deepEqual(err.cleared, [])
  assert.deepEqual(err.broadcasts, [])

  // Bitcoin-side left untouched (queries T4_API /tx/<id>/status).
  const btc = await runCase({ pending: { txid: 'dd'.repeat(32), hex: '0102', chain: 'btc' }, btcKnown: { ['dd'.repeat(32)]: { confirmed: false } } })
  assert.deepEqual(btc.cleared, ['dd'.repeat(32)])
  assert.deepEqual(btc.asked.map((a) => a.url), [`BTC/tx/${'dd'.repeat(32)}/status`])
})

test('refreshStakes checks /api/tx/<id> for existence: respects grace window, drops unknown past grace, keeps known unconfirmed and confirmed stakes', async () => {
  const src = fn1('async function refreshStakes(') + '\nthis.run = refreshStakes;'
  const NOW = 1_000_000_000
  const GRACE = 10 * 60 * 1000
  const runCase = async ({ stakes, known = {}, fail = new Set() }) => {
    const ex = makeExplorerFetch(known, { fail })
    const store = new Map([['STAKES', JSON.stringify(stakes)]])
    const states = new Map(stakes.map((s) => [s.txid, { state: 'bonded' }]))
    const sb = {
      STAKES: 'STAKES', STAKE_CSV: 43200, STAKE_PERIOD_LABEL: 'about 15 days',
      STAKE_STATES: states,
      lwk: {},
      Map, Set, JSON, Number, Date: { now: () => NOW },
      localStorage: { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)) },
      fetch: ex.fetch,
      stakeCtx: () => ({}),
      tipHeight: async () => 500,
      stakeRecords: {
        STAKE_CSVS: [43200],
        findStakes: async () => [],
        unbondingSupported: () => true,
        stakeState: async (_ctx, s) => ({ state: 'bonded', txid: s.txid }),
      },
      renderStake () {},
      renderBalance () {},
    }
    vm.createContext(sb)
    vm.runInContext(src, sb)
    await sb.run()
    return { stakes: JSON.parse(store.get('STAKES')), states, asked: ex.asked }
  }

  const freshUnknown = { txid: '11'.repeat(32), time: NOW - GRACE + 5_000, confirmed: false, atoms: '100' }
  const staleUnknown = { txid: '22'.repeat(32), time: NOW - GRACE - 5_000, confirmed: false, atoms: '200' }
  const mempoolKnown = { txid: '33'.repeat(32), time: NOW - GRACE - 5_000, confirmed: false, atoms: '300' }
  const confirmedKnown = { txid: '44'.repeat(32), time: NOW - GRACE - 5_000, confirmed: false, atoms: '400' }
  const transientErr = { txid: '55'.repeat(32), time: NOW - GRACE - 5_000, confirmed: true, atoms: '500' }

  const res = await runCase({
    stakes: [freshUnknown, staleUnknown, mempoolKnown, confirmedKnown, transientErr],
    known: {
      [mempoolKnown.txid]: { confirmed: false },
      [confirmedKnown.txid]: { confirmed: true, block_height: 499 },
    },
    fail: new Set([transientErr.txid]),
  })

  assert.deepEqual(res.stakes.map((s) => [s.txid, s.confirmed]), [
    [freshUnknown.txid, false],
    [mempoolKnown.txid, false],
    [confirmedKnown.txid, true],
    [transientErr.txid, true],
  ])
  assert.equal(res.states.has(staleUnknown.txid), false, 'stale unknown stake state cleared')
  assert.equal(res.states.get(confirmedKnown.txid).state, 'bonded')
  assert.ok(res.asked.every((a) => !a.url.endsWith('/status')), 'must query /api/tx/<id>, not /status')
})

test('refreshStakes preserves a previously confirmed stake on a single 404 and only drops after repeated absence past grace (#888)', async () => {
  const src = fn1('async function refreshStakes(') + '\nthis.run = refreshStakes;'
  const GRACE = 10 * 60 * 1000
  let now = 1_000_000_000
  const confirmedStake = { txid: 'aa'.repeat(32), time: now - 24 * 60 * 60 * 1000, confirmed: true, atoms: '900' }
  const store = new Map([['STAKES', JSON.stringify([confirmedStake])]])
  const states = new Map([[confirmedStake.txid, { state: 'bonded' }]])
  const runWith = async (known = {}) => {
    const ex = makeExplorerFetch(known)
    const sb = {
      STAKES: 'STAKES', STAKE_CSV: 43200, STAKE_PERIOD_LABEL: 'about 15 days',
      STAKE_STATES: states,
      lwk: {},
      Map, Set, JSON, Number, Date: { now: () => now },
      localStorage: { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)) },
      fetch: ex.fetch,
      stakeCtx: () => ({}),
      tipHeight: async () => 500,
      stakeRecords: {
        STAKE_CSVS: [43200],
        findStakes: async () => [],
        unbondingSupported: () => true,
        stakeState: async (_ctx, s) => ({ state: 'bonded', txid: s.txid }),
      },
      renderStake () {},
      renderBalance () {},
    }
    vm.createContext(sb)
    vm.runInContext(src, sb)
    await sb.run()
    return JSON.parse(store.get('STAKES'))
  }

  // First 404 on a previously confirmed stake: MUST keep it as confirmed, never erase it.
  let list = await runWith({})
  assert.equal(list.length, 1, 'confirmed stake must not be deleted on a single 404')
  assert.equal(list[0].confirmed, true, 'confirmed stake stays confirmed on a single 404')
  assert.equal(states.get(confirmedStake.txid)?.state, 'bonded')

  // Second 404 still within GRACE: still preserved.
  now += GRACE - 1000
  list = await runWith({})
  assert.equal(list.length, 1, 'confirmed stake preserved within grace of first 404')

  // Explorer recovers with 200: missing counter resets and stake stays confirmed.
  now += 5000
  list = await runWith({ [confirmedStake.txid]: { confirmed: true, block_height: 499 } })
  assert.equal(list.length, 1)
  assert.equal(list[0].confirmed, true)
  assert.equal(list[0].missingSince, undefined)

  // Repeated 404s separated by more than GRACE (genuine orphan): retired cleanly.
  list = await runWith({})
  assert.equal(list.length, 1, 'first 404 after recovery keeps stake')
  now += GRACE + 5000
  list = await runWith({})
  assert.equal(list.length, 0, 'repeated 404 past grace retires orphaned stake')
})

test('refreshOampHistory does not downgrade a confirmed transfer on 200 {confirmed:false} or 404, and queries /api/tx/<id> (#888)', async () => {
  const src = fn1('async function refreshOampHistory(') + '\nthis.run = refreshOampHistory;'
  const CONFIRMED_TX = 'aa'.repeat(32)
  const PENDING_TX = 'bb'.repeat(32)
  const runCase = async ({ xfers, fetchFn }) => {
    let saved = xfers
    const sb = {
      Promise, Number, Math,
      location: { origin: 'http://localhost' },
      T4_API: 'http://btc',
      fetch: fetchFn,
      oampLoadTransfers: () => saved.map((x) => ({ ...x })),
      oampSaveTransfers: (list) => { saved = list },
      renderOampHistory () {},
    }
    vm.createContext(sb)
    vm.runInContext(src, sb)
    await sb.run()
    return saved
  }

  // Explorer returns 404 on /api/tx/<confirmed>, 200 {confirmed:false} on /api/tx/<confirmed>/status,
  // and 200 {status:{confirmed:true, block_hash:'bh'}} on /api/tx/<pending>.
  const asked = []
  const res = await runCase({
    xfers: [
      { txid: CONFIRMED_TX, confirmed: true, blockHash: 'bh0', anchorDepth: 3 },
      { txid: PENDING_TX, confirmed: false, blockHash: null, anchorDepth: null },
    ],
    fetchFn: async (url) => {
      asked.push(url)
      if (url.endsWith('/anchor/bh0')) return { ok: true, status: 200, json: async () => ({ anchorheight: 100 }) }
      if (url.endsWith('/anchor/bh1')) return { ok: true, status: 200, json: async () => ({ anchorheight: 104 }) }
      if (url === 'http://btc/blocks/tip/height') return { ok: true, status: 200, text: async () => '105' }
      if (url === `/api/tx/${CONFIRMED_TX}/status`) return { ok: true, status: 200, json: async () => ({ confirmed: false }) }
      if (url === `/api/tx/${CONFIRMED_TX}`) return { ok: true, status: 200, json: async () => ({ txid: CONFIRMED_TX, status: { confirmed: false } }) }
      if (url === `/api/tx/${PENDING_TX}`) return { ok: true, status: 200, json: async () => ({ txid: PENDING_TX, status: { confirmed: true, block_hash: 'bh1' } }) }
      return { ok: false, status: 404, json: async () => null }
    },
  })
  const c = res.find((x) => x.txid === CONFIRMED_TX)
  const p = res.find((x) => x.txid === PENDING_TX)
  assert.equal(c.confirmed, true, 'already-confirmed row must not downgrade to pending on 200 {confirmed:false}')
  assert.equal(c.anchorDepth, 6, 'anchorDepth still refreshes for confirmed row')
  assert.equal(p.confirmed, true, 'pending row promotes to confirmed')
  assert.equal(p.blockHash, 'bh1')
  assert.equal(p.anchorDepth, 2)
  assert.ok(asked.every((u) => !u.endsWith('/status')), 'must query /api/tx/<id>, not /status: ' + asked.join(', '))
})
