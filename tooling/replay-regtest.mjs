#!/usr/bin/env node
// The replay never applies a send over a transaction that spends its coin (own-txs.js replayPlan),
// on a private regtest chain, with the page's own code: index.html's noteOwnTx, reapplyOwnTxs,
// replayView, spendingWords, rebuildFromEmpty, _rebuiltFor, rebuildAfterReorg, whyWaiting, the send
// checks where the page has them, and the sync's block after a scan, taken from the page's text;
// own-txs.js as a module. The page's order: the Send card notes a send, then applies it in the
// wallet's queue (reapplyOwnTxs where the page routes it through the replay); the page API's raw
// broadcast applies, then notes (`direct`). Two nodes: E, the explorer's node, behind
// tooling/esplora-shim.mjs (it answers as the deployed explorer does) and a proxy that counts every
// request by kind and can fail them; O, another node. History's checks fire together after a sync.
//
// The oracle uses nothing of the page's code:
//  - a transaction's inputs come from the node (decoderawtransaction), not from txInputs;
//  - the set of sends that should be applied is computed from the rule's words alone, against a
//    fresh scan of the same phrase: leave out what it holds and every send one of whose coins a
//    transaction it holds spends; then, newest to oldest and in one pass, a send is applied when none
//    of its coins is spent by a send applied already and every send of the replay whose output it
//    spends can be applied by the same test and is applied with it;
//  - the wallet's coins must equal the fresh scan's, less the coins the applied sends spend (and the
//    page's sends past the replay the wallet still holds and a node holds: they will be mined), plus
//    the outputs of the applied sends that pay the wallet, as the node decodes them (the wallet's
//    scripts derived by the node from its descriptor); no applied send may spend a coin a
//    fresh-scan transaction spends;
//  - a send that should be applied, is not, and a node still holds in its mempool is FORGOTTEN.
// After every sync the oracle is checked. Each case has a wallet and a payee of its own.
//
//   SEQUENTIA_BIN=<dir> PKG_DIR=<kit package dir> node tooling/replay-regtest.mjs <workdir>
//   The first line printed names the package (both files' sha256) and the node's version.
//   PAGE_REF=<commit> runs the page's code of that commit (main: origin/main); PAGE_DIR,
//   SHIM point elsewhere; CASES=a,b,... (see the default list; COST runs when named,
//   COST_TXS sets COST's wallet size); PORT_BASE (29100): nine ports.
//   FIXTURE=<file> (case FX) writes real transactions with the node's decode of each.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL, fileURLToPath } from 'node:url'
import { spawn, execFileSync } from 'node:child_process'
import http from 'node:http'
import vm from 'node:vm'
import { createHash } from 'node:crypto'

const BIN = process.env.SEQUENTIA_BIN
if (!BIN || !process.argv[2]) { console.log('skipped: set SEQUENTIA_BIN and PKG_DIR and give a work directory'); process.exit(0) }
// The kit package is named, never assumed: the page runs on a released one.
if (!process.env.PKG_DIR) { console.log('PKG_DIR is required: the kit package (lwk_wasm.js and lwk_wasm_bg.wasm) to run on'); process.exit(2) }
const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)))
const workdir = process.argv[2]
mkdirSync(workdir, { recursive: true })
let PAGE = resolve(process.env.PAGE_DIR || ROOT)
if (process.env.PAGE_REF) { PAGE = join(workdir, 'page-' + process.env.PAGE_REF.replace(/[^0-9A-Za-z]/g, '')); mkdirSync(PAGE, { recursive: true }); execFileSync('sh', ['-c', `git -C '${ROOT}' archive '${process.env.PAGE_REF}' | tar -x -C '${PAGE}'`]) }
const PKG = resolve(process.env.PKG_DIR)
{
  const sha = (f) => createHash('sha256').update(readFileSync(join(PKG, f))).digest('hex')
  const ver = String(execFileSync(join(BIN, 'sequentiad'), ['-version'])).split('\n')[0].trim()
  console.log(`kit ${PKG}: lwk_wasm_bg.wasm sha256 ${sha('lwk_wasm_bg.wasm')}, lwk_wasm.js sha256 ${sha('lwk_wasm.js')}; node ${ver}`)
}
// Main's page, for case FL: MAIN_DIR, else origin/main unpacked here.
let MAIN_DIR = process.env.MAIN_DIR || null
const { startEsploraShim } = await import(pathToFileURL(resolve(process.env.SHIM || join(ROOT, 'tooling/esplora-shim.mjs'))).href)
const reorg = await import(pathToFileURL(join(PAGE, 'reorg.js')).href)
const CASES = new Set((process.env.CASES || 'R1,B2,B2c,B3,B4,C3,P2,S3,F2,I1,M1,K1,Q1,RB,D2,DR,E1,FL,T2,R2,N33,GAP').split(','))
let failures = 0
const ok = (cond, what) => { console.log((cond ? 'ok   ' : 'FAIL ') + what); if (!cond) failures++; return cond }
const note = (s) => console.log('     ' + s)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
console.log(`the page's code: ${PAGE}; cases ${[...CASES].join(',')}`)

const dir = join(workdir, 'nodes'); mkdirSync(dir, { recursive: true })
const B = Number(process.env.PORT_BASE || 29100)
const [pp2p, prpc, ep2p, erpc, op2p, orpc, shimPort, proxyPort] = [B, B + 1, B + 2, B + 3, B + 4, B + 5, B + 6, B + 7]
const PIDS = []
mkdirSync(join(dir, 'parent'), { recursive: true })
const parent = spawn(join(BIN, 'sequentiad'), [`-datadir=${join(dir, 'parent')}`, '-chain=regtest', `-port=${pp2p}`, `-rpcport=${prpc}`, '-listen=0', '-server',
  '-rpcuser=drive', '-rpcpassword=drive', '-disablewallet'], { stdio: 'ignore' })
PIDS.push(parent.pid)
const pcli = (...a) => execFileSync(join(BIN, 'sequentia-cli'), [`-datadir=${join(dir, 'parent')}`, '-chain=regtest', `-rpcport=${prpc}`, '-rpcuser=drive', '-rpcpassword=drive', ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
for (let i = 0; ; i++) { try { pcli('getblockcount'); break } catch { if (i > 240) throw new Error('the parent did not start'); await sleep(500) } }
pcli('generatetodescriptor', '5', JSON.parse(pcli('getdescriptorinfo', 'raw(51)')).descriptor)
const conf = (port, rpc, listen) => ['chain=elementsregtest', '[elementsregtest]', 'server=1', `listen=${listen}`, ...(listen ? ['bind=127.0.0.1'] : []), `port=${port}`, `rpcport=${rpc}`,
  'rpcbind=127.0.0.1', 'rpcallowip=127.0.0.1', 'rpcuser=drive', 'rpcpassword=drive', 'initialfreecoins=2100000000000000', 'anyonecanspendaremine=1',
  'blindedaddresses=0', 'con_default_blinded_addresses=0', 'validatepegin=0', 'con_parent_chain_signblockscript=51', 'con_any_asset_fees=1',
  'par=1', 'txindex=1', 'fallbackfee=0.0001', 'maxtxfee=100', 'persistmempool=0',
  'con_bitcoin_anchor=1', 'validateanchor=1', 'mainchainrpchost=127.0.0.1', `mainchainrpcport=${prpc}`, 'mainchainrpcuser=drive', 'mainchainrpcpassword=drive',
  'parentgenesisblockhash=0f9188f13cb7b2c71f2a335e3a4fc328bf5beb436012afca590b1a11466e2206', 'anchorpollinterval=1', 'anchorminconf=1', ''].join('\n')
const dirO = join(dir, 'other'); mkdirSync(dirO, { recursive: true })
writeFileSync(join(dir, 'elements.conf'), conf(ep2p, erpc, 0))
writeFileSync(join(dirO, 'elements.conf'), conf(op2p, orpc, 1))
let enode = spawn(join(BIN, 'sequentiad'), [`-datadir=${dir}`], { stdio: 'ignore' }); PIDS.push(enode.pid)
const onode = spawn(join(BIN, 'sequentiad'), [`-datadir=${dirO}`], { stdio: 'ignore' }); PIDS.push(onode.pid)
writeFileSync(join(dir, 'pids.txt'), PIDS.join('\n') + '\n')
const ecli = (...a) => execFileSync(join(BIN, 'sequentia-cli'), [`-datadir=${dir}`, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
const ocli = (...a) => execFileSync(join(BIN, 'sequentia-cli'), [`-datadir=${dirO}`, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
const ej = (...a) => JSON.parse(ecli(...a))
const oj = (...a) => JSON.parse(ocli(...a))
const up = async (c) => { for (let i = 0; ; i++) { try { c('getblockchaininfo'); return } catch { if (i > 240) throw new Error('a node did not start'); await sleep(500) } } }
const until = async (cond, what, ms = 60_000) => { const end = Date.now() + ms; while (!(await cond())) { if (Date.now() > end) throw new Error('timed out: ' + what); await sleep(250) } }
const connect = async () => { ecli('addnode', `127.0.0.1:${op2p}`, 'onetry'); await until(() => ej('getpeerinfo').length > 0, 'E and O connect') }
const disconnect = async () => { try { ecli('disconnectnode', `127.0.0.1:${op2p}`) } catch {} await until(() => ej('getpeerinfo').length === 0, 'E and O apart') }
const synced = () => until(() => ecli('getbestblockhash') === ocli('getbestblockhash'), 'E and O agree on the tip', 120_000)
const restartE = async () => {
  ecli('stop'); await new Promise((r) => enode.once('exit', r))
  enode = spawn(join(BIN, 'sequentiad'), [`-datadir=${dir}`, '-connect=0'], { stdio: 'ignore' }); PIDS.push(enode.pid)
  writeFileSync(join(dir, 'pids.txt'), PIDS.join('\n') + '\n'); await up(ecli)
  try { ecli('loadwallet', 'bank') } catch {}
}
let shim = null, proxy = null
async function cleanup () {
  try { if (proxy) { proxy.closeAllConnections?.(); await new Promise((r) => proxy.close(r)) } } catch {}
  try { if (shim) await shim.close() } catch {}
  for (const [c, p] of [[ecli, () => enode], [ocli, () => onode], [pcli, () => parent]]) {
    try { c('stop') } catch { try { p().kill() } catch {} }
    await new Promise((r) => p().exitCode !== null ? r() : p().once('exit', r))
  }
}

// A crash still stops the nodes.
for (const ev of ['uncaughtException', 'unhandledRejection']) process.on(ev, async (e) => { console.log('FAIL (aborted, ' + ev + '): ' + (e?.stack ?? e)); try { await cleanup() } catch {} process.exit(1) })

try {
  await up(ecli); await up(ocli); await sleep(1500)
  await connect()
  ecli('createwallet', 'bank')
  const SINK = ecli('getnewaddress', ''), SINK_O = ecli('getnewaddress', '')
  const mine = async (n = 1) => { ecli('generatetoaddress', String(n), SINK); await synced() }
  await mine(101); ecli('rescanblockchain')
  const policy = ej('getsidechaininfo').pegged_asset
  const genesis = ecli('getblockhash', '0')
  shim = await startEsploraShim({ rpc: { url: `http://127.0.0.1:${erpc}/`, auth: 'drive:drive' }, port: shimPort })
  // The proxy: counts each request by kind, records posts, and fails requests while `fail` is set.
  const P = { posts: [], kinds: new Map(), fail: false, failed: 0, total: 0 }
  const kindOf = (m, u) => m + ' ' + u.replace(/[0-9a-f]{64}/g, '<h>').replace(/\/\d+$/, '/<n>')
  proxy = http.createServer((req, res) => {
    const chunks = []
    req.on('data', (c) => chunks.push(c))
    req.on('end', () => {
      const body = Buffer.concat(chunks), path = req.url
      P.total++; const k = kindOf(req.method, path); P.kinds.set(k, (P.kinds.get(k) || 0) + 1)
      if (P.fail) { P.failed++; res.writeHead(503); return res.end('unavailable') }
      if (req.method === 'POST' && path === '/tx') P.posts.push(body.toString().trim())
      const up2 = http.request({ host: '127.0.0.1', port: shimPort, path, method: req.method, headers: { 'content-type': req.headers['content-type'] || 'text/plain' } }, (r) => {
        const out = []; r.on('data', (c) => out.push(c)); r.on('end', () => { res.writeHead(r.statusCode, r.headers); res.end(Buffer.concat(out)) })
      })
      up2.on('error', () => { res.writeHead(502); res.end('bad gateway') })
      up2.end(body)
    })
  })
  await new Promise((r) => proxy.listen(proxyPort, '127.0.0.1', r))
  const URL_ = `http://127.0.0.1:${proxyPort}`
  const counts = () => ({ total: P.total, kinds: new Map(P.kinds) })
  const delta = (a) => { const out = {}; for (const [k, v] of P.kinds) { const d = v - (a.kinds.get(k) || 0); if (d) out[k] = d } return { total: P.total - a.total, kinds: out } }

  const lwk = await import(pathToFileURL(join(PKG, 'lwk_wasm.js')).href)
  await lwk.default({ module_or_path: readFileSync(join(PKG, 'lwk_wasm_bg.wasm')) })
  const network = lwk.Network.regtestWithGenesis(new lwk.AssetId(policy), genesis)
  const asset = new lwk.AssetId(policy)
  const html = readFileSync(join(PAGE, 'index.html'), 'utf8')
  const own = await import('data:text/javascript;base64,' + Buffer.from(readFileSync(join(PAGE, 'own-txs.js'), 'utf8')).toString('base64'))
  // The page's pieces, from a page's text.
  const piecesOf = (html) => {
    const has = (sig) => html.includes(sig)
    const fn = (sig) => {
    const i = html.indexOf(sig); if (i < 0) throw new Error('not in the page: ' + sig)
    const l = html.slice(i, html.indexOf('\n', i) + 1)
    if ((l.match(/{/g) || []).length === (l.match(/}/g) || []).length) return l
    return html.slice(i, html.indexOf('\n}\n', i) + 3)
  }
    const line1 = (sig) => { const i = html.indexOf(sig); return i < 0 ? '' : html.slice(i, html.indexOf('\n', i) + 1) }
    const syncBlock = (() => { const a = html.indexOf('        if(update && update.refused) throw update.refused;'); const b = html.indexOf('\n      }catch(e){', a) + 1; return html.slice(a, b) })()
    const checks = has('const _mempoolMiss = new Map();') ? html.slice(html.indexOf('const _mempoolMiss = new Map();'), html.indexOf('\n}\n', html.indexOf('async function checkInMempool(')) + 3) : ''
    return { has, fn, line1, syncBlock, checks }
  }
  const balOf = (w, a = policy) => { try { return BigInt(w.balance().toJSON()[a] ?? 0) } catch { return 0n } }
  const wallet = (phrase) => { const signer = new lwk.Signer(new lwk.Mnemonic(phrase), network); return { signer, wollet: new lwk.Wollet(network, signer.wpkhSlip77Descriptor()), client: new lwk.EsploraClient(network, URL_, false, 4, false) } }
  const scanned = async (phrase) => { const d = wallet(phrase); const u = await d.client.fullScan(d.wollet); if (u) d.wollet.applyUpdate(u); return d.wollet }
  const coins = (w) => new Map(w.utxos().map((u) => { const p = u.outpoint(); const s = u.unblinded(); return [p.txid().toString() + ':' + p.vout(), s.asset().toString() + '/' + s.value()] }))
  const fmt = (a) => (Number(a) / 1e8).toFixed(8)
  const newPhrase = () => lwk.Mnemonic.fromRandom(12).toString()
  let now = 0   // an offset added to the page's clock (own-txs.js reads the real clock: entries are aged instead)
  const age = (pg, ms) => { for (const e of pg.P.ring()) e.at -= ms }
  // The node's own reading of a transaction's inputs (E decodes any transaction, held or not).
  const insCache = new Map()
  const nodeIns = (hex) => { if (!insCache.has(hex)) insCache.set(hex, ej('decoderawtransaction', hex).vin.filter((v) => !v.coinbase).map((v) => `${v.txid}:${v.vout}`)); return insCache.get(hex) }
  const txidOf = (hex) => ej('decoderawtransaction', hex).txid
  const inMempool = (id) => ej('getrawmempool').includes(id) || oj('getrawmempool').includes(id)

  const pageOf = (html, own, phrase, payee) => {
    const { has, fn, line1, syncBlock, checks } = piecesOf(html)
    const d = wallet(phrase)
    const warns = []
    const sb = { Map, Set, JSON, Math, Number, String, BigInt, Promise, Error, Object, Array, RegExp, console: { log () {}, warn (...a) { const s = a.map((x) => typeof x === 'string' ? x : JSON.stringify(x)).join(' '); warns.push(s); if (/again from empty|rebuilding from empty/.test(s) && sb.__onRebuild) sb.__onRebuild() }, info () {} },
      Transaction: lwk.Transaction, Wollet: lwk.Wollet, wollet: d.wollet, network, signer: d.signer, client: d.client,
      reapplyUnseen: own.reapplyUnseen, replayNow: own.replayNow, doubleCounted: own.doubleCounted || (() => []), doubleCountCauses: own.doubleCountCauses, readTxBytes: own.readTxBytes, rowFigures: own.rowFigures, storeChange: own.storeChange, OWN_TX_MAX_AGE_MS: own.OWN_TX_MAX_AGE_MS, isStaleTipError: reorg.isStaleTipError,
      idbPut: async () => { await sleep(10) }, wolletKey: () => 'w', _cacheRestored: true, _cachePersisted: true, ESPLORA: URL_,
      fetch: (u, o) => (String(u).startsWith('/congestion') ? Promise.reject(new Error('none')) : fetch(u, o)),
      Date: class extends Date { static now () { return Date.now() + now } }, renderHistory () {}, renderBalance () {}, sync: async () => {}, forgetOwnTx: () => {},
      _scannedOnce: true, _feeInfo: null, assetMeta: () => ({ ticker: 'tSEQ', precision: 8 }), waitReasons: () => ['Waiting for a block'] }
    vm.createContext(sb)
    const opt = (sig) => (has(sig) ? fn(sig) : '')
    const opt1 = (sig) => (has(sig) ? line1(sig) : '')
    vm.runInContext(line1('const _ownTxRing') + opt1('const _replayChange') + opt1('let _replayCache') + opt('function keepChange(') + fn('function ownTx(') + fn('function noteOwnTx(') + opt('function forgetOwnTx(') + fn('function reapplyOwnTxs(') + opt('function replayView(') + opt('function goneCandidates(') + opt1('const _goneRead') + opt('async function spenderGone(') + opt('async function readForGoneSpender(') + opt('function replayCached(') + opt('function notAppliedNow(') + opt('function replayRowAmounts(') +
      opt('function spendingWords(') + opt('function ownKindOf(') + opt('function parentWords(') + opt('async function rebuildFromEmpty(') + line1('const _rebuiltFor =') + fn('async function rebuildAfterReorg(') + checks + fn('async function whyWaiting(') +
      'async function __afterScan(update){\n' + syncBlock + '\n}\n' +
      'this.P = { noteOwnTx, keepChange: typeof keepChange === "function" ? keepChange : null, reapplyOwnTxs, whyWaiting, __afterScan, rebuildAfterReorg, ring: () => _ownTxRing, rebuiltFor: () => (typeof _rebuiltFor === "undefined" ? null : [..._rebuiltFor]),' +
      ' checkInMempool: typeof checkInMempool === "function" ? checkInMempool : null, leftMempool: typeof leftMempool === "function" ? leftMempool : null,' +
      ' replayView: typeof replayView === "function" ? replayView : null, replayCached: typeof replayCached === "function" ? replayCached : null, replayChange: typeof _replayChange === "undefined" ? null : _replayChange, dropCache: typeof _replayCache === "undefined" ? null : () => { _replayCache = null },' +
      ' notAppliedNow: typeof notAppliedNow === "function" ? notAppliedNow : null, replayRowAmounts: typeof replayRowAmounts === "function" ? replayRowAmounts : null, spendingWords: typeof spendingWords === "function" ? spendingWords : null,' +
      ' ownKindOf: typeof ownKindOf === "function" ? ownKindOf : null, parentWords: typeof parentWords === "function" ? parentWords : null };', sb)
    const pg = { d, sb, P: sb.P, phrase, payee, warns, syncs: 0, log: [], sent: new Set() }
    pg.bal = (a) => balOf(sb.wollet, a)
    pg.held = (id) => { try { return sb.wollet.transactions().some((t) => t.txid().toString() === id) } catch { return false } }
    pg.ringHex = () => pg.P.ring().map((e) => e.hex)
    pg.rebuilds = () => warns.filter((w) => /again from empty|rebuilding from empty/.test(w)).length
    pg.sync = async () => {
      const c0 = counts()
      const u = await d.client.fullScan(sb.wollet).catch((e) => ({ refused: e }))
      let threw = null
      try { await sb.P.__afterScan(u) } catch (e) { if (!reorg.isStaleTipError(e)) threw = e; else { try { await sb.P.rebuildAfterReorg(e) } catch (e2) { threw = e2 } } }
      let unconf = []; try { unconf = sb.wollet.transactions().filter((t) => !t.height()).map((t) => t.txid().toString()) } catch {}
      await Promise.all(unconf.flatMap((id) => [pg.P.checkInMempool ? pg.P.checkInMempool(id).catch(() => {}) : null, pg.P.whyWaiting({ txid: id, fee: null }).catch(() => {})]))
      pg.syncs++
      const dl = delta(c0)
      pg.lastSync = { update: !!(u && !u.refused), threw: threw ? String(threw.message || threw).slice(0, 80) : null, requests: dl.total }
      return pg.lastSync
    }
    // History's line for a send of the replay, as the page's renderHistory draws it (head) or main.
    pg.line = (id) => {
      if (pg.held(id)) {
        const t = sb.wollet.transactions().find((x) => x.txid().toString() === id)
        if (t.height()) return 'Confirmed in block ' + t.height()
        if (pg.P.leftMempool && pg.P.leftMempool(id)) return 'Dropped by the network'
        return 'Waiting for a block'
      }
      if (!pg.P.replayView) return 'NO ROW'
      const rv = pg.P.replayView()
      const q = rv.plan.find((x) => x.id === id)
      if (!q) return 'NO ROW'
      if (q.why === 'apply' || q.why === 'held') return 'NO ROW (planned ' + q.why + ' but not held)'
      const at = new Map(rv.entries.map((e, i) => [e.id, i]))
      // The page's own words where it has them (the harness keeps no record of kinds: later or earlier).
      const kind = pg.P.ownKindOf ? pg.P.ownKindOf(q.id, q.by, at, {}) : !at.has(q.by) ? null : at.get(q.by) > at.get(q.id) ? 'faster' : 'earlier'
      if (q.why === 'parent') { if (pg.P.parentWords) return pg.P.parentWords(q, rv.plan); const po = rv.plan.find((x) => x.id === q.by); return 'Another transaction is spending the coins of ' + q.by.slice(0, 8) + '…, which this payment spends' + (po && po.by ? ': ' + String(po.by).slice(0, 8) + '…' : '') }
      return pg.P.spendingWords(q.by, q.why === 'spent' ? q.byHeight : null, kind)
    }
    // The Send card's order: note, then record the spend in the wallet's queue: through the replay
    // where the page routes it so, else applyTransaction (main). `direct`: the page API's raw
    // broadcast, which applies and then notes.
    const viaReplay = html.includes("queued('send › record the spend', () => { try { reapplyOwnTxs(); }")
    pg.noteThenApply = (fin, direct = false) => {
      const tx = fin.extractTx ? fin.extractTx() : fin
      // The page API's raw broadcast: applies (keeping the wallet's change where the page does), then notes.
      if (direct) { try { const b = sb.wollet.applyTransaction(tx); if (pg.P.keepChange) pg.P.keepChange(tx, b) } catch {} pg.P.noteOwnTx(tx); return }
      pg.P.noteOwnTx(fin)
      if (viaReplay) { try { pg.P.reapplyOwnTxs() } catch {} } else { try { sb.wollet.applyTransaction(tx) } catch {} }
    }
    pg.build = (atoms, { rate = 2000, to = payee.addr, cs = null, a = asset, fee = null, extra = [] } = {}) => {
      let b = network.txBuilder()
      if (cs) b = b.setWalletUtxos(cs.map((k) => new lwk.OutPoint(k)))
      b = b.addExplicitRecipient(new lwk.Address(to), BigInt(atoms), a)
      for (const [addr, n, aa] of extra) b = b.addExplicitRecipient(new lwk.Address(addr), BigInt(n), aa)
      b = fee ? b.feeAsset(fee, BigInt(rate)) : b.feeRate(rate)
      return sb.wollet.finalize(d.signer.sign(b.finish(sb.wollet)))
    }
    pg.send = async (fin, direct = false) => { await d.client.broadcastTx(fin.extractTx()); pg.noteThenApply(fin, direct); pg.sent.add(fin.extractTx().txid().toString()); return fin.extractTx() }
    pg.pay = async (atoms, opt) => pg.send(pg.build(atoms, opt))
    pg.bump = async (txid, rate = 8000, direct = false) => pg.send(sb.wollet.finalize(d.signer.sign(sb.wollet.bumpFeeOf(new lwk.Txid(txid)).feeRate(rate).finish(sb.wollet))), direct)
    pg.addr = (i) => d.wollet.address(i).address().toUnconfidential().toString()
    return pg
  }
  const page = (phrase, payee) => pageOf(html, own, phrase, payee)

  // ---- The oracle: nothing of the page's code ----
  // The wallet's scripts, both chains, indexes 0 to 200: derived by the node from the descriptor.
  const ownScripts = new Map()
  const scriptsOf = (pg) => {
    if (!ownScripts.has(pg.phrase)) {
      const key = String(pg.d.signer.wpkhSlip77Descriptor().toString()).match(/elwpkh\((\[[^\]]+\][0-9A-Za-z]+)\/<0;1>\/\*\)/)[1]
      const set = new Set()
      for (const ch of [0, 1]) {
        const desc = ej('getdescriptorinfo', `wpkh(${key}/${ch}/*)`).descriptor
        for (const a of ej('deriveaddresses', desc, '[0,200]')) set.add(String(new lwk.Address(a).scriptPubkey().toString()).toLowerCase())
      }
      ownScripts.set(pg.phrase, set)
    }
    return ownScripts.get(pg.phrase)
  }
  const check = async (pg, what, ids = []) => {
    const fw = await scanned(pg.phrase)
    const fresh = coins(fw), mine = coins(pg.sb.wollet)
    const freshTx = fw.transactions().map((t) => t.txid().toString())
    const freshIds = new Set(freshTx)
    // Every coin a fresh-scan transaction spends, read by the node.
    const freshSpends = new Map()
    for (const id of freshTx) { let hex; try { hex = ecli('getrawtransaction', id) } catch { try { hex = ocli('getrawtransaction', id) } catch { continue } } for (const c of nodeIns(hex)) freshSpends.set(c, id) }
    const ring = pg.ringHex().map((hex) => ({ id: txidOf(hex), ins: nodeIns(hex), hex }))
    // Expected applied set, from the rule's words: leave out what the fresh scan holds and every send
    // one of whose coins a transaction it holds spends; then newest to oldest, a send is applied when
    // none of its coins is spent by a send applied already, and every send of the replay whose output
    // it spends can be applied by the same test and is applied with it. One pass.
    const cand = ring.filter((e) => !freshIds.has(e.id))
    const at = new Map(cand.map((e, i) => [e.id, i]))
    const blocked = new Set(cand.filter((e) => e.ins.some((c) => freshSpends.has(c) && freshSpends.get(c) !== e.id)).map((e) => e.id))
    const applied = new Set(), claimed = new Set()
    const canJoin = (e, group, coins) => {
      if (applied.has(e.id) || group.has(e.id)) return true
      if (blocked.has(e.id)) return false
      group.add(e.id)
      for (const c of e.ins) { if (claimed.has(c) || coins.has(c)) return false; coins.add(c) }
      return e.ins.every((c) => { const t = c.split(':')[0]; return !at.has(t) || canJoin(cand[at.get(t)], group, coins) })
    }
    for (let j = cand.length - 1; j >= 0; j--) {
      const e = cand[j]
      if (applied.has(e.id) || blocked.has(e.id)) continue
      const group = new Set()
      if (canJoin(e, group, new Set())) for (const id of group) { applied.add(id); for (const c of cand[at.get(id)].ins) claimed.add(c) }
    }
    const wantApplied = applied
    const isApplied = new Set(ring.filter((e) => pg.held(e.id) && !freshIds.has(e.id)).map((e) => e.id))
    // The page's own sends past the replay that the wallet still holds (a scan with no update leaves
    // them, SWK #119), that the fresh scan lacks and a node holds, none of whose coins a fresh-scan
    // transaction spends: they will be mined, so the wallet is right to count them (forgetting one is
    // what FORGOTTEN names), and they count here as the applied sends do.
    const ringIds = new Set(ring.map((e) => e.id))
    // One that spends a coin an applied send or an earlier kept send spends is left out, so a double
    // count cannot hide among them.
    const appliedIns = new Set(ring.filter((e) => isApplied.has(e.id)).flatMap((e) => e.ins))
    const kept = []
    for (const id of [...pg.sent].filter((x) => !ringIds.has(x) && !freshIds.has(x) && pg.held(x) && inMempool(x))) {
      let hex; try { hex = ecli('getrawtransaction', id) } catch { hex = ocli('getrawtransaction', id) }
      const ins = nodeIns(hex)
      if (ins.some((c) => freshSpends.has(c) || appliedIns.has(c))) continue
      for (const c of ins) appliedIns.add(c)
      kept.push({ id, ins, hex })
    }
    const counted = [...ring.filter((e) => isApplied.has(e.id)), ...kept]
    const spentByApplied = new Set(counted.flatMap((e) => e.ins))
    const expected = new Map([...fresh].filter(([k]) => !spentByApplied.has(k)))
    // The applied sends' outputs that pay the wallet, from the node's decoding: their scripts among
    // those the node derives from the wallet's descriptor, their asset and value as the node reads them.
    const own = scriptsOf(pg)
    for (const e of counted) {
      for (const o of ej('decoderawtransaction', e.hex).vout) {
        const k = e.id + ':' + o.n
        if (!own.has(o.scriptPubKey.hex) || spentByApplied.has(k)) continue
        expected.set(k, o.asset && o.value != null ? o.asset + '/' + BigInt(Math.round(o.value * 1e8)) : 'UNREADABLE BY THE NODE')
      }
    }
    const conflicts = ring.filter((e) => isApplied.has(e.id) && e.ins.some((c) => freshSpends.has(c)))
    const sameCoins = mine.size === expected.size && [...mine.keys()].every((k) => expected.has(k) && expected.get(k) === mine.get(k))
    const sameSet = wantApplied.size === isApplied.size && [...wantApplied].every((x) => isApplied.has(x))
    const orphans = ring.filter((e) => isApplied.has(e.id) && e.ins.some((c) => { const t = c.split(':')[0]; return pg.sent.has(t) && !freshIds.has(t) && !isApplied.has(t) })).map((e) => e.id)
    const forgotten = cand.filter((e) => wantApplied.has(e.id) && !isApplied.has(e.id) && inMempool(e.id)).map((e) => e.id)
    const sx = (s) => [...s].map((x) => x.slice(0, 8)).join(' ')
    note(`${what}: wallet ${fmt(pg.bal())} tSEQ, fresh scan ${fmt(balOf(fw))}; applied [${sx(isApplied)}], the specification applies [${sx(wantApplied)}]` +
      (kept.length ? `; kept, a node holds them: [${kept.map((e) => e.id.slice(0, 8)).join(' ')}]` : '') +
      (conflicts.length ? '; APPLIED OVER A SPENT COIN: ' + conflicts.map((e) => e.id.slice(0, 8)).join(' ') : '') + (forgotten.length ? '; FORGOTTEN (nothing spends its coins, a node holds it): ' + forgotten.map((x) => x.slice(0, 8)).join(' ') : '') +
      (orphans.length ? '; APPLIED WITHOUT ITS PARENT: ' + orphans.map((x) => x.slice(0, 8)).join(' ') : '') +
      `; reads from empty ${pg.rebuilds()}; sync ${JSON.stringify(pg.lastSync || {})}` +
      (ids.length ? '; History: ' + ids.map(([n, id]) => `${n} "${pg.line(id)}"`).join(', ') : ''))
    const good = sameCoins && !conflicts.length && sameSet && !forgotten.length && !orphans.length
    ok(good, `  ${what}: coins = fresh scan less what the applied sends spend plus their outputs; no conflict; applied set as specified; nothing forgotten; no orphan`)
    return { good, wallet: pg.bal(), fresh: balOf(fw), sameCoins, conflicts: conflicts.length, sameSet, forgotten, orphans }
  }
  const reload = async (pg, what, ids) => {
    const p2 = page(pg.phrase, pg.payee); await p2.sync()
    await check(p2, `after a reload (${what})`, ids)
    return p2
  }
  const device = async (phrase) => { const d = wallet(phrase); const u = await d.client.fullScan(d.wollet); if (u) d.wollet.applyUpdate(u); return d }
  // Another device's spends pay an address of no node's wallet: a wallet loaded again after a restart
  // would put its own unconfirmed transactions back in the mempool.
  const XSINK = wallet(newPhrase()).wollet.address(0).address().toUnconfidential().toString()
  const beat = async (d, cs, atoms, rate = 20000, to = XSINK) => {
    const b = network.txBuilder().setWalletUtxos(cs.map((k) => new lwk.OutPoint(k))).addExplicitRecipient(new lwk.Address(to), BigInt(atoms), asset).feeRate(rate)
    const tx = d.wollet.finalize(d.signer.sign(b.finish(d.wollet))).extractTx()
    await d.client.broadcastTx(tx)
    return tx
  }
  const resetE = async () => { await restartE(); await connect(); await synced() }
  // O holds a send: relayed from E, or, should relay be slow, handed to O from E's copy.
  const oHas = async (id, what) => {
    try { await until(() => oj('getrawmempool').includes(id), what, 30_000) } catch {
      try { ocli('sendrawtransaction', ecli('getrawtransaction', id)) } catch {}
      await until(() => oj('getrawmempool').includes(id), what + ' (handed over)')
    }
  }
  const inputsOf = (tx) => nodeIns(tx.toString())
  const say = /dropped|refused|will not confirm|send (it|the payment) again|spendable again/i
  const fund = async (w, amounts, a = 'bitcoin') => { for (const [i, amt] of amounts.entries()) { ecli('-named', 'sendtoaddress', `address=${w.address(i % 18).address().toUnconfidential().toString()}`, `amount=${amt}`, `assetlabel=${a}`, 'fee_asset_label=bitcoin'); if (i % 10 === 9) await mine(1) } await mine(1) }
  const newCase = async (amounts = [5]) => { const ph = newPhrase(), py = newPhrase(); const payee = { phrase: py, addr: wallet(py).wollet.address(0).address().toUnconfidential().toString() }; await fund(wallet(ph).wollet, amounts); return { ph, payee } }
  const lostThenBeaten = async (c, atoms = 120_000_000) => {
    await resetE()
    const pg = page(c.ph, c.payee); await pg.sync()
    const dev = await device(c.ph)
    const A = await pg.pay(atoms); const a = A.txid().toString()
    await oHas(a, 'O has the send')
    await disconnect(); await restartE()
    const X = await beat(dev, [inputsOf(A)[0]], atoms + 10_000_000)
    return { pg, A, a, X, x: X.txid().toString(), dev }
  }
  const results = {}

  // R1: another device's spend X seen in the mempool, mined, then its block taken back and X gone
  // (E restarted: its mempool empty); the send, which O holds, applied again, then mined by O.
  if (CASES.has('R1')) {
    console.log('\n-- R1. X in the mempool, then mined at E; O, which holds the send, mines a longer chain: X\'s block taken back, X gone, the send mined')
    const c = await newCase()
    const { pg, a, x } = await lostThenBeaten(c)
    await pg.sync(); await check(pg, 'X in E\'s mempool', [['A', a]])
    ecli('generatetoaddress', '1', SINK)
    await pg.sync(); await check(pg, 'X mined at E', [['A', a]])
    await pg.sync(); await check(pg, 'again', [['A', a]])
    ocli('generatetoaddress', '3', SINK_O); await connect(); await synced()
    ok(ej('getrawtransaction', a, 'true').confirmations >= 1 && !ej('getrawmempool').includes(x), '  E follows O: the send in a block, X gone')
    await pg.sync(); await check(pg, 'X\'s block taken back by a longer chain holding the send', [['A', a]])
    await pg.sync(); await check(pg, 'again', [['A', a]])
    ok(/^Confirmed in block/.test(pg.line(a)), `  History: "${pg.line(a)}"`)
  }

  // B2: the wallet's own bump of a bump: A, B=bump(A), C=bump(B); (a) C mined; then the same with O mining A.
  if (CASES.has('B2')) {
    for (const outcome of ['a', 'b']) {
      console.log(`\n-- B2${outcome}. a bump of a bump; ${outcome === 'a' ? 'the last bump is mined' : 'O mines the original instead'}`)
      const c = await newCase(); await resetE()
      const paid0 = balOf(await scanned(c.payee.phrase))
      const pg = page(c.ph, c.payee); await pg.sync()
      const A = await pg.pay(100_000_000); const a = A.txid().toString()
      await oHas(a, 'O has the send')
      if (outcome === 'b') await disconnect()
      await pg.sync(); await check(pg, 'the send', [['A', a]])
      const r0 = pg.rebuilds()
      // A send never raises the wallet's balance, not even before the next sync.
      const bal0 = pg.bal()
      const Bt = await pg.bump(a, 8000); const b = Bt.txid().toString()
      ok(pg.bal() <= bal0, `  right after the bump, before a sync, the balance did not rise (${fmt(bal0)} -> ${fmt(pg.bal())})`)
      const c0 = counts(); await pg.sync(); const d1 = delta(c0)
      await check(pg, 'a sync after the first bump', [['A', a], ['B', b]])
      note(`requests in that sync: ${d1.total}; reads from empty ${pg.rebuilds() - r0}`)
      const bal1 = pg.bal()
      const Ct = await pg.bump(b, 16000); const cc = Ct.txid().toString()
      ok(pg.bal() <= bal1, `  right after the bump of the bump, before a sync, the balance did not rise (${fmt(bal1)} -> ${fmt(pg.bal())})`)
      await pg.sync(); await check(pg, 'a sync after the bump of the bump', [['A', a], ['B', b], ['C', cc]])
      await pg.sync(); await check(pg, 'another sync', [['A', a], ['B', b], ['C', cc]])
      note(`reads from empty for two bumps: ${pg.rebuilds() - r0}`)
      if (outcome === 'a') { await mine(1) } else { ocli('generatetoaddress', '2', SINK_O); await connect(); await synced() }
      for (let k = 0; k < 2; k++) { await pg.sync(); await check(pg, `sync ${k + 1} after the block`, [['A', a], ['B', b], ['C', cc]]) }
      const got = balOf(await scanned(c.payee.phrase)) - paid0
      ok(got === 100_000_000n, `  the payee is paid once (${fmt(got)})`)
      ok(![a, b, cc].some((id) => say.test(pg.line(id))), '  no line says dropped, refused, will not confirm, send again or spendable again')
    }
  }

  // B2c: a bump of a bump that stays unconfirmed while blocks come (E mines empty blocks).
  if (CASES.has('B2c')) {
    console.log('\n-- B2c. a bump of a bump that waits through three empty blocks, then is mined')
    const c = await newCase(); await resetE()
    const pg = page(c.ph, c.payee); await pg.sync()
    const A = await pg.pay(100_000_000); const a = A.txid().toString()
    await pg.sync()
    const Bt = await pg.bump(a, 8000); const b = Bt.txid().toString()
    await pg.sync(); await check(pg, 'a sync after the first bump', [['A', a], ['B', b]])
    const Ct = await pg.bump(b, 16000); const cc = Ct.txid().toString()
    await pg.sync(); await check(pg, 'a sync after the bump of the bump', [['A', a], ['B', b], ['C', cc]])
    for (let k = 1; k <= 3; k++) {
      ecli('generateblock', SINK, '[]'); await synced()
      const s = await pg.sync(); await check(pg, `empty block ${k}, the bump of the bump still waiting (${s.update ? 'update' : 'no update'})`, [['C', cc]])
    }
    note(`_rebuiltFor ${JSON.stringify(pg.P.rebuiltFor())}; reads from empty ${pg.rebuilds()}`)
    await mine(1); const s = await pg.sync(); await check(pg, `the bump of the bump mined (${s.update ? 'update' : 'no update'})`, [['C', cc]])
  }

  // B4: E loses both the original and its bump (O holds the bump): only the later may be applied.
  if (CASES.has('B4')) {
    console.log('\n-- B4. the original and its bump both lost at E (O holds the bump); then O mines the bump')
    const c = await newCase(); await resetE()
    const paid0 = balOf(await scanned(c.payee.phrase))
    const pg = page(c.ph, c.payee); await pg.sync()
    const A = await pg.pay(100_000_000); const a = A.txid().toString()
    await pg.sync()
    const Bt = await pg.bump(a, 8000); const b = Bt.txid().toString()
    await oHas(b, 'O has the bump')
    await pg.sync(); await check(pg, 'a sync after the bump', [['A', a], ['B', b]])
    await disconnect(); await restartE()
    ok(!ej('getrawmempool').includes(a) && !ej('getrawmempool').includes(b), '  E holds neither')
    for (let k = 1; k <= 2; k++) { const s = await pg.sync(); await check(pg, `E lost both, sync ${k} (${s.update ? 'update' : 'no update'})`, [['A', a], ['B', b]]) }
    ecli('generatetoaddress', '1', SINK)
    { const s = await pg.sync(); await check(pg, `an empty block at E (${s.update ? 'update' : 'no update'})`, [['A', a], ['B', b]]) }
    ocli('generatetoaddress', '3', SINK_O); await connect(); await synced()
    await pg.sync(); await check(pg, 'O mined the bump', [['A', a], ['B', b]])
    const got = balOf(await scanned(c.payee.phrase)) - paid0
    ok(got === 100_000_000n, `  the payee is paid once (${fmt(got)})`)
  }

  // B3: E holds the original, the bump never reached it (E lost both; the original comes back to E alone).
  if (CASES.has('B3')) {
    console.log('\n-- B3. the original back at E, the bump not there')
    const c = await newCase(); await resetE()
    const pg = page(c.ph, c.payee); await pg.sync()
    const A = await pg.pay(100_000_000); const a = A.txid().toString(); const ahex = A.toString()
    await pg.sync()
    await disconnect()
    const Bt = await pg.bump(a, 8000); const b = Bt.txid().toString()
    await restartE(); ecli('sendrawtransaction', ahex)
    ok(ej('getrawmempool').includes(a) && !ej('getrawmempool').includes(b), '  E holds the original, not the bump')
    for (let k = 0; k < 3; k++) { await pg.sync(); await check(pg, `sync ${k + 1}`, [['A', a], ['B', b]]) }
    ecli('generatetoaddress', '1', SINK)
    await pg.sync(); await check(pg, 'E mined the original', [['A', a], ['B', b]])
    await connect(); await synced().catch(() => {})
  }

  // C3: a chain of three, the first's coin spent elsewhere; then the spender leaves; O mines the chain.
  if (CASES.has('C3')) {
    console.log('\n-- C3. a chain A -> B -> C, X spends A\'s coin; X leaves; O mines the chain')
    const c = await newCase(); await resetE()
    const pg = page(c.ph, c.payee); await pg.sync()
    const dev = await device(c.ph)
    const A = await pg.pay(100_000_000); const a = A.txid().toString()
    const Bt = await pg.pay(50_000_000); const b = Bt.txid().toString()
    const Ct = await pg.pay(30_000_000); const cc = Ct.txid().toString()
    ok(inputsOf(Bt).some((k) => k.startsWith(a)) && inputsOf(Ct).some((k) => k.startsWith(b)), '  B spends A\'s change, C spends B\'s')
    await oHas(cc, 'O has all three')
    await disconnect(); await restartE()
    const X = await beat(dev, [inputsOf(A)[0]], 110_000_000); const x = X.txid().toString()
    const ids = [['A', a], ['B', b], ['C', cc]]
    await pg.sync(); await check(pg, 'X in E\'s mempool', ids)
    await pg.sync(); await check(pg, 'again', ids)
    await restartE()
    const s = await pg.sync(); await check(pg, `X gone, no block (${s.update ? 'an update' : 'no update: SWK #119'})`, ids)
    ecli('generatetoaddress', '1', SINK)
    await pg.sync(); await check(pg, 'an empty block at E', ids)
    ok([a, b, cc].every((id) => pg.held(id)), '  the three are applied again')
    ocli('generatetoaddress', '3', SINK_O); await connect(); await synced()
    await pg.sync(); await check(pg, 'E follows O, which mined the chain', ids)
    void x
  }

  // P2: two sends of the page sharing a coin without a bump: E lost A (O holds it); the page then
  // broadcasts L, built elsewhere on the same phrase (the page API's broadcast of a PSET), spending A's
  // coin; E takes L. Then O, which holds A, mines it and E follows O.
  if (CASES.has('P2')) {
    console.log('\n-- P2. A lost at E (O holds it); the page broadcasts L spending A\'s coin (built elsewhere); O mines A')
    const c = await newCase(); await resetE()
    const pg = page(c.ph, c.payee); await pg.sync()
    const A = await pg.pay(100_000_000); const a = A.txid().toString()
    await oHas(a, 'O has A')
    await disconnect(); await restartE()
    const dev = await device(c.ph)
    const b = network.txBuilder().setWalletUtxos([new lwk.OutPoint(inputsOf(A)[0])]).addExplicitRecipient(new lwk.Address(c.payee.addr), 70_000_000n, asset).feeRate(3000)
    const Lfin = dev.wollet.finalize(dev.signer.sign(b.finish(dev.wollet)))
    const L = await pg.send(Lfin); const l = L.txid().toString()
    ok(ej('getrawmempool').includes(l), '  E holds L')
    note(`before a sync: wallet ${fmt(pg.bal())}, fresh ${fmt(balOf(await scanned(c.ph)))}`)
    for (let k = 0; k < 2; k++) { await pg.sync(); await check(pg, `sync ${k + 1}`, [['A', a], ['L', l]]) }
    ocli('generatetoaddress', '3', SINK_O); await connect(); await synced()
    await pg.sync(); await check(pg, 'E follows O, which mined A', [['A', a], ['L', l]])
  }

  // S3: a spender that appears, leaves, appears, leaves, appears again across syncs.
  if (CASES.has('S3')) {
    console.log('\n-- S3. X appears, leaves, X\' appears, leaves, X\'\' appears; then mined')
    const c = await newCase()
    const { pg, a, A, dev } = await lostThenBeaten(c)
    const r0 = pg.rebuilds()
    await pg.sync(); await check(pg, 'X at E', [['A', a]])
    for (const [n, rate, amt] of [[1, 40000, 125_000_000], [2, 80000, 126_000_000]]) {
      await restartE()
      const s1 = await pg.sync(); await check(pg, `gone ${n}, no block (${s1.update ? 'update' : 'no update'})`, [['A', a]])
      ecli('generatetoaddress', '1', SINK)
      await pg.sync(); await check(pg, `gone ${n}, a block`, [['A', a]])
      const Xn = await beat(dev, [inputsOf(A)[0]], amt, rate)
      await pg.sync(); await check(pg, `X${"'".repeat(n)} at E`, [['A', a]])
      void Xn
    }
    ecli('generatetoaddress', '1', SINK)
    await pg.sync(); await check(pg, 'mined', [['A', a]])
    note(`reads from empty in the case: ${pg.rebuilds() - r0}`)
    await connect(); await synced().catch(() => {})
  }

  // F2: the hour ends while the spender is unconfirmed; then the spender leaves and O mines the send.
  if (CASES.has('F2')) {
    console.log('\n-- F2. the replay\'s hour ends while X is unconfirmed; X leaves; O mines the send')
    const c = await newCase()
    const { pg, a } = await lostThenBeaten(c)
    await pg.sync(); await check(pg, 'X at E', [['A', a]])
    age(pg, 61 * 60_000)
    await pg.sync(); await check(pg, 'an hour later, X still at E', [['A', a]])
    note(`the ring holds ${pg.P.ring().length}`)
    await restartE(); ecli('generatetoaddress', '1', SINK)
    await pg.sync(); await check(pg, 'X gone, a block', [['A', a]])
    note(`O holds the send: ${oj('getrawmempool').includes(a)}; the wallet applies it: ${pg.held(a)}; History: "${pg.line(a)}"`)
    ocli('generatetoaddress', '3', SINK_O); await connect(); await synced()
    await pg.sync(); await check(pg, 'O mined the send', [['A', a]])
  }

  // I1: a send whose input is an issuance (the page issues an asset), and a reissuance: the bytes'
  // inputs read by txInputs against the node; then another device spends the issuance's coin.
  if (CASES.has('I1')) {
    console.log('\n-- I1. issuance and reissuance: txInputs against the node; X spends the issuance\'s coin')
    const c = await newCase([5]); await resetE()
    const pg = page(c.ph, c.payee); await pg.sync()
    const dev = await device(c.ph)
    const iss = pg.sb.wollet.finalize(pg.d.signer.sign(network.txBuilder().issueAsset(1000n, new lwk.Address(pg.addr(1)), 1n, new lwk.Address(pg.addr(2)), null).feeRate(2000).finish(pg.sb.wollet)))
    const I = await pg.send(iss); const i = I.txid().toString()
    const fromBytes = own.txInputs ? own.txInputs(I.toString()) : null
    ok(JSON.stringify(fromBytes) === JSON.stringify(inputsOf(I)), `  txInputs of the issuance = the node's (${JSON.stringify(fromBytes)})`)
    await pg.sync(); await mine(1); await pg.sync()
    const newAsset = Object.keys(pg.sb.wollet.balance().toJSON()).find((k) => k !== policy && balOf(pg.sb.wollet, k) === 1000n)
    note(`issued ${newAsset && newAsset.slice(0, 8)}`)
    const re = pg.sb.wollet.finalize(pg.d.signer.sign(network.txBuilder().reissueAsset(new lwk.AssetId(newAsset), 500n, new lwk.Address(pg.addr(3)), null).feeRate(2000).finish(pg.sb.wollet)))
    const Rt = re.extractTx()
    const fb2 = own.txInputs ? own.txInputs(Rt.toString()) : null
    ok(JSON.stringify(fb2) === JSON.stringify(inputsOf(Rt)), `  txInputs of the reissuance = the node's (${JSON.stringify(fb2)})`)
    await until(() => oj('getrawmempool').length === 0, 'O empty')
    await pg.send(re); const r = Rt.txid().toString()
    await oHas(r, 'O has the reissuance')
    await disconnect(); await restartE()
    const devd = await device(c.ph)
    const pin = inputsOf(Rt).find((k) => devd.wollet.utxos().some((u) => { const q = u.outpoint(); return q.txid().toString() + ':' + q.vout() === k && u.unblinded().asset().toString() === policy }))
    const X = await beat(devd, [pin], 10_000_000, 30000); const x = X.txid().toString()
    await pg.sync(); await check(pg, 'X spends the reissuance\'s policy coin', [['R', r]])
    ok(pg.line(r).includes(x.slice(0, 8)), '  History names X')
    // The row of the reissuance left out, as the page computes it: what it brings in (500 of the
    // asset), from the wallet's own change for its signed set, nothing out beyond the fee.
    if (pg.P.replayCached) {
      const row = pg.P.replayCached().rows.get(r)
      note(`the reissuance's row: ${JSON.stringify(row)}`)
      ok(row && row.known && !row.self && row.out.length === 0 && row.in.length === 1 && row.in[0].hex === newAsset && row.in[0].atoms === '500', '  its row: 500 of the asset in, nothing out beyond the fee (IN)')
    }
    ecli('generatetoaddress', '1', SINK); await pg.sync(); await check(pg, 'X mined', [['R', r]])
    await connect(); await synced().catch(() => {})
    void dev; void i
  }

  // M1: a confidential send, a multi-asset send paying its fee in another asset; each beaten.
  if (CASES.has('M1')) {
    console.log('\n-- M1. a confidential send; a multi-asset send with its fee in another asset; each beaten by another device')
    const c = await newCase([5, 5]); await resetE()
    // A second asset, Y, issued by the bank and paid to the wallet; Y accepted for fees at 1:1.
    const iss = ej('-named', 'issueasset', 'assetamount=1000', 'tokenamount=0', 'blind=false', 'fee_asset=bitcoin')
    const Y = iss.asset
    ecli('-named', 'sendtoaddress', `address=${wallet(c.ph).wollet.address(2).address().toUnconfidential().toString()}`, 'amount=500', `assetlabel=${Y}`, 'fee_asset_label=bitcoin')
    await mine(1)
    note('E fee rates before: ' + ecli('getfeeexchangerates').replace(/\s+/g, ' ').slice(0, 200))
    try { const r = { ...JSON.parse(ecli('getfeeexchangerates')), [Y]: 100000000 }; ecli('setfeeexchangerates', JSON.stringify(r)); ocli('setfeeexchangerates', JSON.stringify(r)) } catch (e) { note('setfeeexchangerates: ' + String(e.message).slice(0, 160)) }
    note('E fee rates: ' + ecli('getfeeexchangerates').replace(/\s+/g, ' ').slice(0, 200))
    const pg = page(c.ph, c.payee); await pg.sync()
    const dev = await device(c.ph)
    // (1) confidential: to the payee's blinded address.
    const conf = wallet(c.payee.phrase).wollet.address(1).address().toString()
    const u0 = pg.sb.wollet.utxos().filter((u) => u.unblinded().asset().toString() === policy).map((u) => { const p = u.outpoint(); return p.txid().toString() + ':' + p.vout() })
    let b = network.txBuilder().setWalletUtxos([new lwk.OutPoint(u0[0])]).addRecipient(new lwk.Address(conf), 100_000_000n, asset).feeRate(2000)
    const Ct = await pg.send(pg.sb.wollet.finalize(pg.d.signer.sign(b.finish(pg.sb.wollet)))); const cid = Ct.txid().toString()
    ok(ej('decoderawtransaction', Ct.toString()).vout.some((o) => o.valuecommitment), '  the send has a blinded output')
    // (2) multi-asset, fee in Y.
    let m2 = null, mid = null
    try {
      const yo = pg.sb.wollet.utxos().filter((u) => u.unblinded().asset().toString() === Y).map((u) => { const p = u.outpoint(); return p.txid().toString() + ':' + p.vout() })
      b = network.txBuilder().setWalletUtxos([new lwk.OutPoint(u0[1]), ...yo.map((k) => new lwk.OutPoint(k))]).addExplicitRecipient(new lwk.Address(c.payee.addr), 50_000_000n, asset)
        .addExplicitRecipient(new lwk.Address(c.payee.addr), 1_000_000n, new lwk.AssetId(Y)).feeRate(2000).feeAsset(new lwk.AssetId(Y), 100000000n)
      m2 = await pg.send(pg.sb.wollet.finalize(pg.d.signer.sign(b.finish(pg.sb.wollet)))); mid = m2.txid().toString()
      const fee = ej('decoderawtransaction', m2.toString()).vout.find((o) => o.scriptPubKey && o.scriptPubKey.type === 'fee')
      note(`multi-asset send ${mid.slice(0, 8)}: fee asset ${fee && fee.asset && fee.asset.slice(0, 8)} (Y ${Y.slice(0, 8)})`)
    } catch (e) { ok(false, '  the multi-asset send with its fee in Y: ' + String(e.message || e).slice(0, 200)) }
    await until(() => oj('getrawmempool').includes(cid) && (!mid || oj('getrawmempool').includes(mid)), 'O has both')
    await disconnect(); await restartE()
    const X1 = await beat(dev, [inputsOf(Ct)[0]], 10_000_000, 30000)
    let X2 = null
    if (m2) { const yin = inputsOf(m2).find((k) => k !== u0[1]); const d2 = await device(c.ph); const bb = network.txBuilder().setWalletUtxos([new lwk.OutPoint(yin)]).addExplicitRecipient(new lwk.Address(XSINK), 1_000_000n, new lwk.AssetId(Y)).feeRate(30000).feeAsset(new lwk.AssetId(Y), 100000000n); X2 = d2.wollet.finalize(d2.signer.sign(bb.finish(d2.wollet))).extractTx(); await d2.client.broadcastTx(X2) }
    const ids = [['conf', cid], ...(mid ? [['multi', mid]] : [])]
    await pg.sync(); await check(pg, 'both beaten (X1 on the confidential send\'s coin, X2 on the multi-asset send\'s Y coin)', ids)
    note(`Y: wallet ${pg.bal(Y)}, fresh ${balOf(await scanned(c.ph), Y)}`)
    ok(pg.bal(Y) === balOf(await scanned(c.ph), Y), '  Y counted as a fresh scan counts it')
    ecli('generatetoaddress', '1', SINK); await pg.sync(); await check(pg, 'both spenders mined', ids)
    await connect(); await synced().catch(() => {})
    void X1; void X2
  }

  // K1: X held; X leaves and ours comes back to E (relayed by O); then X' at E again.
  if (CASES.has('K1')) {
    console.log('\n-- K1. X held; E drops X and gets ours from O; then X\' at E again; mined')
    const c = await newCase()
    const { pg, a, A, dev } = await lostThenBeaten(c)
    await pg.sync(); await check(pg, 'X at E', [['A', a]])
    await restartE(); ecli('sendrawtransaction', A.toString())
    await pg.sync(); await check(pg, 'ours at E, X gone', [['A', a]])
    await disconnect(); await restartE()
    const X2 = await beat(dev, [inputsOf(A)[0]], 125_000_000, 40000)
    await pg.sync(); await check(pg, 'X\' at E', [['A', a]])
    ok(pg.line(a).includes(X2.txid().toString().slice(0, 8)), '  History names X\'')
    ecli('generatetoaddress', '1', SINK); await pg.sync(); await check(pg, 'X\' mined', [['A', a]])
    await connect(); await synced().catch(() => {})
  }

  // Q1: a chain under X, both rows drawn; a reload; X dropped; O mines both.
  if (CASES.has('Q1')) {
    console.log('\n-- Q1. A and B (on A\'s change) under X: both drawn; a reload; X dropped; O mines both')
    const c = await newCase(); await resetE()
    const pg = page(c.ph, c.payee); await pg.sync()
    const dev = await device(c.ph)
    const A = await pg.pay(100_000_000); const a = A.txid().toString()
    const Bt = await pg.pay(50_000_000); const b = Bt.txid().toString()
    await oHas(b, 'O has both')
    await disconnect(); await restartE()
    const X = await beat(dev, [inputsOf(A)[0]], 130_000_000); const x = X.txid().toString()
    await pg.sync(); await check(pg, 'X at E', [['A', a], ['B', b]])
    ok(!/NO ROW/.test(pg.line(a)) && !/NO ROW/.test(pg.line(b)), '  both rows drawn')
    await reload(pg, 'X at E', [['A', a], ['B', b]])
    await restartE(); ecli('generatetoaddress', '1', SINK)
    await pg.sync(); await check(pg, 'X dropped, a block', [['A', a], ['B', b]])
    ocli('generatetoaddress', '3', SINK_O); await connect(); await synced()
    await pg.sync(); await check(pg, 'O mined both', [['A', a], ['B', b]])
    void x
  }


  // GAP: a self-send past the wallet's derivation gap (addresses 1 to 30 used, the self-send to 31).
  // History's row for a send the replay leaves out takes its figures from the wallet's own net change
  // for it, as the page keeps it (index.html noteOwnTx: the signed set's details where the kit reads
  // them; keepChange and the replay's apply: applyTransaction's answer). Whatever path the kit allows,
  // the row must be the wallet's own count of the send once held, or say it is not known: never
  // another direction or amount. A wallet object made afresh recognises none of its outputs.
  if (CASES.has('GAP')) {
    console.log('\n-- GAP. sends to the wallet\'s own addresses 1 to 30, then a self-send to 31: the row\'s figures, by the page\'s own path')
    const c = await newCase([50]); await resetE()
    const pg = page(c.ph, c.payee); await pg.sync()
    const at = (k) => pg.sb.wollet.address(k).address().toUnconfidential().toString()
    for (let k = 1; k <= 30; k++) {
      await pg.pay(1_000_000, { to: at(k) })
      if (k % 10 === 0) { await mine(1); await pg.sync() }
    }
    await mine(1); await pg.sync()
    note(`the wallet's next address index after them: ${pg.sb.wollet.address(null).index()}; the self-send pays index 31`)
    const fin = pg.build(2_000_000, { to: at(31) }); const S = fin.extractTx(); const hex = S.toString(); const sid = S.txid().toString()
    let details = null
    try { details = pg.sb.wollet.psetDetails(fin).balance().balances().toJSON() } catch (e) { details = 'refused: ' + String(e.message || e).slice(0, 60) }
    const fresh = new lwk.Wollet(network, pg.d.signer.wpkhSlip77Descriptor())
    fresh.applyTransaction(new lwk.Transaction(hex))
    note(`the kit's signed-set details: ${JSON.stringify(details)}; a fresh wallet object recognises ${fresh.utxos().length} of the ${ej('decoderawtransaction', hex).vout.length} outputs`)
    await pg.send(fin); await pg.sync()
    const held = pg.sb.wollet.transactions().find((t) => t.txid().toString() === sid)
    const counted = held ? held.balance().toJSON() : null
    const kept = pg.P.replayChange ? pg.P.replayChange.get(sid) || null : null
    const row = own.rowFigures(hex, kept)
    note(`the page kept ${JSON.stringify(kept)}; the wallet's own count once held ${JSON.stringify(counted)}; the row ${JSON.stringify(row)}`)
    // "Not known" only where the page holds no change for the send; where it holds one, the row is it.
    const holds = !!kept && Object.keys(kept).length > 0
    if (holds) {
      ok(JSON.stringify(kept) === JSON.stringify(counted), '  what the page keeps for the row is the wallet\'s own count of the send')
      ok(row.readable && row.known && row.self && row.out.length === 0 && row.in.length === 0, '  the row: a payment to the wallet itself; never OUT or IN')
      ok(row.fee && row.fee.atoms === String(-BigInt(Object.values(counted)[0])), '  its fee is the fee the wallet paid')
    } else {
      ok(row.readable && !row.known, '  the page holds no change for it: the row says what it pays is not known')
    }
  }

  // COST: what the replay costs each paint of the balance and of History on a wallet holding
  // COST_TXS transactions (default 3000) with three sends left out. The page's own functions: with
  // PAGE_REF set to an older commit, those of that commit.
  if (CASES.has('COST')) {
    const N = Number(process.env.COST_TXS || 3000)
    console.log(`\n-- COST. a wallet holding ${N} transactions, three of its sends left out: the replay's work per paint`)
    const c = await newCase([50, 50, 50]); await resetE()
    const pg = page(c.ph, c.payee); await pg.sync()
    const to = Array.from({ length: 18 }, (_, k) => pg.sb.wollet.address(k).address().toUnconfidential().toString())
    for (let k = 0; k < N; k++) {
      const id = ecli('-named', 'sendtoaddress', `address=${to[k % 18]}`, 'amount=0.001', 'assetlabel=bitcoin', 'fee_asset_label=bitcoin').trim()
      pg.sb.wollet.applyTransaction(new lwk.Transaction(ej('gettransaction', id).hex))
      if (k % 20 === 19) await mine(1)
    }
    await mine(1)
    const big = pg.sb.wollet.utxos().filter((u) => u.unblinded().value() >= 4_000_000_000n).slice(0, 3).map((u) => u.outpoint().txid().toString() + ':' + u.outpoint().vout())
    for (const k of big) {
      const A = pg.build(1_000_000, { cs: [k] }), B = pg.build(2_000_000, { cs: [k] })
      pg.P.noteOwnTx(B); pg.noteThenApply(A, true)
    }
    const held = pg.sb.wollet.transactions().length
    const left = pg.P.replayView().plan.filter((q) => q.why === 'spent').length
    note(`the wallet holds ${held} transactions; the replay leaves ${left} sends out`)
    const time = (f, n) => { f(); const t = performance.now(); for (let i = 0; i < n; i++) f(); return (performance.now() - t) / n }
    const balancePaint = () => pg.P.notAppliedNow()
    const historyPaint = pg.P.replayCached
      ? () => { const rc = pg.P.replayCached(); for (const q of rc.unapplied) rc.rows.get(q.id) }
      : () => { const rv = pg.P.replayView(); for (const q of rv.plan.filter((x) => x.why === 'spent' || x.why === 'replay' || x.why === 'parent')) pg.P.replayRowAmounts(rv.entries.find((e) => e.id === q.id).hex) }
    const b = time(balancePaint, 20), h = time(historyPaint, 20)
    note(`per paint: the balance ${b.toFixed(3)} ms, History ${h.toFixed(3)} ms`)
    if (pg.P.dropCache) note(`once per sync or send: ${time(() => { pg.P.dropCache(); pg.P.replayCached() }, 20).toFixed(3)} ms`)
    ok(left === 3 && held >= N, '  the wallet and the sends left out are as set up')
  }

  // N33: more than 32 sends in the hour.
  if (CASES.has('N33')) {
    console.log('\n-- N33. 34 sends in a row; the first two leave the ring; E loses all; a block')
    const c = await newCase(Array(34).fill(1)); await resetE()
    const pg = page(c.ph, c.payee); await pg.sync()
    const cs = pg.sb.wollet.utxos().map((u) => { const p = u.outpoint(); return p.txid().toString() + ':' + p.vout() })
    note(`coins: ${cs.length}`)
    const ids = []
    for (let k = 0; k < 34; k++) { const t = await pg.pay(10_000_000, { cs: [cs[k]] }); ids.push(t.txid().toString()) }
    note(`ring holds ${pg.P.ring().length}`)
    await until(() => ids.every((id) => oj('getrawmempool').includes(id)), 'O has all', 120_000)
    await disconnect(); await restartE()
    await pg.sync(); await check(pg, 'E lost all 34 (O holds them)', [['first', ids[0]], ['second', ids[1]], ['third', ids[2]]])
    note(`the wallet holds the first two: ${pg.held(ids[0])} ${pg.held(ids[1])}; wallet ${fmt(pg.bal())}, if all 34 are counted it would be ${fmt(balOf(await scanned(c.ph)))} less 34 sends`)
    ocli('generatetoaddress', '3', SINK_O); await connect(); await synced()
    await pg.sync(); await check(pg, 'O mined all', [])
    // The cost the page adds at each sync and each History draw, on this wallet.
    { const ntx = pg.sb.wollet.transactions().length, toTx = (h) => new lwk.Transaction(h)
      let t = performance.now(); for (let k = 0; k < 20; k++) { if (own.replayNow) own.replayNow(pg.sb.wollet, pg.P.ring(), toTx); else pg.sb.wollet.transactions().map((x) => x.txid().toString()) } const tr = (performance.now() - t) / 20
      t = performance.now(); for (let k = 0; k < 20; k++) { if (own.doubleCounted) own.doubleCounted(pg.sb.wollet) } const td = (performance.now() - t) / 20
      t = performance.now(); for (let k = 0; k < 20; k++) pg.sb.wollet.transactions() ; const tt = (performance.now() - t) / 20
      note(`on a wallet of ${ntx} transactions and a replay of ${pg.P.ring().length}: replayNow ${tr.toFixed(1)} ms, doubleCounted ${td.toFixed(1)} ms, transactions() alone ${tt.toFixed(1)} ms`) }
  }

  // RB: the read from empty: how often and at what cost; a failure midway; compared with main.
  if (CASES.has('RB')) {
    console.log('\n-- RB. the read from empty after a bump: requests; then a read that fails midway')
    const c = await newCase(); await resetE()
    const pg = page(c.ph, c.payee); await pg.sync()
    const A = await pg.pay(100_000_000); const a = A.txid().toString()
    await pg.sync()
    const c0 = counts(); await pg.sync(); note(`an ordinary sync: ${delta(c0).total} requests`)
    // The bump, with every request failing once the read from empty starts.
    const Bt = await pg.bump(a, 8000); const b = Bt.txid().toString()
    pg.sb.__onRebuild = () => { P.fail = true }
    const c1 = counts(); const s1 = await pg.sync(); P.fail = false; pg.sb.__onRebuild = null; const d1 = delta(c1)
    note(`the sync after a bump, its read from empty failing: ${d1.total} requests (${P.failed} refused), threw ${s1.threw}; reads from empty ${pg.rebuilds()}; _rebuiltFor ${JSON.stringify(pg.P.rebuiltFor())}`)
    await check(pg, 'right after the failed read', [['A', a], ['B', b]])
    for (let k = 0; k < 3; k++) { const s = await pg.sync(); await check(pg, `sync ${k + 1} after it (${s.update ? 'update' : 'no update'}${s.threw ? ', threw ' + s.threw : ''})`, [['A', a], ['B', b]]) }
    await mine(1)
    for (let k = 0; k < 2; k++) { const s = await pg.sync(); await check(pg, `sync ${k + 1} after a block (${s.update ? 'update' : 'no update'})`, [['A', a], ['B', b]]) }
    note(`reads from empty in the case: ${pg.rebuilds()}`)
    await reload(pg, 'the end', [])
  }


  // D2, DR: two conflicting sends of the same coin applied directly, as the page API's raw broadcast
  // applies them (apply, then note): the kit counts the coin twice (SWK #118) once a scan takes the
  // first away. D2: a second conflicting send after the first read from empty (a new cause: read
  // again); DR: a read from empty that fails midway (nothing kept: read again at the next sync).
  const directPair = async (c, rate2 = 8000) => {
    await resetE()
    const pg = page(c.ph, c.payee); await pg.sync()
    const start = pg.sb.wollet.utxos().map((u) => { const q = u.outpoint(); return q.txid().toString() + ':' + q.vout() })
    const A = await pg.pay(100_000_000, { cs: [start[0]] }); const a = A.txid().toString()
    await pg.sync()
    const Bt = await pg.bump(a, rate2, true); const b = Bt.txid().toString()
    return { pg, a, b, untouched: start.filter((k) => !inputsOf(A).includes(k) && !inputsOf(Bt).includes(k)), start0: start, spent0: [...inputsOf(A), ...inputsOf(Bt)] }
  }
  if (CASES.has('D2')) {
    console.log('\n-- D2. a bump applied directly (the page API\'s order), then a bump of that bump applied directly; three empty blocks; mined')
    const c = await newCase()
    const { pg, a, b } = await directPair(c)
    await pg.sync(); await check(pg, 'a sync after the first direct bump', [['A', a], ['B', b]])
    const r1 = pg.rebuilds()
    const Ct = await pg.bump(b, 16000, true); const cc = Ct.txid().toString()
    for (let k = 1; k <= 3; k++) {
      if (k > 1) { ecli('generateblock', SINK, '[]'); await synced().catch(() => {}) }
      const s = await pg.sync(); await check(pg, `sync ${k} after the bump of the bump (${s.update ? 'update' : 'no update'})`, [['A', a], ['B', b], ['C', cc]])
    }
    note(`reads from empty: ${r1} after the first bump, ${pg.rebuilds()} after the second; the guard holds ${JSON.stringify(pg.P.rebuiltFor())}`)
    ok(pg.rebuilds() >= 2, '  the second conflicting send is another cause: read from empty again')
    await mine(1); const s = await pg.sync(); await check(pg, `the bump of the bump mined (${s.update ? 'update' : 'no update'})`, [['C', cc]])
  }
  if (CASES.has('DR')) {
    console.log('\n-- DR. a direct bump; its read from empty fails midway; the next syncs')
    const c = await newCase()
    const { pg, a, b } = await directPair(c)
    pg.sb.__onRebuild = () => { P.fail = true }
    const s1 = await pg.sync(); P.fail = false; pg.sb.__onRebuild = null
    note(`the sync whose read from empty fails: threw ${s1.threw}; the guard holds ${JSON.stringify(pg.P.rebuiltFor())}`)
    ok(!(pg.P.rebuiltFor() || []).length, '  a read that did not finish keeps nothing')
    for (let k = 1; k <= 2; k++) { const s = await pg.sync(); await check(pg, `sync ${k} after it (${s.update ? 'update' : 'no update'})`, [['A', a], ['B', b]]) }
    note(`reads from empty: ${pg.rebuilds()}`)
    ok(pg.rebuilds() >= 2, '  read again at the next sync')
    await mine(1); await pg.sync(); await check(pg, 'a block', [['A', a], ['B', b]])
  }

  // E1: a send noted while the read from empty runs: applied once, by the replay, after the swap.
  if (CASES.has('E1')) {
    console.log('\n-- E1. a direct bump starts a read from empty; a send is noted while it runs')
    const c = await newCase([5, 5, 5])
    const { pg, a, b } = await directPair(c)
    // A new coin for the wallet (the bump spent every other one): it arrives with the sync below.
    const ft = ecli('-named', 'sendtoaddress', `address=${pg.addr(5)}`, 'amount=5', 'fee_asset_label=bitcoin')
    let during = null
    const castClient = new lwk.EsploraClient(network, URL_, false, 4, false)   // the page broadcasts through a client of its own
    pg.sb.__onRebuild = () => { during = (async () => { const coin = pg.sb.wollet.utxos().map((u) => { const q = u.outpoint(); return q.txid().toString() + ':' + q.vout() }).find((k) => k.startsWith(ft)); const fin = pg.build(30_000_000, { cs: [coin] }); await castClient.broadcastTx(fin.extractTx()); pg.P.noteOwnTx(fin); pg.sent.add(fin.extractTx().txid().toString()); return fin.extractTx().txid().toString() })() }
    await pg.sync(); pg.sb.__onRebuild = null
    const e = await during
    // The Send card's queued step, after the sync's turn: through the replay.
    pg.noteThenApply({ extractTx: () => new lwk.Transaction(pg.ringHex().find((h) => txidOf(h) === e)) }, false)
    await check(pg, 'right after the read from empty and the queued step', [['A', a], ['B', b], ['E', e]])
    ok(pg.held(e), '  the send noted during the read is applied, once')
    await pg.sync(); await check(pg, 'the next sync', [['E', e]])
  }

  // FL: a wallet main's page left with a coin counted twice (in memory: main applies its own bump
  // over the original), then the head's code on that same wallet, at a sync with no new update.
  if (CASES.has('FL') && !MAIN_DIR) { MAIN_DIR = join(workdir, 'page-main'); mkdirSync(MAIN_DIR, { recursive: true }); execFileSync('sh', ['-c', `git -C '${ROOT}' archive origin/main | tar -x -C '${MAIN_DIR}'`]) }
  if (CASES.has('FL')) {
    console.log('\n-- FL. main\'s page counts a coin twice; the head\'s code takes the same wallet over; a sync without an update')
    const c = await newCase(); await resetE()
    const mainHtml = readFileSync(join(MAIN_DIR, 'index.html'), 'utf8')
    const headHtml = html
    // main's page: the send, then its bump applied over it.
    const pm = pageOf(mainHtml, await import('data:text/javascript;base64,' + Buffer.from(readFileSync(join(MAIN_DIR, 'own-txs.js'), 'utf8')).toString('base64')), c.ph, c.payee)
    await pm.sync()
    const A = await pm.pay(100_000_000); const a = A.txid().toString()
    await pm.sync()
    const Bt = await pm.bump(a, 8000); const b = Bt.txid().toString()
    await pm.sync(); await pm.sync()
    const fm = balOf(await scanned(c.ph))
    note(`main's page after the bump and two syncs: wallet ${fmt(pm.bal())} tSEQ, a fresh scan ${fmt(fm)}`)
    ok(pm.bal() !== fm, '  main\'s page counts a coin twice (the starting point)')
    // The head's code on the same wallet and ring.
    const ph = pageOf(headHtml, own, c.ph, c.payee)
    ph.sb.wollet = pm.sb.wollet; ph.sb.client = pm.sb.client   // the same wallet and client: nothing new to scan
    for (const e of pm.P.ring()) ph.P.ring().push(e)
    const s = await ph.sync(); await check(ph, `the head's first sync on that wallet (${s.update ? 'update' : 'no update'})`, [['A', a], ['B', b]])
    note(`reads from empty: ${ph.rebuilds()}`)
    void headHtml
  }

  // T2: two spenders of two inputs: X1 in E's mempool, X2 in a block: X2 is named.
  if (CASES.has('T2')) {
    console.log('\n-- T2. two spenders of two inputs: X1 in E\'s mempool, X2 in a block')
    const c = await newCase([3, 3]); await resetE()
    const pg = page(c.ph, c.payee); await pg.sync()
    const dev = await device(c.ph)
    const A = await pg.pay(450_000_000); const a = A.txid().toString(); const ins = inputsOf(A)
    await oHas(a, 'O has the send')
    await disconnect(); await restartE()
    const X1 = await beat(dev, [ins[0]], 200_000_000); const X2 = await beat(dev, [ins[1]], 200_000_000)
    const x2 = X2.txid().toString()
    ecli('generateblock', SINK, JSON.stringify([x2]))
    ok(ej('getrawmempool').includes(X1.txid().toString()), '  X1 in E\'s mempool, X2 in a block')
    await pg.sync(); await check(pg, 'a sync', [['A', a]])
    ok(pg.line(a) === 'Replaced by ' + x2.slice(0, 8) + '… in a block', '  History names X2, the one in a block')
    await connect(); await synced().catch(() => {})
  }

  // R2: X mined, its block taken back (invalidateblock): X in no block; then O mines the send.
  if (CASES.has('R2')) {
    console.log('\n-- R2. X mined; its block taken back; then O mines the send and E follows O')
    const c = await newCase()
    const { pg, a, x } = await lostThenBeaten(c)
    const h = JSON.parse(ecli('generatetoaddress', '1', SINK))[0]
    await pg.sync(); await check(pg, 'X mined', [['A', a]])
    ok(pg.line(a) === 'Replaced by ' + x.slice(0, 8) + '… in a block', '  "Replaced by X in a block"')
    ecli('invalidateblock', h)
    await pg.sync(); await check(pg, 'X\'s block taken back', [['A', a]])
    ok(pg.line(a).startsWith('Another transaction is spending the same coins: ' + x.slice(0, 8)), '  in no block now: "Another transaction is spending the same coins"')
    ocli('generatetoaddress', '2', SINK_O); await connect(); await synced()
    await pg.sync(); await check(pg, 'E followed O, which mined the send', [['A', a]])
    ok(/^Confirmed in block/.test(pg.line(a)), `  History: "${pg.line(a)}"`)
  }

  // FX: real transactions, each with the node's own decode, for the unit tests of the reader.
  if (CASES.has('FX') && process.env.FIXTURE) {
    console.log('\n-- FX. real transactions with the node\'s decode: an ordinary send, an issuance, a reissuance, a confidential send, a multi-asset send, a fee in another asset')
    const c = await newCase([5, 5, 5]); await resetE()
    const pg = page(c.ph, c.payee); await pg.sync()
    const decode = (hex) => { const d = ej('decoderawtransaction', hex); return { txid: d.txid, vin: d.vin.filter((v) => !v.coinbase).map((v) => `${v.txid}:${v.vout}`),
      vout: d.vout.map((o) => ({ asset: o.asset || null, value: typeof o.value === 'number' ? String(BigInt(Math.round(o.value * 1e8))) : null, script: (o.scriptPubKey && o.scriptPubKey.hex) || '' })) } }
    const out = []
    const keep = (name, tx) => { const hex = tx.toString(); out.push({ name, hex, ...decode(hex) }) }
    const ord = await pg.pay(20_000_000); keep('an ordinary send', ord); await mine(1); await pg.sync()
    const iss = pg.sb.wollet.finalize(pg.d.signer.sign(network.txBuilder().issueAsset(1000n, new lwk.Address(pg.addr(1)), 1n, new lwk.Address(pg.addr(2)), null).feeRate(2000).finish(pg.sb.wollet)))
    const I = await pg.send(iss); keep('an issuance', I); await mine(1); await pg.sync()
    const newAsset = Object.keys(pg.sb.wollet.balance().toJSON()).find((k) => k !== policy && balOf(pg.sb.wollet, k) === 1000n)
    const re = pg.sb.wollet.finalize(pg.d.signer.sign(network.txBuilder().reissueAsset(new lwk.AssetId(newAsset), 500n, new lwk.Address(pg.addr(3)), null).feeRate(2000).finish(pg.sb.wollet)))
    const Rt = await pg.send(re); keep('a reissuance', Rt); await mine(1); await pg.sync()
    const conf = wallet(c.payee.phrase).wollet.address(1).address().toString()
    const cf = await pg.send(pg.sb.wollet.finalize(pg.d.signer.sign(network.txBuilder().addRecipient(new lwk.Address(conf), 10_000_000n, asset).feeRate(2000).finish(pg.sb.wollet))))
    keep('a confidential send', cf); await mine(1); await pg.sync()
    const ma = await pg.send(pg.sb.wollet.finalize(pg.d.signer.sign(network.txBuilder().addExplicitRecipient(new lwk.Address(c.payee.addr), 10_000_000n, asset)
      .addExplicitRecipient(new lwk.Address(c.payee.addr), 100n, new lwk.AssetId(newAsset)).feeRate(2000).finish(pg.sb.wollet))))
    keep('a multi-asset send', ma); await mine(1); await pg.sync()
    try {
      const r = { ...JSON.parse(ecli('getfeeexchangerates')), [newAsset]: 100000000 }; ecli('setfeeexchangerates', JSON.stringify(r)); ocli('setfeeexchangerates', JSON.stringify(r))
      const fa = await pg.send(pg.sb.wollet.finalize(pg.d.signer.sign(network.txBuilder().addExplicitRecipient(new lwk.Address(c.payee.addr), 50n, new lwk.AssetId(newAsset))
        .feeRate(2000).feeAsset(new lwk.AssetId(newAsset), 100000000n).finish(pg.sb.wollet))))
      keep('a fee in another asset', fa)
    } catch (e) { ok(false, '  a fee in another asset: ' + String(e.message || e).slice(0, 200)) }
    writeFileSync(process.env.FIXTURE, JSON.stringify(out, null, 1) + '\n')
    ok(out.length === 6, `  ${out.length} transactions written to ${process.env.FIXTURE}`)
  }
  console.log(`\nposts through the proxy: ${P.posts.length}; requests ${P.total}`)
} catch (e) { failures++; console.log('FAIL (aborted): ' + (e?.stack ?? e)) } finally { await cleanup() }
console.log(failures ? `${failures} failure(s)` : 'all passed')
process.exit(failures ? 1 : 0)
