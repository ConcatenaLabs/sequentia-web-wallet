#!/usr/bin/env node
// Run the wallet's stake record flows (stake-records.js, the module the page
// uses) against a real sequentiad: bond, join a pool, find the record, move,
// leave, unbond and claim, each transaction confirmed in a block.
//
//   SEQUENTIAD=/path/to/sequentiad node tooling/stake-records-regtest.mjs [workdir]
//
// Two chains, each a fresh proof-of-stake elementsregtest started the way
// SWK's lwk_wollet/tests/sequentia_stake_records.rs starts one:
//
//  * records from block one (every new chain): join, find, a join finished
//    after its tab "closed" between the two broadcasts, move, leave, unbond,
//    a premature claim refused, claim;
//  * the signature changing at a fork height: a record paid for by wallet
//    coins below it (the old way, still live after the fork) found through the
//    wallet's history, a move signed the legacy way, a spend built for one side
//    of the height rebuilt when a block crosses it, a leave signed the
//    second-generation way above it, and the old way of creating a record
//    refused there.
//
// The wallet half is the page's own: the lwk_wasm build in pkg/ (built with
// --target web, loaded here from its bytes), an EsploraClient scanning the
// chain, and stake-records.js. The explorer is a small Esplora shim answering
// from the node's RPC, in this process.
//
// The chain is anchored, as the testnet is: a second node plays the parent
// chain (an elementsregtest without proof of stake, mined with
// generatetodescriptor), and every Sequentia block commits to one of its block
// headers. That is what makes the headers the wallet's scan decodes the
// testnet's shape, and it is what the unbonding depth is counted in, so the
// claim waits on the parent chain exactly as it does on the testnet.
//
// Run 1 also proves what a staking statement changes: a join and a move carry the staking
// key's statement and are mined; each transaction's size as the wallet measures it is the
// node's; the kit signs a statement up to 10,080 blocks past the tip and refuses one more; a page
// closed between a join's payment and its record reads as that payment waiting, then in a block,
// and joins again from the coin the payment left at the staking address with one transaction, the
// first record then refused in a block; a join and a move at the floor fee rate (the node's
// default -minrelaytxfee) under default relay policy, where the released wallet's sizes are
// refused. Then what a record must hold and whose coins a join may use: any coin at the staking
// address, a payment from another wallet included; at a fee rate twelve times today's, moves until
// one is refused before signing, then the leave. Then the one rule every Sequentia wallet keeps
// for pool steps (oneRuleCases): answers lost and the join made again at once, the earlier one
// refused in a block after the leave; a join again that adds a coin, that coin sent alone, the next
// join still spending the first; three joins again, the one sharing a coin with only the newest
// not sent; a pool's payout and a stranger's payment at the staking address, never used; past its
// last block where the rule binds and the tip taken back under it; the way out, mined, replaced,
// and refused while a join is held; a join again while the earlier one is held and not shown by
// the explorer (R5); a second device joining from the first one's payment (R7); nothing sent
// without its note; a move and a leave made again. Every refusal is forced into a block.
//
//   SEQUENTIAD            the node to run (a node with or without the staking
//                         statement rule; the rule's presence is read from its
//                         -help-debug)
//   STAKE_AUTH_HEIGHT     with a node that has the rule: the height it binds
//                         from in run 1 (-posstakeauthheight; default 1)
//   RELEASED_PKG          optional: a web build of the kit from before statements
//   RELEASED_MODULE       optional: stake-records.js as released, beside an
//                         explorer-script-hash.js; with RELEASED_PKG, the
//                         released wallet's join and move are run too
//   TEST_RUNNER_PORT_MIN  ports are taken from here up (else the OS picks)
//   STAKE_WORK            where the nodes keep their data (else [workdir], else a
//                         temporary directory, deleted at the end)
//
// Needs pkg/ (the lwk_wasm build). Stops its nodes. tooling/idle-stake-drive.mjs
// imports this file's chain and helpers.
import { spawn, spawnSync } from 'node:child_process'
import { createServer } from 'node:http'
import { createServer as tcpServer } from 'node:net'
import { readFileSync, mkdtempSync, rmSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createHash, randomBytes } from 'node:crypto'
import { secp256k1, sha256 } from '../btc.js'
import init, * as LWK from '../pkg/lwk_wasm.js'
import { reapplyUnseen, doubleCounted } from '../own-txs.js'
const lwk = LWK
// The module under test: the tree's, or a copy changed by one mutation (SR_MODULE, a path).
const SR = await import(process.env.SR_MODULE ? pathToFileURL(process.env.SR_MODULE).href : '../stake-records.js')
const { STAKE_WORDS } = await import(process.env.SR_MODULE ? pathToFileURL(process.env.SR_MODULE.replace(/stake-records\.js$/, 'stake-words.js')).href : '../stake-words.js')

const root = fileURLToPath(new URL('..', import.meta.url))
const EXE = process.env.SEQUENTIAD || 'sequentiad'
// Where the nodes keep their data: STAKE_WORK, else the first argument when run directly, else a
// fresh temporary directory.
const RUN_DIRECT = import.meta.url === pathToFileURL(process.argv[1]).href
const WORK = process.env.STAKE_WORK || (RUN_DIRECT && process.argv[2]) || mkdtempSync(join(tmpdir(), 'stake-records-'))
mkdirSync(WORK, { recursive: true })

const ONE_RULE_ONLY = !!process.env.ONE_RULE_ONLY
const COIN = 100_000_000n
const UNBONDING = 5        // the chain's unbonding period, blocks: the bond's csv
const UNBOND_DEPTH = 3     // parent-chain blocks an unbonding output waits before its claim
const FEE_RATE = 2000      // the page's DEFAULT_FEERATE, atoms per 1000 vbytes
// A published test mnemonic: the wallet holds nothing outside these runs.
const MNEMONIC = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about'

let failures = 0
const log = (...a) => console.log(...a)
function check(cond, what, detail) {
  if (cond) log('  ok   ' + what)
  else { failures++; log('  FAIL ' + what + (detail != null ? ' (' + detail + ')' : '')) }
}
async function refused(p, re, what) {
  try { await p; failures++; log('  FAIL ' + what + ': accepted') }
  catch (e) {
    const m = String(e?.message ?? e)
    if (re.test(m)) log('  ok   ' + what + ': ' + m.slice(0, 160))
    else { failures++; log('  FAIL ' + what + ': refused for another reason: ' + m.slice(0, 300)) }
  }
}

// ------------------------------------------------------------------ keys
const hex = (b) => Buffer.from(b).toString('hex')
const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'
function base58check(payload) {
  const d = createHash('sha256').update(createHash('sha256').update(payload).digest()).digest()
  const b = Buffer.concat([payload, d.subarray(0, 4)])
  let n = BigInt('0x' + b.toString('hex')), s = ''
  while (n > 0n) { s = B58[Number(n % 58n)] + s; n /= 58n }
  for (const x of b) { if (x === 0) s = '1' + s; else break }
  return s
}
function randomKey() {
  const sk = randomBytes(32)
  return { wif: base58check(Buffer.concat([Buffer.from([0xef]), sk, Buffer.from([1])])),
           pub: hex(secp256k1.getPublicKey(sk, true)) }
}

// ------------------------------------------------------------------ node
// A port nothing is listening on: from TEST_RUNNER_PORT_MIN up when set, else from the OS.
const PORT_MIN = Number(process.env.TEST_RUNNER_PORT_MIN || 0)
let nextPort = PORT_MIN
function tryPort(p) {
  return new Promise((ok) => { const s = tcpServer(); s.once('error', () => ok(null)); s.listen(p, '127.0.0.1', () => { const got = s.address().port; s.close(() => ok(got)) }) })
}
async function freePort() {
  if (!PORT_MIN) return tryPort(0)
  while (nextPort < PORT_MIN + 2000) { const p = await tryPort(nextPort++); if (p) return p }
  throw new Error('no free port from ' + PORT_MIN)
}

// Whether this node has the staking statement rule, and from which height run 1 binds it.
const HAS_RULE = /-posstakeauthheight/.test(spawnSync(EXE, ['-help-debug'], { encoding: 'utf8' }).stdout || '')
const AUTH_HEIGHT = HAS_RULE ? Number(process.env.STAKE_AUTH_HEIGHT || 1) : null
const ruleAt = async (node) => HAS_RULE && (await node.tip()) + 1 >= AUTH_HEIGHT
class Node {
  constructor(name, chainArgs) {
    this.dir = join(WORK, name); rmSync(this.dir, { recursive: true, force: true }); mkdirSync(this.dir, { recursive: true })
    this.chainArgs = chainArgs
  }
  async start(extra = []) {
    this.port = await freePort()
    const args = ['-chain=elementsregtest', '-datadir=' + this.dir, '-rpcport=' + this.port, '-port=' + await freePort(),
      '-listen=0', '-server', '-printtoconsole=0', '-rpcuser=u', '-rpcpassword=p', '-disablewallet', '-txindex=1',
      '-par=1', '-persistmempool=0', ...this.chainArgs(), ...extra]
    this.proc = spawn(EXE, args, { stdio: 'ignore' })
    this.exited = new Promise((ok) => this.proc.on('exit', ok))
    for (let i = 0; i < 300; i++) {
      try { await this.rpc('getblockcount'); return } catch { await new Promise((r) => setTimeout(r, 200)) }
    }
    throw new Error('sequentiad did not answer; see ' + join(this.dir, 'elementsregtest', 'debug.log'))
  }
  async stop() {
    try { await this.rpc('stop') } catch {}
    await Promise.race([this.exited, new Promise((r) => setTimeout(r, 30000))])
    try { this.proc.kill() } catch {}
  }
  async rpc(method, ...params) {
    const r = await fetch('http://127.0.0.1:' + this.port + '/', {
      method: 'POST', headers: { Authorization: 'Basic ' + Buffer.from('u:p').toString('base64') },
      body: JSON.stringify({ jsonrpc: '1.0', id: 1, method, params }) })
    const j = await r.json()
    if (j.error) throw new Error(j.error.message || JSON.stringify(j.error))
    return j.result
  }
  async tip() { return this.rpc('getblockcount') }
  // A block replaced by invalidateblock: the producer signs no other block at that height for about
  // a round, so a refusal then is tried again, for ten seconds at most.
  async generate(wif) {
    for (let i = 0; ; i++) {
      try { return await this.rpc('generateposblock', wif) } catch (e) {
        if (i >= 50 || !/not accepted|signs no other block/.test(String(e.message))) throw e
        await new Promise((r) => setTimeout(r, 200))
      }
    }
  }
  async produce(wif) {
    const r = await this.generate(wif)
    const b = await this.rpc('getblock', r.hash, 1)
    return { height: b.height, tx: b.tx }
  }
}

// The parent chain: its own node, mined to an anyone-can-spend script.
async function parentChain(name) {
  const node = new Node(name + '-parent', () => ['-validatepegin=0', '-initialfreecoins=0', '-con_blocksubsidy=5000000000',
    '-anyonecanspendaremine=1', '-signblockscript=51'])
  await node.start()
  node.genesis = await node.rpc('getblockhash', 0)
  node.mine = async (n = 1) => { await node.rpc('generatetodescriptor', n, 'raw(51)') }
  await node.mine(5)
  return node
}

// Mine `n` parent blocks and give the Sequentia node time to see them (it
// polls its parent every second), so the next block it produces anchors there.
async function advanceParent(parent, n = 1) {
  await parent.mine(n)
  await new Promise((r) => setTimeout(r, 1500))
}

function chainArgs(producerPub, parent, extra = []) {
  return () => ['-con_pos=1', '-posvrf=1', '-posslotinterval=1', '-signblockscript=51', '-initialfreecoins=2100000000000000',
    '-anyonecanspendaremine=0', '-con_blocksubsidy=0', '-con_connect_genesis_outputs=1', '-validatepegin=0',
    '-con_default_blinded_addresses=0', `-posunbonding=${UNBONDING}`, `-posunbonddepth=${UNBOND_DEPTH}`,
    '-pospayoutnotice=3', `-staker=${producerPub}:${COIN}`,
    '-con_bitcoin_anchor=1', '-validateanchor=1', '-anchorpollinterval=1', '-anchorminconf=1',
    '-mainchainrpchost=127.0.0.1', `-mainchainrpcport=${parent.port}`, '-mainchainrpcuser=u', '-mainchainrpcpassword=p',
    `-parentgenesisblockhash=${parent.genesis}`, ...extra]
}

// ------------------------------------------------------------------ Esplora shim
// The subset of the Esplora API the wallet's scan and stake-records.js read,
// answered from the node's RPC. Re-indexed whenever the tip or mempool moves.
function shim(node) {
  const blocks = new Map()          // hash -> getblock verbosity 2
  const hidden = new Set()          // mempool transactions the explorer has not shown yet
  let cache = null
  let m0
  const atoms = (v) => v == null ? undefined : Math.round(v * 1e8)
  async function index() {
    const best = await node.rpc('getbestblockhash')
    const pool = await node.rpc('getrawmempool')
    const key = best + ':' + pool.join(',') + ':' + [...hidden].join(',')
    if (cache && cache.key === key) return cache
    const height = await node.rpc('getblockcount')
    const txs = new Map(), order = []
    for (let h = 0; h <= height; h++) {
      const hash = await node.rpc('getblockhash', h)
      if (!blocks.has(hash)) blocks.set(hash, await node.rpc('getblock', hash, 2))
      const b = blocks.get(hash)
      for (const t of b.tx) { txs.set(t.txid, { t, status: { confirmed: true, block_height: h, block_hash: hash, block_time: b.time } }); order.push(t.txid) }
    }
    for (const id of pool) {
      if (hidden.has(id)) continue
      try { const t = await node.rpc('getrawtransaction', id, true); txs.set(id, { t, status: { confirmed: false } }); order.push(id) } catch {}
    }
    const byScript = new Map(), byAddr = new Map(), spends = new Map()
    const note = (m, k, id) => { if (!m.has(k)) m.set(k, new Set()); m.get(k).add(id) }
    for (const id of order) {
      const { t } = txs.get(id)
      t.vout.forEach((o) => {
        const spk = o.scriptPubKey.hex
        note(byScript, createHash('sha256').update(Buffer.from(spk, 'hex')).digest('hex'), id)
        if (o.scriptPubKey.address) note(byAddr, o.scriptPubKey.address, id)
      })
      for (const i of t.vin) {
        if (i.coinbase || !i.txid) continue
        spends.set(i.txid + ':' + i.vout, { txid: id, vin: t.vin.indexOf(i) })
        const prev = txs.get(i.txid)
        if (prev) {
          const o = prev.t.vout[i.vout]
          note(byScript, createHash('sha256').update(Buffer.from(o.scriptPubKey.hex, 'hex')).digest('hex'), id)
          if (o.scriptPubKey.address) note(byAddr, o.scriptPubKey.address, id)
        }
      }
    }
    cache = { key, best, height, txs, order, byScript, byAddr, spends }
    return cache
  }
  function esploraTx(c, id) {
    const { t, status } = c.txs.get(id)
    const out = (o) => ({ scriptpubkey: o.scriptPubKey.hex, scriptpubkey_address: o.scriptPubKey.address, value: atoms(o.value), asset: o.asset })
    return {
      txid: id, status,
      vin: t.vin.map((i) => i.coinbase ? { is_coinbase: true } : {
        txid: i.txid, vout: i.vout, is_coinbase: false,
        prevout: c.txs.has(i.txid) ? out(c.txs.get(i.txid).t.vout[i.vout]) : null }),
      vout: t.vout.map(out),
    }
  }
  // Newest first, mempool before confirmed, as Esplora lists them.
  function history(c, ids) {
    const list = c.order.filter((id) => ids && ids.has(id)).reverse()
    return list.map((id) => esploraTx(c, id))
  }
  async function handle(req, body) {
    const u = new URL(req.url, 'http://x'); const p = u.pathname.replace(/^\/api/, '')
    if (process.env.SHIM_LOG) log("    shim " + req.method + " " + p)
    // As this network's explorer answers a send (its server passes on the last line of the node's
    // error, with no code).
    if (req.method === 'POST' && p === '/tx') {
      try { return [200, await node.rpc('sendrawtransaction', body.trim())] }
      catch (e) { return [400, String(e.message).trim().split('\n').pop()] }
    }
    if (req.method === 'GET' && (m0 = p.match(/^\/delegation\/([^/]+)$/))) {
      if (!/^0[23][0-9a-f]{64}$/.test(m0[1])) return [400, { error: 'invalid controller' }]
      const before = await node.rpc('getbestblockhash')
      const map = await node.rpc('getdelegationinfo')
      const after = await node.rpc('getbestblockhash')
      if (before !== after) return [502, { error: 'tip moved during delegation snapshot' }]
      const height = await node.rpc('getblockcount')
      const signer = map && typeof map === 'object' && typeof map[m0[1]] === 'string' ? map[m0[1]].toLowerCase() : null
      return [200, { controller: m0[1], signer, tip: { height, hash: after }, age_s: 0 }]
    }
    // A transaction the explorer has not shown yet (`hide`): as if it were not there.
    // (As the explorer answers for an id it does not know: /status and /outspend answer, the rest is 404.)
    if ((m0 = p.match(/^\/tx\/([0-9a-f]{64})(\/.*)?$/)) && hidden.has(m0[1]))
      return m0[2] === '/status' ? [200, { confirmed: false }] : /^\/outspend\//.test(m0[2] || '') ? [200, { spent: false }] : [404, 'Transaction not found']
    const c = await index()
    let m
    if (p === '/blocks/tip/height') return [200, String(c.height)]
    if (p === '/blocks/tip/hash') return [200, c.best]
    if ((m = p.match(/^\/block-height\/(\d+)$/))) return [200, await node.rpc('getblockhash', Number(m[1]))]
    if ((m = p.match(/^\/block\/([0-9a-f]{64})\/header$/))) return [200, await node.rpc('getblockheader', m[1], false)]
    if ((m = p.match(/^\/block\/([0-9a-f]{64})$/))) {
      const h = await node.rpc('getblockheader', m[1], true)
      return [200, { id: h.hash, height: h.height, previousblockhash: h.previousblockhash, timestamp: h.time, mediantime: h.mediantime }]
    }
    if ((m = p.match(/^\/tx\/([0-9a-f]{64})$/))) return c.txs.has(m[1]) ? [200, esploraTx(c, m[1])] : [404, 'Transaction not found']
    if ((m = p.match(/^\/tx\/([0-9a-f]{64})\/status$/))) return c.txs.has(m[1]) ? [200, c.txs.get(m[1]).status] : [404, 'Transaction not found']
    if ((m = p.match(/^\/tx\/([0-9a-f]{64})\/hex$/))) return c.txs.has(m[1]) ? [200, c.txs.get(m[1]).t.hex] : [404, 'Transaction not found']
    if ((m = p.match(/^\/tx\/([0-9a-f]{64})\/raw$/))) return c.txs.has(m[1]) ? [200, Buffer.from(c.txs.get(m[1]).t.hex, 'hex')] : [404, 'Transaction not found']
    if ((m = p.match(/^\/tx\/([0-9a-f]{64})\/outspend\/(\d+)$/))) {
      const s = c.spends.get(m[1] + ':' + m[2])
      return [200, s ? { spent: true, txid: s.txid, vin: s.vin, status: c.txs.get(s.txid).status } : { spent: false }]
    }
    if ((m = p.match(/^\/address\/([^/]+)\/txs$/))) return [200, history(c, c.byAddr.get(m[1]))]
    // Paged as Esplora pages an address with more than 25 confirmed transactions (the staking
    // address, scanned by the wallet built with the key, soon has that many).
    if ((m = p.match(/^\/address\/([^/]+)\/txs\/chain\/([0-9a-f]{64})$/))) {
      const all = history(c, c.byAddr.get(m[1])).filter((t) => t.status.confirmed)
      const at = all.findIndex((t) => t.txid === m[2])
      return [200, at < 0 ? [] : all.slice(at + 1, at + 26)]
    }
    if ((m = p.match(/^\/scripthash\/([0-9a-f]{64})\/txs$/))) return [200, history(c, c.byScript.get(m[1])).slice(0, 25)]
    if ((m = p.match(/^\/scripthash\/([0-9a-f]{64})\/txs\/chain\/([0-9a-f]{64})$/))) {
      const all = history(c, c.byScript.get(m[1])).filter((t) => t.status.confirmed)
      const at = all.findIndex((t) => t.txid === m[2])
      return [200, at < 0 ? [] : all.slice(at + 1, at + 26)]
    }
    if ((m = p.match(/^\/scripthash\/([0-9a-f]{64})\/utxo$/))) {
      const out = []
      for (const id of c.byScript.get(m[1]) || []) {
        const { t, status } = c.txs.get(id)
        t.vout.forEach((o, n) => {
          if (createHash('sha256').update(Buffer.from(o.scriptPubKey.hex, 'hex')).digest('hex') !== m[1]) return
          if (c.spends.has(id + ':' + n)) return
          out.push({ txid: id, vout: n, value: atoms(o.value), asset: o.asset, status })
        })
      }
      return [200, out]
    }
    return [404, 'not in this shim: ' + p]
  }
  const srv = createServer((req, res) => {
    let body = ''
    req.on('data', (d) => { body += d })
    req.on('end', async () => {
      try {
        const [code, val] = await handle(req, body)
        const isBuf = Buffer.isBuffer(val)
        res.writeHead(code, { 'Content-Type': isBuf ? 'application/octet-stream' : typeof val === 'string' ? 'text/plain' : 'application/json',
          'Access-Control-Allow-Origin': '*' })
        res.end(isBuf || typeof val === 'string' ? val : JSON.stringify(val))
      } catch (e) { res.writeHead(500); res.end(String(e?.message ?? e)) }
    })
  })
  return freePort().then((port) => new Promise((ok) => srv.listen(port, '127.0.0.1', () => ok({ srv, hidden, url: `http://127.0.0.1:${srv.address().port}/api` }))))
}

// ------------------------------------------------------------------ the wallet
// The page's wallet, as index.html builds it: a signer and a Wollet on the
// slip77 wpkh descriptor, an EsploraClient, and broadcasts that teach the
// wollet what it spent.
async function wallet(node, esploraUrl, lwk = LWK, mnemonic = MNEMONIC) {
  const policy = (await node.rpc('getsidechaininfo')).pegged_asset
  const genesis = await node.rpc('getblockhash', 0)
  const network = lwk.Network.regtestWithGenesis(new lwk.AssetId(policy), genesis)
  const signer = new lwk.Signer(new lwk.Mnemonic(mnemonic), network)
  // Built with the staking key, as the page builds it: the coins at the staking address are the
  // wallet's own (a kit from before that ignores the extra argument).
  let wollet = new lwk.Wollet(network, signer.wpkhSlip77Descriptor(), signer.stakerPublicKey())
  const client = new lwk.EsploraClient(network, esploraUrl, false, 1, false)
  const W = { network, signer, wollet, client, policy, store: new Map(), url: esploraUrl }
  // As the page keeps them (index.html noteOwnTx, reapplyOwnTxs; own-txs.js): its own sends, put
  // back after every scan that has not returned them yet; `forget` takes one out.
  W.ring = []
  W.sync = async () => {
    // As the page's sync: the scan's update, then the replay (own-txs.js reapplyUnseen: a send whose
    // coin a transaction the wallet holds spends leaves it first), then the wallet read again from
    // empty when a coin is counted unspent that a transaction it holds spends (doubleCounted).
    const replay = () => {
      const ring = W.ring.map((hex) => ({ hex, at: Date.now() }))
      reapplyUnseen(wollet, ring, (hex) => new lwk.Transaction(hex))
      W.ring = ring.map((e) => e.hex)
    }
    const u = await client.fullScan(wollet); if (u) wollet.applyUpdate(u)
    replay()
    if (doubleCounted(wollet).length) {
      wollet = W.wollet = new lwk.Wollet(network, signer.wpkhSlip77Descriptor(), signer.stakerPublicKey())
      const v = await client.fullScan(wollet); if (v) wollet.applyUpdate(v)
      replay()
    }
  }
  W.forget = (txid) => { W.ring = W.ring.filter((h) => new lwk.Transaction(h).txid().toString() !== txid) }
  // As the page sends (index.html broadcastSeqRaw): POSTed to the explorer, whose refusal is the
  // error's text; once taken, applied to the wallet and kept in the replay.
  W.broadcast = async (rawHex) => {
    const r = await fetch(esploraUrl + '/tx', { method: 'POST', body: rawHex })
    const t = (await r.text()).trim()
    if (!r.ok) throw new Error(t || ('HTTP ' + r.status))
    const tx = new lwk.Transaction(rawHex)
    try { wollet.applyTransaction(tx) } catch {}
    W.ring.push(rawHex)
    return t
  }
  W.address = () => wollet.address(undefined).address().toUnconfidential().toString()
  const storage = {
    getItem: (k) => W.store.has(k) ? W.store.get(k) : null,
    setItem: (k, v) => W.store.set(k, String(v)),
    removeItem: (k) => W.store.delete(k),
  }
  // A join's payment, as the page builds it (index.html joinCoins, buildPayment): the fewest
  // confirmed, explicit coins of the policy asset, largest first.
  const joinCoins = () => {
    const spendable = typeof wollet.spendableUtxos === 'function' ? wollet.spendableUtxos() : wollet.utxos()
    const out = []
    for (const u of spendable) {
      try {
        const sec = u.unblinded(), o = u.outpoint()
        out.push({ txid: o.txid().toString(), vout: o.vout(), asset: sec.asset().toString(),
          explicit: !sec.isExplicit || sec.isExplicit(), height: u.height() ?? null, atoms: BigInt(sec.value()) })
      } catch {}
    }
    return out
  }
  // A join again's coins that must be spent (`must`) come first, whatever they are (index.html
  // buildPayment).
  const buildPayment = (pubkey, atoms, rate, must = []) => {
    const key = (c) => c.txid + ':' + Number(c.vout)
    const held = new Set(joinCoins().map(key))
    if (!must.every((c) => held.has(key(c)))) throw new Error(STAKE_WORDS.coinsNotRead)
    const forced = new Set(must.map(key))
    const coins = SR.paymentCoins(joinCoins(), policy).filter((c) => !forced.has(key(c)))
    let last = null
    for (let k = (coins.length && !must.length) ? 1 : 0; k <= coins.length; k++) {
      const pick = [...must, ...coins.slice(0, k)].map((c) => new lwk.OutPoint(c.txid + ':' + c.vout))
      try { return network.txBuilder().setWalletUtxos(pick).addRecordAuthorization(pubkey, atoms).feeRate(rate).finish(wollet) }
      catch (e) { last = e; if (!/insufficient funds/i.test(String(e?.message ?? e))) throw e }
    }
    throw SR.joinShortError(last, coins.reduce((t, c) => t + c.atoms, 0n))
  }
  W.joinCoins = joinCoins
  // A payment to a staking key by the kit's own choice of coins: a stranger's, a pool's payout,
  // another device's. Not a join's (that is the page's buildPayment).
  W.payKey = async (pubkey, atoms) => {
    const pset = network.txBuilder().addRecordAuthorization(pubkey, atoms).feeRate(FEE_RATE).finish(wollet)
    const tx = wollet.finalize(signer.sign(pset)).extractTx()
    return { hex: tx.toString(), txid: tx.txid().toString(), fee: BigInt(tx.fee(network.policyAsset())) }
  }
  W.ctx = (over = {}) => ({
    lwk, network,
    mnemonic: () => mnemonic,
    stakerPublicKey: () => signer.stakerPublicKey(),
    stakerScript: () => '0014' + hex(createHash('ripemd160').update(sha256(Buffer.from(signer.stakerPublicKey(), 'hex'))).digest()),
    esplora: (path) => fetch(esploraUrl + path),
    delegation: (controller) => fetch(SR.explorerOrigin(esploraUrl) + '/delegation/' + controller),
    broadcast: W.broadcast,
    signAuthorization: async (pubkey, atoms) => {
      // A join's payment is built after a scan, as the page's review makes one (index.html
      // reviewJoin): its coins are the confirmed ones that scan shows.
      await W.sync()
      const pset = buildPayment(pubkey, atoms, over.feeRate ?? FEE_RATE)
      const tx = wollet.finalize(signer.sign(pset)).extractTx()
      return { hex: tx.toString(), txid: tx.txid().toString(), fee: BigInt(tx.fee(network.policyAsset())) }
    },
    // The page's own: built unsigned for the review, signed on Confirm while its coins are unspent.
    planAuthorization: async (pubkey, atoms, opts = {}) => {
      // A join's payment is built after a scan, as the page's review makes one (index.html
      // reviewJoin): its coins are the confirmed ones that scan shows. A join again's family
      // transactions leave the replay for this build alone (index.html withFamilyFreed).
      await W.sync()
      const keep = W.ring.filter((h) => (opts.free || []).includes(new lwk.Transaction(h).txid().toString()))
      for (const t of opts.free || []) W.forget(t)
      let pset
      try { if (keep.length) await W.sync(); pset = buildPayment(pubkey, atoms, over.feeRate ?? FEE_RATE, opts.must || []) }
      finally { W.ring.push(...keep); await W.sync() }
      let fee = 0n
      for (const o of pset.outputs()) if (o.scriptPubkey().bytes().length === 0 && o.asset() && o.asset().toString() === policy) fee += BigInt(o.amount())
      return { atoms, fee, inputs: pset.inputs().map((i) => ({ txid: i.previousTxid().toString(), vout: Number(i.previousVout()) })), pset: pset.toString(),
        must: opts.must || [], free: opts.free || [] }
    },
    signPlannedAuthorization: async (plan) => {
      const keep = W.ring.filter((h) => (plan.free || []).includes(new lwk.Transaction(h).txid().toString()))
      for (const t of plan.free || []) W.forget(t)
      try {
        if (keep.length) await W.sync()
        const coins = typeof wollet.spendableUtxos === 'function' ? wollet.spendableUtxos() : wollet.utxos()
        const have = new Set(coins.map((u) => { const o = u.outpoint(); return o.txid().toString() + ':' + o.vout() }))
        if (!plan.inputs.every((i) => have.has(i.txid + ':' + i.vout))) { const e = new Error(SR.STEP_CHANGED); e.code = 'step-changed'; throw e }
        const tx = wollet.finalize(signer.sign(new lwk.Pset(plan.pset))).extractTx()
        return { hex: tx.toString(), txid: tx.txid().toString(), fee: BigInt(tx.fee(network.policyAsset())) }
      } finally { W.ring.push(...keep); if (keep.length) await W.sync() }
    },
    // The coins at the staking address that can fund a record, from the wallet itself, as the page reads them.
    keyCoins: async () => (typeof wollet.stakingKeyCoins === 'function' ? wollet.stakingKeyCoins() : [])
      .filter((c) => c.asset === policy && !c.confidential && c.spendable)
      .map((c) => ({ txid: c.txid, vout: Number(c.vout), atoms: BigInt(c.value), confirmed: c.height != null })),
    walletTxs: () => wollet.transactions().map((t) => ({ txid: t.txid().toString(), hex: t.tx().toString(), height: t.height() ?? null })),
    // As the page tests it (index.html ownUnconfirmed): every input the wallet's, down to a block.
    spendsOnlyOwn: async (txid) => {
      if (!wollet.transactions().some((t) => t.txid().toString() === txid)) await W.sync()
      if (!wollet.transactions().some((t) => t.txid().toString() === txid)) return null
      const txs = new Map(); for (const t of wollet.transactions()) txs.set(t.txid().toString(), t)
      const own = (id, depth) => {
        const t = txs.get(id); if (!t || depth > 100) return false
        const ins = t.inputs(); if (!ins.length) return false
        for (const i of ins) { const o = i.get(); if (!o || (o.height() == null && !own(o.outpoint().txid().toString(), depth + 1))) return false }
        return true
      }
      try { return own(txid, 0) } catch { return false }
    },
    tipHeight: () => node.tip(),
    recordsV2Height: 1,
    feeRate: FEE_RATE,
    hints: () => [[], []],
    anchorHeightOf: async (hash) => (await node.rpc('getblockheader', hash)).anchorheight,
    spendAnchorHeight: async () => (await node.rpc('getblockheader', await node.rpc('getbestblockhash'))).anchorheight,
    unbondDepth: UNBOND_DEPTH,
    store: storage,
    stakesKey: 'swk.sequentia.stakes',
    ...over,
  })
  return W
}

// Fund the wallet from the genesis output (anyone-can-spend), while the node
// still accepts non-standard transactions; then it is restarted on its
// default relay policy, under which everything after must relay.
async function fund(node, W, producer) {
  await node.produce(producer.wif)
  const g = await node.rpc('getblock', await node.rpc('getblockhash', 0), 2)
  let src = null
  for (const t of g.tx) t.vout.forEach((o, n) => { if (!src && o.scriptPubKey.hex === '51' && o.value > 0) src = { txid: t.txid, vout: n, value: o.value } })
  const a0 = W.wollet.address(0).address().toUnconfidential().toString()
  const a1 = W.wollet.address(1).address().toUnconfidential().toString()
  const raw = await node.rpc('createrawtransaction', [{ txid: src.txid, vout: src.vout }],
    [{ [a0]: 1000 }, { [a1]: Number((src.value - 1000 - 0.001).toFixed(8)) }, { fee: 0.001 }])
  const id = await node.rpc('sendrawtransaction', raw)
  const b = await node.produce(producer.wif)
  if (!b.tx.includes(id)) throw new Error('funding not mined')
  await node.stop(); await node.start()
  await W.sync()
}

async function vsize(node, txid) { return (await node.rpc('getrawtransaction', txid, true)).vsize }
// The wallet's own reading of a transaction's size (stake-records.js txVsize) must be the node's.
const measured = []
async function sizeOf(node, txid, what) {
  const t = await node.rpc('getrawtransaction', txid, true)
  measured.push({ what, txid, node: t.vsize, wallet: SR.txVsize(t.hex) })
  return t.vsize
}
// A block's verdict on transactions, whatever the mempool says: the block the producer makes
// next, taken back (invalidateblock), with the transactions added, its witness commitment and
// merkle root recomputed, judged by testproposedblock, which runs every check a block must pass
// except the leader's signature over its hash (the one thing adding a transaction breaks). The
// node then returns to its block, so the chain advances by one. (generateblock cannot serve: its
// own template fails this chain's coinbase checks before any transaction is looked at.)
const sha256d = (b) => createHash('sha256').update(createHash('sha256').update(b).digest()).digest()
const SHA_K = Uint32Array.from([0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786,
  0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7,
  0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb,
  0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f,
  0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2])
const SHA_IV = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]
// SHA-256 of one 64-byte block from the initial state, without padding: the midstate Elements'
// fast merkle root combines its nodes with.
function midstate(left, right) {
  const blk = Buffer.concat([left, right]), w = new Uint32Array(64)
  for (let i = 0; i < 16; i++) w[i] = blk.readUInt32BE(i * 4)
  const r = (x, n) => (x >>> n) | (x << (32 - n))
  for (let i = 16; i < 64; i++) {
    const s0 = r(w[i - 15], 7) ^ r(w[i - 15], 18) ^ (w[i - 15] >>> 3), s1 = r(w[i - 2], 17) ^ r(w[i - 2], 19) ^ (w[i - 2] >>> 10)
    w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0
  }
  let [a, b, c, d, e, f, g, h] = SHA_IV
  for (let i = 0; i < 64; i++) {
    const t1 = (h + (r(e, 6) ^ r(e, 11) ^ r(e, 25)) + ((e & f) ^ (~e & g)) + SHA_K[i] + w[i]) >>> 0
    const t2 = ((r(a, 2) ^ r(a, 13) ^ r(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) >>> 0
    h = g; g = f; f = e; e = (d + t1) >>> 0; d = c; c = b; b = a; a = (t1 + t2) >>> 0
  }
  const out = Buffer.alloc(32)
  ;[a, b, c, d, e, f, g, h].forEach((v, i) => out.writeUInt32BE((SHA_IV[i] + v) >>> 0, i * 4))
  return out
}
// Elements' ComputeFastMerkleRoot.
function fastRoot(leaves) {
  if (!leaves.length) return Buffer.alloc(32)
  const inner = []
  let count = 0
  for (const leaf of leaves) {
    let h = leaf; count++
    let level = 0
    while ((count & (1 << level)) === 0) { h = midstate(inner[level], h); level++ }
    inner[level] = h
  }
  let level = 0
  while ((count & (1 << level)) === 0) level++
  let h = inner[level]
  while (count !== (1 << level)) {
    count += 1 << level; level++
    while ((count & (1 << level)) === 0) { h = midstate(inner[level], h); level++ }
  }
  return h
}
// One transaction at `at` in `b`: its end, the end of its non-witness part, where each output's
// script is, and the raw witness fields of each input and output.
function splitTx(b, at) {
  let i = at
  const varint = () => { const f = b[i++]; if (f < 0xfd) return f; const n = f === 0xfd ? 2 : f === 0xfe ? 4 : 8; let v = 0; for (let k = n - 1; k >= 0; k--) v = v * 256 + b[i + k]; i += n; return v }
  const bytes = () => { const s = i; const n = varint(); i += n; return b.subarray(s, i) }
  const conf = (kind) => { const p = b[i]; i += p === 0 ? 1 : p === 1 ? (kind === 'value' ? 9 : 33) : 33 }
  i += 4; const flags = b[i++]
  const nIn = varint(), coinbase = []
  for (let k = 0; k < nIn; k++) {
    const nullPrev = b.subarray(i, i + 32).every((x) => x === 0) && b.readUInt32LE(i + 32) === 0xffffffff
    coinbase.push(nullPrev)
    const n = b.readUInt32LE(i + 32); i += 36; bytes(); i += 4
    if (!nullPrev && (n & 0x80000000)) { i += 64; conf('value'); conf('value') }
  }
  const nOut = varint(), scripts = []
  for (let k = 0; k < nOut; k++) { conf('asset'); conf('value'); conf('nonce'); const s = i; const n = varint(); scripts.push({ at: i, len: n, start: s }); i += n }
  i += 4
  const stripped = i, inWit = [], outWit = []
  if (flags & 1) {
    for (let k = 0; k < nIn; k++) {
      const f = [bytes(), bytes()]
      const s1 = i; for (let w = varint(); w > 0; w--) bytes(); f.push(b.subarray(s1, i))
      const s2 = i; for (let w = varint(); w > 0; w--) bytes(); f.push(b.subarray(s2, i))
      inWit.push(f)
    }
    for (let k = 0; k < nOut; k++) outWit.push([bytes(), bytes()])
  }
  return { at, end: i, stripped, scripts, inWit, outWit, coinbase, nIn, nOut, flags }
}
function txidOf(b, t) { const nw = Buffer.from(b.subarray(t.at, t.stripped)); nw[4] = 0; return sha256d(nw) }
function witnessLeaf(t) {
  const empty = Buffer.from([0])
  const ins = []
  for (let k = 0; k < t.nIn; k++) {
    const f = t.coinbase[k] || !t.inWit[k] ? [empty, empty, empty, empty] : t.inWit[k]
    ins.push(fastRoot(f.map((x) => sha256d(x))))
  }
  const outs = []
  for (let k = 0; k < t.nOut; k++) outs.push(fastRoot((t.outWit[k] || [empty, empty]).map((x) => sha256d(x))))
  return fastRoot([fastRoot(ins), fastRoot(outs)])
}
async function blockVerdict(node, producer, hexes) {
  const r = await node.generate(producer.wif)
  const blockHex = await node.rpc('getblock', r.hash, 0), headerHex = await node.rpc('getblockheader', r.hash, false)
  if (!blockHex.startsWith(headerHex)) throw new Error('the block does not start with its header')
  const rest = Buffer.from(blockHex.slice(headerHex.length), 'hex')
  let i = 0; const n0 = rest[i++]
  if (n0 >= 0xfd) throw new Error('too many transactions in the block')
  const raws = []
  for (let k = 0; k < n0; k++) { const t = splitTx(rest, i); raws.push(Buffer.from(rest.subarray(i, t.end))); i = t.end }
  for (const h of hexes) raws.push(Buffer.from(h, 'hex'))
  // The coinbase's witness commitment, recomputed over every transaction.
  const cb = raws[0], ct = splitTx(cb, 0)
  const leaves = raws.map((x) => witnessLeaf(splitTx(x, 0)))
  const nonce = (() => { const f = ct.inWit[0][2]; return f.subarray(2, 2 + f[1]) })()
  const commitment = sha256d(Buffer.concat([fastRoot(leaves), nonce]))
  const slot = [...ct.scripts].reverse().find((s) => s.len >= 38 && cb.subarray(s.at, s.at + 6).equals(Buffer.from('6a24aa21a9ed', 'hex')))
  if (!slot) throw new Error('the coinbase commits to no witnesses')
  commitment.copy(cb, slot.at + 6)
  // The merkle root over the transaction ids.
  let level = raws.map((x) => txidOf(x, splitTx(x, 0)))
  while (level.length > 1) {
    if (level.length % 2) level.push(level[level.length - 1])
    const next = []; for (let k = 0; k < level.length; k += 2) next.push(sha256d(Buffer.concat([level[k], level[k + 1]])))
    level = next
  }
  const header = Buffer.from(headerHex, 'hex'); level[0].copy(header, 36)
  const proposal = Buffer.concat([header, Buffer.from([raws.length]), ...raws]).toString('hex')
  await node.rpc('invalidateblock', r.hash)
  let verdict
  try { await node.rpc('testproposedblock', proposal); verdict = 'accepted' } catch (e) { verdict = String(e.message || e) }
  await node.rpc('reconsiderblock', r.hash)
  if (await node.rpc('getbestblockhash') !== r.hash) throw new Error('the node did not return to its block')
  return verdict
}
async function blockRefuses(node, producer, hexes, re, what) {
  const v = await blockVerdict(node, producer, hexes)
  if (v !== 'accepted' && re.test(v)) log('  ok   ' + what + ', in a block: ' + v.slice(0, 160))
  else { failures++; log('  FAIL ' + what + ', in a block: ' + v.slice(0, 300)) }
}
async function blockAccepts(node, producer, hexes, what) {
  const v = await blockVerdict(node, producer, hexes)
  if (v === 'accepted') log('  ok   ' + what + ', valid in that same block')
  else { failures++; log('  FAIL ' + what + ', in a block: ' + v.slice(0, 300)) }
}
const delegatedTo = async (node, me) => (await node.rpc('getdelegationinfo'))[me]
async function inBlock(node, producer, ids, what) {
  const b = await node.produce(producer.wif)
  const all = ids.every((id) => b.tx.includes(id))
  check(all, `${what}: ${ids.join(' + ')} in block ${b.height}`)
  return b.height
}

// The page's bond: TxBuilder.addStakeOutput on the wallet's PSET path.
async function bond(node, W, producer, atoms, csv = UNBONDING) {
  const pub = W.signer.stakerPublicKey()
  const pset = W.network.txBuilder().addStakeOutput(pub, csv, atoms).feeRate(FEE_RATE).finish(W.wollet)
  const tx = W.wollet.finalize(W.signer.sign(pset)).extractTx()
  const txid = await W.broadcast(tx.toString())
  const ctx = W.ctx()
  const stakes = JSON.parse(ctx.store.getItem(ctx.stakesKey) || '[]')
  stakes.push({ pubkey: pub, csv, period: 'test', atoms: atoms.toString(), txid, time: Date.now() })
  ctx.store.setItem(ctx.stakesKey, JSON.stringify(stakes))
  await inBlock(node, producer, [txid], 'bond')
  return txid
}

// ------------------------------------------------------------------ statements
// What sums every output of a transaction: with one coin spent, the coin's value.
const outputsTotal = (hex) => SR.parseTx(hex).outputs.reduce((n, o) => n + (o.value ?? 0n), 0n)

async function leaveNow(node, producer, W, what) {
  const d = await SR.findDelegation(W.ctx({ hints: () => [[], []] }))
  const lv = await SR.buildLeave(W.ctx(), d, W.address())
  await W.broadcast(lv.rawHex)
  await inBlock(node, producer, [lv.txid], what)
  await W.sync()
}

async function statementCases(node, producer, parent, W, me, P, Q, sizes) {
  const rule = await ruleAt(node)
  log(`  -- statements (${rule ? 'the rule binds the next block' : 'no rule binds the next block'})`)
  // Funding (non-standard: it spends the genesis output) restarts the node with no extra flags, so
  // from here it relays under its default policy, standard transactions only.
  const argv = readFileSync(`/proc/${node.proc.pid}/cmdline`, 'utf8').split('\0')
  check(!argv.some((a) => a.startsWith('-acceptnonstdtxn')), 'the node relays under its default policy (no -acceptnonstdtxn)')

  // --- the page closed between a join's payment and its record: a join again spends the payment's coin
  const short = W.ctx({ statementBlocks: 3, statementRuleHeight: rule ? 1 : null })
  const p = await SR.prepareJoin(short, P)
  const closing = W.ctx({ statementBlocks: 3, store: short.store,
    // The tab closes once the payment's broadcast has returned, before the record's is called.
    broadcast: async (h) => { if (h === p.createHex) throw new Error('the record\'s broadcast was called'); await W.broadcast(h); throw new TypeError('the tab closed') } })
  await SR.sendJoin(closing, p).catch(() => {})
  let st = await SR.stakingState(short)
  check(st.row === 8 && st.family && st.family.source.coin && st.family.source.coin.txid === p.authTxid,
    'reopened: its payment waits, its record is shown nowhere (row 8); a join again spends the payment\'s coin',
    `row ${st.row}; the explorer says of the payment ${await (await fetch(W.url + '/tx/' + p.authTxid + '/status')).text()}`)
  await inBlock(node, producer, [p.authTxid], '  the payment, mined')
  st = await SR.stakingState(short)
  check(st.row === 7, '  its payment in a block, its record nowhere (row 7)', `row ${st.row}`)
  let paidAgain = false
  const planAgain = await SR.planJoin(W.ctx({ store: short.store, planAuthorization: async () => { paidAgain = true; throw new Error('paid again') } }), P, { family: st.family })
  const again = await SR.executeJoin(short, planAgain)
  const ra = await SR.sendJoin(short, again)
  await inBlock(node, producer, [ra.createTxid], `joined again from that coin, one transaction (record ${again.recordAtoms}, fee ${again.createFee})`)
  check(!paidAgain && again.authTxid === p.authTxid, '  nothing more was paid')
  check(await delegatedTo(node, me) === P, 'node: delegated to P')
  check(outputsTotal(again.createHex) === BigInt(p.coinAtoms), `nothing lost: record and fee add up to the coin paid, ${p.coinAtoms}`)
  await blockRefuses(node, producer, [p.createHex], /bad-txns-inputs-missingorspent/, '  the first record, its coin spent by the one made again')
  await sizeOf(node, ra.createTxid, 'a join from the staking address')
  await leaveNow(node, producer, W, 'leave')

  // --- the floor rate, the node's default -minrelaytxfee, under default relay policy
  const relay = Math.round((await node.rpc('getnetworkinfo')).relayfee * 1e8)
  log(`  the node's relay floor: ${relay} per 1000 vB`)
  const floor = W.ctx({ feeRate: relay })
  const fj = await SR.prepareJoin(floor, P)
  const fjr = await SR.sendJoin(floor, fj)
  await inBlock(node, producer, [fjr.authTxid, fjr.createTxid], `join at the floor rate (fee ${fj.createFee} for ${fj.createVsize} vB)`)
  check(await delegatedTo(node, me) === P, 'node: delegated to P')
  let d = await SR.findDelegation(W.ctx({ hints: () => [[], []] }))
  // The released wallet's size for a move, at the floor: refused by the relay floor.
  const tip = await node.tip()
  const oldMove = W.ctx().lwk.buildDelegationSpendTx({ ...SR.__test__.spendRecipe(W.ctx(), d, tip), rotateTo: Q,
    feeAtoms: SR.feeForSize(floor, 300).toString() }, W.network)
  await refused(W.broadcast(oldMove.rawHex), /min relay fee not met/, `a move paying for 300 vB at the floor (policy; ${SR.txVsize(oldMove.rawHex)} vB built)`)
  const fm = await SR.buildMove(floor, d, Q)
  await W.broadcast(fm.rawHex)
  await inBlock(node, producer, [fm.txid], `move at the floor rate (fee ${fm.feeAtoms} for ${fm.vsize} vB)`)
  check(await delegatedTo(node, me) === Q, 'node: delegated to Q')
  await leaveNow(node, producer, W, 'leave')

  // --- the released wallet's size for a join, at the floor: the payment is mined, the record
  // refused. The coin left at the staking address is the wallet's: the next join spends it.
  await W.sync()
  const oldFee = SR.feeForSize(floor, 260)
  const auth = await W.ctx({ feeRate: relay }).signAuthorization(me, SR.RECORD_ATOMS + oldFee)
  const oldCreate = W.ctx().lwk.buildDelegationCreateTx({ mnemonic: MNEMONIC, coinTxHex: auth.hex, signer: P,
    recordValue: SR.RECORD_ATOMS.toString(), feeAtoms: oldFee.toString(), locktime: await node.tip() }, W.network)
  await W.broadcast(auth.hex)
  await refused(W.broadcast(oldCreate.rawHex), /min relay fee not met/, `a join paying for 260 vB at the floor (policy; ${SR.txVsize(oldCreate.rawHex)} vB built)`)
  await inBlock(node, producer, [auth.txid], 'the payment alone')
  const coins = await SR.stakingAddressCoins(W.ctx())
  check(coins.length === 1 && coins[0].txid === auth.txid && coins[0].atoms === SR.RECORD_ATOMS + oldFee,
    `the coin left at the staking address is found: ${coins.map((c) => c.atoms).join(', ')}`)
  const kj = await SR.prepareJoin(floor, Q, { keyCoin: coins[0] })
  const kjr = await SR.sendJoin(floor, kj)
  check(kjr.authTxid === auth.txid, 'nothing is paid again')
  await inBlock(node, producer, [kjr.createTxid], `join finished from that coin (record ${kj.recordAtoms}, fee ${kj.createFee})`)
  check(await delegatedTo(node, me) === Q, 'node: delegated to Q')
  check(outputsTotal(kj.createHex) === SR.RECORD_ATOMS + oldFee, 'nothing lost: record and fee add up to the coin')
  check((await SR.stakingAddressCoins(W.ctx())).length === 0, 'no coin left at the staking address')
  await leaveNow(node, producer, W, 'leave')

  if (process.env.RELEASED_PKG && process.env.RELEASED_MODULE) await releasedCases(node, producer, W, me, P, Q, rule)
  else log('  -- the released wallet: not run (RELEASED_PKG and RELEASED_MODULE not set)')
}

// The released wallet: stake-records.js as released, over a kit from before statements.
async function releasedCases(node, producer, W, me, P, Q, rule) {
  log('  -- the released wallet (no statement)')
  const old = await import(join(process.env.RELEASED_PKG, 'lwk_wasm.js'))
  await old.default({ module_or_path: readFileSync(join(process.env.RELEASED_PKG, 'lwk_wasm_bg.wasm')) })
  const OM = await import(process.env.RELEASED_MODULE)
  const O = await wallet(node, W.url, old)
  await O.sync()
  const oc = O.ctx()
  const oj = await OM.prepareJoin(oc, P)
  check(SR.parseTx(oj.createHex).outputs.every((o) => !o.script.startsWith('6a')), 'its record carries no statement')
  if (!rule) {
    const r = await OM.commitJoin(oc, oj)
    await inBlock(node, producer, [r.authTxid, r.createTxid], 'released join, no rule binding')
    check(await delegatedTo(node, me) === P, 'node: delegated to P')
    await O.sync()
    const od = await OM.findDelegation(O.ctx({ hints: () => [[P], []] }))
    const om = await OM.buildMove(oc, od, Q)
    await O.broadcast(om.rawHex)
    await inBlock(node, producer, [om.txid], 'released move, no rule binding')
    check(await delegatedTo(node, me) === Q, 'node: delegated to Q')
    await W.sync()
    await leaveNow(node, producer, W, 'leave')
    return
  }
  // The released join stores both, then sends both: the payment goes, the record is refused.
  const store = W.ctx().store
  store.setItem('swk.sequentia.pendingDelegation', JSON.stringify({ signer: oj.signer, authHex: oj.authHex, authTxid: oj.authTxid,
    createHex: oj.createHex, createTxid: oj.createTxid, time: Date.now() }))
  await O.broadcast(oj.authHex)
  await refused(O.broadcast(oj.createHex), /bad-record-auth/, 'released join, mempool')
  // The producer's block carries the payment from the mempool; the record is added beside it.
  await blockRefuses(node, producer, [oj.createHex], /bad-record-auth/, 'released join')
  const paid = await node.rpc('getrawtransaction', oj.authTxid, true)
  check(paid.confirmations >= 1, `its payment alone was mined, in that block (${oj.authTxid})`)
  // This wallet, opened on that browser's store: the stored join is dropped and said once; the
  // payment's coin is at the staking address, and a Join spends it, with a statement.
  await W.sync()
  check(SR.dropLegacyJoin(W.ctx()) === true && store.getItem('swk.sequentia.pendingDelegation') === null, 'the released wallet\'s stored join is dropped at the first start')
  check(SR.takeNotice(W.ctx()).length === 0, '  nothing said before a reading')
  check((await SR.stakingState(W.ctx())).state === 'none', '  no step waiting: its record was refused')
  const earlier = SR.takeNotice(W.ctx())
  check(earlier.length === 1 && earlier[0].kind === 'earlier' && earlier[0].txid === oj.createTxid && SR.takeNotice(W.ctx()).length === 0,
    '  said once, its record unknown to the chain')
  const left = (await SR.stakingAddressCoins(W.ctx())).find((c) => c.txid === oj.authTxid)
  check(!!left && left.confirmed, `its payment's coin is at the staking address, in the balance: ${left && left.atoms}`)
  // A record is funded only by a coin holding a full join at today's fee, and at most twice that.
  const full = SR.joinRecordAtoms(W.ctx()) + SR.feeFor(W.ctx(), 'create')
  const fits = left.atoms >= full && left.atoms <= 2n * full
  const kc = await SR.keyCoinFor(W.ctx())
  check(fits ? kc && kc.txid === oj.authTxid : kc === null,
    fits ? '  it holds a full join: a join spends it' : `  it holds less than a full join today (${full}): no record takes it, and the join pays from the balance`)
  const re = await SR.prepareJoin(W.ctx(), P, { keyCoin: kc })
  await SR.sendJoin(W.ctx(), re)
  await inBlock(node, producer, kc ? [re.createTxid] : [re.authTxid, re.createTxid], kc ? 'joined from that coin, one transaction' : 'joined, paying first')
  if (!kc) log(`  its payment ${SR.parseTx(re.authHex).inputs.some((i) => i.txid === oj.authTxid) ? 'spent' : 'did not spend'} the released join's coin`)
  check(await delegatedTo(node, me) === P, 'node: delegated to P')
  check(outputsTotal(re.createHex) === BigInt(re.coinAtoms), `nothing lost: record and fee add up to the coin, ${re.coinAtoms}`)
  // The released move of that record: refused.
  await O.sync()
  const od = await OM.findDelegation(O.ctx({ hints: () => [[P], []] }))
  const om = await OM.buildMove(oc, od, Q)
  await refused(O.broadcast(om.rawHex), /bad-record-auth/, 'released move, mempool')
  await blockRefuses(node, producer, [om.rawHex], /bad-record-auth/, 'released move')
  // The same move from this wallet, in that same block's place: valid.
  const nm = await SR.buildMove(W.ctx(), od, Q)
  await blockAccepts(node, producer, [nm.rawHex], 'this wallet\'s move of the same record')
  await W.sync()
  await leaveNow(node, producer, W, 'leave')
}

// tSEQ priced lower on the node itself (its fee exchange rate): every staking transaction pays the
// rate in force, the reference rate at that price, and the network's minimum is rounded as the
// node rounds it.
async function priceCases(node, producer, W, me, P, Q) {
  log('  -- tSEQ priced lower on the node')
  const policy = W.policy
  const setRate = async (R) => node.rpc('setfeeexchangerates', { [policy]: R })
  const feeOut = (tx) => tx.vout.filter((o) => o.scriptPubKey && o.scriptPubKey.type === 'fee').reduce((t, o) => t + Math.round(o.value * 1e8), 0)
  for (const [k, R] of [[4, 25_000_000], [12, 8_333_333]]) {
    await setRate(R)
    const at = (o = {}) => W.ctx({ feeRate: Math.ceil(2000 * 1e8 / R), policyRate: R, hints: () => [[P, Q], []], ...o })
    await W.sync()
    const p = await SR.prepareJoin(at(), P)
    const r = await SR.sendJoin(at(), p)
    await inBlock(node, producer, [r.authTxid, r.createTxid], `join with tSEQ priced ${k} times lower on the node`)
    for (const [what, id] of [['payment', r.authTxid], ['record', r.createTxid]]) {
      const tx = await node.rpc('getrawtransaction', id, true)
      const worth = Math.floor(feeOut(tx) * R / 1e8), target = Math.ceil(2000 * tx.vsize / 1000)
      check(worth >= target, `  its ${what} pays the rate in force: ${feeOut(tx)} atoms, worth ${worth} reference for ${tx.vsize} vB (${target} due)`)
    }
    const d = await SR.findDelegation(at())
    const mv = await SR.buildMove(at(), d, Q)
    await W.broadcast(mv.rawHex)
    await inBlock(node, producer, [mv.txid], `  move at that price (fee ${mv.feeAtoms})`)
    const d2 = await SR.findDelegation(at())
    const lv = await SR.buildLeave(at(), d2, W.address())
    await W.broadcast(lv.rawHex)
    await inBlock(node, producer, [lv.txid], `  leave at that price (fee ${lv.feeAtoms})`)
    await W.sync()
  }
  // At a tSEQ rate of 3.7e7, a leave paid at the network's minimum: the old arithmetic (a per-kvB
  // atom rate rounded up, then the size) is one reference atom short; floorFeeAtoms is not.
  const R = 37_000_000
  await setRate(R)
  const at = (o = {}) => W.ctx({ feeRate: Math.ceil(2000 * 1e8 / R), policyRate: R, hints: () => [[P, Q], []], ...o })
  await W.sync()
  const p = await SR.prepareJoin(at(), P)
  const r = await SR.sendJoin(at(), p)
  await inBlock(node, producer, [r.authTxid, r.createTxid], 'join at a tSEQ rate of 3.7e7')
  const d = await SR.findDelegation(at())
  const tip = await node.tip()
  const leaveAt = (fee) => W.ctx().lwk.buildDelegationSpendTx({ ...SR.__test__.spendRecipe(at(), d, tip), reclaimAddress: W.address(), feeAtoms: String(fee) }, W.network)
  const v = SR.txVsize(leaveAt(100).rawHex)
  const oldFee = Math.ceil(v * Math.ceil(100 * 1e8 / R) / 1000), newFee = Number(SR.floorFeeAtoms(at(), v))
  log(`  leave of ${v} vB at the minimum: the old arithmetic pays ${oldFee} atoms (worth ${Math.floor(oldFee * R / 1e8)}), floorFeeAtoms ${newFee} (worth ${Math.floor(newFee * R / 1e8)}); the node needs ${Math.ceil(100 * v / 1000)}`)
  if (Math.floor(oldFee * R / 1e8) < Math.ceil(100 * v / 1000))
    await refused(W.broadcast(leaveAt(oldFee).rawHex), /min relay fee not met/, '  the old arithmetic\'s fee')
  else log('  (at this size the old arithmetic happens to clear)')
  const good = leaveAt(newFee)
  await W.broadcast(good.rawHex)
  await inBlock(node, producer, [good.txid], `  the leave at floorFeeAtoms (${newFee} atoms)`)
  await setRate(100_000_000)
  await W.sync()
}

// A review whose price moves before Confirm, and a reload on an earlier visit's rates.
async function lastRoundCases(node, producer, W, me, P, Q) {
  log('  -- a price that moves before Confirm, stale rates')
  const policy = W.policy
  const setRate = async (R) => node.rpc('setfeeexchangerates', { [policy]: R })
  const at = (R, o = {}) => W.ctx({ feeRate: Math.ceil(2000 * 1e8 / R), policyRate: R, hints: () => [[P, Q], []], ...o })
  const pool = async () => node.rpc('getrawmempool')
  await setRate(100_000_000)
  await W.sync()
  let ctx

  // 2. A review whose price moves before Confirm: planned at 1:1, tSEQ then 25 times cheaper on
  // the node. Confirm sends nothing and the review is opened again; the new one is mined.
  await W.sync()
  ctx = at(100_000_000)
  const jp = await SR.planJoin(ctx, P)
  await setRate(4_000_000)
  const later = at(4_000_000)
  const noteKey = `${SR.LAST_RECORD_KEY}.${later.stakerPublicKey()}`
  const before = (await pool()).length, noteBefore = later.store.getItem(noteKey)
  await refused(SR.executeJoin(later, jp), /Something changed since this was shown/, 'a join planned before the price fell: Confirm')
  check((await pool()).length === before && later.store.getItem(noteKey) === noteBefore, '  nothing sent, nothing noted')
  const jp2 = await SR.planJoin(later, P)
  const j2 = await SR.sendJoin(later, await SR.executeJoin(later, jp2))
  await inBlock(node, producer, [j2.authTxid, j2.createTxid], `  the review opened again (payment fee ${jp2.payment.fee}, record fee ${jp2.createFee}), mined`)
  await setRate(100_000_000)
  const d = await SR.findDelegation(at(100_000_000))
  const lp = SR.planLeave(at(100_000_000), d)
  await setRate(4_000_000)
  await refused(SR.executeLeave(at(4_000_000), lp, d, W.address()), /Something changed since this was shown/, 'a leave planned before the price fell: Confirm')
  const lp2 = SR.planLeave(at(4_000_000), d)
  const lv = await SR.executeLeave(at(4_000_000), lp2, d, W.address())
  check(lv.feeAtoms <= lp2.fee, `  the fee paid (${lv.feeAtoms}) is no more than shown (${lp2.fee})`)
  await W.broadcast(lv.rawHex)
  await inBlock(node, producer, [lv.txid], '  the leave opened again, mined')
  await W.sync()

  // 3. A reload with the rates of an earlier visit (1:1) while the node prices tSEQ 25 times
  // lower: nothing is built or sent until this session's rates are read.
  const stale = at(100_000_000, { ratesRead: false })
  await refused(SR.planJoin(stale, P), /fees have not been read yet/, 'a join before this session\'s rates are read')
  const fresh = at(4_000_000)
  const sj = await SR.sendJoin(fresh, await SR.prepareJoin(fresh, P))
  await inBlock(node, producer, [sj.authTxid, sj.createTxid], '  once read, a join at today\'s rates, mined')
  // What the old wallet did, on the node: a leave built on the stale rate is refused, and the
  // refusal reads in plain words, never the node's.
  const d3 = await SR.findDelegation(fresh)
  const staleLeave = await SR.buildLeave(at(100_000_000, { feeRate: 100 }), d3, W.address())
  const err = await W.broadcast(staleLeave.rawHex).then(() => null, (e) => e)
  check(err && /min relay fee not met/.test(String(err.message)), `  a leave on the stale rate: the node says "${String(err && err.message).match(/min relay fee not met[^"]*/)}"`)
  check(SR.refusalWords(err) === SR.REFUSED_FEE, `  the page says: "${SR.refusalWords(err)}"`)
  const goodLeave = await SR.buildLeave(fresh, d3, W.address())
  await W.broadcast(goodLeave.rawHex)
  await inBlock(node, producer, [goodLeave.txid], '  the leave on this session\'s rates, mined')
  await setRate(100_000_000)
  await W.sync()
}

// What a record must hold, coins others pay to the staking key, and joins that race.
// The kit's one wallet: a coin left at the staking address by a join that did not finish, by a
// payout and by a stranger's payment is each in the wallet's balance and spent by an ordinary send.
async function keyCoinsInTheWallet(node, producer, W, me, P) {
  log('  -- coins at the staking address are the wallet\'s own')
  if (typeof W.wollet.stakingKeyCoins !== 'function') { check(false, 'this kit has no stakingKeyCoins: pkg/ is not the one-wallet build'); return }
  const bal = (w) => { const j = w.balance().toJSON(); const v = j instanceof Map ? j.get(W.policy) : j[W.policy]; return BigInt(v ?? 0) }
  // Without the key: the same phrase's wallet, built as before.
  const bare = new LWK.Wollet(W.network, W.signer.wpkhSlip77Descriptor())
  const syncBare = async () => { const u = await W.client.fullScan(bare); if (u) bare.applyUpdate(u) }
  await W.sync()
  // A join that did not finish: its payment is mined, its record never sent.
  const unfinished = await SR.prepareJoin(W.ctx(), P)
  await W.broadcast(unfinished.authHex)
  // A payout and a stranger's payment: another wallet pays the staking address (the payout stands in
  // for a pool's: the same output, an explicit payment to the key's P2WPKH).
  const G = await wallet(node, W.url, LWK, 'zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo wrong')
  await G.sync()
  const payout = await G.payKey(me, 333_000n); await G.broadcast(payout.hex); await G.sync()
  const stranger = await G.payKey(me, 777_000n); await G.broadcast(stranger.hex)
  await inBlock(node, producer, [unfinished.authTxid, payout.txid, stranger.txid], 'an unfinished join\'s payment, a payout and a stranger\'s payment, to the staking address')
  await W.sync(); await syncBare()
  const listed = W.wollet.stakingKeyCoins()
  const ours = [[unfinished.authTxid, BigInt(unfinished.coinAtoms)], [payout.txid, 333_000n], [stranger.txid, 777_000n]]
  for (const [txid, atoms] of ours)
    check(listed.some((c) => c.txid === txid && BigInt(c.value) === atoms && c.spendable), `listed by the wallet, spendable: ${txid.slice(0, 16)}… ${atoms}`)
  const extra = bal(W.wollet) - bal(bare)
  // Every coin the wallet lists at the staking address, these three and any an earlier case left.
  const atKey = listed.filter((c) => c.asset === W.policy).reduce((t, c) => t + BigInt(c.value), 0n)
  check(extra === atKey && atKey >= ours.reduce((t, [, a]) => t + a, 0n),
    `the balance counts all three: ${extra} more than the same wallet built without the key, every coin at the staking address`)
  // An ordinary send of everything to the wallet's own address spends them; no staking code involved.
  const pset = W.network.txBuilder().drainLbtcWallet().drainLbtcTo(new LWK.Address(W.address())).feeRate(FEE_RATE).finish(W.wollet)
  const ins = pset.inputs().map((i) => i.previousTxid().toString() + ':' + i.previousVout())
  const tx = W.wollet.finalize(W.signer.sign(pset)).extractTx()
  for (const [txid] of ours) check(ins.some((x) => x.startsWith(txid + ':')), `an ordinary send spends the coin of ${txid.slice(0, 16)}…`)
  const sent = await W.broadcast(tx.toString())
  await inBlock(node, producer, [sent], 'that send')
  await W.sync()
  check(W.wollet.stakingKeyCoins().filter((c) => c.asset === W.policy).length === 0, 'nothing left at the staking address')
}

// A stranger's unconfirmed payment to the staking address is never what a join spends: not as the
// record's coin, and not as an input of the join's own payment. The join is mined whatever becomes
// of that payment, and the membership keeps a full join.
async function strangerCases(node, producer, W, me, P) {
  log('  -- a stranger\'s unconfirmed payment to the staking address')
  const S = await wallet(node, W.url, LWK, 'legal winner thank year wave sausage worth useful legal winner thank yellow')
  await W.sync()
  const asset = new LWK.AssetId(W.policy)
  // Two coins, one for each of its payments, so that either can be replaced alone.
  const fp = W.network.txBuilder().addExplicitRecipient(new LWK.Address(S.address()), 2n * COIN, asset)
    .addExplicitRecipient(new LWK.Address(S.address()), 2n * COIN, asset).feeRate(FEE_RATE).finish(W.wollet)
  const fid = await W.broadcast(W.wollet.finalize(W.signer.sign(fp)).extractTx().toString())
  await inBlock(node, producer, [fid], 'a stranger funded')
  await S.sync()
  const own = S.wollet.utxos().map((u) => u.outpoint())
  const c = W.ctx()
  const full = SR.joinRecordAtoms(c) + SR.feeFor(c, 'create')
  // The least a record takes, and a full join's coin, both unconfirmed.
  const pays = []
  for (const [k, atoms] of [SR.minRecordAtoms(c) + SR.feeFor(c, 'create'), full].entries()) {
    const pset = S.network.txBuilder().setWalletUtxos([own[k]]).addRecordAuthorization(me, atoms).feeRate(FEE_RATE).finish(S.wollet)
    const tx = S.wollet.finalize(S.signer.sign(pset)).extractTx()
    pays.push({ txid: await S.broadcast(tx.toString()), atoms })
  }
  await W.sync()
  const listed = await SR.stakingAddressCoins(c)
  check(pays.every((a) => listed.some((k) => k.txid === a.txid && !k.confirmed)), `both are in the wallet, unconfirmed: ${pays.map((a) => a.atoms).join(', ')}`)
  check(await SR.keyCoinFor(c) === null, '  neither is the coin a join spends')
  const plan = await SR.planJoin(c, P, {})
  check(plan.recordAtoms === SR.joinRecordAtoms(c), `  the review keeps a full join: ${plan.recordAtoms}`)
  const p = await SR.executeJoin(c, plan)
  const spent = SR.parseTx(p.authHex).inputs.map((i) => i.txid)
  check(!pays.some((a) => spent.includes(a.txid)), '  the join\'s own payment spends neither')
  const r = await SR.sendJoin(c, p)
  // The stranger replaces both, paying itself (one that spent the other's change leaves with it).
  for (const a of pays) {
    if (!(await node.rpc('getrawmempool')).includes(a.txid)) continue
    try {
      // Its own coin alone, re-pinned: a replacement may add no unconfirmed input.
      const rb = S.wollet.replaceTxOf(new LWK.Txid(a.txid)).setWalletUtxos([]).addExplicitRecipient(new LWK.Address(S.address()), a.atoms, asset).feeRate(20 * FEE_RATE).finish(S.wollet)
      await S.broadcast(S.wollet.finalize(S.signer.sign(rb)).extractTx().toString())
    } catch (e) { log('  (a replacement was refused: ' + String(e?.message ?? e).slice(0, 120) + ')') }
  }
  const mp = await node.rpc('getrawmempool')
  check(!pays.some((a) => mp.includes(a.txid)), '  the stranger replaced both payments')
  check(mp.includes(r.authTxid) && mp.includes(r.createTxid), '  the join\'s payment and record are still in the mempool')
  await inBlock(node, producer, [r.authTxid, r.createTxid], 'the join, mined')
  const d = await SR.findDelegation(W.ctx({ hints: () => [[P], []] }))
  check(d && d.signer === P && d.atoms === SR.joinRecordAtoms(c), `node: delegated to P, the membership keeps ${d && d.atoms}`)
  await W.sync()
  await leaveNow(node, producer, W, 'leave')
}

// A join moves nothing but the stake's asset. In a wallet holding several tSEQ coins, an asset it
// issued, that asset's reissuance token and a confidential tSEQ coin, the
// payment spends only confirmed, explicit tSEQ coins, the fewest that cover it, and no output comes
// back blinded. A wallet whose tSEQ is not in a block yet, or is confidential, is told where it is;
// the confidential one is made spendable by a payment to its own address, and then joins.
async function paymentCoinCases(node, producer, W, P) {
  log('  -- the coins of a join\'s payment')
  const asset = new LWK.AssetId(W.policy)
  const send = async (X, pset) => X.broadcast(X.wollet.finalize(X.signer.sign(pset)).extractTx().toString())
  const pay = (X, to, atoms, blind = false) => X.network.txBuilder()[blind ? 'addRecipient' : 'addExplicitRecipient'](to, atoms, asset).feeRate(FEE_RATE).finish(X.wollet)
  const V = await wallet(node, W.url, LWK, LWK.Mnemonic.fromRandom(12).toString())
  await W.sync()
  await inBlock(node, producer, [await send(W, pay(W, new LWK.Address(V.address()), 20n * COIN))], 'a wallet funded with 20 tSEQ')
  await V.sync()
  const me = new LWK.Address(V.address())
  await inBlock(node, producer, [await send(V, V.network.txBuilder().issueAsset(1000n, me, 1n, me, null).feeRate(FEE_RATE).finish(V.wollet))], '  it issues an asset, with its reissuance token, to its own address')
  for (let k = 1; k <= 5; k++) {
    await W.sync()
    await inBlock(node, producer, [await send(W, pay(W, new LWK.Address(V.wollet.address(10 + k).address().toUnconfidential().toString()), BigInt(k) * 10_000_000n))], `  and is paid ${k * 10_000_000} more`)
  }
  await W.sync()
  await inBlock(node, producer, [await send(W, pay(W, V.wollet.address(20).address(), 30_000_000n, true))], '  and 30,000,000 to its confidential address')
  await V.sync()
  const before = V.joinCoins()
  const byKind = (cs) => cs.map((c) => (c.asset === W.policy ? 'tSEQ' : c.asset.slice(0, 8)) + (c.explicit ? '' : '(confidential)')).sort().join(' ')
  log('  its coins: ' + byKind(before))
  check(before.filter((c) => c.asset !== W.policy).length >= 2 && before.some((c) => !c.explicit), '  it holds other assets\' coins and a confidential coin')
  const ctx = V.ctx()
  const p = await SR.executeJoin(ctx, await SR.planJoin(ctx, P, {}))
  const tx = SR.parseTx(p.authHex)
  const spent = tx.inputs.map((i) => before.find((c) => c.txid === i.txid && c.vout === i.vout))
  check(spent.every((c) => c && c.asset === W.policy && c.explicit && c.height != null), `the payment spends confirmed, explicit tSEQ coins only (${spent.length})`)
  const ready = SR.paymentCoins(before, W.policy), need = p.coinAtoms + BigInt(p.authFee)
  const fewest = ready.findIndex((_, k) => ready.slice(0, k + 1).reduce((t, c) => t + c.atoms, 0n) >= need) + 1
  check(spent.length === fewest, `  the fewest that cover it, largest first: ${fewest}`)
  check(tx.outputs.every((o) => o.value != null), `  every output explicit (${tx.outputs.length})`)
  const r = await SR.sendJoin(ctx, p)
  await inBlock(node, producer, [r.authTxid, r.createTxid], 'that join')
  await V.sync()
  const after = V.joinCoins()
  const kept = before.filter((c) => c.asset !== W.policy || !c.explicit)
  check(kept.every((c) => after.some((d) => d.txid === c.txid && d.vout === c.vout)), '  the other assets\' coins and the confidential coin are where they were')
  check(after.filter((c) => !c.explicit).length === kept.filter((c) => !c.explicit).length, '  and nothing came back confidential')
  check(await delegatedTo(node, ctx.stakerPublicKey()) === P, 'node: delegated to P')
  await leaveNow(node, producer, V, 'leave')

  // What a join needs, as the page learns it: the kit's figure when the payment cannot be built
  // (stake-records.js joinShortError), never a fixed margin.
  const needOf = async (X) => { try { await SR.planJoin(X.ctx(), P, {}); return null } catch (e) { if (e.code !== 'join-short') throw e; return e.need } }
  const held = (X) => X.joinCoins().filter((c) => c.asset === W.policy).map((c) => `${c.atoms} ${c.explicit ? 'explicit' : 'confidential'}${c.height == null ? ' (not in a block)' : ''}`).join(', ')

  // Its tSEQ not in a block yet: the join waits for it, in words.
  const X = await wallet(node, W.url, LWK, LWK.Mnemonic.fromRandom(12).toString())
  await W.sync()
  const xPay = await send(W, pay(W, new LWK.Address(X.address()), 5n * COIN))
  await X.sync()
  const xNeed = await needOf(X)
  check(xNeed != null && SR.joinCoinsShort(X.joinCoins(), W.policy, xNeed) === 'arriving', `  a wallet whose tSEQ is not in a block yet: "still arriving" (the kit says the join needs ${xNeed})`)
  await inBlock(node, producer, [xPay], '  once it is in a block')
  await X.sync()
  check(await needOf(X) === null, '  the payment builds: the join can be made')

  // Explicit, arriving and confidential tSEQ together, none enough alone: the
  // join says the tSEQ is in confidential coins, and that the wallet should send all of it to its
  // usual address; once that is in a block, the join is made.
  const Q = await wallet(node, W.url, LWK, LWK.Mnemonic.fromRandom(12).toString())
  await W.sync()
  await inBlock(node, producer, [await send(W, pay(W, new LWK.Address(Q.address()), 50_000n))], 'a wallet paid 50,000 explicit')
  await W.sync()
  await inBlock(node, producer, [await send(W, pay(W, Q.wollet.address(1).address(), 60_000n, true))], '  and 60,000 to its confidential address')
  await W.sync()
  const qArriving = await send(W, pay(W, new LWK.Address(Q.wollet.address(2).address().toUnconfidential().toString()), 30_000n))
  await Q.sync()
  log('  it holds: ' + held(Q))
  const qNeed = await needOf(Q)
  check(qNeed != null && SR.joinCoinsShort(Q.joinCoins(), W.policy, qNeed) === 'confidential', `  its join says the tSEQ is in confidential coins (the kit says it needs ${qNeed})`)
  // All of it to its usual address, as the sentence says (the Send tab's Max does the same).
  const qAll = await send(Q, Q.network.txBuilder().drainLbtcWallet().drainLbtcTo(new LWK.Address(Q.address())).feeRate(FEE_RATE).finish(Q.wollet))
  await inBlock(node, producer, [qArriving, qAll], '  it sends all of its tSEQ to its usual address')
  await Q.sync()
  log('  that leaves: ' + held(Q))
  check(await needOf(Q) === null, '  then the payment builds: the join can be made')
  const qr = await SR.sendJoin(Q.ctx(), await SR.prepareJoin(Q.ctx(), P, {}))
  await inBlock(node, producer, [qr.authTxid, qr.createTxid], '  and is mined')
  await Q.sync()
  log('  after the join it holds: ' + held(Q))
  await leaveNow(node, producer, Q, 'leave')

  // At the exact floor (the kit's figure includes the fee for the input it tried, not the next
  // input's or a consolidation send's), following either sentence can still leave the join short:
  // so they say "try again", and the next try says what is short.
  const A = await wallet(node, W.url, LWK, LWK.Mnemonic.fromRandom(12).toString())
  await W.sync()
  await inBlock(node, producer, [await send(W, pay(W, new LWK.Address(A.address()), 50_000n))], 'a wallet paid 50,000')
  await W.sync()
  const aRest = await send(W, pay(W, new LWK.Address(A.wollet.address(1).address().toUnconfidential().toString()), 51_122n))
  await A.sync()
  const aNeed = await needOf(A)
  check(aNeed === 101_122n && SR.joinCoinsShort(A.joinCoins(), W.policy, aNeed) === 'arriving', `  and 51,122 not in a block yet: "not in a block yet" (the kit says ${aNeed})`)
  await inBlock(node, producer, [aRest], '  that 51,122, in a block')
  await A.sync()
  const aNeed2 = await needOf(A)
  check(aNeed2 != null && aNeed2 > aNeed && SR.joinCoinsShort(A.joinCoins(), W.policy, aNeed2) === 'short',
    `  the next try is still ${aNeed2 - 101_122n} short: "at least … short" (so the sentence said "try again", not "you can join")`)
  const C = await wallet(node, W.url, LWK, LWK.Mnemonic.fromRandom(12).toString())
  await W.sync()
  await inBlock(node, producer, [await send(W, pay(W, new LWK.Address(C.address()), 50_000n))], 'a wallet paid 50,000')
  await W.sync()
  await inBlock(node, producer, [await send(W, pay(W, C.wollet.address(1).address(), 51_122n, true))], '  and 51,122 to its confidential address')
  await C.sync()
  const cNeed = await needOf(C)
  check(cNeed === 101_122n && SR.joinCoinsShort(C.joinCoins(), W.policy, cNeed) === 'confidential', '  "held in confidential coins"')
  const cAll = await send(C, C.network.txBuilder().drainLbtcWallet().drainLbtcTo(new LWK.Address(C.address())).feeRate(FEE_RATE).finish(C.wollet))
  await inBlock(node, producer, [cAll], '  it sends all of its tSEQ to its usual address')
  await C.sync()
  const cNeed2 = await needOf(C)
  const cHeld = C.joinCoins().filter((c) => c.asset === W.policy).reduce((t, c) => t + c.atoms, 0n)
  check(cNeed2 != null && SR.joinCoinsShort(C.joinCoins(), W.policy, cNeed2) === 'short',
    `  it holds ${cHeld} explicit and the next try is at least ${cNeed2 - cHeld} short: "at least … short"`)

  // Not enough on the chain at all: the kit's figure says how much is short.
  const S = await wallet(node, W.url, LWK, LWK.Mnemonic.fromRandom(12).toString())
  await W.sync()
  await inBlock(node, producer, [await send(W, pay(W, new LWK.Address(S.address()), 40_000n))], 'a wallet paid 40,000')
  await S.sync()
  const sNeed = await needOf(S)
  check(sNeed != null && SR.joinCoinsShort(S.joinCoins(), W.policy, sNeed) === 'short' && sNeed > 40_000n,
    `  its join is short by ${sNeed - 40_000n} (the kit says it needs ${sNeed})`)
  // That figure leaves out the payment's own fee while the coins do not cover what it pays, so it
  // is a floor: paid exactly the shortfall, the wallet is still short, by the fee.
  await W.sync()
  await inBlock(node, producer, [await send(W, pay(W, new LWK.Address(S.address()), sNeed - 40_000n))], `  it is paid exactly that, ${sNeed - 40_000n}`)
  await S.sync()
  const sNeed2 = await needOf(S)
  check(sNeed2 != null && sNeed2 > sNeed, `  and is still short, by ${sNeed2 - sNeed}: the payment's fee, so the sentence says "at least"`)
  // Each coin added costs its own input's fee, which the next figure again leaves out (each new
  // coin of exactly the figure falls short by about one input's fee); a little more than the
  // figure, in one coin, makes it build.
  await W.sync()
  await inBlock(node, producer, [await send(W, pay(W, new LWK.Address(S.address()), sNeed2 - sNeed + 1_000n))], `  paid ${sNeed2 - sNeed + 1_000n} more, in one coin`)
  await S.sync()
  check(await needOf(S) === null, '  the payment builds')

  // A join right after one of the wallet's own sends: the wallet applied that transaction itself
  // when it sent it, and once it is in a block its coins must read as in a block too, or the join
  // finds nothing it may spend.
  const Y = await wallet(node, W.url, LWK, LWK.Mnemonic.fromRandom(12).toString())
  await W.sync()
  await inBlock(node, producer, [await send(W, pay(W, new LWK.Address(Y.address()), 5n * COIN))], 'a wallet paid 5 tSEQ')
  await Y.sync()
  const ysend = await send(Y, Y.network.txBuilder().drainLbtcWallet().drainLbtcTo(new LWK.Address(Y.address())).feeRate(FEE_RATE).finish(Y.wollet))
  await inBlock(node, producer, [ysend], '  it sends everything to its own address')
  await Y.sync()
  const yc = Y.joinCoins()
  check(yc.length > 0 && yc.every((c) => c.txid === ysend && c.height != null), `  after a scan, the coins of its own mined send read as in a block (${yc.map((c) => c.height).join(', ')})`)
  let yr = null
  try { yr = await SR.sendJoin(Y.ctx(), await SR.prepareJoin(Y.ctx(), P, {})) } catch (e) { log('  (the join: ' + String(e?.message ?? e).slice(0, 120) + ')') }
  check(!!yr, '  and a join right after it is made from them')
  if (yr) { await inBlock(node, producer, [yr.authTxid, yr.createTxid], '  and mined'); await leaveNow(node, producer, Y, 'leave') }
}

async function budgetCases(node, producer, W, me, P, Q) {
  log('  -- coins at the staking address, what a record must hold, joins at once')
  const key = W.ctx().stakerScript()
  const keyVout = (hex) => SR.parseTx(hex).outputs.findIndex((o) => o.script === key)

  // Another wallet pays this wallet's staking address a large and a small coin. Both are this
  // wallet's money; a join spends the smallest that pays for its record, and pays nothing more.
  const G = await wallet(node, W.url, LWK, 'zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo wrong')
  await W.sync()
  const fp = W.network.txBuilder().addExplicitRecipient(new LWK.Address(G.address()), 5n * COIN, new LWK.AssetId(W.policy)).feeRate(FEE_RATE).finish(W.wollet)
  const fid = await W.broadcast(W.wollet.finalize(W.signer.sign(fp)).extractTx().toString())
  await inBlock(node, producer, [fid], 'another wallet funded')
  await G.sync()
  const gifts = []
  for (const atoms of [150_000n, 1_500n]) {
    const a = await G.payKey(me, atoms)
    await G.broadcast(a.hex); await G.sync()
    gifts.push(a)
  }
  await inBlock(node, producer, gifts.map((g) => g.txid), 'another wallet pays this wallet\'s staking address 150,000 and 1,500')
  await W.sync()
  const atKey = await SR.stakingAddressCoins(W.ctx())
  check(gifts.every((g) => atKey.some((c) => c.txid === g.txid)), `both are at the staking address, counted: ${atKey.map((c) => c.atoms).join(', ')}`)
  const kc = await SR.keyCoinFor(W.ctx())
  check(kc && kc.txid === gifts[0].txid, 'a join spends the one that pays for its record (150,000); the 1,500 is too small')
  let paid = false
  const p = await SR.prepareJoin(W.ctx({ signAuthorization: async () => { paid = true; throw new Error('paid') } }), P, { keyCoin: kc })
  const r = await SR.sendJoin(W.ctx(), p)
  await inBlock(node, producer, [r.createTxid], `join from that coin, one transaction (record ${p.recordAtoms})`)
  check(!paid, '  nothing more was paid')
  check(await delegatedTo(node, me) === P, 'node: delegated to P')
  check(await node.rpc('gettxout', gifts[1].txid, keyVout(gifts[1].hex)) != null, '  the 1,500 stays where it is, counted')
  await leaveNow(node, producer, W, 'leave')

  // Moves at a fee rate twelve times today's (tSEQ priced twelve times lower) until one would
  // leave too little: refused before signing; the leave that follows is mined.
  const hi = (o = {}) => W.ctx({ feeRate: FEE_RATE * 12, ...o })
  const pj = await SR.prepareJoin(hi(), P)
  check(pj.recordAtoms === SR.joinRecordAtoms(hi()) && pj.recordAtoms > SR.RECORD_ATOMS, `at 12x the rate a join puts in ${pj.recordAtoms} (floor and eleven moves' fees)`)
  const rj = await SR.sendJoin(hi(), pj)
  await inBlock(node, producer, [rj.authTxid, rj.createTxid], 'join at 12x the rate')
  let target = Q, moves = 0
  for (;;) {
    const d = await SR.findDelegation(hi({ hints: () => [[P, Q], []] }))
    let mv
    try { mv = await SR.buildMove(hi(), d, target) }
    catch (e) {
      check(e.code === 'move-unaffordable', `move ${moves + 1} refused before anything is signed, with ${d.atoms} left: "${e.message}"`)
      break
    }
    await W.broadcast(mv.rawHex)
    await inBlock(node, producer, [mv.txid], `move ${moves + 1}: ${d.atoms} -> ${d.atoms - BigInt(mv.feeAtoms)}`)
    check(d.atoms - BigInt(mv.feeAtoms) >= SR.minRecordAtoms(hi()), '  what it leaves pays for the next step')
    moves++
    target = target === Q ? P : Q
    if (moves > 30) { check(false, 'too many moves'); break }
  }
  check(moves >= 10, `${moves} moves before one is refused`)
  {
    const d = await SR.findDelegation(hi({ hints: () => [[P, Q], []] }))
    const lv = await SR.buildLeave(hi(), d, W.address())
    await W.broadcast(lv.rawHex)
    await inBlock(node, producer, [lv.txid], `the leave that follows (${d.atoms} - fee ${lv.feeAtoms})`)
    check(await delegatedTo(node, me) === undefined, 'node: no delegation')
    await W.sync()
  }

}

// ------------------------------------------------------------------ the one rule

// The rule's proofs (STK rule, section 5), on this node, with the statements rule as the run sets
// it. A step "taken by another node" is one the wallet was told was accepted (it applies it, as
// the page does) that this node never saw: a node the explorer does not follow holds it, and
// forcing its bytes into a block proposal is that node mining it. Every refusal is forced into a
// block with its reason read.
async function oneRuleCases(node, producer, hidden, W, P, Q) {
  log('\n  -- the one rule: a stale step is ended by a coin it shares, never by what the wallet believes')
  const me = W.signer.stakerPublicKey(), asset = new LWK.AssetId(W.policy)
  const RULE = HAS_RULE ? AUTH_HEIGHT : null
  const mem = () => { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) } }
  const at = (store, over = {}) => W.ctx({ store, statementRuleHeight: RULE, hints: () => [[P, Q], []], ...over })
  const elsewhere = (c) => ({ ...c, broadcast: async (h) => { const tx = new LWK.Transaction(h); try { W.wollet.applyTransaction(tx) } catch {} W.ring.push(h); return tx.txid().toString() } })
  const lost = (c) => ({ ...c, broadcast: async () => { throw new TypeError('Failed to fetch') } })
  const sendTx = async (pset) => W.broadcast(W.wollet.finalize(W.signer.sign(pset)).extractTx().toString())
  const pool = async () => node.rpc('getrawmempool')
  // Confirmed coins of these amounts at this wallet's address, made in one transaction (so making
  // one never spends another).
  const coinsOf = async (...amounts) => {
    await W.sync()
    let b = W.network.txBuilder()
    for (const atoms of amounts) b = b.addExplicitRecipient(new LWK.Address(W.address()), atoms, asset)
    const txid = await sendTx(b.feeRate(FEE_RATE).finish(W.wollet))
    await inBlock(node, producer, [txid], `    coins of ${amounts.join(', ')}`)
    await W.sync()
    const mine = W.joinCoins().filter((x) => x.txid === txid)
    return amounts.map((atoms) => { const c = mine.splice(mine.findIndex((x) => x.atoms === atoms), 1)[0]; if (!c) throw new Error('a coin made is not in the wallet'); return { txid, vout: c.vout } })
  }
  const coinOf = async (atoms) => (await coinsOf(atoms))[0]
  // After invalidateblock the next block, with nothing new to hold, is the replaced one again (a
  // duplicate, refused): a small payment to itself in the mempool makes it another.
  // It spends the largest coin in a block at or under the tip, which the replaced blocks cannot have spent.
  const nudge = async () => {
    await W.sync()
    const tip = await node.tip()
    const mine = W.joinCoins().filter((x) => x.explicit && x.asset === W.policy).sort((x, y) => (y.atoms > x.atoms ? 1 : -1))
    // (After the way out every coin is its output, in the mempool: then that one.)
    const coin = mine.find((x) => x.height != null && x.height <= tip) || mine[0]
    await sendTx(W.network.txBuilder().setWalletUtxos([new LWK.OutPoint(`${coin.txid}:${coin.vout}`)]).addExplicitRecipient(new LWK.Address(W.address()), 1000n, asset).feeRate(FEE_RATE).finish(W.wollet))
  }
  // A join paying from exactly `coins` (more only if they do not cover it), signed, not sent.
  const joinFrom = async (c, signer, coins) => SR.executeJoin(c, await SR.planJoin({ ...c, planAuthorization: (k, a) => c.planAuthorization(k, a, { must: coins }) }, signer))
  // As the page's review makes a join again (index.html reviewJoin): read now, the family's own
  // transactions out of the replay, a fresh scan, then planned from the family's coins.
  const joinAgain = async (c, signer) => {
    const s = await SR.stakingState(c)
    check(s.row >= 6 && s.row <= 9, `    Join again offered (row ${s.row})`)
    await W.sync()
    return SR.executeJoin(c, await SR.planJoin(c, signer, { family: s.family }))
  }
  const insOf = (hex) => SR.parseTx(hex).inputs.map((i) => `${i.txid}:${i.vout}`)
  const spendsAll = (hex, coins) => coins.every((k) => insOf(hex).includes(k))
  const leave = (what) => leaveNow(node, producer, W, what)
  const produce = async () => { for (let i = 0; ; i++) { try { return await node.produce(producer.wif) } catch (e) { if (i > 50) throw e; await new Promise((ok) => setTimeout(ok, 200)) } } }
  const row = async (c, want, what) => { const s = await SR.stakingState(c); check(s.row === want, `  row ${want}: ${what}`, `row ${s.row}`); return s }

  // Row 10, row 1.
  await row(at(mem()), 10, 'not in a pool')
  await row(at(mem(), { esplora: async () => { throw new Error('down') } }), 1, 'the explorer does not answer: could not read')

  // 1. The answers lost; Join again at once; one record mined; the earlier one forced after a leave.
  log('  -- answers lost: the join made again at once; the earlier one forced after the leave')
  {
    const a = await coinOf(300_000n)
    const c = at(mem())
    const j1 = await joinFrom(c, P, [a])
    for (const [hex, what] of [[j1.authHex, 'the payment'], [j1.createHex, 'the record']]) {
      const ins = SR.parseTx(hex).inputs
      check(ins.every((i) => i.sequence < 0xfffffffe), `  ${what} the page builds signals replacement (sequence ${ins.map((i) => i.sequence.toString(16)).join(',')})`)
    }
    await SR.sendJoin(elsewhere(c), j1)
    check(!(await pool()).includes(j1.authTxid), '  taken by a node the explorer does not follow: this node never saw it')
    await row(c, 9, 'at once: the network has not shown this join, Join again')
    // The page's replay shows the noted payment's coin spent: a build that did not free the family's
    // own transactions could not spend it. The join again frees them for its build alone.
    await W.sync()
    const ringBefore = W.ring.length
    let stale = null
    try { await SR.planJoin({ ...c, planAuthorization: (k, a, o) => c.planAuthorization(k, a, { must: o.must }) }, Q, { family: (await SR.stakingState(c)).family }) } catch (e) { stale = e.message }
    check(stale === STAKE_WORDS.coinsNotRead, '  a build that keeps the family\'s transactions in the replay: the coin reads spent, not built', stale)
    check(W.ring.length === ringBefore, '  and the replay is as it was')
    const j2 = await joinAgain(c, Q)
    check(spendsAll(j2.authHex, [`${a.txid}:${a.vout}`]), '  the join again spends the noted payment\'s coin (R3)')
    check(W.ring.length === ringBefore, '  its build put the family\'s transactions back in the replay')
    await SR.sendJoin(c, j2)
    await inBlock(node, producer, [j2.authTxid, j2.createTxid], '  the join again, mined')
    check(await delegatedTo(node, me) === Q, '  node: in pool Q')
    await row(c, 4, 'a record in a block wins over the ended family')
    await leave('  left')
    // Made again from the same coins at the same rate, the payment is the same transaction; the
    // record is not (another pool), and it is what must never be mined.
    log(`    the join again's payment is ${j2.authTxid === j1.authTxid ? 'the earlier payment itself (the same bytes)' : 'a new payment of the same coin'}`)
    await blockRefuses(node, producer, j2.authTxid === j1.authTxid ? [j1.createHex] : [j1.authHex, j1.createHex], /bad-txns-inputs-missingorspent/, '  the earlier record, forced after the leave')
  }

  // 2. A join again that adds a coin after a rate rise; that coin sent alone in a block; then a join.
  log('  -- a join again adds a coin at a higher rate; that coin is sent alone; the next join still spends the first coin')
  {
    const a = await coinOf(110_000n)
    const c = at(mem())
    const j1 = await joinFrom(c, P, [a])
    check(insOf(j1.authHex).length === 1, '  the first payment spends one coin')
    await SR.sendJoin(lost(c), j1).catch(() => {})
    const hi = at(c.store, { feeRate: FEE_RATE * 40 })
    const s = await SR.stakingState(hi)
    for (const t of s.family.txids) W.forget(t)
    await W.sync()
    const j2 = await SR.executeJoin(hi, await SR.planJoin(hi, P, { family: s.family }))
    const added = insOf(j2.authHex).filter((k) => k !== `${a.txid}:${a.vout}`)
    check(spendsAll(j2.authHex, [`${a.txid}:${a.vout}`]) && added.length >= 1, `  at ${FEE_RATE * 40}: it spends the first coin and adds ${added.length}`)
    await SR.sendJoin(lost(hi), j2).catch(() => {})
    const [dt, dv] = added[0].split(':')
    const solo = W.network.txBuilder().setWalletUtxos([new LWK.OutPoint(`${dt}:${dv}`)]).addExplicitRecipient(new LWK.Address(W.address()), 1000n, asset).feeRate(FEE_RATE).finish(W.wollet)
    const soloId = await sendTx(solo)
    await inBlock(node, producer, [soloId], '  the added coin, sent alone')
    await W.sync()
    const j3 = await joinAgain(c, Q)
    check(spendsAll(j3.authHex, [`${a.txid}:${a.vout}`]), '  the next join still spends the first coin')
    await SR.sendJoin(c, j3)
    await inBlock(node, producer, [j3.authTxid, j3.createTxid], '  mined')
    await leave('  left')
    await blockRefuses(node, producer, [j1.authHex, j1.createHex], /bad-txns-inputs-missingorspent/, '  the first payment and record, forced after the leave')
  }

  // 3. Three joins again in a row: each spends a coin every earlier record spends (on the signed bytes).
  log('  -- three joins made again: each must share a coin with every earlier one')
  {
    const [a, b, cc, d] = await coinsOf(60_000n, 60_000n, 60_000n, 60_000n)
    const k = (x) => ({ txid: x.txid, vout: x.vout })
    const c = at(mem())
    const j1 = await joinFrom(c, P, [k(a), k(b)])
    await SR.sendJoin(lost(c), j1).catch(() => {})
    const j2 = await joinFrom(c, P, [k(b), k(cc)])
    await SR.sendJoin(lost(c), j2).catch(() => {})
    check((await SR.stakingState(c)).family.notes.length === 2, '  J2 {b, c} shares b with J1 {a, b}: one family, both noted')
    const j3bad = await joinFrom(c, P, [k(cc), k(d)])
    const before = (await pool()).length
    await refused(SR.sendJoin(c, j3bad), new RegExp(STAKE_WORDS.joinNotFamily.slice(0, 40)), '  J3 {c, d}: shares a coin with J2 only, so it is not sent')
    check((await pool()).length === before, '  nothing sent')
    const j3 = await joinFrom(c, Q, [k(b), k(d)])
    await SR.sendJoin(c, j3)
    await inBlock(node, producer, [j3.authTxid, j3.createTxid], '  J3 {b, d}: a coin of both, sent and mined')
    await leave('  left')
    await blockRefuses(node, producer, [j1.authHex, j1.createHex], /bad-txns-inputs-missingorspent/, '  J1 forced after the leave')
    await blockRefuses(node, producer, [j2.authHex, j2.createHex], /bad-txns-inputs-missingorspent/, '  J2 forced after the leave')
  }

  // 4. A pool's payout in range at the staking address while a family is live; a stranger's payment.
  log('  -- a payout at the staking address while a family is live; a stranger\'s payment to it')
  {
    const V = await wallet(node, W.url, LWK, 'zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo wrong')
    await W.sync()
    const fid = await sendTx(W.network.txBuilder().addExplicitRecipient(new LWK.Address(V.address()), 5n * COIN, asset).feeRate(FEE_RATE).finish(W.wollet))
    await inBlock(node, producer, [fid], '  another wallet funded')
    await V.sync()
    const full = SR.joinRecordAtoms(W.ctx()) + SR.feeFor(W.ctx(), 'create')
    const payout = await V.payKey(me, full + 1000n)
    await V.broadcast(payout.hex)
    await inBlock(node, producer, [payout.txid], '  a payout in range at the staking address, in a block')
    const a = await coinOf(300_000n)
    const c = at(mem())
    const j1 = await joinFrom(c, P, [a])
    await SR.sendJoin(lost(c), j1).catch(() => {})
    const j2 = await joinAgain(c, Q)
    check(!insOf(j2.createHex).includes(`${payout.txid}:1`) && !insOf(j2.createHex).includes(`${payout.txid}:0`) && spendsAll(j2.authHex, [`${a.txid}:${a.vout}`]),
      '  the join again spends the family\'s coin, never the payout')
    await SR.sendJoin(c, j2)
    await inBlock(node, producer, [j2.authTxid, j2.createTxid], '  mined')
    await leave('  left')
    // A stranger's payment to the staking address, not in a block: never taken for a step, never funds a record.
    await V.sync()
    const gift = await V.payKey(me, full + 2000n)
    await V.broadcast(gift.hex)
    await W.sync()
    await row(at(mem()), 10, 'a stranger\'s payment to the staking address is not taken for a noted join (R7)')
    const vout = SR.parseTx(gift.hex).outputs.findIndex((o) => o.value === full + 2000n)
    const rec = SR.__test__.buildCreate(W.ctx(), { coinTxHex: gift.hex, coinVout: vout, coinAtoms: full + 2000n, signer: P, tip: await node.tip(), fee: SR.feeFor(W.ctx(), 'create') })
    const before = (await pool()).length
    await refused(SR.sendJoin(at(mem()), { signer: P, authHex: null, authTxid: gift.txid, coinVout: vout, createHex: rec.rawHex, createTxid: rec.txid, expiry: rec.expiryHeight, keyCoin: true }),
      new RegExp(STAKE_WORDS.joinNotFamily.slice(0, 40)), '  a record spending it is not sent')
    check((await pool()).length === before, '  nothing sent')
    await inBlock(node, producer, [gift.txid], '  (the stranger\'s payment, mined)')
    await W.sync()
  }

  // 5. Past its last block where the rule binds; the tip taken back under it.
  if (await ruleAt(node)) {
    log('  -- past its last block where the rule binds, then the tip taken back under it')
    const a = await coinOf(300_000n)
    const c = at(mem(), { statementBlocks: 6 })
    const t0 = await node.tip()
    const j1 = await joinFrom(c, P, [a])
    await SR.sendJoin(elsewhere(c), j1)
    let first = null
    while ((await node.tip()) <= j1.expiry) { const b = await produce(); if (!first) first = b }
    await row(c, 6, `tip ${await node.tip()} past its expiry ${j1.expiry}: not included in time, Join again`)
    const h1 = await node.rpc('getblockhash', t0 + 1)
    await node.rpc('invalidateblock', h1)
    check((await node.tip()) === t0, `  the tip taken back to ${t0}, under its expiry`)
    await nudge()
    await row(c, 9, 'the family is live again')
    const j2 = await joinAgain(c, Q)
    check(spendsAll(j2.authHex, [`${a.txid}:${a.vout}`]), '  the join again spends the same coin: it conflicts')
    await blockRefuses(node, producer, [j1.authHex, j1.createHex, j2.authHex], /bad-txns-inputs-missingorspent|txn-mempool-conflict|duplicate|conflict/, '  the earlier join and the join again in one block')
    await SR.sendJoin(c, j2)
    await inBlock(node, producer, [j2.authTxid, j2.createTxid], '  the join again, mined')
    await leave('  left')
    await blockRefuses(node, producer, [j1.authHex, j1.createHex], /bad-txns-inputs-missingorspent/, `  the earlier join forced at tip ${await node.tip()} (within its expiry ${j1.expiry})`)
  } else log('  (the rule does not bind at this tip: the expiry case runs with the rule from block 1)')

  // 6. The way out in a block ends the family; that block replaced: live again. The way out while
  //    the earlier step is held at the same node: refused, R5's sentence.
  log('  -- the way out')
  {
    const a = await coinOf(300_000n)
    const c = at(mem())
    const j1 = await joinFrom(c, P, [a])
    await SR.sendJoin(lost(c), j1).catch(() => {})
    await W.sync()
    const drain = await sendTx(W.network.txBuilder().drainLbtcWallet().drainLbtcTo(new LWK.Address(W.address())).feeRate(FEE_RATE).finish(W.wollet))
    const blk = await inBlock(node, producer, [drain], '  all tSEQ to this wallet\'s own address')
    await row(c, 10, 'the family ended by the way out')
    check(SR.takeNotice(c).map((n) => n.kind).join() === 'used', '  said once: its coins were used by another payment')
    await node.rpc('invalidateblock', await node.rpc('getblockhash', blk))
    const s = await row(c, 9, 'that block replaced (the way out back in the mempool): live again')
    check((s.withdrawn || []).includes(s.family.id) && SR.takeWithdrawn(c).includes(s.family.id), '  and its sentence withdrawn')
    await nudge(); await produce(); await W.sync()
    await row(c, 10, 'the way out mined again')
    // Held at this node, its answer lost, and not shown by the explorer: the way out spends its coin,
    // and the node refuses it as a replacement that pays too little.
    const b = await coinOf(300_000n)
    const c2 = at(mem())
    const j2 = await joinFrom(c2, P, [b])
    hidden.add(j2.authTxid)
    await SR.sendJoin({ ...c2, broadcast: async (h) => { await fetch(W.url + '/tx', { method: 'POST', body: h }); throw new TypeError('Failed to fetch') } }, j2).catch(() => {})
    check((await pool()).includes(j2.authTxid), '  its payment held at this node, its answer lost, the explorer not showing it')
    await row(c2, 9, 'the network has not shown this join')
    await W.sync()
    let answer = null
    try { await sendTx(W.network.txBuilder().drainLbtcWallet().drainLbtcTo(new LWK.Address(W.address())).feeRate(FEE_RATE).finish(W.wollet)) } catch (e) { answer = e }
    log(`    the node's answer to the way out: "${answer && answer.message}"`)
    check(answer && SR.answerClass(answer).kind === 'conflict', '  the way out is refused as a conflict: the page says R5\'s sentence')
    hidden.delete(j2.authTxid)
    await inBlock(node, producer, [j2.authTxid], '  (the held payment, mined)')
    await row(c2, 7, 'its payment in a block, its record nowhere')
    // When the page itself sees the held step (it sent it, and the explorer shows it), the way out
    // spends around that step's coins: taken, and the step goes on (row 5).
    const d = await coinOf(300_000n)
    const c3 = at(mem())
    const j3 = await joinFrom(c3, P, [d])
    await SR.sendJoin(c3, j3)
    await W.sync()
    const around = await sendTx(W.network.txBuilder().drainLbtcWallet().drainLbtcTo(new LWK.Address(W.address())).feeRate(FEE_RATE).finish(W.wollet))
    check(!insOf((await (await fetch(W.url + '/tx/' + around + '/hex')).text())).includes(`${d.txid}:${d.vout}`), '  a held step this wallet sees: the way out spends around its coins and is taken')
    await row(c3, 5, 'joining, waiting for a block')
    await inBlock(node, producer, [around, j3.authTxid, j3.createTxid], '  (all three, mined)')
    await leave('  left')
    // The family of the payment mined without its record: ended by the way out.
    await W.sync()
    const out = await sendTx(W.network.txBuilder().drainLbtcWallet().drainLbtcTo(new LWK.Address(W.address())).feeRate(FEE_RATE).finish(W.wollet))
    await inBlock(node, producer, [out], '  all tSEQ to itself')
    await row(c2, 10, 'that family ended by it')
  }

  // 7 and 8. A join again while the earlier record is held at this node, not yet shown by the explorer.
  log('  -- a join again while the earlier one is held at this node, not shown by the explorer yet')
  {
    const a = await coinOf(300_000n)
    const c = at(mem())
    const j1 = await joinFrom(c, P, [a])
    await SR.sendJoin(c, j1)
    hidden.add(j1.authTxid); hidden.add(j1.createTxid)
    await row(c, 9, 'accepted, not shown by the explorer: the network has not shown this join')
    const j2 = await joinAgain(c, Q)
    let e = null
    try { await SR.sendJoin(c, j2) } catch (x) { e = x }
    log(`    the node's answer to the join again: "${e && e.cause && e.cause.message}"`)
    check(e && e.message === STAKE_WORDS.earlierHeld, '  refused: R5\'s sentence', e && e.message)
    check((await SR.stakingState(c)).answer === STAKE_WORDS.earlierHeld, '  said on the card until the next block')
    hidden.delete(j1.authTxid); hidden.delete(j1.createTxid)
    const s = await row(c, 5, 'once the explorer shows it: joining, waiting for a block')
    await inBlock(node, producer, [j1.authTxid, j1.createTxid], '  the earlier one, mined')
    await row(c, 4, 'in the pool')
    await blockRefuses(node, producer, j2.authTxid === j1.authTxid ? [j2.createHex] : [j2.authHex, j2.createHex], /bad-txns-inputs-missingorspent/,
      `  the join again${j2.authTxid === j1.authTxid ? '\'s record (its payment is the earlier one, the same bytes)' : ''}, forced`)
    await leave('  left')
  }

  // 10. A second device that sees the first one's payment in the mempool joins by spending its coin.
  log('  -- a second device sees the first one\'s payment, its record not sent')
  {
    const a = await coinOf(300_000n)
    const c1 = at(mem())
    const j1 = await joinFrom(c1, P, [a])
    await W.broadcast(j1.authHex)
    const s1 = await SR.stakingState(c1)
    check(s1.row === 8, '  this device: its payment waits, its record shown nowhere (row 8)',
      `row ${s1.row}; the explorer says of the payment ${await (await fetch(W.url + '/tx/' + j1.authTxid + '/status')).text()}`)
    // Another device that has not scanned since the payment: its reading scans what it has not read.
    const W2 = await wallet(node, W.url)
    const c2 = W2.ctx({ store: mem(), statementRuleHeight: RULE, hints: () => [[P, Q], []] })
    const s = await SR.stakingState(c2)
    check(s.row === 8 && s.family.source.coin && s.family.source.coin.txid === j1.authTxid, '  the other device: its payment waits (row 8), taken for a noted join (R7)', `row ${s.row}`)
    const j2 = await SR.executeJoin(c2, await SR.planJoin(c2, Q, { family: s.family }))
    check(insOf(j2.createHex)[0] === `${s.family.source.coin.txid}:${s.family.source.coin.vout}` && s.family.source.coin.txid === j1.authTxid && !j2.authHex,
      '  it joins by spending that payment\'s coin, paying nothing more')
    await SR.sendJoin(c2, j2)
    await inBlock(node, producer, [j1.authTxid, j2.createTxid], '  mined')
    await W.sync()
    await leave('  left')
    await blockRefuses(node, producer, [j1.createHex], /bad-txns-inputs-missingorspent/, '  the first device\'s record, forced')
  }

  // 11. What is sent is what was noted; a note that cannot be written sends nothing.
  log('  -- R1: nothing is sent unless its note is written and matches the signed bytes')
  {
    const a = await coinOf(300_000n)
    const j = await joinFrom(at(mem()), P, [a])
    const before = (await pool()).length
    await refused(SR.sendJoin(at(mem()), { ...j, createTxid: j.authTxid }), new RegExp(STAKE_WORDS.signedDiffers.slice(0, 30)), '  a record whose id is not its bytes\'')
    const broken = mem(); broken.setItem = () => { throw new Error('quota') }
    await refused(SR.sendJoin(at(broken), j), new RegExp(STAKE_WORDS.noteFailed.slice(0, 30)), '  a note that cannot be written')
    check((await pool()).length === before, '  nothing sent')
  }

  // 13. The same step again, before the next block: a join again to the same pool (with a payment,
  //     and from a coin at the staking address), a move again and a leave again.
  log('  -- the same step again, before the next block')
  {
    const a = await coinOf(300_000n)
    const c = at(mem())
    const j1 = await joinFrom(c, P, [a])
    await SR.sendJoin(lost(c), j1).catch(() => {})
    const j2 = await joinAgain(c, P)
    check(j2.authTxid === j1.authTxid && j2.createTxid === j1.createTxid, '  a join again to the same pool: the same payment and the same record, byte for byte')
    await SR.sendJoin(c, j2)
    await inBlock(node, producer, [j2.authTxid, j2.createTxid], '  sent as the same step, and mined')
    await leave('  left')
    await W.sync()
    const full = SR.joinRecordAtoms(W.ctx()) + SR.feeFor(W.ctx(), 'create')
    const kp = await W.payKey(me, full)
    await W.broadcast(kp.hex)
    await inBlock(node, producer, [kp.txid], '  a coin at the staking address holding a full join')
    await W.sync()
    const ck = at(mem())
    const k1 = await SR.executeJoin(ck, await SR.planJoin(ck, P, { keyCoin: await SR.keyCoinFor(ck) }))
    await SR.sendJoin(lost(ck), k1).catch(() => {})
    const ks = await row(ck, 9, 'a join from that coin, its answer lost')
    const k2 = await SR.executeJoin(ck, await SR.planJoin(ck, P, { family: ks.family }))
    check(k2.createTxid === k1.createTxid && !k2.authHex, '  joined again to the same pool: the same record, byte for byte')
    await SR.sendJoin(ck, k2)
    await inBlock(node, producer, [k2.createTxid], '  sent as the same step, and mined')
    let s = await row(ck, 4, 'in the pool')
    const mp = SR.planMove(ck, s.record, Q), m1 = await SR.executeMove(ck, mp, s.record)
    await SR.sendMove(lost(ck), m1, mp).catch(() => {})
    s = await row(ck, 3, 'a move, its answer lost')
    const m2 = await SR.executeMove(ck, SR.planMove(ck, s.record, Q), s.record)
    check(m2.txid === m1.txid, '  moved again to the same pool before the next block: the same transaction, byte for byte')
    await SR.sendMove(ck, m2, SR.planMove(ck, s.record, Q))
    await inBlock(node, producer, [m2.txid], '  sent as the same step, and mined')
    s = await row(ck, 4, 'in the new pool')
    const lp = SR.planLeave(ck, s.record), l1 = await SR.executeLeave(ck, lp, s.record, W.address())
    await SR.sendLeave(lost(ck), l1, lp).catch(() => {})
    s = await row(ck, 3, 'a leave, its answer lost')
    const l2 = await SR.executeLeave(ck, SR.planLeave(ck, s.record), s.record, W.address())
    check(l2.txid === l1.txid, '  left again before the next block: the same transaction, byte for byte')
    await SR.sendLeave(ck, l2, SR.planLeave(ck, s.record))
    await inBlock(node, producer, [l2.txid], '  sent as the same step, and mined')
    await W.sync()
    await row(ck, 10, 'not in a pool')
  }

  // 14. F1: row 8, a join again on the payment's coin, its answer lost; then the payment leaves every
  //     mempool (the node restarts with an empty one). A row with a way forward, never "could not read".
  log('  -- a join again on the payment\'s coin, its answer lost, then the payment gone from every mempool')
  {
    const a = await coinOf(300_000n)
    const c = at(mem())
    const j1 = await joinFrom(c, P, [a])
    await SR.sendJoin({ ...c, broadcast: async (h) => { if (h === j1.createHex) throw new TypeError('Failed to fetch'); return W.broadcast(h) } }, j1).catch(() => {})
    let s = await row(c, 8, 'its payment waits, its record shown nowhere')
    const j2 = await SR.executeJoin(c, await SR.planJoin(c, Q, { family: s.family, families: s.families }))
    check(!j2.authHex && insOf(j2.createHex)[0] === `${j1.authTxid}:${s.family.source.coin.vout}`, '  the join again: a record on the payment\'s coin')
    const e2 = await SR.sendJoin(lost(c), j2).then(() => null, (e) => e)
    check(e2 && e2.code === 'no-answer', '  its answer lost, after its note was written', e2 ? `${e2.code}: ${e2.message}` : 'sent')
    const n2 = JSON.parse(c.store.getItem(`${SR.NOTES_KEY}.${c.stakerPublicKey()}`) || '[]').find((n) => n.txid === j2.createTxid)
    check(n2 && n2.pay === j1.authTxid && n2.payIns.length > 0, '  its note names the payment that made its coin, and that payment\'s coins', JSON.stringify(n2 && { pay: n2.pay, payIns: n2.payIns }))
    await node.stop(); await node.start()
    check(!(await pool()).includes(j1.authTxid), '  the node restarted with an empty mempool: the payment is known nowhere')
    // (The page keeps the payment in its replay: a live note names it. The join again's build frees it.)
    await W.sync()
    s = await row(c, 9, 'the network has not shown this join: Join again, never "could not read"')
    check(s.family && s.family.source && s.family.source.payIns && spendsAll(j1.authHex, s.family.source.payIns.map((x) => `${x.txid}:${x.vout}`)), '  a join again spends the payment\'s coins')
    const j3 = await SR.executeJoin(c, await SR.planJoin(c, P, { family: s.family, families: s.families }))
    await SR.sendJoin(c, j3)
    await inBlock(node, producer, [j3.authTxid, j3.createTxid], '  the join again, mined')
    await row(c, 4, 'in the pool')
    await leave('  left')
    await W.sync()
    await row(c, 10, 'not in a pool: every note of that family ended by the block that spent its payment\'s coins')
    await blockRefuses(node, producer, [j2.createHex], /bad-txns-inputs-missingorspent/, '  the lost join again\'s record, forced')
  }

  // 15. F5: this device's family and another device's payment (R7) share no coin: a join again
  //     spends a coin of each; then each earlier record forced into a block.
  log('  -- two join families that share no coin')
  {
    const [a, b] = await coinsOf(300_000n, 300_000n)
    const c = at(mem())
    const jA = await joinFrom(c, P, [a])
    await SR.sendJoin(lost(c), jA).catch(() => {})
    // Another device of the phrase: its payment reaches the node, its record does not.
    const W2 = await wallet(node, W.url)
    await W2.sync()
    const c2 = W2.ctx({ store: mem(), statementRuleHeight: RULE, hints: () => [[P, Q], []] })
    const jB = await SR.executeJoin(c2, await SR.planJoin({ ...c2, planAuthorization: (k, x) => c2.planAuthorization(k, x, { must: [b] }) }, P))
    await W2.broadcast(jB.authHex)
    await W.sync()
    const s = await SR.stakingState(c)
    check(s.families && s.families.length === 2, `  this device reads two live join families (${s.families && s.families.length})`)
    const j = await SR.executeJoin(c, await SR.planJoin(c, Q, { family: s.family, families: s.families }))
    check(spendsAll(j.authHex, [`${a.txid}:${a.vout}`, `${jB.authTxid}:${s.families.find((f) => f.source.coin).source.coin.vout}`]),
      '  the join again pays from a coin of each: the first payment\'s coin and the other device\'s payment\'s')
    await SR.sendJoin(c, j)
    await inBlock(node, producer, [jB.authTxid, j.authTxid, j.createTxid], '  mined, with the other device\'s payment')
    await leave('  left')
    await blockRefuses(node, producer, [jA.authHex, jA.createHex], /bad-txns-inputs-missingorspent/, '  this device\'s first join, forced')
    await blockRefuses(node, producer, [jB.createHex], /bad-txns-inputs-missingorspent/, '  the other device\'s record, forced')
  }

  // 12. A move again and a leave again: the loser forced after the winner.
  log('  -- a move and a leave made again')
  {
    const c = at(mem())
    const j = await SR.prepareJoin(c, P)
    await SR.sendJoin(c, j)
    await inBlock(node, producer, [j.authTxid, j.createTxid], '  in pool P')
    let s = await row(c, 4, 'in pool P')
    const mp = SR.planMove(c, s.record, Q), m1 = await SR.executeMove(c, mp, s.record)
    check(SR.parseTx(m1.rawHex).inputs.every((i) => i.sequence < 0xfffffffe), '  a move the page builds signals replacement')
    await SR.sendMove(elsewhere(c), m1, mp)
    s = await row(c, 3, 'a move taken elsewhere, shown nowhere: Move again, Move, Leave')
    await produce()
    const m2 = await SR.executeMove(c, SR.planMove(c, s.record, Q), s.record)
    check(m2.txid !== m1.txid, '  the move again, built a block later')
    await SR.sendMove(c, m2, SR.planMove(c, s.record, Q))
    await inBlock(node, producer, [m2.txid], '  the move again, mined')
    await blockRefuses(node, producer, [m1.rawHex], /bad-txns-inputs-missingorspent/, '  the first move, forced after')
    s = await row(c, 4, 'in pool Q')
    const lp = SR.planLeave(c, s.record), l1 = await SR.executeLeave(c, lp, s.record, W.address())
    check(SR.parseTx(l1.rawHex).inputs.every((i) => i.sequence < 0xfffffffe), '  a leave the page builds signals replacement')
    await SR.sendLeave(elsewhere(c), l1, lp)
    s = await row(c, 3, 'a leave taken elsewhere, shown nowhere: Leave again, Move, Leave')
    await produce()
    const l2 = await SR.executeLeave(c, SR.planLeave(c, s.record), s.record, W.address())
    await SR.sendLeave(c, l2, SR.planLeave(c, s.record))
    s = await row(c, 2, 'the leave again in the mempool: leaving, waiting for a block')
    await inBlock(node, producer, [l2.txid], '  the leave again, mined')
    await blockRefuses(node, producer, [l1.rawHex], /bad-txns-inputs-missingorspent/, '  the first leave, forced after')
    W.forget(l1.txid); W.forget(m1.txid); await W.sync()
    await row(c, 10, 'not in a pool')
  }
}

// ------------------------------------------------------------------ run 1
async function recordsFromBlockOne() {
  log('\n== records from block one ==')
  const producer = randomKey()
  const parent = await parentChain('block-one')
  const node = new Node('block-one', chainArgs(producer.pub, parent,
    HAS_RULE && process.env.STAKE_AUTH_HEIGHT ? [`-posstakeauthheight=${AUTH_HEIGHT}`] : []))
  await node.start(['-acceptnonstdtxn=1'])
  log(`  node ${HAS_RULE ? 'with the staking statement rule, from height ' + AUTH_HEIGHT : 'without the staking statement rule'}`)
  const { srv, url, hidden } = await shim(node)
  try {
    const W = await wallet(node, url)
    await fund(node, W, producer)
    const me = W.signer.stakerPublicKey()
    const P = randomKey().pub, Q = randomKey().pub
    const sizes = {}

    const bondTxid = await bond(node, W, producer, 50n * COIN)
    check(JSON.stringify((await node.rpc('getstakerinfo', false, true))[me]) === JSON.stringify(Number(50n * COIN)), 'node counts the bond as stake')

    // --- join: the authorising payment and the record, mined together
    const ctx = W.ctx()
    await refused(SR.prepareJoin(W.ctx({ tipHeight: async () => 0 }), P), /could not read the chain tip/, 'join with no chain tip is refused')
    const p = await SR.prepareJoin(ctx, P)
    const j = await SR.sendJoin(ctx, p)
    check(j.authTxid === p.authTxid && j.createTxid === p.createTxid, 'both broadcast as built')
    await inBlock(node, producer, [j.authTxid, j.createTxid], 'join (payment + record)')
    sizes.authorization = await sizeOf(node, j.authTxid, 'payment'); sizes.create = await sizeOf(node, j.createTxid, 'join')
    check(p.expiry === (await node.tip()) - 1 + SR.STATEMENT_BLOCKS, `the record's statement expires ${SR.STATEMENT_BLOCKS} blocks past the tip it was made at (${p.expiry})`)
    check(p.createFee >= SR.feeForSize({ feeRate: FEE_RATE }, sizes.create), `join fee ${p.createFee} covers ${sizes.create} vB at ${FEE_RATE}/kvB`)
    check((await node.rpc('getdelegationinfo'))[me] === P, 'node: delegated to P')
    check((await SR.stakingState(ctx)).state === 'in-pool', 'read from the chain: in a pool')
    await W.sync()

    // --- find it with nothing to probe: only the staking key's P2WPKH history
    let d = await SR.findDelegation(W.ctx({ hints: () => [[], []] }))
    check(d && d.signer === P && d.txid === j.createTxid && d.confirmed, 'found through the staking key history, no hints, no board')

    // --- move
    await refused(SR.buildMove(W.ctx({ tipHeight: async () => 0 }), d, Q), /could not read the chain tip/, 'move with no chain tip is refused')
    const mv = await SR.buildMove(ctx, d, Q)
    check(mv.signing === 'segwitV0', 'move signed ' + mv.signing)
    await W.broadcast(mv.rawHex)
    await inBlock(node, producer, [mv.txid], 'move')
    sizes.move = await sizeOf(node, mv.txid, 'move')
    check(mv.feeAtoms >= SR.feeForSize({ feeRate: FEE_RATE }, sizes.move), `move fee ${mv.feeAtoms} covers ${sizes.move} vB`)
    check((await node.rpc('getdelegationinfo'))[me] === Q, 'node: delegated to Q')
    d = await SR.findDelegation(W.ctx({ hints: () => [[Q], []] }))
    check(d && d.signer === Q && d.txid === mv.txid, 'the moved record is found via /delegation/<controller>')
    const probed = await SR.findDelegation(W.ctx({ delegation: undefined, hints: () => [[Q], []] }))
    check(probed && probed.signer === Q && probed.txid === mv.txid, 'fallback: the moved record is found by the probe for Q')
    const followed = await SR.findDelegation(W.ctx({ delegation: undefined, hints: () => [[], []] }))
    check(followed && followed.txid === mv.txid && followed.signer === Q, 'fallback: with no signer to probe, the spent record is followed to the move')

    // --- the kit's ceiling on a statement's expiry: 10,080 blocks past the tip builds and is
    // mined; one more is refused before anything is signed. (A three-byte expiry, as at testnet
    // heights, needs a tip of 22,688 or more under that ceiling; the kit's own suite measures it.)
    await refused(SR.buildMove(W.ctx({ statementBlocks: 10081 }), d, P), /10,?080|expiry/i, 'a statement 10,081 blocks past the tip, refused by the kit')
    const far = await SR.buildMove(W.ctx({ statementBlocks: 10080 }), d, P)
    check(SR.statementExpiryIn(far.rawHex) === (await node.tip()) + 10080, 'statement expiry ' + SR.statementExpiryIn(far.rawHex) + ', read from the transaction')
    await W.broadcast(far.rawHex)
    await inBlock(node, producer, [far.txid], 'move with the longest statement the kit signs')
    sizes.moveLongest = await sizeOf(node, far.txid, 'move, longest statement')
    check(await delegatedTo(node, me) === P, 'node: delegated to P')
    d = await SR.findDelegation(W.ctx({ hints: () => [[P], []] }))

    // --- leave
    const lv = await SR.buildLeave(ctx, d, W.address())
    check(lv.signing === 'segwitV0', 'leave signed ' + lv.signing)
    await W.broadcast(lv.rawHex)
    await inBlock(node, producer, [lv.txid], 'leave')
    sizes.leave = await sizeOf(node, lv.txid, 'leave')
    check(!(me in (await node.rpc('getdelegationinfo'))), 'node: no delegation')
    check(await SR.findDelegation(W.ctx({ hints: () => [[P, Q], []] })) === null, 'nothing live after leaving')
    await W.sync()

    // ONE_RULE_ONLY=1: the one rule's cases alone (each mutation run).
    if (!ONE_RULE_ONLY) {
      await statementCases(node, producer, parent, W, me, P, Q, sizes)
      await budgetCases(node, producer, W, me, P, Q)
      await keyCoinsInTheWallet(node, producer, W, me, P)
      await strangerCases(node, producer, W, me, P)
      await paymentCoinCases(node, producer, W, P)
    }
    await oneRuleCases(node, producer, hidden, W, P, Q)
    if (!ONE_RULE_ONLY) {
      await priceCases(node, producer, W, me, P, Q)
      await lastRoundCases(node, producer, W, me, P, Q)
    }

    // --- unbond
    const entry = () => JSON.parse(ctx.store.getItem(ctx.stakesKey))[0]
    let s = await SR.stakeState(ctx, entry(), await node.tip())
    log('  stake state: ' + s.state + (s.maturesAt ? ' (matures at ' + s.maturesAt + ')' : ''))
    while (s.state === 'bonded') { await node.produce(producer.wif); s = await SR.stakeState(ctx, entry(), await node.tip()) }
    check(s.state === 'unbondable', 'stake unbondable at tip ' + await node.tip())
    const ub = await SR.buildUnbond(ctx, s)
    check(ub.signing === 'segwitV0', 'unbond signed ' + ub.signing)
    const ubTxid = await SR.broadcastStep(ctx, bondTxid, 'unbond', ub)
    const ubHeight = await inBlock(node, producer, [ubTxid], 'unbond')
    sizes.unbond = await sizeOf(node, ubTxid, 'unbond')
    check(!(me in (await node.rpc('getstakerinfo', false, true))), 'node: no longer staked')
    s = await SR.stakeState(ctx, entry(), await node.tip())
    const ubAnchor = (await node.rpc('getblockheader', await node.rpc('getblockhash', ubHeight))).anchorheight
    check(s.state === 'unbonding' && s.claimableAt === ubAnchor + UNBOND_DEPTH, `unbonding: unbond anchored at parent ${ubAnchor}, claimable once the tip is anchored at ${s.claimableAt}`)

    // --- a claim before the depth: the module will not build it, and the node refuses it
    await refused(SR.buildClaim(ctx, s, W.address()), /cannot be claimed yet/, 'claim before the depth, wallet')
    const early = await SR.buildClaim(ctx, { ...s, state: 'claimable' }, W.address())
    await refused(W.broadcast(early.rawHex), /bad-unbond-premature/, 'claim before the depth, node')

    while (s.state === 'unbonding') {
      await advanceParent(parent); await node.produce(producer.wif)
      s = await SR.stakeState(ctx, entry(), await node.tip())
      log(`  parent advanced: tip anchored at ${s.spendAnchor}, claimable at ${s.claimableAt}: ${s.state}`)
    }
    check(s.state === 'claimable', 'claimable at tip ' + await node.tip())
    const cl = await SR.buildClaim(ctx, s, W.address())
    check(cl.signing === 'segwitV0', 'claim signed ' + cl.signing)
    const clTxid = await SR.broadcastStep(ctx, bondTxid, 'claim', cl)
    await inBlock(node, producer, [clTxid], 'claim')
    sizes.claim = await sizeOf(node, clTxid, 'claim')
    // Every review prices its step at the shared size, the most the step can be built at.
    for (const k of ['create', 'move', 'leave', 'unbond', 'claim'])
      check(sizes[k] <= SR.VBYTES[k], `${k}: built at ${sizes[k]} vB, within the ${SR.VBYTES[k]} its review is priced at`)
    s = await SR.stakeState(ctx, entry(), await node.tip())
    check(s.state === 'claimed', 'stake state claimed')
    await W.sync()
    const u = W.wollet.utxos().find((x) => x.outpoint().txid().toString() === clTxid)
    check(!!u, 'the claimed coins are in the wallet')

    // --- a stake under a time lock, the kind Ambra bonds (BIP68 time, units of 512
    // seconds): found from the chain by its script, bonded until the tip's median time
    // passes the lock, then unbonded by this module from its own script.
    const TIME_LOCK = (1 << 22) | 1           // one unit, 512 s: at least this chain's lock
    const tBond = await bond(node, W, producer, 50n * COIN, TIME_LOCK)
    const tFound = await SR.findStakes(ctx, TIME_LOCK)
    check(tFound.some((f) => f.txid === tBond && f.csv === TIME_LOCK), 'the time-locked stake is found on the chain')
    const tEntry = () => JSON.parse(ctx.store.getItem(ctx.stakesKey)).find((x) => x.txid === tBond)
    s = await SR.stakeState(ctx, tEntry(), await node.tip())
    check(s.state === 'bonded' && s.maturesAtTime > 0, `time-locked stake bonded until median time ${s.maturesAtTime} (tip's ${s.tipTime})`)
    await refused(SR.buildUnbond(ctx, s), /cannot be unbonded yet/, 'unbond before the time lock, wallet')
    const tEarly = await SR.buildUnbond(ctx, { ...s, state: 'unbondable' })
    await refused(W.broadcast(tEarly.rawHex), /non-BIP68-final/, 'unbond before the time lock, node')
    // The chain's median time moves past the lock: a later clock and eleven blocks.
    await node.rpc('setmocktime', Math.max(Math.floor(Date.now() / 1000), s.tipTime) + 700)
    for (let i = 0; i < 12; i++) await node.produce(producer.wif)
    s = await SR.stakeState(ctx, tEntry(), await node.tip())
    check(s.state === 'unbondable', `time-locked stake unbondable: tip's median time ${s.tipTime || '(passed)'}`)
    const tUb = await SR.buildUnbond(ctx, s)
    const tUbTxid = await SR.broadcastStep(ctx, tBond, 'unbond', tUb)
    await inBlock(node, producer, [tUbTxid], 'unbond of the time-locked stake')
    s = await SR.stakeState(ctx, tEntry(), await node.tip())
    check(s.state === 'unbonding', 'time-locked stake unbonding')

    log('  measured vsize: ' + JSON.stringify(sizes) + '  budget: ' + JSON.stringify(SR.VBYTES))
    for (const m of measured) check(m.wallet === m.node, `${m.what}: the wallet measures ${m.wallet} vB, the node ${m.node}`)
    for (const k of ['unbond', 'claim'])
      check(sizes[k] <= SR.VBYTES[k], `${k} ${sizes[k]} vB within its fee budget of ${SR.VBYTES[k]}`)
  } finally { srv.close(); await node.stop(); await parent.stop() }
}

// ------------------------------------------------------------------ the bond's lock
// A new stake is bonded with the network's shortest lock in time: SR.TIME_CSV, 2,532 units of 512
// seconds. The node judges a lock as seconds against unbonding_period × slot (pos.cpp
// PosStakeLockSeconds, PosRequiredUnbondingSeconds): 43,200 × 30 s = 1,296,000 on the testnet.
// This chain is given the same minimum (1,296,000 one-second slots), so 2,532 units (1,296,384 s)
// count from the bond's own block, and 2,531 (1,295,872 s) never.
async function timeLockedBond() {
  log('\n== a new stake\'s lock: the network\'s minimum, in time ==')
  const producer = randomKey()
  const parent = await parentChain('lock')
  const node = new Node('lock', chainArgs(producer.pub, parent, ['-posunbonding=1296000']))
  await node.start(['-acceptnonstdtxn=1'])
  const { srv, url } = await shim(node)
  try {
    const W = await wallet(node, url)
    await fund(node, W, producer)
    const me = W.signer.stakerPublicKey()
    const weight = async () => (await node.rpc('getstakerinfo', false, true))[me]
    check(SR.TIME_CSV === ((1 << 22) | 2532) && SR.csvSeconds(SR.TIME_CSV) === 1296384, 'the lock: 2,532 units of 512 s, 1,296,384 s')
    const shorter = (1 << 22) | 2531
    await bond(node, W, producer, 50n * COIN, shorter)
    check(await weight() === undefined, 'one unit less (1,295,872 s): the bond does not count, in its block or after')
    await node.produce(producer.wif)
    check(await weight() === undefined, '  nor a block later')
    await W.sync()
    const bonded = await bond(node, W, producer, 50n * COIN, SR.TIME_CSV)
    check(await weight() === Number(50n * COIN), 'the network\'s minimum (2,532 units): it counts from the block it is mined in')
    const found = await SR.findStakes(W.ctx(), SR.TIME_CSV)
    check(found.some((f) => f.txid === bonded), '  and the wallet finds it under that lock')
  } finally { srv.close(); await node.stop(); await parent.stop() }
}

// ------------------------------------------------------------------ run 2
async function acrossTheForkHeight() {
  const FORK = 20
  log(`\n== the signature changing at height ${FORK} ==`)
  const producer = randomKey()
  const parent = await parentChain('fork')
  // A record paid for by wallet coins is valid only below the statement rule's height.
  const node = new Node('fork', chainArgs(producer.pub, parent, [`-posrecordsv2height=${FORK}`, `-poshardeningheight=${FORK}`,
    ...(HAS_RULE ? ['-posstakeauthheight=1000'] : [])]))
  await node.start(['-acceptnonstdtxn=1'])
  const { srv, url } = await shim(node)
  try {
    const W = await wallet(node, url)
    await fund(node, W, producer)
    const me = W.signer.stakerPublicKey()
    const P = randomKey().pub, Q = randomKey().pub
    const ctx = W.ctx({ recordsV2Height: FORK, hints: () => [[P, Q], []] })

    // A record paid for by wallet coins, as wallets made them before the fork.
    const old = W.wollet.finalize(W.signer.sign(W.network.txBuilder().addDelegationOutput(me, P, SR.RECORD_ATOMS).feeRate(FEE_RATE).finish(W.wollet))).extractTx()
    const oldTxid = await W.broadcast(old.toString())
    await inBlock(node, producer, [oldTxid], `record from wallet coins at height ${await node.tip() + 1}`)
    let d = await SR.findDelegation(W.ctx({ recordsV2Height: FORK, hints: () => [[], []] }))
    check(d && d.txid === oldTxid && d.signer === P, 'found through the wallet history, no hints, no board')
    const mv = await SR.buildMove(ctx, d, Q)
    check(mv.signing === 'legacy', `move built at tip ${await node.tip()} signed ${mv.signing}`)
    await W.broadcast(mv.rawHex)
    await inBlock(node, producer, [mv.txid], 'legacy move')

    while (await node.tip() < FORK - 2) await node.produce(producer.wif)
    d = await SR.findDelegation(ctx)

    // Built at FORK-2 for block FORK-1: the legacy signature.
    const stale = await SR.buildLeave(ctx, d, W.address())
    check(stale.signing === 'legacy', `leave built at tip ${await node.tip()} signed legacy`)

    // The module reads the tip again after building; a block that crosses the
    // height in between makes it build again.
    let calls = 0
    const crossing = W.ctx({ recordsV2Height: FORK, tipHeight: async () => {
      calls++
      if (calls === 2) await node.produce(producer.wif)   // a block arrives while the spend is being built
      return node.tip()
    } })
    const fresh = await SR.buildLeave(crossing, d, W.address())
    check(fresh.signing === 'segwitV0' && calls >= 3, `rebuilt after a block crossed the height: ${fresh.signing}, tip read ${calls} times`)

    // At FORK-1 the next block is FORK, where the legacy signature is refused.
    check(await node.tip() === FORK - 1, 'tip at ' + (FORK - 1))
    await refused(W.broadcast(stale.rawHex), /Signature must be zero|script-verify/, `the legacy spend built a block earlier, at tip ${FORK - 1}`)
    await W.broadcast(fresh.rawHex)
    await inBlock(node, producer, [fresh.txid], 'second-generation leave')
    check(!(me in (await node.rpc('getdelegationinfo'))), 'node: no delegation')

    // Past the fork, wallet coins alone no longer make a record.
    await W.sync()
    const late = W.wollet.finalize(W.signer.sign(W.network.txBuilder().addDelegationOutput(me, P, SR.RECORD_ATOMS).feeRate(FEE_RATE).finish(W.wollet))).extractTx()
    await refused(W.broadcast(late.toString()), /bad-delegation-unauthorized/, 'a record from wallet coins after the fork')
  } finally { srv.close(); await node.stop(); await parent.stop() }
}

// The harness, for other drives (tooling/idle-stake-drive.mjs); run directly, the two runs above.
export { Node, parentChain, advanceParent, chainArgs, shim, wallet, randomKey, freePort, fund, bond, inBlock, delegatedTo, check, log,
  COIN, UNBONDING, UNBOND_DEPTH, FEE_RATE, HAS_RULE }
export const failureCount = () => failures

if (RUN_DIRECT) {
  await init({ module_or_path: readFileSync(join(root, 'pkg/lwk_wasm_bg.wasm')) })
  try {
    await recordsFromBlockOne()
    if (!ONE_RULE_ONLY) {
      await acrossTheForkHeight()
      await timeLockedBond()
    }
  } catch (e) { failures++; log('FAIL (aborted): ' + (e?.stack ?? e)) }
  if (!process.argv[2] && !process.env.STAKE_WORK) rmSync(WORK, { recursive: true, force: true })
  log(failures ? `\n${failures} failure(s)` : '\nall passed')
  process.exit(failures ? 1 : 0)
}
