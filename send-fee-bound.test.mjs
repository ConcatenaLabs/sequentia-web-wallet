// A payment to a receive code is signed only within the fee its ticket showed (#750): the library's
// `send` takes the bound (`max_fee`) from the page, moved in first or not, a page closed or not.
import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { mountLeaves, sendArgs, plainRefusal, FEE_OVER_WORDS, QUOTE_CHANGED_WORDS, JOINED_KEY } from './leaves.js'
import { putPending, dropPending, loadPending, stageWriter, takePending, pendingSends, samePending, noteEnd, markEndTold, sentNothing, pendingEnds } from './pending-sends.js'
import { noteSent, noteAsked, noteEnded, dropAsked, orphanSends, unknownAddressPayments, findSent, instantLog, addressPayments, setStages } from './instant-history.js'
import { DEFAULT_WORDS, settleWords } from './default-arca.js'
import { forbiddenIn } from './user-trade.js'

const X = 'ab'.repeat(32)
function memStore () {
  const m = new Map()
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) }
}
const tick = () => new Promise((resolve) => setTimeout(resolve, 5))
const overWords = (fee, most) => `refused: the payment's fee is ${fee} of asset ${X}, above the ${most} allowed; no payment is signed`

// The library's worker, asked for a payment whose fee is `fee` atoms: refused above `max_fee`, in
// the library's words, and nothing paid.
function worker (asked, fee) {
  const w = {}
  w.postMessage = (m) => {
    const answer = (data) => Promise.resolve().then(() => w.onmessage({ data: { id: m.id, ...data } }))
    const reply = (value) => answer({ ok: true, value })
    if (m.op === 'exists') return reply(true)
    if (m.op === 'open') return reply({})
    const c = m.args.command, args = m.args.args || {}
    asked.push({ c, args })
    if (c === 'send' && args.max_fee != null && BigInt(fee) > BigInt(args.max_fee)) {
      return answer({ ok: false, error: { kind: 'refused', message: overWords(fee, args.max_fee) } })
    }
    const result = c === 'balance' ? { arca: {} } : c === 'schedule' ? { now: 1 }
      : c === 'send' ? { route: 'leaf', fee: String(fee) } : (c === 'info' || c === 'sync' || c === 'care' || c === 'mailbox') ? {} : []
    reply({ result, start: {} })
  }
  return w
}
async function mounted (t, fee = 10) {
  const store = memStore()
  store.setItem(JOINED_KEY + '.t', '1')
  const asked = []
  const api = mountLeaves({ makeWorker: () => worker(asked, fee), store, walletTag: () => 't', mnemonic: () => 'abandon', el: () => ({}), now: () => 1, tickMs: 3_600_000 }, null, null)
  t.after(() => api.stop())
  await api.start()
  asked.length = 0
  return { api, sends: () => asked.filter((a) => a.c === 'send').map((a) => a.args) }
}

test('payCode gives the library the bound and the quote it is given, and neither when it has none', async (t) => {
  const { api, sends } = await mounted(t, 0)
  const plain = { request: 'code', amount: '5', asset: X }
  const shown = { route: 'leaf', fee: '0' }
  for (const [opts, want] of [
    [undefined, plain], [null, plain], [{}, plain], [{ maxFee: null, shown: null }, plain], [{ maxFee: undefined }, plain],
    [{ maxFee: 0n }, { ...plain, max_fee: '0' }], [{ maxFee: 0 }, { ...plain, max_fee: '0' }], [{ maxFee: '16000' }, { ...plain, max_fee: '16000' }],
    [{ shown }, { ...plain, shown }], [{ shown, maxFee: 7n }, { ...plain, shown, max_fee: '7' }],
  ]) {
    await api.payCode('code', 5n, X, null, opts)
    assert.deepEqual(sends().at(-1), want)
  }
})

test('a bound that is no count of atoms is refused before the library is asked, never sent empty', async (t) => {
  const { api, sends } = await mounted(t)
  for (const maxFee of ['', '  ', -1n, 1.5, 'much', NaN]) {
    assert.throws(() => api.payCode('code', 5n, X, null, { maxFee }), (e) => e.kind === 'parse', String(maxFee))
    assert.throws(() => sendArgs('code', 5n, X, { maxFee }), (e) => e.kind === 'parse')
  }
  assert.deepEqual(sends(), [])
})

test('a fee above the bound pays nothing, is asked once and is said plainly', async (t) => {
  const { api, sends } = await mounted(t, 300)
  await assert.rejects(api.payCode('code', 5n, X, null, { maxFee: 299n }),
    (e) => e.message === FEE_OVER_WORDS && e.code === 'fee_over' && e.kind === 'refused' && sentNothing(e))
  assert.equal(sends().length, 1)
  await api.payCode('code', 5n, X, null, { maxFee: 300n })
  assert.equal(sends().length, 2)
})

test('the library\'s refusals of a payment off what was shown are said plainly', () => {
  const said = (message) => plainRefusal({ kind: 'refused', message })
  for (const k of ['route', 'asset', 'value', 'fee', 'inputs', 'change', 'to']) {
    const e = said(`refused: the payment's ${k} changed since it was shown: it is now "1"; no payment is signed`)
    assert.equal(e.message, QUOTE_CHANGED_WORDS)
    assert.equal(e.code, 'quote_changed')
  }
  assert.equal(said(overWords(2, 1)).message, FEE_OVER_WORDS)
  for (const words of [FEE_OVER_WORDS, QUOTE_CHANGED_WORDS, DEFAULT_WORDS.feeRose]) assert.deepEqual(forbiddenIn(words), [], words)
})

// ---- the page's own review and reopen (index.html), on a stand-in document and leaf wallet ----

const html = readFileSync(new URL('./index.html', import.meta.url), 'utf8')
function fn (name) {
  const m = new RegExp('^(async )?function ' + name + '\\(', 'm').exec(html)
  assert.ok(m, name)
  const line = html.slice(m.index, html.indexOf('\n', m.index))
  if (line.endsWith('}')) return line
  return html.slice(m.index, html.indexOf('\n}\n', m.index) + 2)
}
function node (tag, cls, text) {
  return {
    tag, className: cls || '', children: [], textContent: text == null ? '' : String(text), classList: { add () {}, remove () {} },
    set innerHTML (v) { this.textContent = String(v) },
    appendChild (c) { this.children.push(c); return c },
    insertBefore (c) { this.children.push(c); return c },
    querySelector () { return null },
    remove () { this.removed = true },
  }
}
const BOUND = 16_000n

// `quoted`: the fee `send_quote` answers; `moved`: the moves' fees; `refuse`: what `payCode` throws;
// `closing`: what `send_quote` throws instead, for a payment that closes a channel.
function page ({ quoted = 10n, moved = 300n, refuse = null, closing = null, store = memStore() } = {}) {
  const lib = { paid: [], quoted, moved, refuse }
  const modals = []
  const leavesApi = {
    leafAtoms: () => 10_000_000n, info: () => null, holdReads () {}, releasing: () => null,
    sendQuote: async () => { if (closing) throw closing; return { route: 'leaf', fee: String(lib.quoted) } },
    bringIn: async () => ({ boarded: true }), movedFees: () => lib.moved,
    payCode: async (to, atoms, asset, stage, opts) => {
      await stage('asking')
      lib.paid.push(opts)
      const e = lib.refuse; lib.refuse = null
      if (e) throw e
    },
  }
  const deps = {
    leavesApi, localStorage: store, walletTag: () => 'a',
    putPending, dropPending, loadPending, stageWriter, takePending, pendingSends, samePending, noteEnd, markEndTold, sentNothing,
    noteSent, noteAsked, noteEnded, dropAsked, orphanSends, unknownAddressPayments, findSent, instantLog, addressPayments, setStages,
    DEFAULT_WORDS, settleWords,
    minimumPaymentRefusal: () => null, devMode: () => false, onItsWay: () => 0n, settlesFirst: () => false,
    chainMovable: () => 1_000_000n, bringMargin: () => BOUND, bringWait: () => 5, bringWant: (h, a) => a, bringMinutes: () => 5,
    shortWords: (e) => e.message, sendableNow: () => null, settleLine: () => '', settleAhead: () => '', waitFor: () => '',
    assetMeta: () => ({ ticker: 'XT', precision: 8 }), parseAtoms: (s, p) => BigInt(Math.round(Number(s) * 10 ** p)),
    fmtAtoms: (a, p) => (Number(a) / 10 ** p).toFixed(p).replace(/\.?0+$/, ''), feeValueStr: () => '', esc: String, el: node,
    modalRows: () => {
      const m = node('div'); const c = m.appendChild(node('div', 'card')); c.appendChild(node('div', 'row'))
      m.querySelector = (q) => (q === '.card' ? c : null)
      const ok = node('button'), st = node('div')
      modals.push({ m, ok, st, said: () => c.children.map((x) => x.textContent) })
      return { m, ok, st }
    },
    renderBalance: () => {}, renderHistory: () => {}, followAddressPayments: async () => {}, setInterval: () => 0, clearInterval: () => {},
    performance: { now: () => Date.now() },
  }
  const names = ['afterClose', 'movedInWithin', 'sendPaused', 'sendStage', 'sendEnded', 'sendRow', 'sendNotMade', 'sameOnItsWay', 'treeSendReview', 'resumeSends']
  const src = 'const _sendsResumed = new Set(), _livePendingIds = new Map();\n' + names.map(fn).join('\n') + '\nreturn { ' + names.join(', ') + ' };'
  const p = new Function(...Object.keys(deps), src)(...Object.values(deps))
  p.send = async (bringIn) => {
    await p.treeSendReview({ asset: X, amtS: '0.01', addr: 'request', bringIn }, () => {})
    const modal = modals.at(-1)
    await modal.ok.onclick()
    return modal
  }
  return { ...p, lib, modals, store }
}

test('a quoted payment is held to the fee its review showed', async () => {
  for (const fee of [10n, 0n]) {
    const p = page({ quoted: fee })
    await p.send(false)
    assert.deepEqual(p.lib.paid, [{ maxFee: String(fee) }])
  }
})

test('a payment moved in first is held to what its bound leaves after the move\'s fee', async () => {
  for (const [moved, quoted] of [[300n, 10n], [300n, BOUND - 300n], [BOUND, 0n]]) {
    const p = page({ moved, quoted })
    await p.send(true)
    assert.deepEqual(p.lib.paid, [{ maxFee: String(BOUND - moved) }])
  }
})

test('a quote past the bound once moved in pays nothing and shows the payment again', async () => {
  const p = page({ moved: 300n, quoted: BOUND - 299n })
  await p.send(true)
  assert.deepEqual(p.lib.paid, [])
  assert.equal(p.modals.length, 2)
  assert.ok(p.modals[1].said().includes(DEFAULT_WORDS.feeMoved))
})

test('a fee that rises between the quote and the send pays nothing and shows the payment again', async () => {
  for (const [bringIn, words] of [[false, DEFAULT_WORDS.feeRose], [true, DEFAULT_WORDS.feeMoved]]) {
    const p = page({ refuse: plainRefusal({ kind: 'refused', message: overWords(20, 10) }) })
    const first = await p.send(bringIn)
    assert.equal(p.lib.paid.length, 1, 'asked once, not again by itself')
    assert.equal(p.modals.length, 2)
    assert.ok(first.m.removed)
    assert.ok(p.modals[1].said().includes(words), p.modals[1].said().join(' | '))
    assert.deepEqual(pendingSends(p.store, 'a'), [])
    assert.deepEqual(instantLog(p.store, 'a'), [], 'no row for a payment that was not sent')
    // Confirmed again, it is held to the fee now shown.
    p.lib.quoted = 20n
    await p.modals[1].ok.onclick()
    assert.equal(p.lib.paid.length, 2)
  }
})

test('a payment made after the page was closed keeps the bound written down', async () => {
  const rec = { id: 'code-1', kind: 'code', asset: X, atoms: '1000000', to: 'request', wallet: 'a' }
  for (const [kept, want] of [
    [{ state: 'waiting', maxFee: '10' }, '10'],
    [{ state: 'waiting', bound: String(BOUND), maxFee: '15000' }, '15000'],
    [{ state: 'moving', bound: String(BOUND) }, String(BOUND - 300n)],
    [{ state: 'waiting', bound: String(BOUND) }, BOUND - 300n],
    [{ state: 'waiting', bound: '300' }, 0n],
    [{ state: 'waiting' }, undefined],
  ]) {
    const p = page()
    await putPending(p.store, 'a', { ...rec, ...kept, at: Date.now() })
    await p.resumeSends(); await tick()
    assert.deepEqual(p.lib.paid, [{ maxFee: want }], JSON.stringify(kept))
  }
})

test('a payment made after the page was closed is not asked when its bound is passed or unreadable', async () => {
  const rec = { id: 'code-3', kind: 'code', asset: X, atoms: '1000000', to: 'request', wallet: 'a' }
  for (const kept of [
    { state: 'waiting', bound: '200' },
    { state: 'waiting', bound: '299' },
    { state: 'waiting', bound: 'much' },
    { state: 'waiting', bound: '' },
    { state: 'waiting', bound: '-1' },
    { state: 'waiting', maxFee: 'much' },
    { state: 'waiting', maxFee: '' },
    { state: 'waiting', maxFee: '1.5' },
    { state: 'waiting', bound: 'much', maxFee: '10' },
    { state: 'moving', bound: 'much' },
    { state: 'moving', bound: '0x4000' },
  ]) {
    const p = page({ moved: 300n })
    await putPending(p.store, 'a', { ...rec, ...kept, at: Date.now() })
    await p.resumeSends(); await tick()
    const said = JSON.stringify(kept)
    assert.deepEqual(p.lib.paid, [], said)
    assert.deepEqual(pendingEnds(p.store, 'a').map((e) => e.why), ['refused'], said)
    assert.deepEqual(pendingSends(p.store, 'a'), [], said)
    // Opened again, it is neither asked nor said a second time.
    await p.resumeSends(); await tick()
    assert.deepEqual(p.lib.paid, [], said)
    assert.equal(pendingEnds(p.store, 'a').length, 1, said)
  }
})

test('a payment that closes a channel is held to the fee its review showed, none included', async () => {
  for (const fee of ['25', '0']) {
    const p = page({ closing: { kind: 'in_channel', message: 'in a channel', most: '1000000', fee } })
    await p.send(false)
    assert.deepEqual(p.lib.paid, [{ maxFee: fee }])
  }
})

test('a move whose fee alone passes the bound pays nothing and shows the payment again', async () => {
  const p = page({ moved: BOUND + 1n, quoted: 0n })
  await p.send(true)
  assert.deepEqual(p.lib.paid, [])
  assert.equal(p.modals.length, 2)
  assert.ok(p.modals[1].said().includes(DEFAULT_WORDS.feeMoved))
})

test('the bound is written down before the library is asked', async () => {
  for (const [bringIn, want] of [[false, '10'], [true, String(BOUND - 300n)]]) {
    const p = page()
    let seen
    // The record as it stands when its stage says the library is being asked.
    const set = p.store.setItem
    p.store.setItem = (k, v) => {
      const asking = String(v).startsWith('[') && JSON.parse(v).find((r) => r && r.to && r.state === 'asking')
      if (asking) seen = asking
      set(k, v)
    }
    await p.send(bringIn)
    assert.equal(seen && seen.maxFee, want)
  }
})

test('a payment made on reopening that costs more than was shown is said once, not sent', async () => {
  const p = page({ refuse: plainRefusal({ kind: 'refused', message: overWords(20, 10) }) })
  await putPending(p.store, 'a', { id: 'code-2', kind: 'code', asset: X, atoms: '1000000', to: 'request', wallet: 'a', state: 'waiting', maxFee: '10', at: Date.now() })
  await p.resumeSends(); await tick()
  assert.deepEqual(pendingEnds(p.store, 'a').map((e) => e.why), ['refused'])
  assert.deepEqual(pendingSends(p.store, 'a'), [])
})
