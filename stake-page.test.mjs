// The Stake tab's own functions, run as the page runs them (index.html), against stand-ins for
// the page around them: what a figure counts, what the pool card says once, what a reading that
// failed keeps, and when a join's review opens.
import test from 'node:test'
import assert from 'node:assert/strict'
import vm from 'node:vm'
import { readFileSync } from 'node:fs'
import { STAKE_WORDS } from './stake-words.js'

const html = readFileSync(new URL('./index.html', import.meta.url), 'utf8')
const fn = (name) => { const a = html.indexOf(name); assert.ok(a >= 0, name); return html.slice(a, html.indexOf('\n}\n', a) + 3) }

// A stand-in element: what is written into it, and what is appended to it.
function elem () {
  const e = { kids: [], style: {}, dataset: {}, textContent: '', disabled: false, className: '', value: '' }
  Object.defineProperty(e, 'innerHTML', { set () { e.kids = [] }, get () { return '' } })
  e.appendChild = (k) => { e.kids.push(k); return k }
  return e
}
const el = (tag, cls, text) => { const e = elem(); e.tag = tag; e.cls = cls; e.textContent = text || ''; return e }

function run (src, globals) {
  const sb = { BigInt, JSON, Date, Math, Number, String, Set, Map, Array, Error, Promise, console, ...globals }
  vm.createContext(sb)
  vm.runInContext(src, sb)
  return sb
}

test('the figure: the membership counts, except while it is being left; a failed reading keeps the last one made', () => {
  const kept = html.slice(html.indexOf('const KEPT_READING_MS'), html.indexOf('\n', html.indexOf('const KEPT_READING_MS')) + 1)
  const src = 'var STAKE_STATES = new Map(), STAKING;\n' + kept + fn('function keptReading(') + fn('function stakedAtoms(') + '\nthis.stakedAtoms = stakedAtoms; this.set = (s) => { STAKING = s };'
  const sb = run(src, { localStorage: { getItem: () => '[]' }, STAKES: 'stakes' })
  const now = Date.now()
  const record = { txid: 'c', atoms: 100000n }
  const at = (s) => { sb.set(s); return sb.stakedAtoms() }
  assert.strictEqual(at({ state: 'in-pool', record }), 100000n)
  assert.strictEqual(at({ state: 'leaving', record }), 0n, 'the leave\'s coin is in the balance: not counted twice')
  assert.strictEqual(at({ state: 'waiting', waiting: { atoms: 100000n } }), 100000n)
  assert.strictEqual(at({ state: 'waiting', waiting: { atoms: null, unseen: true } }), 0n)
  assert.strictEqual(at({ state: 'unknown', last: { state: 'in-pool', record, at: now - 9 * 60_000 } }), 100000n, 'a failed reading changes no figure')
  assert.strictEqual(at({ state: 'unknown', last: { state: 'leaving', record, at: now } }), 0n)
  // For ten minutes at most: by then what it held may have been left or dropped elsewhere.
  assert.strictEqual(at({ state: 'unknown', last: { state: 'in-pool', record, at: now - 10 * 60_000 - 1000 } }), 0n)
  assert.strictEqual(at({ state: 'unknown' }), 0n)
})

test('the kept reading is spoken of only when it holds something the figures count', () => {
  const kept = html.slice(html.indexOf('const KEPT_READING_MS'), html.indexOf('\n', html.indexOf('const KEPT_READING_MS')) + 1)
  const sb = run('var STAKING;\n' + kept + fn('function keptReading(') + '\nthis.k = keptReading; this.set = (s) => { STAKING = s };', {})
  const now = Date.now(), k = (last) => { sb.set({ state: 'unknown', last }); return sb.k() }
  assert.ok(k({ state: 'in-pool', record: { atoms: 100000n }, at: now }), 'a membership')
  assert.ok(k({ state: 'waiting', waiting: { atoms: 100000n }, at: now }), 'a waiting record counted')
  assert.strictEqual(k({ state: 'none', at: now }), null, 'a wallet in no pool: nothing to speak of')
  assert.strictEqual(k({ state: 'waiting', waiting: { atoms: null, unseen: true }, at: now }), null, 'a waiting record not counted')
  assert.strictEqual(k({ state: 'leaving', record: { atoms: 100000n }, at: now }), null, 'a membership being left is not counted')
  // The card then says only that it could not read.
  const c = card()
  c.sb.set({ state: 'unknown' }); c.sb.render()
  assert.deepStrictEqual([c.ids.delegStatus.textContent, c.lines().length], [STAKE_WORDS.couldNotRead, 0])
})

test('while readings fail, the card says when the reading the figures still count was made', () => {
  const c = card()
  const at = new Date(2026, 11, 3, 14, 5).getTime()
  c.keep({ state: 'in-pool', at }); c.sb.set({ state: 'unknown' }); c.sb.render()
  assert.deepStrictEqual(c.lines(), [STAKE_WORDS.keptReading(new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }))])
  c.keep(null); c.sb.render()
  assert.deepStrictEqual(c.lines(), [], 'none once it is no longer counted')
})

test('the button sends all of the wallet\'s tSEQ to its own address in the clear, its fee in tSEQ, through the Send tab\'s review; under the confidential-coins sentence only', async () => {
  const opts = (vals) => vals.map((value) => ({ value }))
  const row = { querySelector: (q) => row.q[q], q: {} }
  for (const k of ['.rasset', '.raddr', '.ramt']) row.q[k] = { value: '', dispatchEvent () {} }
  const fee = { value: 'XX', options: opts(['XX', 'T']), dispatchEvent () { sendFee.hex = this.value } }
  const sendFee = { hex: 'XX', perKvb: 0, unitsPerVb: 0.00001 }
  const seen = { tab: null, built: null, review: 0 }
  const ids = { recipients: { innerHTML: 'old', firstElementChild: row }, feeAsset: fee, btnReview: { click () { seen.review++ } } }
  setTimeout(() => { sendFee.perKvb = 1000 }, 300)
  const sb = run(fn('async function sendAllTseqToSelf(') + fn('function addWayOut(') + '\nthis.go = sendAllTseqToSelf; this.add = addWayOut;', {
    $: (id) => ids[id], tab: (t) => { seen.tab = t }, addRecipientRow () {}, POLICY_HEX: 'T', sendFee, STAKE_WORDS, Event: class { constructor (t) { this.type = t } },
    wollet: { address: (i) => ({ address: () => ({ toUnconfidential: () => ({ toString: () => (i === undefined ? 'ert1own' : 'x') }) }) }) },
    buildSendPset: (rows, f) => { seen.built = { rows, f }; return 'pset' }, drainedAtoms: (p, a) => (p === 'pset' && a === 'ert1own' ? 123_456_789n : 0n),
    fmtInput: (n) => (Number(n) / 1e8).toFixed(8),
    fmtAtoms: (n) => (Number(n) / 1e8).toFixed(8), feeMeta: () => ({ precision: 8 }), wayOutButton: () => ({ t: 'button' }), setTimeout,
  })
  await sb.go()
  assert.strictEqual(seen.tab, 'send')
  assert.deepStrictEqual([row.q['.rasset'].value, row.q['.raddr'].value, row.q['.ramt'].value, fee.value], ['T', 'ert1own', '1.23456789', 'T'], 'tSEQ, its own address in the clear, all of it, the fee in tSEQ')
  assert.deepStrictEqual(JSON.parse(JSON.stringify(seen.built.rows)), [{ addr: 'ert1own', asset: 'T', amtS: '1', ref: null, drain: true }], 'the drain of the coins the row counts')
  assert.deepStrictEqual(JSON.parse(JSON.stringify(row._drainFor)), { addr: 'ert1own', amtS: '1.23456789' })
  assert.strictEqual(seen.review, 1, 'the ordinary review opens')
  // Under the confidential-coins sentence, and no other error.
  const box = { kids: [], appendChild (k) { this.kids.push(k) } }
  sb.add(box, new Error(STAKE_WORDS.joinCoinsArriving)); sb.add(box, new Error('another'))
  assert.strictEqual(box.kids.length, 0)
  sb.add(box, new Error(STAKE_WORDS.joinCoinsConfidential))
  assert.strictEqual(box.kids.length, 1)
  // Both places a join's error is said carry it.
  assert.match(html, /addWayOut\(\$\('delegErr'\), e\)/)
  assert.match(html, /say\(plainErr\(e\), true\); addWayOut\(status, e\);/)
})

// The pool card, drawn with what stake-records.js hands it.
function card () {
  const ids = {}
  for (const id of ['delegStatus', 'delegAlerts', 'delegNext', 'delegPoolRow', 'btnUndelegate', 'btnDelegate', 'delegPool', 'delegErr', 'delegSigner', 'poolList']) ids[id] = elem()
  ids.delegSigner.focus = () => {}
  let taken = [], withdrawn = [], key = 'k1'
  const calls = []
  const rejoin = html.slice(html.indexOf('const REJOIN_WORDS'), html.indexOf('\n', html.indexOf('const REJOIN_WORDS')) + 1)
  const src = 'var STAKING = { state: "none", row: 10 }, DELEG = null, POOLS = null; const STAKE_NOTICES = { key: null, list: [] };\n' + rejoin +
    fn('function renderDelegation(') + fn('function withdrawTakenNotices(') +
    '\nthis.render = renderDelegation; this.set = (s) => { STAKING = s; DELEG = s.record || null }; this.list = () => STAKE_NOTICES.list;'
  let kept = null
  const sb = run(src, {
    $: (id) => ids[id], el, STAKE_WORDS, poolName: (s) => 'Pool ' + s,
    stakeCtx: () => ({ stakerPublicKey: () => key }),
    stakeRecords: { takeNotice: () => { const t = taken; taken = []; return t }, takeWithdrawn: () => { const t = withdrawn; withdrawn = []; return t },
      BAD_POOL_KEY: 'Pick a pool above, or paste a pool’s key.' },
    renderStakingGate () {}, keptReading: () => kept, plainErr: (e) => e.message, addWayOut () {},
    wayOutButton: () => el('button', 'wayout', STAKE_WORDS.sendAllToSelf),
    reviewJoin: async (t) => calls.push(['join', t]), reviewMove: async (t) => calls.push(['move', t]), reviewLeave: async () => calls.push(['leave']),
    refreshDelegation: async () => calls.push(['reload']),
  })
  // The buttons a person sees, in the order they come: the row's own, then Move or Join, then Leave.
  const buttons = () => [...ids.delegNext.kids.filter((k) => k.tag === 'button').map((k) => k.textContent),
    ...(ids.btnDelegate.style.display !== 'none' ? [ids.btnDelegate.textContent] : []),
    ...(ids.btnUndelegate.style.display !== 'none' ? [ids.btnUndelegate.textContent] : [])]
  return {
    ids, sb, calls, buttons,
    keep (k) { kept = k },
    give (list) { taken = list },
    withdraw (list) { withdrawn = list },
    key (k) { key = k },
    lines () { return ids.delegAlerts.kids.map((k) => k.textContent) },
    click (label) { return ids.delegNext.kids.find((k) => k.textContent === label).onclick() },
  }
}

test('each row of R4 on the card: its words and its buttons, in the order the table gives', async () => {
  const W = STAKE_WORDS, c = card()
  const record = { txid: 'c', signer: 'P', atoms: 1n }
  const F = '03' + '22'.repeat(32), family = { signer: F, txids: ['r', 'p'] }
  const rows = [
    [{ state: 'unknown', row: 1 }, W.couldNotRead, [W.reload]],
    [{ state: 'waiting', row: 2, waiting: { kind: 'move', signer: 'Q' } }, W.stepHeld('move', 'Pool Q'), []],
    [{ state: 'leaving', row: 2, record, waiting: { kind: 'leave', signer: 'P' } }, W.stepHeld('leave', 'Pool P'), []],
    [{ state: 'in-pool', row: 3, record, waiting: { kind: 'move', signer: 'Q', unseen: true } }, W.stepUnseen('move') + ' ' + W.stepAgain, [W.moveAgain, W.leaveButton]],
    [{ state: 'in-pool', row: 3, record, waiting: { kind: 'leave', signer: 'P', unseen: true } }, W.stepUnseen('leave') + ' ' + W.stepAgain, [W.leaveAgain, W.moveButton]],
    [{ state: 'in-pool', row: 4, record }, W.inPoolRow('Pool P'), [W.moveButton, W.leaveButton]],
    [{ state: 'waiting', row: 5, waiting: { kind: 'join', signer: 'P' } }, W.joinHeld('Pool P'), []],
    [{ state: 'rejoin', row: 6, family }, W.joinLate, [W.joinAgain, W.chooseAnother, W.sendAllToSelf]],
    [{ state: 'rejoin', row: 7, family }, W.joinPaid, [W.joinAgain, W.chooseAnother, W.sendAllToSelf]],
    [{ state: 'rejoin', row: 8, family }, W.joinPayHeld, [W.joinAgain, W.chooseAnother, W.sendAllToSelf]],
    [{ state: 'rejoin', row: 9, family }, W.joinUnseen, [W.joinAgain, W.chooseAnother, W.sendAllToSelf]],
    [{ state: 'none', row: 10 }, W.notInPool, [W.joinButton]],
  ]
  for (const [S, words, buttons] of rows) {
    c.sb.set(S); c.sb.render()
    assert.deepStrictEqual([c.ids.delegStatus.textContent, c.buttons()], [words, buttons], `row ${S.row}`)
  }
  // The words are the rule's, exactly.
  assert.strictEqual(W.joinUnseen, 'The network has not shown this join. You can join again: only one of the two can go through.')
  assert.strictEqual(W.joinPaid, 'The payment for this join is in a block, the join itself is not. You can join again: only one of the two can go through.')
  assert.strictEqual(W.joinPayHeld, 'The payment for this join is waiting for a block, and the network has not shown the join itself. You can join again: only one of the two can go through.')
  assert.strictEqual(W.joinLate, 'This join was not included in time. You can join again.')
  assert.strictEqual(W.stepHeld('leave', 'Pool P'), 'Leaving Pool P: waiting for a block.')
  assert.strictEqual(W.stepUnseen('move') + ' ' + W.stepAgain, 'The network has not shown this move. You can do it again: only one can go through.')
  assert.strictEqual(W.earlierHeld, 'The network is already holding an earlier step from this wallet that uses these coins. This screen shows where you stand once it reaches a block.')
  // What each button does.
  c.sb.set(rows[8][0]); c.sb.render()
  await c.click(W.joinAgain)
  await c.click(W.chooseAnother)
  assert.deepStrictEqual(c.buttons(), [W.joinAgain, W.chooseAnother, W.sendAllToSelf, W.joinButton], 'another pool: the list\'s Join, once asked for')
  c.sb.set(rows[3][0]); c.sb.render(); await c.click(W.moveAgain)
  c.sb.set(rows[4][0]); c.sb.render(); await c.click(W.leaveAgain)
  c.sb.set(rows[0][0]); c.sb.render(); await c.click(W.reload)
  assert.deepStrictEqual(JSON.parse(JSON.stringify(c.calls)), [['join', F], ['move', 'Q'], ['leave'], ['reload']])
  // A family whose pool this device does not know (another device's join, R7): Join again joins the pool picked below.
  c.sb.set({ state: 'rejoin', row: 8, family: { signer: null, txids: [] } }); c.sb.render()
  c.ids.delegSigner.value = ''
  await c.click(W.joinAgain)
  assert.strictEqual(c.ids.delegErr.textContent, 'Pick a pool above, or paste a pool’s key.')
  c.ids.delegSigner.value = '02' + '11'.repeat(32)
  await c.click(W.joinAgain)
  assert.deepStrictEqual([...c.calls.at(-1)], ['join', '02' + '11'.repeat(32)])
})

test('the card says a send\'s answer while it holds, and each once-sentence once, for its own key, withdrawn when its ending is undone', () => {
  const W = STAKE_WORDS, c = card()
  c.sb.set({ state: 'rejoin', row: 9, family: { signer: 'P', txids: [] }, answer: W.notTaken('join', W.reasonSpent) }); c.sb.render()
  assert.deepStrictEqual(c.lines(), ['⚠ ' + W.notTaken('join', W.reasonSpent)])
  assert.strictEqual(W.notTaken('join', W.reasonSpent), 'The network did not take this join: a coin it spends is already spent, or not known to the network yet.')
  c.sb.set({ state: 'none', row: 10 })
  c.give([{ kind: 'used', txid: 'f1' }]); c.sb.render()
  c.give([{ kind: 'used', txid: 'f1' }]); c.sb.render()
  assert.deepStrictEqual(c.lines(), [W.joinUsed], 'once')
  c.sb.render()
  assert.deepStrictEqual(c.lines(), [W.joinUsed], 'kept for the page\'s life')
  c.give([{ kind: 'used', txid: 'f2' }]); c.sb.render()
  c.withdraw(['f1']); c.sb.render()
  assert.deepStrictEqual(c.lines(), [W.joinUsed], 'still said for the other family')
  c.withdraw(['f2']); c.sb.render()
  assert.deepStrictEqual(c.lines(), [], 'withdrawn with its last ending, taken from the store wherever it was put')
  c.give([{ kind: 'used', txid: 'f3' }]); c.sb.render()
  c.key('k2'); c.sb.render()
  assert.deepStrictEqual(c.lines(), [], 'another wallet opened on this page: none of these')
  c.give([{ kind: 'earlier', txid: null, ready: true }]); c.sb.set({ state: 'unknown', row: 1 }); c.sb.render()
  assert.deepStrictEqual(c.lines(), [], 'an earlier version\'s join: not while where the wallet stands is not read')
  c.sb.set({ state: 'none', row: 10 }); c.sb.render()
  assert.deepStrictEqual(c.lines(), [W.noticeEarlier])
  for (const w of [W.joinUsed, W.noticeEarlier, W.notTaken('join', W.reasonRule), W.earlierHeld])
    assert.doesNotMatch(w, /is (still )?(yours|in your balance)|counted in your balance|whatever (was|this page) paid/i, w)
})

test('a failed reading keeps the last one for the figure, for the same key only', async () => {
  let next, key = 'k1'
  const src = 'var STAKING = { state: "unknown" }, DELEG = null;\n' + fn('async function readStaking(') +
    '\nthis.readStaking = readStaking; this.get = () => STAKING;'
  const sb = run(src, { stakeCtx: () => ({ stakerPublicKey: () => key }), stakeRecords: { dropLegacyJoin () {}, stakingState: async () => ({ ...next }) } })
  const t0 = Date.now()
  next = { state: 'in-pool', row: 4, record: { txid: 'c', atoms: 1n } }; await sb.readStaking()
  assert.ok(sb.get().at >= t0, 'a reading made is dated')
  next = { state: 'unknown', row: 1 }; await sb.readStaking()
  assert.strictEqual(sb.get().at, undefined, 'one that failed is not')
  assert.strictEqual(sb.get().last.record.txid, 'c')
  await sb.readStaking()
  assert.strictEqual(sb.get().last.record.txid, 'c', 'through several failed readings')
  key = 'k2'; await sb.readStaking()
  assert.strictEqual(sb.get().last, undefined, 'another wallet\'s reading is not this one\'s')
})

test('History cannot touch a pool step: no Bump fee, Replace or Speed up, by hand or by itself; the row says where the step stands', async () => {
  const W = STAKE_WORDS
  const steps = new Map([['rec', 'record'], ['pay', 'payment'], ['lv', 'leave']])
  const rejoin = html.slice(html.indexOf('const REJOIN_WORDS'), html.indexOf('\n', html.indexOf('const REJOIN_WORDS')) + 1)
  const src = 'var STAKING = {};\n' + rejoin + fn('function refuseStakeTx(') + fn('function stakeRowWords(') +
    '\nthis.refuse = refuseStakeTx; this.words = stakeRowWords; this.set = (s) => { STAKING = s };'
  const sb = run(src, { stakeTxIds: () => steps, STAKE_WORDS, poolName: (s) => 'Pool ' + s })
  sb.set({ state: 'waiting', row: 5, waiting: { txid: 'rec', kind: 'join', signer: 'P' } })
  assert.throws(() => sb.refuse('rec'), (e) => e.message === W.joinHeld('Pool P'))
  assert.throws(() => sb.refuse('pay'), (e) => e.message === W.joinHeld('Pool P'), 'nor the payment the record spends')
  sb.refuse('other')
  // A waiting leave: Speed up (a child of the coin it returns), never a replacement.
  sb.refuse('lv', true)
  assert.throws(() => sb.refuse('lv'), (e) => e.message === W.leaveNoReplace)
  assert.throws(() => sb.refuse('rec', true), (e) => e.message === W.joinHeld('Pool P'), 'no child of a record')
  sb.set({ state: 'leaving', row: 2, record: { txid: 'c', leaving: 'lv' }, waiting: { kind: 'leave', signer: 'P' } })
  assert.strictEqual(sb.words('lv', 'leave'), W.stepHeld('leave', 'Pool P'))
  for (const [row, w] of [[6, W.joinLate], [7, W.joinPaid], [8, W.joinPayHeld], [9, W.joinUnseen]]) {
    sb.set({ state: 'rejoin', row, family: {} }); assert.strictEqual(sb.words('rec', 'record'), w)
  }
  sb.set({ state: 'in-pool', row: 3, waiting: { kind: 'move', unseen: true } })
  assert.strictEqual(sb.words('rec', 'record'), W.stepUnseen('move') + ' ' + W.stepAgain)
  sb.set({ state: 'unknown', row: 1 })
  assert.strictEqual(sb.words('rec'), W.rowStakeStep)
  assert.match(fn('function rbfDialog('), /refuseStakeTx\(txid\); stuck = stuckTx\(txid\);/)
  assert.match(fn('async function doRbf('), /refuseStakeTx\(txid\);/)
  assert.match(fn('function cpfpDialog('), /refuseStakeTx\(txid, true\); stuck = stuckTx\(txid\);/)
  assert.match(fn('async function doCpfp('), /refuseStakeTx\(parentTxid, true\);/)
  const row = fn('function renderHistory(')
  assert.ok(row.indexOf('stakeSteps.has(txid)') >= 0 && row.indexOf('stakeSteps.has(txid)') < row.indexOf("mk('Bump fee'"))
  const branch = row.slice(row.indexOf('stakeSteps.has(txid)'), row.indexOf("mk('Bump fee'"))
  assert.match(branch, /mid\.appendChild\(statusHelp\('sub unconf', stakeRowWords\(txid, stakeSteps\.get\(txid\)\)\)\)/, 'the row says where the step stands')
  assert.match(branch, /stakeSteps\.get\(txid\)==='leave'\)\{[^}]*cpfpDialog\(txid\)/, 'and offers Speed up for a waiting leave only')
  let asked = null
  const auto = run('var _seqSpeeding = false;\n' + fn('async function autoSpeedSeq(') + '\nthis.auto = autoSpeedSeq;', {
    devMode: () => false, wollet: { tip: () => ({ height: () => 10 }) }, signer: {}, txKinds: () => ({}), seqSpedBook: () => ({}),
    stakeTxIds: () => steps, dueNow: (_b, waiting) => { asked = waiting; return [] }, saveSeqSpedBook () {},
  })
  await auto.auto([{ txid: 'rec', type: 'outgoing', height: 0 }, { txid: 'pay', type: 'outgoing', height: 0 }, { txid: 'lv', type: 'incoming', height: 0 }, { txid: 'mine', type: 'outgoing', height: 0 }])
  assert.deepStrictEqual(asked, ['lv', 'mine'], 'a waiting leave is sped up by itself; a record and a payment are not')
})

// A join's review, up to the point where it is drawn.
function joinReview ({ scans, coins, where = () => null, moved = () => {}, need = null, held = [], ensure = null, state = { row: 10 } }) {
  const src = 'var _syncInFlight = null, _lastSyncOk = 0;\n' + fn('async function reviewJoin(') +
    '\nthis.reviewJoin = reviewJoin; this.setOk = (t) => { _lastSyncOk = t };'
  let sb, builds = 0
  const forgot = [], order = [], plans = []
  sb = run(src, {
    stakeCtx: () => ({}), STAKE_WORDS, $: () => elem(),
    forgetOwnTx: (t) => { forgot.push(t); order.push('forget ' + t) },
    sync: async () => { order.push('sync'); if (scans()) sb.setOk(Date.now() + 1) },
    stakeRecords: {
      STEP_WAITS: 'waits',
      stakingState: async () => state,
      keyCoinFor: async () => coins(),
      joinRecordAtoms: () => 100000n,
      joinCoinsShort: () => where(),
      // The kit's answer: the payment builds (the review is drawn), or `need` in all is missing.
      planJoin: async (_c, _t, o) => {
        builds++; plans.push(o)
        if (need != null && builds === 1) { const e = new Error('Insufficient funds: missing 5 units'); e.code = 'join-short'; e.need = need; throw e }
        throw new Error('the review is drawn')
      },
    },
    joinCoins: () => held, ensureOnChain: ensure || (async () => moved()), POLICY_HEX: 'aa', fmtAtoms: (a) => String(a),
  })
  sb.forgot = forgot; sb.order = order; sb.plans = plans
  return sb
}

test('a join again is planned from the family\'s coins: freed from the page\'s replay for its build and its signing alone, then put back', async () => {
  const fam = { id: 'r1', txids: ['r1', 'p1'], source: { payIns: [] } }
  const sb = joinReview({ scans: () => true, coins: () => { throw new Error('a join again picks no other coin') }, state: { row: 9, family: fam } })
  await assert.rejects(sb.reviewJoin('P'), /the review is drawn/)
  assert.deepStrictEqual([...sb.order], ['sync'], 'opening the review frees nothing: cancelling it leaves nothing to put back')
  assert.strictEqual(JSON.stringify(sb.plans[0]), JSON.stringify({ keyCoin: null, family: fam }))
  for (const row of [2, 3, 4, 5]) await assert.rejects(joinReview({ scans: () => true, coins: () => null, state: { row } }).reviewJoin('P'), /waits/)
  await assert.rejects(joinReview({ scans: () => true, coins: () => null, state: { row: 1 } }).reviewJoin('P'), (e) => e.message === STAKE_WORDS.couldNotRead)
  // The freeing itself: the family's sends leave the replay, a scan reads the explorer, the build
  // runs, and they come back, whether the build succeeded or not.
  const tx = (h) => ({ txid: () => ({ toString: () => h }) })
  const run1 = (fail) => {
    const log = []
    const ring = [{ hex: 'r1' }, { hex: 'other' }, { hex: 'p1' }]
    const sb2 = run(fn('async function withFamilyFreed(') + '\nthis.free = withFamilyFreed; this.ring = () => _ownTxRing;', {
      _ownTxRing: ring, Transaction: class { constructor (h) { return tx(h) } },
      client: { fullScan: async () => { log.push('scan'); return null } }, wollet: { applyUpdate () {} },
      reapplyOwnTxs: () => log.push('reapply ' + ring.map((e) => e.hex).join(',')) })
    return { sb2, log, go: () => sb2.free(['r1', 'p1'], async () => { log.push('build ' + ring.map((e) => e.hex).join(',')); if (fail) throw new Error('kit') ; return 'built' }) }
  }
  const ok = run1(false)
  assert.strictEqual(await ok.go(), 'built')
  assert.deepStrictEqual([...ok.log], ['scan', 'reapply other', 'build other', 'reapply r1,other,p1'],
    'the rest of the replay is applied again after the scan, before the build; the family put back in the order sent')
  const bad = run1(true)
  await assert.rejects(bad.go(), /kit/)
  assert.deepStrictEqual([...bad.log].pop(), 'reapply r1,other,p1', 'put back when the build fails too')
  assert.match(fn('async function planAuthorization('), /withWollet\(\(\) => withFamilyFreed\(opts\.free,/)
  assert.match(fn('async function signPlannedAuthorization('), /withWollet\(\(\) => withFamilyFreed\(plan\.free,/)
  assert.doesNotMatch(fn('async function reviewJoin('), /forgetOwnTx/)
})

test('a join\'s review opens only when the scan and the coin list both succeeded', async () => {
  const ok = () => true, fail = () => false
  await assert.rejects(joinReview({ scans: fail, coins: () => null }).reviewJoin('P'), (e) => e.message === STAKE_WORDS.coinsNotRead)
  await assert.rejects(joinReview({ scans: ok, coins: () => { throw new Error('unread') } }).reviewJoin('P'), (e) => e.message === STAKE_WORDS.coinsNotRead)
  await assert.rejects(joinReview({ scans: ok, coins: () => null }).reviewJoin('P'), /the review is drawn/)
})

test('the kit decides whether a join can be made: no fixed margin; when it cannot, the join says where the tSEQ is', async () => {
  const ok = () => true
  // The payment builds: the review opens, whatever any margin would have said.
  await assert.rejects(joinReview({ scans: ok, coins: () => null, where: () => 'short' }).reviewJoin('P'), /the review is drawn/)
  assert.doesNotMatch(fn('async function reviewJoin('), /feeMarginAtoms/)
  // It does not: where the rest is, from the kit's figure of what the join needs.
  await assert.rejects(joinReview({ scans: ok, coins: () => null, need: 101_000n, where: () => 'arriving' }).reviewJoin('P'), (e) => e.message === STAKE_WORDS.joinCoinsArriving)
  await assert.rejects(joinReview({ scans: ok, coins: () => null, need: 101_000n, where: () => 'confidential' }).reviewJoin('P'), (e) => e.message === STAKE_WORDS.joinCoinsConfidential)
  // Not on the chain at all: moved there first (default mode), then read again.
  let moves = 0, after = 'short'
  await assert.rejects(joinReview({ scans: ok, coins: () => null, need: 101_000n, where: () => after, moved: () => { moves++; after = 'arriving' } }).reviewJoin('P'),
    (e) => e.message === STAKE_WORDS.joinCoinsArriving)
  assert.strictEqual(moves, 1)
  // Where it cannot be moved there: one true sentence about a join, with the figure short.
  const notEnough = async () => { throw new Error('Not enough tSEQ: 0.0005 tSEQ short.') }
  await assert.rejects(joinReview({ scans: ok, coins: () => null, need: 101_000n, where: () => 'short', ensure: notEnough }).reviewJoin('P'),
    (e) => e.message === STAKE_WORDS.joinShort('0.0005'))
  // And where nothing was missing to move: the figure from what the wallet holds.
  await assert.rejects(joinReview({ scans: ok, coins: () => null, need: 101_000n, where: () => 'short', held: [{ asset: 'aa', atoms: 60_000n }, { asset: 'bb', atoms: 9n }] }).reviewJoin('P'),
    (e) => e.message === STAKE_WORDS.joinShort('41000'))
  // A coin at the staking address funds it: nothing is asked of the others.
  await assert.rejects(joinReview({ scans: ok, coins: () => ({ txid: 'k' }), where: () => 'arriving' }).reviewJoin('P'), /the review is drawn/)
  for (const w of [STAKE_WORDS.joinCoinsArriving, STAKE_WORDS.joinCoinsConfidential, STAKE_WORDS.joinShort('1')]) {
    assert.doesNotMatch(w, /[Ll]ower the amount|fee in another asset/)
  }
  assert.match(STAKE_WORDS.joinShort('0.0005'), /^Not enough tSEQ for this join and its fee: at least 0\.0005 tSEQ short\.$/)
  assert.match(STAKE_WORDS.joinCoinsConfidential, /Send all of your tSEQ to yourself, then try again once that payment is in a block\.$/)
  // No sentence promises a join: the build decides at the next try.
  for (const w of [STAKE_WORDS.joinCoinsArriving, STAKE_WORDS.joinCoinsConfidential]) {
    assert.doesNotMatch(w, /you can join|can be made/)
    assert.match(w, /try again once/)
  }
  assert.strictEqual(STAKE_WORDS.joinCoinsArriving, 'Some of the tSEQ this join needs is not in a block yet: try again once it is, in about a minute.')
})

test('the page\'s coin list throws when the wallet cannot list its staking coins, never answering "none"', async () => {
  const a = html.indexOf('    keyCoins: async () => {')
  const body = html.slice(a, html.indexOf('\n    },\n', a))
  assert.doesNotMatch(body, /catch/)
})

test('the note and notices go with the wallet: cleared when it is removed, and nothing read or said carries to another wallet opened on the page', () => {
  const a = html.indexOf("$('btnLock').onclick")
  const lock = html.slice(a, html.indexOf('};', a))
  assert.ok(lock.indexOf('stakeRecords.forgetStakeNotes(localStorage, signer.stakerPublicKey())') >= 0)
  assert.ok(lock.indexOf('forgetStakeNotes') < lock.indexOf('location.reload()'), 'before the page reloads')
  // A new wallet on the page: run as the page builds it.
  const src = 'var STAKING = { state: "in-pool", record: { atoms: 1n } }, DELEG = {}, signer, wollet; const STAKE_NOTICES = { key: "k1", list: [{ kind: "dropped", text: "x" }] };\n' +
    fn('function buildWollet(') + '\nthis.build = buildWollet; this.get = () => ({ STAKING, DELEG, STAKE_NOTICES });'
  const sb = run(src, {
    ELECTRUM_SEGWIT: 'e', network: {}, Signer: class { stakerPublicKey () { return 'k2' } wpkhSlip77Descriptor () { return 'd' } },
    Mnemonic: class {}, Wollet: class {}, btcInit () {}, stakingWollet: () => ({}),
  })
  sb.build('a phrase', 'bip39')
  const g = sb.get()
  assert.deepStrictEqual([g.STAKING.state, g.DELEG, g.STAKE_NOTICES.list.length, g.STAKE_NOTICES.key], ['unknown', null, 0, null])
})

test('the page\'s join payment hands the kit only confirmed, explicit tSEQ coins, the fewest that build it', async () => {
  // A wallet holding tSEQ coins, an issued asset and its token, a confidential tSEQ coin, and tSEQ not in a block yet.
  const coin = (txid, asset, value, height, explicit = true) => ({
    outpoint: () => ({ txid: () => ({ toString: () => txid }), vout: () => 0 }), height: () => height,
    unblinded: () => ({ asset: () => ({ toString: () => asset }), value: () => value, isExplicit: () => explicit }) })
  const T = 'aa', coins = [coin('t1', T, 30_000n, 5), coin('t2', T, 80_000n, 5), coin('t3', T, 60_000n, 6), coin('issued', 'bb', 1000n, 5),
    coin('token', 'bb', 1n, 5, false), coin('hidden', T, 9_000_000n, 5, false), coin('arriving', T, 5_000_000n, null)]
  const SR = await import('./stake-records.js')
  const pinned = []
  let handed = null
  const builder = { setWalletUtxos (o) { handed = o.map((x) => x.txid); return builder }, addRecordAuthorization () { return builder }, feeRate () { return builder },
    finish () { pinned.push(handed); if (handed.length < 2) throw new Error('Insufficient funds: missing 5 units'); return { outputs: () => [], inputs: () => [], toString: () => 'pset' } } }
  const src = fn('function joinCoins(') + fn('function buildPayment(') + fn('async function planAuthorization(') + '\nthis.plan = planAuthorization;'
  const sb = run(src, { spendableCoins: () => coins, stakeRecords: SR, network: { txBuilder: () => builder }, wollet: {},
    lwk: { OutPoint: class { constructor (s) { this.txid = s.split(':')[0] } } },
    withWollet: (f) => f(), withFamilyFreed: (t, f) => f(), policyFeeRate: () => 2000, POLICY_HEX: T })
  await sb.plan('k', 100740n)
  assert.strictEqual(JSON.stringify(pinned), JSON.stringify([['t2'], ['t2', 't3']]), 'largest first, one more at a time, until the kit can build it')
  assert.match(fn('async function signAuthorization('), /buildPayment\(pubkey, atoms\)/)
  // Another error from the kit is not taken for "add a coin".
  const other = { setWalletUtxos () { return other }, addRecordAuthorization () { return other }, feeRate () { return other }, finish () { throw new Error('bad network') } }
  const sb2 = run(src, { spendableCoins: () => coins, stakeRecords: SR, network: { txBuilder: () => other }, wollet: {},
    lwk: { OutPoint: class { constructor (s) { this.txid = s.split(':')[0] } } }, withWollet: (f) => f(), withFamilyFreed: (t, f) => f(), policyFeeRate: () => 2000, POLICY_HEX: T })
  await assert.rejects(sb2.plan('k', 100740n), /bad network/)
  // No coin it may spend: one build with none, and the kit's figure says what the join needs.
  const tried = []
  const none = { setWalletUtxos (o) { tried.push(o.length); return none }, addRecordAuthorization () { return none }, feeRate () { return none },
    finish () { throw new Error('Insufficient funds: missing 101254 units for asset aa') } }
  const sb3 = run(src, { spendableCoins: () => [coin('hidden', T, 9_000_000n, 5, false)], stakeRecords: SR, network: { txBuilder: () => none }, wollet: {},
    lwk: { OutPoint: class { constructor (s) { this.txid = s.split(':')[0] } } }, withWollet: (f) => f(), withFamilyFreed: (t, f) => f(), policyFeeRate: () => 2000, POLICY_HEX: T })
  await assert.rejects(sb3.plan('k', 100740n), (e) => e.code === 'join-short' && e.need === 101_254n)
  assert.strictEqual(JSON.stringify(tried), '[0]')
  // With coins: the figure counts every coin handed to it.
  const sb4 = run(src, { spendableCoins: () => [coin('t1', T, 30_000n, 5), coin('t2', T, 50_000n, 5)], stakeRecords: SR, network: { txBuilder: () => none }, wollet: {},
    lwk: { OutPoint: class { constructor (s) { this.txid = s.split(':')[0] } } }, withWollet: (f) => f(), withFamilyFreed: (t, f) => f(), policyFeeRate: () => 2000, POLICY_HEX: T })
  await assert.rejects(sb4.plan('k', 100740n), (e) => e.code === 'join-short' && e.need === 80_000n + 101_254n)
})

// History's words for a waiting transaction (whyWaiting), run on the page's code: a live note's in the
// Stake tab's words, whatever the explorer shows; any other in the present tense, never said over.
const whyOf = ({ noted = false, status = 404 } = {}) => run(fn('async function whyWaiting(') + '\nthis.why = whyWaiting;', {
  stakeNoteTxids: () => (noted ? ['n'] : []), stakeRowWords: () => 'the Stake tab’s words',
  ESPLORA: '', fetch: async () => ({ status, ok: status === 200, json: async () => ({}) }), waitReasons: () => ['waiting'], assetMeta: () => ({}),
})

test('a pool step a live note names is said in the Stake tab\'s words; any other is never said over from what the explorer does not show', async () => {
  assert.deepStrictEqual([...await whyOf({ noted: true }).why({ txid: 'n' })], ['the Stake tab’s words'])
  const absent = (await whyOf().why({ txid: 'x' }))[0]
  assert.doesNotMatch(absent, /no longer has it|will not confirm|spendable again|dropped/i, 'absence at the explorer is not a fact')
  assert.strictEqual(absent, 'The explorer does not show it right now.')
})

test('F3: a held join\'s transaction a live note names is said in the Stake tab\'s words; History has no verdict to say it over with', () => {
  const row = fn('function renderHistory(')
  assert.doesNotMatch(row, /sendVerdict|leftMempool|Dropped/)
  assert.match(row, /if\(!r\.height && stakeSteps\.has\(txid\)\)\{\s*mid\.appendChild\(statusHelp\('sub unconf', stakeRowWords\(txid, stakeSteps\.get\(txid\)\)\)\);/)
  return whyOf({ noted: true }).why({ txid: 'n' }).then((w) => assert.deepStrictEqual([...w], ['the Stake tab’s words']))
})

test('F5 and F6: the way out under the two-families refusal; R5\'s sentence for the way-out send itself, never for another', () => {
  const addWay = run(fn('function addWayOut(') + '\nthis.add = addWayOut;', { STAKE_WORDS, wayOutButton: () => ({ way: true }) })
  const box = { kids: [], appendChild (k) { this.kids.push(k) } }
  addWay.add(box, new Error(STAKE_WORDS.joinFamiliesApart))
  assert.strictEqual(box.kids.length, 1, 'the way-out button under it')
  const src = html.slice(html.indexOf('let _wayOutTo = null;'), html.indexOf('\n}\n', html.indexOf('function isWayOut(')) + 3) + '\nthis.isWayOut = isWayOut; this.set = (a) => { _wayOutTo = a };'
  const w = run(src, { POLICY_HEX: 'aa' })
  w.set('ert1qme')
  assert.strictEqual(w.isWayOut({ rows: [{ addr: 'ert1qme', hex: 'aa' }] }), true)
  assert.strictEqual(w.isWayOut({ rows: [{ addr: 'ert1qsomeoneelse', hex: 'aa' }] }), false, 'another send, opened within any time of the way out: not it')
  assert.strictEqual(w.isWayOut({ rows: [{ addr: 'ert1qme', hex: 'aa' }, { addr: 'x', hex: 'aa' }] }), false)
  assert.match(html, /const held = isWayOut\(review\) && stakeRecords\.answerClass\(e\)\.kind==='conflict';/)
  assert.doesNotMatch(html, /_wayOutAt|WAY_OUT_MS/)
})

test('stakeCtx().delegation derives origin from ESPLORA and never reads DEV_CHAIN.esplora', async () => {
  const SR = await import('./stake-records.js')
  const body = fn('function stakeCtx(')
  assert.doesNotMatch(body, /DEV_CHAIN\s*&&\s*DEV_CHAIN\.esplora|DEV_CHAIN\.esplora/)
  const fetched = []
  const mk = (ESPLORA, origin) => run(body + '\nthis.ctx = stakeCtx;', {
    lwk: {}, network: {}, delegMnemonic: () => '', signer: { stakerPublicKey: () => '02' + '11'.repeat(32) },
    btc: { p2wpkh: () => ({ script: new Uint8Array(22) }) },
    ESPLORA, DEV_CHAIN: { esplora: 'https://wrong.example/api', genesis: 'ab'.repeat(32) },
    location: { origin }, stakeRecords: SR,
    fetch: (url, opts) => { fetched.push({ url, opts }); return Promise.resolve({ ok: true, status: 200 }) },
    DELEG: null, STAKING: null, keptReading: () => null, broadcastSeqRaw () {}, signAuthorization () {},
    planAuthorization () {}, signPlannedAuthorization () {}, wollet: null, POLICY_HEX: '', stakeWalletTxs: () => [],
    ownUnconfirmed: () => () => false, _syncInFlight: null, sync () {}, refreshDelegation () {}, FEE_RATES_READ: true,
    tipHeight () {}, POS_RECORDS_V2_HEIGHT: 1, policyFeeRate () {}, feeRateFor () {}, policyRate () {},
    anchorHeightOf () {}, spendAnchorHeight () {}, UNBOND_ANCHOR_DEPTH: 2016, STAKE_AUTH_HEIGHT: null, STAKES: 'stakes', localStorage: {},
  })
  const ctrl = '02' + '11'.repeat(32)
  await mk('https://explorer.example/api', 'https://wallet.example').ctx().delegation(ctrl)
  assert.strictEqual(fetched.pop().url, `https://explorer.example/delegation/${ctrl}`)
  await mk('/api', 'https://sequentiatestnet.com').ctx().delegation(ctrl)
  assert.strictEqual(fetched.pop().url, `https://sequentiatestnet.com/delegation/${ctrl}`)

  const noWallet = run(body + '\nthis.ctx = stakeCtx;', {
    lwk: {}, network: {}, delegMnemonic: () => '', signer: null,
    btc: { p2wpkh: () => ({ script: new Uint8Array(22) }) },
    ESPLORA: '/api', DEV_CHAIN: null, location: { origin: 'https://wallet.example' }, stakeRecords: SR,
    fetch: () => Promise.resolve({ ok: true, status: 200 }),
    DELEG: null, STAKING: null, keptReading: () => null, broadcastSeqRaw () {}, signAuthorization () {},
    planAuthorization () {}, signPlannedAuthorization () {}, wollet: null, POLICY_HEX: '', stakeWalletTxs: () => [],
    ownUnconfirmed: () => () => false, _syncInFlight: null, sync () {}, refreshDelegation () {}, FEE_RATES_READ: true,
    tipHeight () {}, POS_RECORDS_V2_HEIGHT: 1, policyFeeRate () {}, feeRateFor () {}, policyRate () {},
    anchorHeightOf () {}, spendAnchorHeight () {}, UNBOND_ANCHOR_DEPTH: 2016, STAKE_AUTH_HEIGHT: null, STAKES: 'stakes', localStorage: {},
  }).ctx()
  assert.strictEqual(noWallet.stakerPublicKey(), null, 'stakerPublicKey returns null when signer is null')
  assert.strictEqual(noWallet.stakerScript(), null, 'stakerScript returns null when signer is null')
})

test('reviewLeave keeps Leave available when waitingRecords fails and displays an honest unchecked notice', async () => {
  const runLeave = async (waitingRecords) => {
    let modalArgs = null
    const card = { insertBefore () {} }
    const m = { querySelector: (q) => (q === '.card' ? card : null), remove () {} }
    const sb = run(fn('async function reviewLeave(') + '\nthis.reviewLeave = reviewLeave;', {
      stakeCtx: () => ({}),
      wollet: { address: () => ({ address: () => ({ toUnconfidential: () => ({ toString: () => 'ert1qme' }) }) }) },
      DELEG: { txid: 'a'.repeat(64), vout: 0, signer: '03be464a' + '00'.repeat(29), atoms: 100000n, confirmed: true },
      STAKE_WORDS,
      poolName: (s) => 'Pool ' + s.slice(0, 8),
      tSEQ: (n) => String(n),
      el,
      stakeReviewNote () {},
      modalRows: (args) => { modalArgs = args; return { m, ok: {}, st: {} } },
      stakeRecords: {
        waitingRecords,
        planLeave: () => ({ back: 99000n, fee: 1000n }),
      },
    })
    await sb.reviewLeave()
    return modalArgs
  }
  const failed = await runLeave(async () => { throw new Error('HTTP 500') })
  assert.ok(failed, 'Leave modal still opens when waitingRecords fails')
  assert.ok(STAKE_WORDS.leaveWaitingUnchecked, 'unchecked notice string exists in STAKE_WORDS')
  assert.deepStrictEqual(
    [...(failed.kv.find(([k]) => k === STAKE_WORDS.rowWaiting) || [])],
    [STAKE_WORDS.rowWaiting, STAKE_WORDS.leaveWaitingUnchecked],
    'Leave modal discloses that waiting joins from other devices could not be checked',
  )
  const empty = await runLeave(async () => [])
  assert.strictEqual(empty.kv.find(([k]) => k === STAKE_WORDS.rowWaiting), undefined, 'no notice when waitingRecords returns empty')
  const found = await runLeave(async () => [{ signer: '03be464a' + '11'.repeat(29) }])
  assert.deepStrictEqual(
    [...(found.kv.find(([k]) => k === STAKE_WORDS.rowWaiting) || [])],
    [STAKE_WORDS.rowWaiting, STAKE_WORDS.leaveWaiting('Pool 03be464a')],
  )
})

test('reviewLeave keeps Leave available with leaveWaitingUnchecked when 50 unconfirmed txs saturate waitingRecords', async () => {
  const SR = await import('./stake-records.js')
  const { explorerScriptHash } = await import('./explorer-script-hash.js')
  const pub = '02' + '11'.repeat(32)
  const spk = '0014' + 'ab'.repeat(20)
  const sh = await explorerScriptHash(spk)
  const saturatedPage = Array.from({ length: 50 }, (_, i) => ({
    txid: 'f' + i.toString(16).padStart(63, '0'),
    vin: [{ prevout: { scriptpubkey: '0014' + 'ee'.repeat(20) } }],
    vout: [{ scriptpubkey: spk, value: 1000 }],
    status: { confirmed: false },
  }))
  let modalArgs = null
  const card = { insertBefore () {} }
  const m = { querySelector: (q) => (q === '.card' ? card : null), remove () {} }
  const sb = run(fn('async function reviewLeave(') + '\nthis.reviewLeave = reviewLeave;', {
    stakeCtx: () => ({
      stakerPublicKey: () => pub,
      stakerScript: () => spk,
      esplora: async (path) => (path === `/scripthash/${sh}/txs`
        ? { ok: true, status: 200, json: async () => saturatedPage }
        : { ok: false, status: 404, json: async () => null }),
    }),
    wollet: { address: () => ({ address: () => ({ toUnconfidential: () => ({ toString: () => 'ert1qme' }) }) }) },
    DELEG: { txid: 'a'.repeat(64), vout: 0, signer: '03be464a' + '00'.repeat(29), atoms: 100000n, confirmed: true },
    STAKE_WORDS,
    poolName: (s) => 'Pool ' + s.slice(0, 8),
    tSEQ: (n) => String(n),
    el,
    stakeReviewNote () {},
    modalRows: (args) => { modalArgs = args; return { m, ok: {}, st: {} } },
    stakeRecords: {
      waitingRecords: SR.waitingRecords,
      planLeave: () => ({ back: 99000n, fee: 1000n }),
    },
  })
  await sb.reviewLeave()
  assert.ok(modalArgs, 'Leave modal stays open when waitingRecords hits 50-unconfirmed saturation')
  assert.deepStrictEqual(
    [...(modalArgs.kv.find(([k]) => k === STAKE_WORDS.rowWaiting) || [])],
    [STAKE_WORDS.rowWaiting, STAKE_WORDS.leaveWaitingUnchecked],
  )
})
