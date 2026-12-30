#!/usr/bin/env node
// One wallet of the user-mode drill (user-mode-drill.mjs), in a process of its own: the leaf
// library in Node (leaf-node.mjs) over a store of its own, and the user composer's engine
// (../user-trade.js), the same code the page runs. The drill starts it, gives it trades, and
// stops it with SIGKILL mid-trade to see the trade finish once it is started again: its trade
// records are a file written before anything is signed, as the page writes localStorage.
//
//   node tooling/user-mode-wallet.mjs --dir DIR --port PORT --config CONFIG.json
//
// CONFIG: { operator: {server, node_url, node_user, node_password}, makers: [url], relay: url,
//           pairs_file: path, genesis, exit_delay_units?, btc_rpc?, onchain?, upkeep?,
//           compact_interval_ms?, compact_vacuum?, compact_retain_seconds? }
// upkeep (on unless false) keeps the wallet as the page keeps one in user mode (wallet-upkeep.mjs):
// a sync every minute, what it received given up in the next round every two, and periodic idle
// store compaction (default every 6 h, compact_interval_ms: 0 to disable).
// The drill and the drive turn it off: they count every coin a trade moves.
// btc_rpc names the socket of the wallet's Bitcoin Lightning node, for BTC trades (cln-rpc.mjs).
// onchain { esplora, policy_asset } gives it on-chain coins of its own, as the page has, for
// covenant orders taken on the chain (user-mode-onchain-node.mjs); its balance then counts them.
// DIR holds `mnemonic` (written on the first start), `store/` and `trades.json`.
//
// HTTP: GET /health; GET /balance -> live atoms per asset; GET /records;
//       POST /quote {pay, receive, amount}; POST /trade {pay, receive, amount} (quote, then confirm
//       the ticket) -> { ok, ticket, record } | { ok: false, why }; POST /advance -> the open trades
//       moved on; POST /run {command, args} (setup only: address, board_quote, board, sync);
//       GET /upkeep -> when the upkeep last synced, refreshed, and compacted, and what it answered;
//       GET /onchain-address -> its on-chain address, for funding.
import { createServer } from 'node:http'
import { readFileSync, writeFileSync, existsSync, renameSync } from 'node:fs'
import { join } from 'node:path'
import { leafLibrary } from './leaf-node.mjs'
import { createEngine } from '../user-trade.js'
import { relayBook, relayFills, lwkFrom } from './user-mode-stack.mjs'
import { clnRpc, clnBitcoinWallet } from './cln-rpc.mjs'
import { nodeOnchain } from './user-mode-onchain-node.mjs'
import { createUpkeep, createUpkeepRunner } from './wallet-upkeep.mjs'

const arg = (n) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : null }
const dir = arg('--dir'), port = Number(arg('--port')), cfg = JSON.parse(readFileSync(arg('--config'), 'utf8'))
const mnemonicFile = join(dir, 'mnemonic')
if (!existsSync(mnemonicFile)) { const lwk = await lwkFrom(); writeFileSync(mnemonicFile, lwk.Mnemonic.fromRandom(12).toString(), { mode: 0o600 }) }
const mnemonic = readFileSync(mnemonicFile, 'utf8').trim()
const lib = await leafLibrary(join(dir, 'store'))
const op = cfg.operator
const w = lib.exists(mnemonic) ? lib.open(mnemonic, op.node_password)
  : lib.create(mnemonic, { server: op.server, node_url: op.node_url, node_user: op.node_user, node_password: op.node_password,
    ...(cfg.exit_delay_units ? { exit_delay_units: cfg.exit_delay_units, min_exit_delay_units: cfg.exit_delay_units } : {}) })

// The trade records: a file, read once at the start and kept in memory, and replaced whole on
// every write (written before anything is signed). A file that is there and does not read stops
// the wallet rather than being written over: it holds the records of unfinished trades.
const file = join(dir, 'trades.json')
let kept = {}
if (existsSync(file)) {
  try { kept = JSON.parse(readFileSync(file, 'utf8')) } catch (e) { console.error(`${file} does not read (${e.message}); not starting over it`); process.exit(1) }
}
const store = {
  getItem: (k) => kept[k] ?? null,
  setItem: (k, v) => { const next = { ...kept, [k]: v }; writeFileSync(file + '.tmp', JSON.stringify(next)); renameSync(file + '.tmp', file); kept = next },
}
const fetchJson = async (url, init) => {
  const r = await fetch(url, init ? { ...init, headers: { 'content-type': 'application/json' } } : undefined)
  const j = await r.json().catch(() => ({}))
  if (!r.ok) { const e = new Error(j.error || ('HTTP ' + r.status)); e.status = r.status; e.body = j; throw e }
  return j
}
const log = (...a) => console.log(new Date().toISOString(), ...a)
const book = relayBook(cfg.relay)
// The node's fee exchange rates, read with the operator's node credentials.
const nodeRpc = async (method, params) => {
  const r = await fetch(op.node_url, { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Basic ' + Buffer.from(`${op.node_user}:${op.node_password}`).toString('base64') },
    body: JSON.stringify({ jsonrpc: '1.0', id: 'w', method, params }) })
  const j = await r.json(); if (j.error) throw new Error(j.error.message); return j.result
}
const onchain = cfg.onchain ? await nodeOnchain({ lwk: await lwkFrom(), mnemonic, esplora: cfg.onchain.esplora, policyAsset: cfg.onchain.policy_asset,
  genesis: cfg.genesis, feeRates: () => nodeRpc('getfeeexchangerates', []) }) : null
const engine = createEngine({
  leaves: w, fetchJson, makers: () => cfg.makers || [], relayBook: (pay, receive) => book(pay, receive), relayFills: relayFills(cfg.relay),
  admitted: () => ({ pairs: JSON.parse(readFileSync(cfg.pairs_file, 'utf8')), genesis: cfg.genesis }),
  store, tag: () => 'drill', log,
  btc: cfg.btc_rpc ? clnBitcoinWallet(clnRpc(cfg.btc_rpc)) : null,
  onchain,
})
const btc = cfg.btc_rpc ? clnBitcoinWallet(clnRpc(cfg.btc_rpc)) : null

// Live atoms per asset, and how many coins are still moving (not live, not spent): a balance is
// read for the drill's check only when none is.
function liveBalance () {
  const live = {}
  let moving = 0
  for (const c of w.command('coins') || []) {
    if (c.state === 'live') live[c.asset] = String(BigInt(live[c.asset] || 0) + BigInt(c.value))
    else if (!/^(spent|exited|given_up|swept|returned)$/.test(c.state)) moving++
  }
  return { live, moving }
}

let busy = Promise.resolve()
let serialDepth = 0
let inFlightHttp = 0
const serial = (f) => {
  serialDepth++
  const p = busy.then(f, f)
  busy = p.then(() => { serialDepth-- }, () => { serialDepth-- })
  return p
}

function hasActiveCoins () {
  const coins = w.command('coins') || []
  return coins.some((c) => c && (c.state === 'offered' || c.state === 'sending'))
}

// The upkeep (wallet-upkeep.mjs), between trades, unless CONFIG turns it off.
// Guarded so a slow sync/refresh never piles up redundant ticks in `serial`.
// Periodic idle compaction runs only when no HTTP request is in flight/queued
// (after yielding a macrotask) and no coin is currently offered or sending.
const upkeep = createUpkeep({
  command: (name, args) => w.command(name, args),
  log,
  compactIntervalMs: cfg.compact_interval_ms,
  compactVacuum: cfg.compact_vacuum,
  compactRetainSeconds: cfg.compact_retain_seconds,
  isIdle: () => serialDepth <= 1 && inFlightHttp === 0 && !hasActiveCoins(),
})
const upkeepOn = cfg.upkeep !== false
const triggerUpkeep = createUpkeepRunner({ tick: upkeep.tick, serial })
if (upkeepOn) setInterval(triggerUpkeep, 15_000)
const send = (res, code, v) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(v, (k, x) => (typeof x === 'bigint' ? String(x) : x))) }
const body = (req) => new Promise((ok) => { const p = []; req.on('data', (d) => p.push(d)); req.on('end', () => { try { ok(JSON.parse(Buffer.concat(p).toString() || '{}')) } catch { ok({}) } }) })

createServer(async (req, res) => {
  const p = new URL(req.url, 'http://x').pathname
  const trackBusy = p === '/balance' || p === '/run' || p === '/quote' || p === '/trade' || p === '/advance'
  if (trackBusy) inFlightHttp++
  try {
    if (p === '/health') return send(res, 200, { ok: true, pid: process.pid, busy: serialDepth > 0 })
    if (p === '/upkeep') return send(res, 200, { on: upkeepOn, ...upkeep.state })
    if (p === '/records') return send(res, 200, engine.records())
    if (p === '/onchain-address') return send(res, onchain ? 200 : 404, onchain ? { address: onchain.address() } : { error: 'no on-chain coins in this wallet' })
    if (p === '/balance') {
      return send(res, 200, await serial(async () => {
        const b = liveBalance()
        // BTC is what the wallet's Bitcoin Lightning channels can send, read as the leaves are.
        if (btc) b.live.BTC = String(await btc.balance())
        // Its on-chain coins count with its leaves; a transaction not yet in a block is moving.
        if (onchain) {
          await onchain.sync().catch(() => {})
          for (const [a, v] of Object.entries(onchain.balances())) b.live[a] = String(BigInt(b.live[a] || 0) + BigInt(v))
          b.moving += onchain.pending()
        }
        return b
      }))
    }
    const b = await body(req)
    // The node scans one wallet at a time: a command that meets another's scan is asked again, as
    // the engine asks it (nothing else is retried).
    if (p === '/run') {
      return send(res, 200, await serial(async () => {
        for (let i = 0; ; i++) {
          try { return await w.command(b.command, b.args || {}) } catch (e) {
            if (i < 8 && /Scan already in progress/.test(String(e && e.message))) { await new Promise((r) => setTimeout(r, 500 + 500 * i)); continue }
            throw e
          }
        }
      }))
    }
    if (p === '/quote') return send(res, 200, await serial(async () => { if (onchain) await onchain.sync().catch(() => {}); return engine.quote({ payAsset: b.pay, receiveAsset: b.receive, amount: String(b.amount) }) }))
    if (p === '/trade') {
      return send(res, 200, await serial(async () => {
        // What it holds on the chain now, as the page knows it from its own scans.
        if (onchain) await onchain.sync().catch(() => {})
        const q = await engine.quote({ payAsset: b.pay, receiveAsset: b.receive, amount: String(b.amount) })
        if (!q.ok) return q
        try { return { ok: true, ticket: q.ticket, record: await engine.confirm(q.choice, q.ticket) } }
        catch (e) { return { ok: false, why: 'confirm', error: e.message, code: e.code || null } }
      }))
    }
    if (p === '/advance') return send(res, 200, await serial(() => engine.resume()))
    return send(res, 404, { error: 'no such path' })
  } catch (e) { return send(res, 500, { error: e.message }) } finally {
    if (trackBusy) inFlightHttp--
  }
}).listen(port, '127.0.0.1', () => console.log(`wallet ready on ${port} pid ${process.pid}`))
