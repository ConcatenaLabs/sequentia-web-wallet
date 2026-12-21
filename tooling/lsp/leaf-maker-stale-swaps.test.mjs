// The maker after a restart (web #780): its list of open offers is in memory and empty, while its
// store still holds swaps an earlier run left open, their coins `offered`. The real maker
// (leaf-maker.mjs in a process of its own) over a stand-in for the leaf library, whose store is a
// file and whose every command is logged. And what it settles: a coin a fill made as one a payment
// made.
//
//   node --test tooling/lsp/leaf-maker-stale-swaps.test.mjs
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createServer } from 'node:net'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { receivedDue, deepDue, receivedOnly } from './leaf-maker.mjs'

// The library as leaf-node.mjs loads it (LEAVES_PKG): STORE is { swaps, coins }, LOG a line a command.
const LIBRARY = `
import { readFileSync, writeFileSync, appendFileSync } from 'node:fs'
export default async function () {}
export async function installStore () {}
export function arcaWalletExists () { return false }
const wallet = {
  run (name, text) {
    const args = JSON.parse(text)
    const s = JSON.parse(readFileSync(process.env.STORE, 'utf8'))
    appendFileSync(process.env.LOG, JSON.stringify({ name, args, at: Date.now() }) + '\\n')
    let result = {}
    if (name === 'info') result = { operator: 'op', genesis_hash: 'g' }
    else if (name === 'coins') result = s.coins
    else if (name === 'plans') result = { plans: [] }
    else if (name === 'address') result = { address: 'a' }
    else if (name === 'swaps') result = args.swaps ? s.swaps.filter((x) => args.swaps.includes(x.swap)) : s.swaps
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

const freePort = () => new Promise((ok) => { const s = createServer(); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => ok(port)) }) })
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const offerOf = (leaf) => 'seqoffer:' + Buffer.from(JSON.stringify({ inputs: [{ leaf_id: leaf }] })).toString('hex')

test('offers left open by an earlier run are cancelled after an offer\'s life; one completing and the finished are left', { timeout: 60_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'maker-stale-'))
  const pkg = join(dir, 'pkg'), store = join(dir, 'store.json'), log = join(dir, 'commands.log')
  mkdirSync(pkg)
  writeFileSync(join(pkg, 'package.json'), '{"type":"module"}')
  writeFileSync(join(pkg, 'leaf_wallet.js'), LIBRARY)
  writeFileSync(join(pkg, 'leaf_wallet_bg.wasm'), '')
  const offered = (id, swap, state = 'offered') => ({ leaf_id: id, asset: 'aa'.repeat(32), value: '1000', kind: 'batch', state, held_for: swap })
  writeFileSync(store, JSON.stringify({
    swaps: [
      { swap: 'left', role: 'maker', state: 'open', offer: offerOf('c1') },
      { swap: 'completing', role: 'maker', state: 'open', offer: offerOf('c2') },
      { swap: 'finished', role: 'maker', state: 'done' },
    ],
    coins: [offered('c1', 'left'), offered('c2', 'completing', 'sending')],
  }))
  writeFileSync(join(dir, 'phrase'), 'a phrase\n')
  writeFileSync(join(dir, 'maker.json'), JSON.stringify({ wallet: 'maker-under-test', mnemonic_file: join(dir, 'phrase'), store_dir: join(dir, 'lib'),
    listen: '127.0.0.1:' + await freePort(), operator: { server: 'http://127.0.0.1:9', node_url: 'http://127.0.0.1:9' }, pairs: [],
    offer_ttl_seconds: 2, sync_seconds: 0.2, slice_ms: 0 }))
  let out = ''
  const maker = spawn(process.execPath, [fileURLToPath(new URL('./leaf-maker.mjs', import.meta.url)), '--config', join(dir, 'maker.json')],
    { env: { ...process.env, LEAVES_PKG: pkg, STORE: store, LOG: log } })
  maker.stdout.on('data', (d) => { out += d }); maker.stderr.on('data', (d) => { out += d })
  try {
    const commands = () => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : [])
    const cancels = () => commands().filter((c) => c.name === 'swap_cancel')
    for (let i = 0; !cancels().length; i++) { assert.ok(i < 200, 'the offer left open is cancelled\n' + out); await sleep(100) }
    await sleep(1000)
    assert.deepEqual(cancels().map((c) => c.args.swap), ['left'], out)
    const first = commands().find((c) => c.name === 'swaps')
    assert.ok(cancels()[0].at - first.at >= 2000, 'not before its life has passed since it was first seen')
    assert.equal(JSON.parse(readFileSync(store, 'utf8')).coins[0].state, 'live', 'its coin is back')
  } finally {
    maker.kill()
    rmSync(dir, { recursive: true, force: true })
  }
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
