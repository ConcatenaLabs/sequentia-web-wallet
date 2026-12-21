// A payment in the tree has its Activity row from the moment it is asked, and the row says how it
// ended, a page closed meanwhile or not (#718). The page's own send, reopen and Activity functions
// (index.html), on a stand-in document and a stand-in leaf wallet.
import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { putPending, dropPending, loadPending, stageWriter, takePending, pendingSends, samePending, pendingEnds, noteEnd, markEndTold, sentNothing, PENDING_MOST_MS } from './pending-sends.js'
import { noteSent, noteAsked, noteEnded, dropAsked, orphanSends, unknownAddressPayments, findSent, instantLog, instantRows, addressPayments, setStages } from './instant-history.js'
import { DEFAULT_WORDS, offboardOutcome, offboardEnds, arrivalMinutes, settleWords } from './default-arca.js'
import { forbiddenIn } from './user-trade.js'

const html = readFileSync(new URL('./index.html', import.meta.url), 'utf8')
// A function of the page's module: from its first line to the closing brace at the line's start.
function fn (name) {
  const m = new RegExp('^(async )?function ' + name + '\\(', 'm').exec(html)
  assert.ok(m, name)
  const line = html.slice(m.index, html.indexOf('\n', m.index))
  if (line.endsWith('}')) return line
  return html.slice(m.index, html.indexOf('\n}\n', m.index) + 2)
}

const X = 'aa'.repeat(32)
function memStore () {
  const m = new Map()
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) }
}
function node (tag, cls, text) {
  const n = {
    tag, className: cls || '', children: [], dataset: {}, style: {}, own: text == null ? '' : String(text),
    classList: { add () {}, remove () {} },
    appendChild (c) { this.children.push(c); return c },
    insertBefore (c) { this.children.push(c); return c },
    querySelector (q) { return this.all().find((x) => q.startsWith('.') ? x.className.split(' ').includes(q.slice(1)) : x.tag === q.split('.')[0]) || null },
    all () { return this.children.flatMap((c) => [c, ...c.all()]) },
    remove () {},
    get textContent () { return this.own + this.children.map((c) => c.textContent).join(' ') },
    set textContent (v) { this.own = String(v); this.children = [] },
    set innerHTML (v) { this.own = String(v); this.children = [] },
  }
  return n
}
const refusal = (message, kind = 'refused') => Object.assign(new Error(message), { kind })
// A library call that never answers: the page closes while it is asked.
const never = () => new Promise(() => {})
const tick = () => new Promise((resolve) => setTimeout(resolve, 5))

// The leaf wallet as the page sees it: `send` and `offboard` are what the test makes them.
function wallet ({ send = async () => ({}), offboard = async () => ({ offboard: 'p1' }), offboards = [] } = {}) {
  const lib = { send, offboard, offboards, sends: 0, offboarded: 0 }
  lib.api = {
    leafAtoms: () => 10_000_000n, info: () => null, holdReads () {}, releasing: () => null,
    settleMinutes: () => 5, roundInterval: () => 60, blockSeconds: () => 60, unlockSeconds: () => null,
    sendQuote: async () => ({ fee: '10' }), offboardQuote: async () => ({ fee: { asset: X, amount: '300' } }),
    payCode: async (to, atoms, asset, stage) => { await stage('asking'); lib.sends++; return lib.send(stage) },
    offboard: async (args, stage) => { await stage('asking'); lib.offboarded++; return lib.offboard(stage) },
    own: async () => lib.offboards, isOpen: () => true, personBusy: () => false, syncNow: async () => {},
  }
  return lib
}

// One load of the page over `store` (what a reload keeps), with the wallet `tag()` names.
function load (store, lib, tag = () => 'a') {
  const modals = []
  const deps = {
    leavesApi: lib.api, localStorage: store, walletTag: tag,
    putPending, dropPending, loadPending, stageWriter, takePending, pendingSends, samePending, noteEnd, markEndTold, sentNothing,
    noteSent, noteAsked, noteEnded, dropAsked, orphanSends, unknownAddressPayments, findSent, instantLog, instantRows, addressPayments, setStages,
    DEFAULT_WORDS, offboardOutcome, offboardEnds, arrivalMinutes, settleWords,
    minimumPaymentRefusal: () => null, devMode: () => false, onItsWay: () => 0n, settlesFirst: () => false,
    shortWords: (e) => e.message, prettyErr: (e) => e.message, sendableNow: () => null, settleLine: () => '', settleAhead: () => '', waitFor: () => '',
    assetMeta: () => ({ ticker: 'XT', precision: 8 }), parseAtoms: (s, p) => BigInt(Math.round(Number(s) * 10 ** p)),
    fmtAtoms: (a, p) => (Number(a) / 10 ** p).toFixed(p).replace(/\.?0+$/, ''), feeValueStr: () => '', esc: String,
    el: node, statusHelp: (cls, text) => node('div', cls, text), statusInto: (d, t) => d.appendChild(node('span', '', t)),
    whenText: () => 'today', histAmounts: () => node('div'), tagRow: () => {}, userTrade: null, lnToArk: null, _arrivingWhen: new Map(),
    arkMovementRows: () => [],
    modalRows: () => {
      const m = node('div'); const c = m.appendChild(node('div', 'card')); c.appendChild(node('div', 'row'))
      const ok = node('button'), st = node('div')
      modals.push({ m, ok, st })
      return { m, ok, st }
    },
    renderBalance: () => {}, renderHistory: () => {}, markTold: () => {}, offboardNewsText: () => '',
    // No countdown of a review outlives its test.
    setInterval: () => 0, clearInterval: () => {},
    OFFBOARD_FOLLOW_MS: 0, document: { body: { contains: () => false }, createTextNode: (t) => node('text', '', t) }, performance: { now: () => Date.now() },
  }
  const names = ['sendStage', 'sendEnded', 'sendRow', 'sendNotMade', 'offboardIds', 'sameOnItsWay', 'treeSendReview', 'offboardReview',
    'resumeSends', 'followAddressPayments', 'instantHistoryRows', 'btcArkHistKey', 'btcArkHistoryRows', 'instantItem']
  const src = 'const _sendsResumed = new Set(), _livePendingIds = new Map(); let _offboardFollowing = null;\n' +
    names.map(fn).join('\n') + '\nreturn { ' + names.join(', ') + ' };'
  const page = new Function(...Object.keys(deps), src)(...Object.values(deps))
  // What Activity draws, one string a row.
  page.activity = () => page.instantHistoryRows().map((r) => page.instantItem(r).textContent)
  page.modals = modals
  page.send = async (to = 'request') => { await page.treeSendReview({ asset: X, amtS: '0.01', addr: to }, () => {}); return modals.at(-1) }
  page.sendToAddress = async (address = 'tb1qdest') => { await page.offboardReview({ asset: X, amtS: '0.01', addr: address }, () => {}); return modals.at(-1) }
  page.reopen = async () => { await page.resumeSends(); await tick() }
  return page
}

// Activity is one row, reading `words`.
function oneRow (page, ...words) {
  const rows = page.activity()
  assert.equal(rows.length, 1, JSON.stringify(rows))
  for (const w of words) assert.ok(rows[0].includes(w), `${w} in ${rows[0]}`)
  return rows[0]
}

test('a payment to a receive code is an Activity row from the moment it is asked, and that row becomes Sent', async () => {
  const store = memStore()
  let answer
  const lib = wallet({ send: () => new Promise((resolve) => { answer = resolve }) })
  const page = load(store, lib)
  const m = await page.send()
  const sending = m.ok.onclick()
  await tick()
  oneRow(page, DEFAULT_WORDS.rowSending, 'Pending')
  // The same payment reviewed again warns, and the row it points at is there.
  const again = await page.send()
  assert.ok(again.m.textContent.includes(DEFAULT_WORDS.sameOnItsWay))
  oneRow(page, DEFAULT_WORDS.rowSending)
  answer({})
  await sending
  const row = oneRow(page, 'Sent')
  assert.ok(!row.includes('Pending'), row)
  assert.deepEqual(pendingSends(store, 'a'), [])
})

test('closed while the library was asked: the row stays, and says it may have been sent', async () => {
  const store = memStore()
  const first = load(store, wallet({ send: never }))
  const m = await first.send()
  m.ok.onclick()
  await tick()
  const lib = wallet()
  const page = load(store, lib)
  await page.reopen()
  assert.equal(lib.sends, 0, 'never asked again')
  const row = oneRow(page, DEFAULT_WORDS.rowMaybeSent, DEFAULT_WORDS.rowMaybeSentSub)
  assert.ok(!row.includes('Pending'), row)
  assert.deepEqual(pendingEnds(store, 'a').map((e) => e.why), ['unknown'], 'Balance points at Activity, which holds the row')
  await load(store, lib).reopen()
  oneRow(page, DEFAULT_WORDS.rowMaybeSent)
})

test('closed while it waited: made at the next open, one row, Sent', async () => {
  const store = memStore()
  const first = load(store, wallet({ send: async (stage) => { await stage('waiting'); return never() } }))
  ;(await first.send()).ok.onclick()
  await tick()
  const lib = wallet()
  const page = load(store, lib)
  oneRow(page, DEFAULT_WORDS.rowSending)
  await page.reopen()
  assert.equal(lib.sends, 1)
  const row = oneRow(page, 'Sent')
  assert.ok(!row.includes('Pending'), row)
})

test('closed while it waited, refused or lapsed at the next open: one row, Not sent', async () => {
  for (const end of ['refused', 'lapsed']) {
    const store = memStore()
    const at = end === 'lapsed' ? Date.now() - PENDING_MOST_MS - 1000 : Date.now()
    await putPending(store, 'a', { id: 'w', kind: 'code', asset: X, atoms: '1000000', to: 'request', at, state: 'waiting' })
    const page = load(store, wallet({ send: async () => { throw refusal('no') } }))
    await page.reopen()
    oneRow(page, DEFAULT_WORDS.rowNotMade, DEFAULT_WORDS.rowNotMadeSub)
    assert.deepEqual(pendingEnds(store, 'a').map((e) => e.why), [end === 'lapsed' ? 'lapsed' : 'refused'])
  }
})

test('no answer is not a refusal: the row and Balance say it may have gone', async () => {
  const store = memStore()
  await putPending(store, 'a', { id: 'w', kind: 'code', asset: X, atoms: '1000000', to: 'request', at: Date.now(), state: 'waiting' })
  const page = load(store, wallet({ send: async () => { throw refusal('the server did not answer', 'unreachable') } }))
  await page.reopen()
  oneRow(page, DEFAULT_WORDS.rowMaybeSent)
  assert.deepEqual(pendingEnds(store, 'a').map((e) => e.why), ['unknown'])
})

test('one asked long ago and never answered is not said to have lapsed unsent', async () => {
  const store = memStore()
  await putPending(store, 'a', { id: 'old', kind: 'code', asset: X, atoms: '1000000', to: 'request', at: Date.now() - PENDING_MOST_MS - 1000, state: 'asking' })
  const page = load(store, wallet())
  await page.reopen()
  oneRow(page, DEFAULT_WORDS.rowMaybeSent)
  assert.deepEqual(pendingEnds(store, 'a').map((e) => e.why), ['unknown'])
})

test('closed after the row said Sent and before the record was dropped: still one Sent row, and nothing more said', async () => {
  const store = memStore()
  await putPending(store, 'a', { id: 'w', kind: 'code', asset: X, atoms: '1000000', to: 'request', at: Date.now(), state: 'asking' })
  noteAsked(store, 'a', { pay: 'w', asset: X, atoms: '1000000' })
  noteSent(store, 'a', { asset: X, atoms: '1000000', pay: 'w' })
  const page = load(store, wallet())
  await page.reopen()
  oneRow(page, 'Sent')
  assert.deepEqual(pendingEnds(store, 'a'), [])
})

test('a refusal on the open page leaves one row, Not sent; a row whose record is gone is not left Sending', async () => {
  const store = memStore()
  const page = load(store, wallet({ send: async () => { throw refusal('no') } }))
  await (await page.send()).ok.onclick()
  oneRow(page, DEFAULT_WORDS.rowNotMade)
  const other = memStore()
  noteAsked(other, 'a', { pay: 'gone', asset: X, atoms: '1000000' })
  const next = load(other, wallet())
  await next.reopen()
  oneRow(next, DEFAULT_WORDS.rowMaybeSent)
})

test('a payment to an address closed while asked is found in the wallet\'s own record of them', async () => {
  for (const [state, head] of [['paid', 'Sent'], ['waiting', 'Sent'], ['not_made', DEFAULT_WORDS.rowNotMade]]) {
    const store = memStore()
    const old = { offboard: 'old', asset: X, amount: '1000000', address: 'tb1qdest', state: 'paid' }
    const first = load(store, wallet({ offboard: never, offboards: [old] }))
    ;(await first.sendToAddress()).ok.onclick()
    await tick()
    oneRow(first, DEFAULT_WORDS.rowSending)
    // Before the library lists it, it may have gone; an earlier payment of the same is not it.
    const lib = wallet({ offboards: [old] })
    const page = load(store, lib)
    await page.reopen()
    oneRow(page, DEFAULT_WORDS.rowMaybeSent)
    lib.offboards = [old, { ...old, offboard: 'new', state }]
    await page.followAddressPayments()
    const row = oneRow(page, head)
    assert.equal(row.includes('Pending'), state === 'waiting', row)
    assert.equal(lib.offboarded, 0)
    assert.deepEqual(pendingEnds(store, 'a'), [], 'no longer one that may have gone')
  }
})

test('a payment to an address made on the open page is one row, and so is one resumed', async () => {
  const store = memStore()
  const page = load(store, wallet())
  await (await page.sendToAddress()).ok.onclick()
  oneRow(page, 'Sent', 'Pending')
  const other = memStore()
  await putPending(other, 'a', { id: 'w', kind: 'address', asset: X, atoms: '1000000', to: 'tb1qdest', at: Date.now(), state: 'waiting' })
  const lib = wallet()
  const next = load(other, lib)
  await next.reopen()
  assert.equal(lib.offboarded, 1)
  oneRow(next, 'Sent', 'Pending')
})

test('the library answering that it is already on its way adds no second row', async () => {
  const store = memStore()
  noteSent(store, 'a', { asset: X, atoms: '1000000', later: true, offboard: 'p1', address: 'tb1qdest' })
  const page = load(store, wallet({ offboard: async () => ({ offboard: 'p1', already: true }) }))
  await (await page.sendToAddress()).ok.onclick()
  oneRow(page, 'Sent')
})

test('wallet A\'s payment never shows in wallet B, switched while it waits or reopened after', async () => {
  const store = memStore()
  let tag = 'a', answer
  const page = load(store, wallet({ send: () => new Promise((resolve) => { answer = resolve }) }), () => tag)
  const sending = (await page.send()).ok.onclick()
  await tick()
  tag = 'b'
  assert.deepEqual(page.activity(), [])
  answer({})
  await sending
  assert.deepEqual(page.activity(), [], 'its end is filed under the wallet that asked')
  assert.deepEqual(instantLog(store, 'b'), [])
  tag = 'a'
  oneRow(page, 'Sent')

  const closed = memStore()
  await putPending(closed, 'a', { id: 'w', kind: 'code', asset: X, atoms: '1000000', to: 'request', at: Date.now(), state: 'asking' })
  const b = load(closed, wallet(), () => 'b')
  await b.reopen()
  assert.deepEqual(b.activity(), [])
  const a = load(closed, wallet())
  await a.reopen()
  oneRow(a, DEFAULT_WORDS.rowMaybeSent)
})

test('the same payment being sent now is not taken for the one whose end was not seen', () => {
  const store = memStore(), pay = { asset: X, atoms: '1000000', address: 'tb1qdest', before: [] }
  noteAsked(store, 'a', { pay: 'old', ...pay })
  noteEnded(store, 'a', 'old', 'unknown')
  noteAsked(store, 'a', { pay: 'now', ...pay })
  const listed = [{ offboard: 'n', asset: X, amount: '1000000', address: 'tb1qdest', state: 'waiting' }]
  assert.deepEqual(findSent(store, 'a', listed), [])
  noteSent(store, 'a', { asset: X, atoms: '1000000', later: true, offboard: 'n', address: 'tb1qdest', pay: 'now' })
  assert.deepEqual(findSent(store, 'a', listed), [])
  assert.deepEqual(instantLog(store, 'a').map((r) => [r.pay, r.stage]), [['old', 'unknown'], ['now', 'pending']])
  assert.equal(unknownAddressPayments(store, 'a').length, 1)
  assert.equal(unknownAddressPayments(store, 'a', Date.now() + 2 * 86_400_000).length, 0, 'looked for for a day')
})

test('the new words are plain', () => {
  for (const w of [DEFAULT_WORDS.rowMaybeSent, DEFAULT_WORDS.rowMaybeSentSub]) assert.deepEqual(forbiddenIn(w), [], w)
})
