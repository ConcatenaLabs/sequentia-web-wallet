// A receive code is paid once: the operator refuses a second payment to its key (409 key_reused).
// Receive kept showing a code that had been paid, while the page was closed or before its first
// read of the schedule (02/11/2026): every schedule read now says whether the kept code is still
// waiting, and the page shows a new one when it is not.
//
//   node --test receive-code-once.test.mjs
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { mountLeaves, LeafError, codeOpen, JOINED_KEY, CODE_KEY, CODE_MARGIN_S } from './leaves.js'

function memStore () {
  const m = new Map()
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) }
}
// A worker whose library lists `waiting()` as its unpaid receive requests, and hands out a new
// request, with a key of its own, on every `receive`.
function worker (waiting, handed) {
  const w = {}
  w.postMessage = (m) => {
    const reply = (value) => Promise.resolve().then(() => w.onmessage({ data: { id: m.id, ok: true, value } }))
    if (m.op === 'exists') return reply(true)
    if (m.op === 'open') return reply({})
    const c = m.args.command
    let result = c === 'balance' ? { arca: {} } : c === 'info' ? {} : (c === 'sync' || c === 'care' || c === 'mailbox') ? {} : []
    if (c === 'schedule') result = { now: 1000, receive_requests: waiting().map((owner) => ({ owner, state: 'waiting', lapses_at: 1000 + 7 * 86_400 })) }
    if (c === 'receive') { const owner = 'k' + (++handed.n); result = { request: 'SQR1' + owner, details: { owner, until: 10_000_000 } } }
    reply({ result, start: {} })
  }
  return w
}

test('the schedule says whether a kept code is still open', () => {
  const kept = { owner: 'a', made: 100 }
  const s = (state, lapses_at = 1000 + 7 * 86_400) => ({ now: 1000, receive_requests: [{ owner: 'a', state, lapses_at }] })
  assert.equal(codeOpen(kept, s('waiting'), 200), true)
  assert.equal(codeOpen(kept, { now: 1000, receive_requests: [] }, 200), false, 'paid: it left the list')
  assert.equal(codeOpen(kept, s('lapsed'), 200), false)
  assert.equal(codeOpen(kept, s('waiting', 1000 + CODE_MARGIN_S), 200), false, 'too near its lapse')
  assert.equal(codeOpen(kept, s('waiting', null), 200), true, 'no lapse: waits until paid')
  assert.equal(codeOpen(kept, { now: 1000, receive_requests: [] }, 50), null, 'a list read before the code was handed out says nothing')
  assert.equal(codeOpen(kept, null, 200), null)
  assert.equal(codeOpen({ owner: 'a' }, { now: 1000, receive_requests: [] }, 1), false, 'a code kept before `made` is judged by any read')
})

test('a code paid while the page was closed is not shown again', async () => {
  const store = memStore()
  store.setItem(JOINED_KEY + '.t', '1')
  // The code the page showed last time; it was paid since, so the library no longer waits for it.
  store.setItem(CODE_KEY + '.t', JSON.stringify({ text: 'SQR1old', owner: 'old', until: 10_000_000, made: 1 }))
  const handed = { n: 0 }, events = []
  let clock = 5000
  const api = mountLeaves({ makeWorker: () => worker(() => (handed.n ? ['k' + handed.n] : []), handed), store, walletTag: () => 't', mnemonic: () => 'abandon',
    el: () => ({}), now: () => clock, tickMs: 3_600_000, onEvent: (n, d) => events.push([n, d]) }, null, null)
  await api.start()
  assert.deepEqual(events.filter(([n]) => n === 'codeUsed'), [['codeUsed', { owner: 'old' }]], 'the page is told to draw Receive again')
  assert.equal(JSON.parse(store.getItem(CODE_KEY + '.t')).owner, 'k1', 'a fresh code is cached before opening sync')
  // Receive asks for its code the quick way, as on a page just opened: a new one.
  clock += 10
  const c = await api.receiveCode({ quick: true })
  assert.equal(c.owner, 'k1')
  assert.notEqual(c.text, 'SQR1old')
  // Still waiting: the same code, at once and after the next read.
  assert.equal((await api.receiveCode({ quick: true })).owner, 'k1')
  clock += 10; await api.syncNow()
  assert.equal((await api.receiveCode({ quick: false })).owner, 'k1')
  assert.equal(events.filter(([n]) => n === 'codeUsed').length, 1, 'an open code is never dropped')
  api.stop()
})

test('a code paid while Receive is open is replaced at the next read', async () => {
  const store = memStore()
  store.setItem(JOINED_KEY + '.t', '1')
  const handed = { n: 0 }, paid = new Set(), events = []
  let clock = 5000
  const waiting = () => Array.from({ length: handed.n }, (_, i) => 'k' + (i + 1)).filter((k) => !paid.has(k))
  const api = mountLeaves({ makeWorker: () => worker(waiting, handed), store, walletTag: () => 't', mnemonic: () => 'abandon',
    el: () => ({}), now: () => clock, tickMs: 3_600_000, onEvent: (n, d) => events.push([n, d]) }, null, null)
  await api.start()
  clock += 10
  const c = await api.receiveCode({ quick: true })
  clock += 10; await api.syncNow()
  assert.equal((await api.receiveCode({ quick: true })).owner, c.owner, 'still waiting: the same code')
  // Paid from another wallet: the next read of the schedule no longer lists it.
  paid.add(c.owner)
  clock += 10; await api.syncNow()
  assert.deepEqual(events.filter(([n]) => n === 'codeUsed'), [['codeUsed', { owner: c.owner }]])
  const next = await api.receiveCode({ quick: true })
  assert.notEqual(next.owner, c.owner, 'Receive shows a new code')
  api.stop()
})

test('Receive draws a new code when the library says the shown one was used, or the channels it names changed', () => {
  const html = readFileSync(new URL('./index.html', import.meta.url), 'utf8')
  assert.match(html, /onEvent: \(name, data\)=>\{ if\(name==='codeUsed' \|\| name==='channelsChanged'\)\{ _recvCode=null; _recvArk=null; _recvInv=null; _recvInvWatch\+\+; try\{ renderReceive\(\); \}catch\{\} \}/)
})

test('receive codes leave the quiet timer alone and mailbox skips identify the guard', async (t) => {
  const store = memStore(), logs = [], handed = { n: 0 }
  store.setItem(JOINED_KEY + '.t', '1')
  let clock = 100000
  const api = mountLeaves({ makeWorker: () => worker(() => ['k1'], handed), store, walletTag: () => 't', mnemonic: () => 'abandon',
    el: () => ({}), now: () => clock, tickMs: 3600000, mailboxPollMs: 5, pinned: () => ({ server: 'https://op', node_url: 'https://node', operator: 'ee'.repeat(32) }), log: (s) => logs.push(s) }, null, null)
  await api.start()
  t.after(() => api.stop())
  const before = api.state.lastAsked
  await api.receiveCode()
  assert.equal(api.state.lastAsked, before)
  await api.receiveCode({ quick: true })
  assert.equal(api.state.lastAsked, before)
  const tick = () => new Promise((resolve) => setTimeout(resolve, 25))
  api.state.lastAsked = clock
  await tick()
  assert.ok(logs.some((s) => s.includes('mailbox read: accepted=')), logs.join('\n'))
  for (const [field, reason] of [['busy', 'busy'], ['asked', 'asked'], ['queued', 'queued'], ['holdUntil', 'review']]) {
    logs.length = 0
    api.state[field] = field === 'holdUntil' ? clock + 1000 : 1
    await tick()
    assert.equal(logs.filter((s) => s.includes('mailbox skip: ' + reason)).length, 1, logs.join('\n'))
    assert.ok(!logs.some((s) => s.includes('mailbox read:')))
    api.state[field] = 0
  }
  clock += 61000
  api.state.lastAsked = clock
  logs.length = 0
  await tick()
  assert.ok(logs.some((s) => s.includes('mailbox skip: asked')))
  clock += 21000
  logs.length = 0
  await tick()
  assert.ok(logs.filter((s) => s.includes('mailbox read:')).length > 1)
  api.state.lastAsked = clock
  logs.length = 0
  await tick()
  assert.equal(logs.filter((s) => s.includes('mailbox skip: asked')).length, 1, 'a read resets the repeated skip guard')
  api.stop()
})

test('closed receive preserves LeafError and schedule failure stays quiet', async (t) => {
  const store = memStore(), calls = []
  let fail = false
  const w = worker(() => ['k1'], { n: 0 })
  const post = w.postMessage
  w.postMessage = (m) => {
    const cmd = m.args?.command
    calls.push(cmd)
    if (fail && cmd === 'schedule') return queueMicrotask(() => w.onmessage({ data: { id: m.id, ok: false, error: { kind: 'refused', message: 'schedule unavailable' } } }))
    if (fail && cmd === 'receive') {
      assert.equal(api.state.error, error)
      assert.deepEqual(calls, ['schedule', 'receive'])
    }
    post(m)
  }
  const api = mountLeaves({ makeWorker: () => w, store, walletTag: () => 't', mnemonic: () => 'abandon',
    el: () => ({}), now: () => 5000, tickMs: 3600000 }, null, null)
  t.after(() => api.stop())
  await assert.rejects(api.receiveCode(), LeafError)
  store.setItem(JOINED_KEY + '.t', '1')
  await api.start()
  await api.receiveCode()
  fail = true
  calls.length = 0
  const before = api.state.lastAsked, error = api.state.error
  await api.receiveCode()
  assert.equal(api.state.lastAsked, before)
  assert.equal(api.state.error, error)
  assert.equal(calls[0], 'schedule')
})

test('opening caches Receive before a serialized worker enters sync or upkeep', async (t) => {
  const store = memStore(), handed = { n: 0 }, calls = []
  store.setItem(JOINED_KEY + '.t', '1')
  const w = worker(() => ['k1'], handed), post = w.postMessage
  let release, entered
  const syncing = new Promise((resolve) => { entered = resolve })
  let tail = Promise.resolve()
  w.postMessage = (m) => {
    tail = tail.then(async () => {
      const cmd = m.args?.command
      calls.push(cmd)
      if (cmd === 'sync') {
        entered()
        await new Promise((resolve) => { release = resolve })
      }
      post(m)
    })
  }
  const api = mountLeaves({ makeWorker: () => w, store, walletTag: () => 't', mnemonic: () => 'abandon',
    el: () => ({}), now: () => 5000, tickMs: 3600000 }, null, null)
  t.after(() => api.stop())
  const opening = api.start()
  await syncing
  assert.equal((await api.receiveCode({ quick: true })).owner, 'k1')
  assert.ok(calls.indexOf('receive') < calls.indexOf('sync'))
  assert.ok(!calls.includes('care'))
  assert.ok(!calls.includes('watch_bond'))
  release()
  await opening
  assert.equal(handed.n, 1)
})
