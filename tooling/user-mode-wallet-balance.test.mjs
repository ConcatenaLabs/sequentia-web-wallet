// The balance and the idle check of user-mode-wallet.mjs read only the coins the wallet holds, as
// its store has them, and answer as the full listing of every coin does.
// node --test tooling/user-mode-wallet-balance.test.mjs
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, readdirSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { HELD_COINS, liveBalanceOf, hasActiveCoins } from './held-coins.mjs'
import { HELD_COINS as MAKER_HELD_COINS } from './lsp/leaf-maker.mjs'
import { leafLibraryThread } from './leaf-node.mjs'
import { freePort } from './user-mode-stack.mjs'

const A = 'aa'.repeat(32), B = 'bb'.repeat(32)
const PHRASE = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about'
const sqlite = await import('node:sqlite').catch(() => null)

test('the wallet and the leaf maker read their coins by the same arguments', () => {
  assert.equal(MAKER_HELD_COINS, HELD_COINS)
  assert.deepEqual({ ...HELD_COINS }, { held: true, brief: true })
})

test('the balance counts live coins by asset, and as moving those neither live nor ended', () => {
  const big = '9007199254740993'
  const coins = [['live', A, big], ['live', A, '2'], ['live', B, '5'], ['pending', A, '7'], ['given', A, '7'], ['offered', B, '7'],
    ['sending', B, '7'], ['forfeited', A, '7'], ['exiting', A, '7'], ['spent', A, '7'], ['exited', A, '7'], ['lost', A, '7']]
    .map(([state, asset, value]) => ({ state, asset, value }))
  const want = { live: { [A]: '9007199254740995', [B]: '5' }, moving: 6 }
  assert.deepEqual(liveBalanceOf(coins), want)
  // A library that ignores the arguments lists the ended coins too: the same answer.
  assert.deepEqual(liveBalanceOf(coins.filter((c) => !['spent', 'exited', 'lost'].includes(c.state))), want)
  for (const none of [[], null, undefined]) {
    assert.deepEqual(liveBalanceOf(none), { live: {}, moving: 0 })
    assert.equal(hasActiveCoins(none), false)
  }
})

test('only a coin offered or sending keeps the wallet from being idle', () => {
  for (const state of ['offered', 'sending']) assert.equal(hasActiveCoins([{ state: 'live' }, { state }]), true, state)
  for (const state of ['live', 'pending', 'given', 'forfeited', 'exiting', 'spent', 'exited', 'lost']) assert.equal(hasActiveCoins([{ state }]), false, state)
})

// An operator and its node, as far as a wallet asks them to be made and to list its coins.
async function operator () {
  const genesis = '00'.repeat(31) + '01'
  const answers = {
    getblockchaininfo: { chain: 'regtest', blocks: 100, headers: 100, initialblockdownload: false, bestblockhash: genesis, mediantime: 1700000000 },
    getblockhash: genesis,
    getblockheader: { hash: genesis, height: 100, mediantime: 1700000000, confirmations: 100, time: 1700000000 },
    getanchorstatus: { validateanchor: true, enabled: true },
  }
  const srv = createServer((req, res) => {
    const chunks = []
    req.on('data', (c) => chunks.push(c))
    req.on('end', () => {
      res.setHeader('content-type', 'application/json')
      if (req.url === '/v1/info') {
        return res.end(JSON.stringify({ operator: '79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798', genesis_hash: genesis,
          exit_delay_units: 36, finality: { anchor_depth: 1 }, keepers: [], assets: [] }))
      }
      const { id, method } = JSON.parse(Buffer.concat(chunks).toString() || '{}')
      res.end(JSON.stringify({ result: answers[method] ?? {}, error: null, id }))
    })
  })
  await new Promise((ok) => srv.listen(0, '127.0.0.1', ok))
  return { url: `http://127.0.0.1:${srv.address().port}`, close: () => new Promise((ok) => { srv.close(ok); srv.closeAllConnections() }) }
}

// Puts coins straight into the library's database in `storeDir`, which no process has open: the
// storage file holding it is a header of 4096 bytes, then the database.
function seed (storeDir, coins) {
  const opaque = join(storeDir, '.leaf-wallet', '.opaque')
  const file = readdirSync(opaque).map((f) => join(opaque, f)).find((f) => readFileSync(f).subarray(4096, 4111).toString() === 'SQLite format 3')
  assert.ok(file, 'the store holds a database')
  const whole = readFileSync(file), plain = join(storeDir, '..', 'plain.db')
  writeFileSync(plain, whole.subarray(4096))
  const db = new sqlite.DatabaseSync(plain, { enableForeignKeyConstraints: false })
  const put = db.prepare('INSERT INTO coin (leaf_id, owner_nonce, kind, asset, value, record, salt, state, expiry, bases, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
  coins.forEach(([state, asset, value], i) => {
    const id = (i + 1).toString(16).padStart(64, '0')
    put.run(id, Buffer.from(id, 'hex'), 'batch', asset, value, Buffer.alloc(0), Buffer.from(id, 'hex'), state, 1800000000, '[]', 1700000000 + i)
  })
  db.close()
  writeFileSync(file, Buffer.concat([whole.subarray(0, 4096), readFileSync(plain)]))
}

test('the wallet\'s /balance over the packaged library is the full listing\'s', { skip: sqlite ? false : 'needs node:sqlite', timeout: 60_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wallet-balance-'))
  const op = await operator()
  let child, lib
  try {
    lib = await leafLibraryThread(join(dir, 'store'))
    await lib.create(PHRASE, { server: op.url, node_url: op.url, node_user: 'u', node_password: 'p' })
    await lib.stop(); lib = null
    const ended = Array.from({ length: 60 }, (_, i) => [['spent', 'exited', 'lost'][i % 3], A, 1000])
    seed(join(dir, 'store'), [...ended, ['live', A, 700], ['live', A, 41], ['live', B, 9], ['pending', A, 3], ['given', A, 3],
      ['forfeited', A, 3], ['exiting', B, 3], ['offered', B, 3], ['sending', A, 3]])

    const port = await freePort()
    writeFileSync(join(dir, 'mnemonic'), PHRASE)
    writeFileSync(join(dir, 'config.json'), JSON.stringify({ operator: { server: op.url, node_url: op.url, node_user: 'u', node_password: 'p' }, upkeep: false }))
    let out = ''
    child = spawn(process.execPath, [fileURLToPath(new URL('./user-mode-wallet.mjs', import.meta.url)), '--dir', dir, '--port', String(port), '--config', join(dir, 'config.json')])
    child.stdout.on('data', (d) => { out += d }); child.stderr.on('data', (d) => { out += d })
    for (let i = 0; !out.includes('wallet ready'); i++) {
      assert.ok(i < 400 && child.exitCode == null, 'the wallet starts\n' + out)
      await new Promise((r) => setTimeout(r, 50))
    }
    const ask = async (path, body) => {
      const r = await fetch(`http://127.0.0.1:${port}${path}`, body ? { method: 'POST', body: JSON.stringify(body) } : undefined)
      const v = await r.json()
      assert.equal(r.status, 200, JSON.stringify(v))
      return v
    }
    const full = await ask('/run', { command: 'coins' })
    const held = await ask('/run', { command: 'coins', args: HELD_COINS })
    assert.equal(full.length, 69, 'the full listing has every coin')
    assert.equal(held.length, 9, 'the held one none that ended')
    const balance = await ask('/balance')
    assert.deepEqual(balance, { live: { [A]: '741', [B]: '9' }, moving: 6 })
    assert.deepEqual(balance, liveBalanceOf(full))
    assert.deepEqual(balance, liveBalanceOf(held))
    assert.equal(hasActiveCoins(full), true)
    assert.equal(hasActiveCoins(held), true)
  } finally {
    if (child && child.exitCode == null) { const gone = once(child, 'exit'); child.kill('SIGKILL'); await gone }
    if (lib) await lib.stop()
    await op.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

// The wallet over a stand-in library that logs what it is asked: the arguments of its own reads, and
// one listing for one balance.
test('one /balance asks the library once, for the held coins in brief', { timeout: 30_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wallet-balance-args-'))
  const pkg = join(dir, 'pkg'), log = join(dir, 'commands.log')
  let child
  try {
    mkdirSync(pkg)
    writeFileSync(join(pkg, 'package.json'), '{"type":"module"}')
    writeFileSync(join(pkg, 'leaf_wallet_bg.wasm'), '')
    writeFileSync(join(pkg, 'leaf_wallet.js'), `import { appendFileSync } from 'node:fs'
export default async () => {}
export const installStore = async () => {}
export const arcaWalletExists = () => true
const wallet = { run (name, args) { appendFileSync(process.env.LOG, JSON.stringify([name, JSON.parse(args)]) + '\\n'); return JSON.stringify({ result: [{ state: 'live', asset: 'x', value: '4' }] }) } }
export const ArcaWallet = { create: () => wallet, open: () => wallet }
`)
    writeFileSync(join(dir, 'mnemonic'), PHRASE)
    writeFileSync(join(dir, 'config.json'), JSON.stringify({ operator: {}, upkeep: false }))
    const port = await freePort()
    let out = ''
    child = spawn(process.execPath, [fileURLToPath(new URL('./user-mode-wallet.mjs', import.meta.url)), '--dir', dir, '--port', String(port), '--config', join(dir, 'config.json')],
      { env: { ...process.env, LEAVES_PKG: pkg, LOG: log } })
    child.stdout.on('data', (d) => { out += d }); child.stderr.on('data', (d) => { out += d })
    for (let i = 0; !out.includes('wallet ready'); i++) {
      assert.ok(i < 400 && child.exitCode == null, 'the wallet starts\n' + out)
      await new Promise((r) => setTimeout(r, 50))
    }
    assert.deepEqual(await (await fetch(`http://127.0.0.1:${port}/balance`)).json(), { live: { x: '4' }, moving: 0 })
    const asked = existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []
    assert.deepEqual(asked, [['coins', { held: true, brief: true }]])
  } finally {
    if (child && child.exitCode == null) { const gone = once(child, 'exit'); child.kill('SIGKILL'); await gone }
    rmSync(dir, { recursive: true, force: true })
  }
})
