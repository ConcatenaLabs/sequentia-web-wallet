// The maker after a restart (web #780): its list of open offers is in memory and empty, while its
// store still holds swaps an earlier run left open, their coins `offered`. The real maker
// (leaf-maker.mjs in a process of its own) over a stand-in for the leaf library, whose store is a
// file and whose every command is logged. That an acceptance in flight is cancelled by neither the
// sweep nor the expiry of the maker's own list. And what it settles: a coin a fill made as one a payment
// made.
//
//   node --test tooling/lsp/leaf-maker-stale-swaps.test.mjs
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { receivedDue, deepDue, receivedOnly } from './leaf-maker.mjs'

// The library as leaf-node.mjs loads it (LEAVES_PKG): STORE is { swaps, coins }, LOG a line a command.
// While the file GATE exists, each `coins` is held until the test answers it (GATE.at, GATE.go).
// `swap_complete` never completes, so its offer stays open.
const LIBRARY = `
import { readFileSync, writeFileSync, appendFileSync, existsSync, rmSync } from 'node:fs'
export default async function () {}
export async function installStore () {}
export function arcaWalletExists () { return false }
const wallet = {
  run (name, text) {
    const args = JSON.parse(text)
    const gate = process.env.GATE
    if (name === 'coins' && existsSync(gate)) {
      writeFileSync(gate + '.at', '')
      for (let i = 0; i < 2000 && !existsSync(gate + '.go'); i++) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10)
      rmSync(gate + '.go', { force: true })
    }
    const s = JSON.parse(readFileSync(process.env.STORE, 'utf8'))
    appendFileSync(process.env.LOG, JSON.stringify({ name, args, at: Date.now() }) + '\\n')
    let result = {}
    if (name === 'info') result = { operator: 'op', genesis_hash: 'g' }
    else if (name === 'coins') result = s.coins
    else if (name === 'plans') result = { plans: [] }
    else if (name === 'address') result = { address: 'a' }
    else if (name === 'swap_complete') throw JSON.stringify({ error: { message: 'stand-in: the operator cannot be reached' } })
    else if (name === 'swap_offer') {
      s.swaps.push({ swap: 'firm', role: 'maker', state: 'open' })
      Object.assign(s.coins.find((c) => c.leaf_id === 'g1'), { state: 'offered', held_for: 'firm' })
      writeFileSync(process.env.STORE, JSON.stringify(s))
      result = { swap: 'firm', offer: 'seqoffer:00', details: { inputs: [{ leaf_id: 'g1' }] } }
    } else if (name === 'swaps') result = args.swaps ? s.swaps.filter((x) => args.swaps.includes(x.swap)) : s.swaps
    else if (name === 'swap_cancel') {
      s.swaps.find((x) => x.swap === args.swap).state = 'cancelled'
      for (const c of s.coins) if (c.held_for === args.swap) c.state = 'live'
      writeFileSync(process.env.STORE, JSON.stringify(s))
      result = { swap: args.swap, cancelled: true }
    }
    return JSON.stringify({ result })
  },
  free () {},
}
export const ArcaWallet = { create: () => wallet, open: () => wallet }
`

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const offerOf = (leaf) => 'seqoffer:' + Buffer.from(JSON.stringify({ inputs: [{ leaf_id: leaf }] })).toString('hex')
const acceptOf = (swap) => 'seqaccept:' + Buffer.from(JSON.stringify({ swap })).toString('hex')
const A = 'aa'.repeat(32), B = 'bb'.repeat(32)
const held = (id, swap, state = 'offered') => ({ leaf_id: id, asset: A, value: '1000', kind: 'batch', state, held_for: swap })
const until = async (what, why) => { for (let i = 0; ; i++) { const v = await what(); if (v) return v; assert.ok(i < 400, why()); await sleep(50) } }

// The real maker over the stand-in, its store as given; stop() waits for it to exit before the
// directory goes.
async function startMaker (store, config = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'maker-stale-'))
  const pkg = join(dir, 'pkg'), file = join(dir, 'store.json'), log = join(dir, 'commands.log'), gate = join(dir, 'gate')
  mkdirSync(pkg)
  writeFileSync(join(pkg, 'package.json'), '{"type":"module"}')
  writeFileSync(join(pkg, 'leaf_wallet.js'), LIBRARY)
  writeFileSync(join(pkg, 'leaf_wallet_bg.wasm'), '')
  writeFileSync(file, JSON.stringify(store))
  writeFileSync(join(dir, 'phrase'), 'a phrase\n')
  writeFileSync(join(dir, 'maker.json'), JSON.stringify({ wallet: 'maker-under-test', mnemonic_file: join(dir, 'phrase'), store_dir: join(dir, 'lib'),
    listen: '127.0.0.1:0', operator: { server: 'http://127.0.0.1:9', node_url: 'http://127.0.0.1:9' }, pairs: [],
    offer_ttl_seconds: 2, sync_seconds: 0.2, slice_ms: 0, ...config }))
  let out = ''
  const child = spawn(process.execPath, [fileURLToPath(new URL('./leaf-maker.mjs', import.meta.url)), '--config', join(dir, 'maker.json')],
    { env: { ...process.env, LEAVES_PKG: pkg, STORE: file, LOG: log, GATE: gate } })
  const exited = once(child, 'exit')
  child.stdout.on('data', (d) => { out += d }); child.stderr.on('data', (d) => { out += d })
  const commands = () => (existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [])
  return {
    gate, commands,
    out: () => out,
    cancels: () => commands().filter((c) => c.name === 'swap_cancel').map((c) => c.args.swap),
    store: () => JSON.parse(readFileSync(file, 'utf8')),
    url: () => until(() => (out.match(/listening on (127\.0\.0\.1:\d+)/) || [])[1], () => 'the maker listens\n' + out).then((h) => 'http://' + h),
    // No read is held from now on, the one held now included.
    open () { rmSync(gate, { force: true }); writeFileSync(gate + '.go', '') },
    async stop () {
      this.open()
      child.kill()
      await exited
      rmSync(dir, { recursive: true, force: true })
    },
  }
}
const post = async (url, body) => { const r = await fetch(url, { method: 'POST', body: JSON.stringify(body) }); return { status: r.status, body: await r.json() } }

// Sends an acceptance of `swap` while the library is held on a read of the coins, until the read so
// held is a cancel's: the other reads are each followed by `plans`. Either way no cancel may follow
// while the acceptance is in flight.
async function acceptDuringCancel (m, swap) {
  const url = await m.url()
  writeFileSync(m.gate, '')
  for (let i = 0; i < 100; i++) {
    await until(() => existsSync(m.gate + '.at'), () => 'the coins are read\n' + m.out())
    rmSync(m.gate + '.at')
    const from = m.commands().length
    const answer = post(url + '/v1/accept', { swap, accept: acceptOf(swap) })
    await sleep(300)   // the maker has it, and its first command is queued
    writeFileSync(m.gate + '.go', '')
    assert.equal((await answer).status, 409)
    // Up to the next read held: `plans` follows every read but a cancel's.
    await until(() => existsSync(m.gate + '.at'), () => 'the upkeep goes on\n' + m.out())
    assert.deepEqual(m.cancels(), [], 'no cancel of an offer being completed\n' + m.out())
    if (!m.commands().slice(from).some((c) => c.name === 'plans')) return
  }
  assert.fail('no cancel read the coins\n' + m.out())
}

test('offers left open by an earlier run are cancelled after an offer\'s life; one with a coin sending and the finished are left', { timeout: 60_000 }, async () => {
  const m = await startMaker({
    swaps: [
      { swap: 'left', role: 'maker', state: 'open', offer: offerOf('c1') },
      { swap: 'unanswered', role: 'maker', state: 'open', offer: offerOf('c2') },
      { swap: 'finished', role: 'maker', state: 'done' },
      { swap: 'accepted', role: 'taker', state: 'accepted' },
    ],
    coins: [held('c1', 'left'), held('c2', 'unanswered', 'sending')],
  })
  try {
    await until(() => m.cancels().length, () => 'the offer left open is cancelled\n' + m.out())
    await sleep(1000)
    assert.deepEqual(m.cancels(), ['left'], m.out())
    const first = m.commands().find((c) => c.name === 'swaps')
    assert.ok(m.commands().find((c) => c.name === 'swap_cancel').at - first.at >= 2000, 'not before its life has passed since it was first seen')
    assert.equal(m.store().coins[0].state, 'live', 'its coin is back')
  } finally { await m.stop() }
})

test('an offer of an earlier run being completed is not cancelled by the sweep', { timeout: 60_000 }, async () => {
  const m = await startMaker({ swaps: [{ swap: 'left', role: 'maker', state: 'open', offer: offerOf('c1') }], coins: [held('c1', 'left')] })
  try {
    await acceptDuringCancel(m, 'left')
    m.open()
    await until(() => m.cancels().length, () => 'cancelled once no acceptance is in flight\n' + m.out())
  } finally { await m.stop() }
})

test('an expired offer of the maker\'s own list being completed is not cancelled', { timeout: 60_000 }, async () => {
  const m = await startMaker({ swaps: [], coins: [{ leaf_id: 'g1', asset: A, value: '100000', kind: 'batch', state: 'live' }] },
    { pairs: [{ give: A, want: B, rate_num: '1', rate_den: '1' }] })
  try {
    const firm = await post((await m.url()) + '/v1/firm', { give_asset: A, want_asset: B, give: '1000' })
    assert.equal(firm.status, 200, JSON.stringify(firm.body) + m.out())
    await acceptDuringCancel(m, 'firm')
    m.open()
    await until(() => m.cancels().length, () => 'the expired offer is cancelled once no acceptance is in flight\n' + m.out())
    assert.deepEqual(m.cancels(), ['firm'])
  } finally { await m.stop() }
})

// What the queue's turn gives is tested on the queue (wallet-upkeep.test.mjs); here, that both of the
// maker's cancels take it.
test('the maker\'s sweep and the expiry of its list cancel in an atomic turn of the library', () => {
  const src = readFileSync(new URL('./leaf-maker.mjs', import.meta.url), 'utf8')
  assert.match(src, /const atomic = \(fn\) => w\.atomic\(/)
  assert.match(src, /createSwapSweep\(\{ command: cmd, atomic,/)
  assert.match(src, /cancelOffer\(\{ atomic, swap: id, leaves: f\.leaves,/)
})

const coin = (id, kind, extra = {}) => ({ leaf_id: id, asset: 'A', value: '5', kind, state: 'live', ...extra })

test('a live coin a fill made is settled after its rest, as one a payment made', () => {
  const coins = [coin('t', 'transfer'), coin('f', 'fill'), coin('b', 'batch'), coin('o', 'fill', { template: 'order-3' }), coin('g', 'fill', { state: 'offered' })]
  const seen = new Map()
  assert.deepEqual(receivedDue(coins, seen, 1_000, 600_000), [])
  assert.deepEqual(receivedDue(coins, seen, 601_001, 600_000), ['t', 'f'])
  // By lineage as a transfer: its own and a trade's are left out, received and unnamed settled.
  assert.deepEqual(receivedOnly(['t', 'f'], new Map([['t', 'received'], ['f', 'received']])), ['t', 'f'])
  assert.deepEqual(receivedOnly(['t', 'f'], new Map([['t', 'own'], ['f', 'trade']])), [])
  assert.deepEqual(receivedOnly(['f'], new Map()), ['f'])
})

test('a fill coin near the operator\'s depth limit is due at once, as a transfer is', () => {
  const coins = [coin('t', 'transfer'), coin('f', 'fill'), coin('o', 'fill', { template: 'order-3' }), coin('s', 'fill'), coin('b', 'batch')]
  const hops = new Map([['t', 6], ['f', 6], ['o', 6], ['s', 5], ['b', 6]])
  assert.deepEqual(deepDue(coins, hops, 8), ['t', 'f'])
})
