// idle-stake.js: when the wallet asks the owner of an idle stake, what it offers, its reminders,
// and its words; and the page's own reminder function, run in a sandbox.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import * as I from './idle-stake.js'
import { forbiddenIn } from './user-trade.js'
import { BOARD, boardOf, poolLike } from './tooling/pool-board-fixture.mjs'

const states = (m) => new Map(Object.entries(m).map(([k, v]) => [k, { state: v }]))

test('a stake is idle only while it counts as stake, with no delegation and no join in flight', () => {
  const stakes = [{ txid: 'a' }, { txid: 'b' }, { txid: 'c' }, { txid: 'd', withdraw: true }, { txid: 'e' }]
  const st = states({ a: 'bonded', b: 'unbondable', c: 'unbonding', d: 'bonded' })
  assert.deepEqual(I.idleStakes({ stakes, states: st, delegation: null, joinInFlight: false }).map((s) => s.txid), ['a', 'b'])
  assert.deepEqual(I.idleStakes({ stakes, states: st, delegation: { signer: 'p' }, joinInFlight: false }), [])
  assert.deepEqual(I.idleStakes({ stakes, states: st, delegation: null, joinInFlight: true }), [])
})

test('once per stake: a stake answered is neither asked about nor acted on again when another arrives', () => {
  const idle = [{ txid: 'a' }, { txid: 'b' }]
  assert.equal(I.shouldAsk(idle, null), true)
  let asked = I.recordAnswer(null, ['a'], 'later', 1)
  assert.deepEqual(I.toAsk(idle, asked).map((s) => s.txid), ['b'], 'b alone is asked about, and acted on')
  asked = I.recordAnswer(asked, ['b'], 'take-back', 2)
  assert.deepEqual(asked.answers, { a: 'later', b: 'take-back' })
  assert.equal(I.shouldAsk(idle, asked), false)
  // The older store ({ txids, answer }) is read the same way.
  assert.deepEqual(I.toAsk(idle, { txids: ['a'], answer: 'later' }).map((s) => s.txid), ['b'])
  assert.deepEqual(I.recordAnswer({ txids: ['a'], answer: 'later' }, ['b'], 'join').answers, { a: 'later', b: 'join' })
  assert.equal(I.askedKey('02ab'), 'swk.sequentia.idleAsked.02ab')
})

test('pools offered, on the board\'s real shape: paying members on the chain, no change announced, under 100% commission, rated, under a third; producing their share first, then the smallest', () => {
  // The fixture's own pool: a lottery pool in force, but it holds 62.5% and has a change announced.
  assert.equal(typeof BOARD.pools[0].policy_in_force, 'object')
  assert.equal(BOARD.pools[0].policy_in_force.mode, 'lottery')
  assert.ok(I.policyInForce(BOARD.pools[0]) && !I.policyInForce(BOARD.pools[1]))
  assert.deepEqual(I.poolsToOffer(BOARD).map((p) => p.signer), [])
  const sig = (n) => '02' + n.repeat(32)
  const pol = (mode, bp) => ({ activation: 90000, mode, commission_bp: bp })
  // Copies of that pool, each passing every rule but the one its comment names.
  const ok = (changes) => poolLike({ policy_pending: [], ...changes })
  const board = boardOf([
    ok({ signer: sig('aa'), weight: 9_000_000_000_000, reliability: 0.99 }),                               // a third or more
    ok({ signer: sig('bb'), weight: 3_000_000_000_000, reliability: 0.95 }),                               // the fixture's lottery pool, offered
    ok({ signer: sig('cc'), weight: 1_000_000_000_000, reliability: 0.92, policy_in_force: pol('split', 1000) }),
    ok({ signer: sig('dd'), weight: 500_000_000_000, reliability: 0.5 }),                                  // producing, not its share
    poolLike({ signer: sig('d1'), weight: 450_000_000_000, reliability: 0.99 }),                           // a change announced: first otherwise
    ok({ signer: sig('d2'), weight: 420_000_000_000, reliability: 0.99, policy_in_force: pol('split', 10000) }), // keeps everything
    ok({ signer: sig('d3'), weight: 410_000_000_000, reliability: 0.99, policy_in_force: { activation: 90000, mode: 'direct', payout_script: '0014' + 'ab'.repeat(20) } }),
    ok({ signer: sig('ee'), weight: 400_000_000_000, reliability: undefined }),                            // unrated
    ok({ signer: sig('ff'), weight: 300_000_000_000, reliability: 0 }),                                    // not producing
    ok({ signer: sig('11'), weight: 200_000_000_000, policy_in_force: undefined }),                        // policy only announced
    ok({ signer: sig('22'), weight: 100_000_000_000, eligible: false }),
    poolLike({ signer: sig('33'), weight: 150_000_000_000 }, { self: true }),                              // producing for itself
  ])
  assert.deepEqual(I.poolsToOffer(board, 10).map((p) => p.signer), [sig('cc'), sig('bb'), sig('dd')])
  assert.deepEqual(I.poolsToOffer(null), [])
})

test('no pool offered: said truthfully, whether pools are making blocks or not', () => {
  const producing = boardOf([poolLike({ weight: 9_000_000_000_000, reliability: 0.99 }), poolLike({ weight: 1_000_000_000_000 }, { self: true })])
  assert.deepEqual(I.poolsToOffer(producing), [])
  assert.equal(I.whyNoPool(producing), 'none-fits')
  const idle = boardOf([poolLike({ reliability: 0 }), poolLike({ reliability: undefined, signer: '03' + 'ee'.repeat(32) })])
  assert.equal(I.whyNoPool(idle), 'none-producing')
  assert.equal(I.IDLE_WORDS.noPoolFits, 'No pool can be suggested right now: none of the pools making blocks meets everything this wallet asks of a pool it suggests. You can still choose one yourself on the Stake tab.')
  // True whatever left each pool out: it names no one reason.
  assert.doesNotMatch(I.IDLE_WORDS.noPoolFits, /too large|committed|change|commission|eligible|record/)
  assert.equal(I.IDLE_WORDS.noPoolProducing, 'No pool is making blocks right now, so there is none to join yet.')
  assert.match(fn('function showIdleQuestion('), /idleStake\.whyNoPool\(POOLS\) === 'none-fits' \? W\.noPoolFits : W\.noPoolProducing/)
})

test('taking back: the review at once where the lock has passed, else a reminder', () => {
  const idle = [{ txid: 'a' }, { txid: 'b' }]
  const p = I.withdrawPlan(idle, states({ a: 'unbondable', b: 'bonded' }))
  assert.deepEqual([p.now.map((s) => s.txid), p.later.map((s) => s.txid)], [['a'], ['b']])
})

test('reminders: due when the step can be taken, dropped once in a pool again or gone, never just after a step was sent', () => {
  const now = 1_000_000_000
  const stakes = [
    { txid: 'a', withdraw: true }, { txid: 'b', withdraw: true }, { txid: 'c', withdraw: true },
    { txid: 'd', withdraw: true, unbond: { txid: 'u', time: now - 1000 } }, { txid: 'e', withdraw: true, claim: { txid: 'c', time: now - 20 * 60 * 1000 } },
    { txid: 'f', withdraw: true }, { txid: 'g' },
  ]
  const st = states({ a: 'unbondable', b: 'bonded', c: 'claimable', d: 'unbondable', e: 'claimable', f: 'claimed', g: 'unbondable' })
  assert.deepEqual(I.withdrawDue({ stakes, states: st, delegation: null, now }),
    { due: [{ txid: 'a', step: 'unbond' }, { txid: 'c', step: 'claim' }, { txid: 'e', step: 'claim' }], drop: ['f'] })
  // In a pool again: the stakes that still count are no longer idle, so their reminders go.
  assert.deepEqual(I.withdrawDue({ stakes, states: st, delegation: { signer: 'p' }, now }),
    { due: [{ txid: 'c', step: 'claim' }, { txid: 'e', step: 'claim' }], drop: ['a', 'b', 'd', 'f'] })
})

test('the words are plain: none a default screen may not show, and no protocol names', () => {
  const W = I.IDLE_WORDS
  const all = Object.values(W).map((v) => (typeof v === 'function' ? v('40,000 tSEQ', '1.0%', 'Producing its share') : v))
  for (const t of all) assert.deepEqual(forbiddenIn(t), [], t)
  assert.ok(!all.some((t) => /statement|record|signature|BLS|committee|delegat|withdraw|unbond|claim/i.test(t)), 'no protocol names, one word per step')
  for (const r of [undefined, 0, 0.5, 0.7, 0.95]) assert.deepEqual(forbiddenIn(I.poolVerdict({ reliability: r })), [])
})

// The page's reminder function, as the page runs it, against fakes.
const html = readFileSync(new URL('./index.html', import.meta.url), 'utf8')
const slice = (from, to) => { const a = html.indexOf(from); const b = html.indexOf(to, a); assert.ok(a >= 0 && b > a, from); return html.slice(a, b) }
function reminderPage({ stakes, states: st, delegation = null, readFails = false, ratesRead = true }) {
  const store = new Map([['stakes', JSON.stringify(stakes)]])
  const shown = [], sent = [], built = []
  const sandbox = {
    localStorage: { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) },
    STAKES: 'stakes', STAKE_STATES: st, idleStake: I, Date, FEE_RATES_READ: ratesRead,
    document: { querySelector: () => null },
    stakeCtx: () => ({}), renderStake: () => {}, prettyErr: (e) => String(e), $: () => ({}),
    stakeRecords: { findDelegation: async () => { if (readFails) throw new Error('HTTP 500'); return delegation } },
    reviewUnbond: async (s) => { built.push(['unbond', s.txid]) },
    reviewClaim: async (s) => { built.push(['claim', s.txid]) },
    broadcast: (x) => sent.push(x),
  }
  vm.createContext(sandbox)
  vm.runInContext(slice('function setStakeFlag(', '\n}\n') + '\n}\n' + slice('const _remindedThisOpening', '// Ask the owner of an idle stake')
    + '\nthis.offerWithdrawStep = offerWithdrawStep;', sandbox)
  // The notice itself is DOM; here it records what it would show.
  sandbox.showStepNotice = (step, s) => shown.push([step, s.txid])
  return { sandbox, shown, sent, built, stored: () => JSON.parse(store.get('stakes')) }
}

test('the page never builds or signs a step by itself: a due step shows a notice, once per opening', async () => {
  const p = reminderPage({ stakes: [{ txid: 'a', withdraw: true }, { txid: 'b', withdraw: true }], states: states({ a: 'unbondable', b: 'claimable' }) })
  await p.sandbox.offerWithdrawStep()
  await p.sandbox.offerWithdrawStep()
  await p.sandbox.offerWithdrawStep()
  assert.deepEqual(p.shown, [['unbond', 'a'], ['claim', 'b']], 'each due step\'s notice shown once, one at a time')
  assert.deepEqual(p.built, [], 'nothing built: no review, no signature')
  assert.deepEqual(p.sent, [])
})

test('only the notice\'s button builds the step and opens its review', () => {
  const n = slice('function showStepNotice(', '\n}\n')
  const click = n.slice(n.indexOf('go.onclick'))
  assert.ok(n.indexOf('reviewUnbond(') > n.indexOf('go.onclick') && n.indexOf('reviewClaim(') > n.indexOf('go.onclick'), 'only inside the click')
  assert.doesNotMatch(n, /buildUnbond|buildClaim|broadcast/)
  assert.match(click, /reviewUnbond\(s, state\) : reviewClaim\(s, state\)/)
  assert.match(n, /no\.onclick=\(\)=>\{ if\(step==='unbond'\)\{ setStakeFlag\(\[s\.txid\], false\);/, 'Keep staked drops the reminder')
  assert.doesNotMatch(slice('async function offerWithdrawStep(', '\n}\n'), /reviewUnbond|reviewClaim/)
  assert.equal(I.IDLE_WORDS.dueTitle, 'Your stake\u2019s lock has passed.')
})

test('a stale explorer after a step was sent: the step is not offered again, so nothing can be sent twice', async () => {
  const p = reminderPage({ stakes: [{ txid: 'a', withdraw: true, unbond: { txid: 'u', time: Date.now() - 5000 } }], states: states({ a: 'unbondable' }) })
  for (let k = 0; k < 5; k++) await p.sandbox.offerWithdrawStep()
  assert.deepEqual(p.shown, [])
})

test('in a pool again before the lock passes: the reminder is dropped without a word; a failed read does nothing', async () => {
  const p = reminderPage({ stakes: [{ txid: 'a', withdraw: true }], states: states({ a: 'unbondable' }), delegation: { signer: 'p' } })
  await p.sandbox.offerWithdrawStep()
  assert.deepEqual(p.shown, [])
  assert.equal(p.stored()[0].withdraw, undefined)
  const f = reminderPage({ stakes: [{ txid: 'a', withdraw: true }], states: states({ a: 'unbondable' }), readFails: true })
  await f.sandbox.offerWithdrawStep()
  assert.deepEqual(f.shown, [])
  assert.equal(f.stored()[0].withdraw, true)
})

const fn = (name) => { const a = html.indexOf(name); assert.ok(a >= 0, name); return html.slice(a, html.indexOf('\n}\n', a)) }

test('the question: asked only on a complete, fresh reading, its answer kept only once its step is signed', () => {
  const ask = fn('async function askIfIdle(')
  assert.match(ask, /const now = await stakeRecords\.stakingState\(stakeCtx\(\)\);\s*if\(now\.state !== 'none'\) return;/, 'asked only when a fresh reading says no record is mined or waiting, and no join family is live')
  assert.match(ask, /if\(!\(await fetchPools\(\)\) \|\| !POOLS_FRESH\) return;/, 'never from a list the fetch could not refresh')
  assert.match(ask, /if\(!_stakesReadAt \|\| /, 'never on a stake reading with a lookup unanswered')
  assert.match(ask, /idleStake\.toAsk\(/, 'only stakes not answered before')
  assert.doesNotMatch(ask, /prepareJoin|commitJoin|buildUnbond|broadcast/)
  const q = fn('function showIdleQuestion(')
  // Join: the delegation read again at the click; the answer kept only once the join is signed.
  assert.match(q, /join\.onclick=async\(\)=>\{[\s\S]*stakeRecords\.stakingState\(stakeCtx\(\)\)[\s\S]*if\(!\(now\.row>=6 && now\.row<=10\)\)[\s\S]*const joined = await reviewJoin\(pick, say\);\s*if\(joined\)\{ answerIdle\(pub, txids, 'join'\)/)
  // Take back: one stake per review, the answer kept in the signed callback.
  assert.match(q, /await reviewUnbond\(target, STAKE_STATES\.get\(target\.txid\), \(\)=>\{(\s*\/\/[^\n]*)*\s*answerIdle\(pub, \[target\.txid\], 'take-back'\)/)
  assert.doesNotMatch(q, /answerIdle\(pub, txids, 'join'\);\s*m\.remove\(\);\s*rememberSigner/, 'no answer kept before the review')
  assert.doesNotMatch(html, /registerstake|blspubkey/i)
  assert.doesNotMatch(html, /async function withdrawWhenFree\(/, 'nothing takes a stake back by itself')
})

test('the pool card never says a stake of this wallet signs for itself', () => {
  assert.doesNotMatch(html, /Your stake signs for itself/)
  // Not in a pool: the rule's words (R4 row 10).
  assert.match(fn('function renderDelegation('), /st\.textContent = W\.notInPool;/)
})

test('the question takes back one stake, named; the others stay as they are, unanswered', () => {
  const q = fn('function showIdleQuestion(')
  assert.match(q, /const target = plan\.now\[0\] \|\| plan\.later\[0\];/)
  assert.match(q, /if\(idle\.length > 1\) c\.appendChild\(el\('p','sub', W\.takeBackWhich\(/)
  assert.match(q, /answerIdle\(pub, \[target\.txid\], 'take-back'\);\s*setStakeFlag\(\[target\.txid\], true\);/)
  assert.match(q, /setStakeFlag\(\[target\.txid\], true\); answerIdle\(pub, \[target\.txid\], 'take-back-later'\);/)
  assert.doesNotMatch(q, /setStakeFlag\(txids, true\)|answerIdle\(pub, txids, 'take-back/)
  assert.match(q, /W\.takeBackLater\(formatDate\(when\)\)/, 'dates as "1 Jan 2027"')
  assert.match(q, /idleStake\.poolsToOffer\(POOLS, 3, \{ stake:/, 'the board itself, so its total weight is known, and the stake a join lends')
  assert.match(q, /poolPayout\(p\)/, 'the payout line in Ambra\'s words, from the policy in force')
})

test('the question says how long taking back takes, and which stake it takes', () => {
  assert.match(I.IDLE_WORDS.takeBackNow, /about two weeks later/)
  // Returning is its own step, confirmed too: never "back in your wallet" by itself.
  assert.match(I.IDLE_WORDS.takeBackLater('1 Jan 2027'), /1 Jan 2027.*About two weeks after that, it can return to your wallet: that is a step you confirm too\./)
  for (const v of Object.values(I.IDLE_WORDS)) assert.doesNotMatch(typeof v === 'function' ? v('1 Jan 2027') : String(v), /back in your wallet/)
  assert.match(I.IDLE_WORDS.takeBackWhich('50 tSEQ'), /your 50 tSEQ stake\. Your other stakes stay as they are/)
})

test('before this session has read the fee rates, no reminder is shown and nothing is built', async () => {
  const stakes = [{ txid: 'a', atoms: '5000000000000', withdraw: true }]
  const states = new Map([['a', { state: 'unbondable', stake: { txid: 'a', vout: 0, value: '5000000000000' } }]])
  const p = reminderPage({ stakes, states, ratesRead: false })
  await p.sandbox.offerWithdrawStep()
  assert.deepEqual([p.shown, p.built, p.sent], [[], [], []])
  // The question waits as well, and the Stake tab's buttons with a plain line (renderStakingGate).
  assert.match(slice('async function askIfIdle(', '\n}\n'), /if\(!FEE_RATES_READ\) return;/)
  const gate = slice('function renderStakingGate(', '\n}\n')
  assert.match(gate, /\['btnDelegate','btnUndelegate'\]/)
  assert.match(gate, /STAKE_WORDS\.ratesFailed/)
  assert.match(gate, /STAKE_WORDS\.tryAgain/)
  // Only a successful read of this session opens the gate; the kept rates of an earlier visit do not.
  const fetch = slice('async function fetchFeeRates(', '\n}\n')
  assert.ok(fetch.indexOf('FEE_RATES_READ = true') > fetch.indexOf("fetch('/feerates')"))
  assert.doesNotMatch(slice("let feeRates = ", '\n'), /FEE_RATES_READ/)
})

test('the share of a pool after a join or a move, as the node counts weight: both pools re-counted at the minimum stake', () => {
  const COIN = 100000000n
  const t = (n) => Number(BigInt(n) * COIN)
  const board = (pools, total, min = 40000) => ({ network_weight: t(total), min_stake: t(min), pools: pools.map(([signer, weight]) => ({ signer, weight: t(weight) })) })
  const k = (n) => BigInt(n) * COIN
  // Both models' run: moving 20,000 from a 50,000 pool to a 40,000 pool, 200,000 in all. The pool
  // left falls below the minimum and leaves all stake: 60,000 of 170,000 = 35.3%, not 30%.
  const mv = board([['A', 50000], ['B', 40000], ['C', 110000]], 200000)
  const m1 = I.shareWith(mv, mv.pools[1], { stake: k(20000), from: 'A' })
  assert.deepEqual([m1.after, m1.all, m1.pct, m1.overThird], [k(60000), k(170000), '35.3%', true])
  // A join that makes a pool reach the minimum: 30,000 to a 30,000 pool, 90,000 in all (the pool and
  // the stake both below it, so neither counted): 60,000 of 150,000 = 40%.
  const jn = board([['D', 30000], ['E', 90000]], 90000)
  const j1 = I.shareWith(jn, jn.pools[0], { stake: k(30000) })
  assert.deepEqual([j1.all, j1.pct, j1.eligible], [k(150000), '40.0%', true])
  // A pool still under the minimum after the step is not producing, and says so (`eligible`).
  assert.equal(I.shareWith(jn, jn.pools[0], { stake: k(5000) }).eligible, false)
  // A join to a pool at the minimum, with the stake below, at and above it, each at the boundary of a third.
  // Below (10,000, not counted now; it enters with the pool): 300,000 + 10,000 in all.
  const below = (p) => I.shareWith(board([['P', p], ['Z', 300000 - p]], 300000), { signer: 'P', weight: t(p) }, { stake: k(10000) }).overThird
  assert.deepEqual([below(93000), below(94000)], [false, true])
  // At the minimum (40,000, counted by itself already, then at the pool): all stake stays 300,000.
  const at = (p) => I.shareWith(board([['P', p], ['Z', 300000 - p]], 300000), { signer: 'P', weight: t(p) }, { stake: k(40000) }).overThird
  assert.deepEqual([at(59000), at(60000)], [false, true])
  // Above it (50,000): the same.
  const above = (p) => I.shareWith(board([['P', p], ['Z', 300000 - p]], 300000), { signer: 'P', weight: t(p) }, { stake: k(50000) }).overThird
  assert.deepEqual([above(49000), above(50000)], [false, true])
  // A move whose pool left stays at the minimum: all stake loses nothing there.
  const stay = board([['A', 100000], ['B', 40000], ['C', 160000]], 300000)
  assert.equal(I.shareWith(stay, stay.pools[1], { stake: k(20000), from: 'A' }).all, k(300000))
  // A pool left that is not on the board is taken to hold this stake alone.
  assert.equal(I.shareWith(stay, stay.pools[1], { stake: k(50000), from: 'GONE' }).all, k(300000) - k(50000) + k(90000) - k(40000))
})

test('the Stake page lists pools in the question\'s order, from one shared function; one at a third or more stays listed, last (issue 881)', async () => {
  const COIN = 100000000
  const MIN = 1 * COIN      // every pool counts, so the boundaries below are a third of all stake exactly
  const pool = (b, weight, reliability) => ({ ...poolLike({ signer: '02' + b.repeat(32), weight: weight * COIN, delegators: 0 }), reliability, policy_pending: [] })
  const board = (pools, total) => ({ ...boardOf(pools), network_weight: total * COIN, min_stake: MIN })
  // Every weight counts here, the stake (100) by itself already: 1,000 in all. A pool at 233 ends at
  // 333 of 1,000 (under a third), one at 234 at 334 (a third or more).
  const small = 100n * BigInt(COIN)
  const b1 = board([pool('aa', 233, 0.95), pool('bb', 234, 0.99), pool('cc', 50, 0.5), pool('dd', 100, 0.98)], 1000)
  const r1 = I.rankPools(b1, { stake: small })
  assert.deepEqual(r1.map((r) => r.pool.signer.slice(2, 4)), ['dd', 'aa', 'cc', 'bb'], 'producing their share first, then the smallest; a third or more last')
  assert.deepEqual(r1.map((r) => r.share.overThird), [false, false, false, true])
  assert.equal(r1[3].share.pct, '33.4%')
  assert.equal(r1[1].share.pct, '33.3%')
  // The question offers from the same order, without the last.
  assert.deepEqual(I.poolsToOffer(b1, 10, { stake: small }).map((p) => p.signer.slice(2, 4)), ['dd', 'aa', 'cc'])
  // Moving: the stake is already counted, at the pool it leaves, so all stake stays as it is. 1,000
  // in all including the 100 at the pool left: a pool at 233 ends at 333 (under), at 234 at 334.
  const b2 = board([pool('aa', 233, 0.95), pool('bb', 234, 0.95), pool('ee', 300, 0.95)], 1000)
  const from = '02' + 'ee'.repeat(32)
  assert.equal(I.shareWith(b2, b2.pools[0], { stake: small, from }).overThird, false)
  assert.equal(I.shareWith(b2, b2.pools[1], { stake: small, from }).overThird, true)
  // The pool it is in already holds the stake: nothing added.
  assert.equal(I.shareWith(b2, b2.pools[2], { stake: small, from }).after, 300n * BigInt(COIN))
  // At the minimum, a joining stake is in all stake already: 300,000 in all, the stake 50,000.
  const b3 = board([pool('aa', 49999, 0.95), pool('bb', 50000, 0.95)], 300000)
  const big = 50000n * BigInt(COIN)
  assert.deepEqual(I.rankPools(b3, { stake: big }).map((r) => r.share.overThird), [false, true])
  // The page lists by that function and says so on the line; a join's and a move's review carry the row.
  const rp = html.slice(html.indexOf('function renderPools('), html.indexOf('\n}\n', html.indexOf('function renderPools(')))
  assert.match(rp, /idleStake\.rankPools\(POOLS, poolShareArgs\(\)\)/)
  // Drawn again once the stakes are read, so its shares count them (the drive saw 55.0% before this).
  const rs = html.slice(html.indexOf('async function refreshStakes('), html.indexOf('\n}\n', html.indexOf('async function refreshStakes(')))
  assert.match(rs, /renderPools\(\)/)
  // Run as the page runs it: the line is on the pool at a third or more, and on no other.
  const W = (await import('./stake-words.js'))
  const nodes = []
  const mk = (tag, cls, text) => { const n = { tag, cls, textContent: text || '', children: [], style: {}, dataset: {}, appendChild (c) { this.children.push(c); return c }, set innerHTML (v) { this.children = [] } }; nodes.push(n); return n }
  const list = mk('div')
  const sb = { POOLS: b1, POOLS_FRESH: true, POOLS_AT: 0, DELEG: null, DELEG_SEL: null, STAKE_WORDS: W.STAKE_WORDS, idleStake: I,
    poolName: W.poolName, formatDate: W.formatDate, poolPayout: W.poolPayout, fmtAtoms: (a) => String(a), devMode: () => false,
    el: mk, $: (id) => (id === 'poolList' ? list : { placeholder: '', value: '' }), localStorage: { getItem: () => '[]' }, STAKES: 's',
    STAKE_STATES: new Map(), poolShareArgs: () => ({ stake: small, from: null }) }
  vm.createContext(sb)
  vm.runInContext(rp + '\n}\nthis.renderPools = renderPools;', sb)
  sb.renderPools()
  const text = (n) => [n.textContent, ...n.children.map(text)].join(' ')
  const items = list.children.map(text)
  assert.equal(items.length, 4)
  assert.match(items[3], /With your stake in it, this pool would hold 33\.4% of all stake: a third or more\./)
  assert.ok(items.slice(0, 3).every((t) => !/a third or more/.test(t)))
  for (const f of ['async function reviewJoin(', 'async function reviewMove(']) {
    const body = html.slice(html.indexOf(f), html.indexOf('\n}\n', html.indexOf(f)))
    assert.match(body, /poolSizeRow\((plan\.signer|target)\)/, f)
  }
})
