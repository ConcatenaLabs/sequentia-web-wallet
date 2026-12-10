#!/usr/bin/env node
// The replay never applies a send over a transaction that spends its coin (own-txs.js replayPlan).
// On a private regtest chain, with the page's own code: index.html's noteOwnTx and reapplyOwnTxs,
// the sync's block after a scan (applyUpdate, the replay, and, where the page has it, the read from
// empty), rebuildAfterReorg, whyWaiting and, where the page has them, the send checks, all taken
// from the page's text; own-txs.js as a module. The page's order: a send is noted, then applied.
// Two nodes: E, the explorer's node, behind tooling/esplora-shim.mjs (it answers as the deployed
// explorer does) and a proxy; O, another node. History's checks are fired concurrently after each
// sync, as the page fires them.
//
// After EVERY sync the wallet is checked against an oracle that does not use the page's code:
//  - the coins: the wallet's unspent coins equal a fresh scan's, less every coin an applied entry
//    spends, plus the applied entries' own outputs (an applied entry: one of the replay's sends that
//    the wallet holds and a fresh scan does not);
//  - no conflict: every coin an applied entry spends is unspent in the fresh scan, or an output of
//    another applied entry.
// Each case has a wallet of its own and a payee of its own (fresh phrases, made at random).
//
//  Q  another device's spend X of the send's coin, first in E's mempool, then in a block.
//  q  the same; then X is dropped (E restarts) and a block comes: the send is applied again by
//     itself; then O, which holds it, mines it.
//  B  the wallet's own fee bump: (a) the bump is mined; (b) the original is mined instead.
//  C  a chain: A not applied (X spends its coin), and B, on A's change, not applied either; X mined.
//  K  the kit counts a coin twice (SWK #118) when a scan takes the send away: one read from empty,
//     and never one at every sync after it.
//  F  the send applied again after X left; then another spend X' of the same coin: not applied
//     again; X' mined.
//  T  two spenders of two inputs: X1 in E's mempool, X2 in a block; X2 is named.
//  R  X mined, then its block taken back (invalidateblock): the send is spent by X in no block;
//     then O mines the send and E follows O: the send is in a block, X is gone.
// In every case a reload in the middle: a new page, whose replay is empty (it lives in memory), on a
// wallet read from empty.
//
//   SEQUENTIA_BIN=/path/to/Sequentia/src node tooling/replay-regtest.mjs <workdir>
//   PAGE_REF=<commit> runs the cases with that commit's index.html and own-txs.js (main: origin/main).
//   CASES=QqBCKFTR (the default) or any of them. PORT_BASE (29100): nine ports from there.
//
// Needs pkg/ (the lwk_wasm build). Stops its nodes; the work directory is the caller's.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { join, dirname, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { spawn, execFileSync } from 'node:child_process'
import http from 'node:http'
import vm from 'node:vm'
import { startEsploraShim } from './esplora-shim.mjs'

const BIN = process.env.SEQUENTIA_BIN
if (!BIN || !process.argv[2]) { console.log('skipped: set SEQUENTIA_BIN and give a work directory'); process.exit(0) }
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
let failures = 0
const ok = (cond, what) => { console.log((cond ? 'ok   ' : 'FAIL ') + what); if (!cond) failures++ }
const note = (s) => console.log('     ' + s)
const REF = process.env.PAGE_REF || null
const CASES = process.env.CASES || 'QqBCKFTR'
const source = (f) => REF ? execFileSync('git', ['-C', root, 'show', `${REF}:${f}`], { encoding: 'utf8' }) : readFileSync(join(root, f), 'utf8')
console.log(`the page's code: ${REF || 'this tree'}; cases ${CASES}`)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const dir = process.argv[2]; mkdirSync(dir, { recursive: true })
const B = Number(process.env.PORT_BASE || 29100)
const [pp2p, prpc, ep2p, erpc, op2p, orpc, shimPort, proxyPort] = [B, B + 1, B + 2, B + 3, B + 4, B + 5, B + 6, B + 7]
mkdirSync(join(dir, 'parent'), { recursive: true })
const parent = spawn(join(BIN, 'sequentiad'), [`-datadir=${join(dir, 'parent')}`, '-chain=regtest', `-port=${pp2p}`, `-rpcport=${prpc}`, '-listen=0', '-server',
  '-rpcuser=drive', '-rpcpassword=drive', '-disablewallet'], { stdio: 'ignore' })
const pcli = (...a) => execFileSync(join(BIN, 'sequentia-cli'), [`-datadir=${join(dir, 'parent')}`, '-chain=regtest', `-rpcport=${prpc}`, '-rpcuser=drive', '-rpcpassword=drive', ...a], { encoding: 'utf8' }).trim()
for (let i = 0; ; i++) { try { pcli('getblockcount'); break } catch { if (i > 240) throw new Error('the parent did not start'); await sleep(500) } }
pcli('generatetodescriptor', '5', JSON.parse(pcli('getdescriptorinfo', 'raw(51)')).descriptor)
const conf = (port, rpc, listen) => ['chain=elementsregtest', '[elementsregtest]', 'server=1', `listen=${listen}`, ...(listen ? ['bind=127.0.0.1'] : []), `port=${port}`, `rpcport=${rpc}`,
  'rpcbind=127.0.0.1', 'rpcallowip=127.0.0.1', 'rpcuser=drive', 'rpcpassword=drive', 'initialfreecoins=2100000000000000', 'anyonecanspendaremine=1',
  'blindedaddresses=0', 'con_default_blinded_addresses=0', 'validatepegin=0', 'con_parent_chain_signblockscript=51', 'con_any_asset_fees=1',
  'par=1', 'txindex=1', 'fallbackfee=0.0001', 'maxtxfee=100', 'persistmempool=0',
  'con_bitcoin_anchor=1', 'validateanchor=1', 'mainchainrpchost=127.0.0.1', `mainchainrpcport=${prpc}`, 'mainchainrpcuser=drive', 'mainchainrpcpassword=drive',
  'parentgenesisblockhash=0f9188f13cb7b2c71f2a335e3a4fc328bf5beb436012afca590b1a11466e2206', 'anchorpollinterval=1', 'anchorminconf=1', ''].join('\n')
const dirO = join(dir, 'other')
mkdirSync(dirO, { recursive: true })
writeFileSync(join(dir, 'elements.conf'), conf(ep2p, erpc, 0))
writeFileSync(join(dirO, 'elements.conf'), conf(op2p, orpc, 1))
let enode = spawn(join(BIN, 'sequentiad'), [`-datadir=${dir}`], { stdio: 'ignore' })
const onode = spawn(join(BIN, 'sequentiad'), [`-datadir=${dirO}`], { stdio: 'ignore' })
const ecli = (...a) => execFileSync(join(BIN, 'sequentia-cli'), [`-datadir=${dir}`, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
const ocli = (...a) => execFileSync(join(BIN, 'sequentia-cli'), [`-datadir=${dirO}`, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
const ej = (...a) => JSON.parse(ecli(...a))
const oj = (...a) => JSON.parse(ocli(...a))
const up = async (c) => { for (let i = 0; ; i++) { try { c('getblockchaininfo'); return } catch { if (i > 240) throw new Error('a node did not start'); await sleep(500) } } }
const until = async (cond, what, ms = 60_000) => { const end = Date.now() + ms; while (!(await cond())) { if (Date.now() > end) throw new Error('timed out: ' + what); await sleep(250) } }
const connect = async () => { ecli('addnode', `127.0.0.1:${op2p}`, 'onetry'); await until(() => ej('getpeerinfo').length > 0, 'E and O connect') }
const disconnect = async () => { try { ecli('disconnectnode', `127.0.0.1:${op2p}`) } catch {} await until(() => ej('getpeerinfo').length === 0, 'E and O apart') }
const synced = () => until(() => ecli('getbestblockhash') === ocli('getbestblockhash'), 'E and O agree on the tip')
// E restarted with an empty mempool and no connection of its own. Its wallet is not loaded again.
const restartE = async () => {
  ecli('stop'); await new Promise((r) => enode.once('exit', r))
  enode = spawn(join(BIN, 'sequentiad'), [`-datadir=${dir}`, '-connect=0'], { stdio: 'ignore' }); await up(ecli)
}
let shim = null, proxy = null
async function cleanup () {
  try { if (proxy) await new Promise((r) => proxy.close(r)) } catch {}
  try { if (shim) await shim.close() } catch {}
  for (const [c, p] of [[ecli, () => enode], [ocli, () => onode], [pcli, () => parent]]) {
    try { c('stop') } catch { p().kill() }
    await new Promise((r) => p().exitCode !== null ? r() : p().once('exit', r))
  }
}

try {
  await up(ecli); await up(ocli); await sleep(1500)
  await connect()
  ecli('createwallet', 'bank')
  const SINK = ecli('getnewaddress', '')
  const SINK_O = ecli('getnewaddress', '')   // O's blocks never equal one E made
  const mine = async (n = 1) => { ecli('generatetoaddress', String(n), SINK); await synced() }
  await mine(101); ecli('rescanblockchain')
  const policy = ej('getsidechaininfo').pegged_asset
  const genesis = ecli('getblockhash', '0')
  shim = await startEsploraShim({ rpc: { url: `http://127.0.0.1:${erpc}/`, auth: 'drive:drive' }, port: shimPort })
  // The proxy the page and the kit read through; it counts what is posted.
  const P = { posts: [] }
  proxy = http.createServer((req, res) => {
    const chunks = []
    req.on('data', (c) => chunks.push(c))
    req.on('end', () => {
      const body = Buffer.concat(chunks), path = req.url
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

  const lwk = await import(pathToFileURL(join(root, 'pkg/lwk_wasm.js')).href)
  await lwk.default({ module_or_path: readFileSync(join(root, 'pkg/lwk_wasm_bg.wasm')) })
  const network = lwk.Network.regtestWithGenesis(new lwk.AssetId(policy), genesis)
  const asset = new lwk.AssetId(policy)
  const html = source('index.html')
  const own = await import('data:text/javascript;base64,' + Buffer.from(source('own-txs.js')).toString('base64'))
  // The oracle reads a transaction's inputs with this tree's reader, whatever the page's code.
  const measure = await import(pathToFileURL(join(root, 'own-txs.js')).href)
  const reorg = await import(pathToFileURL(join(root, 'reorg.js')).href)
  const has = (sig) => html.includes(sig)
  // A function of the page: its one line when the line holds it whole, else up to its closing brace.
  const fn = (sig) => {
    const i = html.indexOf(sig); if (i < 0) throw new Error('not in the page: ' + sig)
    const l = html.slice(i, html.indexOf('\n', i) + 1)
    if ((l.match(/{/g) || []).length === (l.match(/}/g) || []).length) return l
    return html.slice(i, html.indexOf('\n}\n', i) + 3)
  }
  const line1 = (sig) => { const i = html.indexOf(sig); return i < 0 ? '' : html.slice(i, html.indexOf('\n', i) + 1) }
  // The sync's block after a scan, as the page has it: from the refused check to its catch.
  const syncBlock = (() => { const a = html.indexOf('        if(update && update.refused) throw update.refused;'); const b = html.indexOf('      }catch(e){', a); return html.slice(a, b) })()
  // The send checks the page fires for each unconfirmed row, when it has them (main).
  const checks = has('const _mempoolMiss = new Map();') ? html.slice(html.indexOf('const _mempoolMiss = new Map();'), html.indexOf('\n}\n', html.indexOf('async function checkInMempool(')) + 3) : ''
  const tseqOf = (w) => { try { return BigInt(w.balance().toJSON()[policy] ?? 0) } catch { return 0n } }
  const wallet = (phrase) => { const signer = new lwk.Signer(new lwk.Mnemonic(phrase), network); return { signer, wollet: new lwk.Wollet(network, signer.wpkhSlip77Descriptor()), client: new lwk.EsploraClient(network, URL_, false, 4, false) } }
  const scanned = async (phrase) => { const d = wallet(phrase); const u = await d.client.fullScan(d.wollet); if (u) d.wollet.applyUpdate(u); return d.wollet }
  const coins = (w) => new Map(w.utxos().map((u) => { const p = u.outpoint(); const s = u.unblinded(); return [p.txid().toString() + ':' + p.vout(), s.asset().toString() === policy ? s.value() : 0n] }))
  const fmt = (a) => (Number(a) / 1e8).toFixed(8)
  const newPhrase = () => lwk.Mnemonic.fromRandom(12).toString()
  let now = Date.now()

  // One page: a context of its own (a reload is a new page), the page's code, the sync as the page runs it.
  const page = (phrase, payee) => {
    const d = wallet(phrase)
    const warns = []
    const sb = { Map, Set, JSON, Math, Number, String, BigInt, Promise, Error, Object, Array, console: { log () {}, warn (...a) { warns.push(a.map(String).join(' ')) }, info () {} },
      Transaction: lwk.Transaction, Wollet: lwk.Wollet, wollet: d.wollet, network, signer: d.signer, client: d.client,
      reapplyUnseen: own.reapplyUnseen, replayNow: own.replayNow, doubleCounted: own.doubleCounted || (() => []), isStaleTipError: reorg.isStaleTipError,
      idbPut: async () => { await sleep(10) }, wolletKey: () => 'w', _cacheRestored: true, _cachePersisted: true, ESPLORA: URL_,
      fetch: (u, o) => (String(u).startsWith('/congestion') ? Promise.reject(new Error('none')) : fetch(u, o)),
      Date: class extends Date { static now () { return now } }, renderHistory () {}, renderBalance () {}, sync: async () => {}, forgetOwnTx: () => {},
      _feeInfo: null, assetMeta: () => ({ ticker: 'tSEQ', precision: 8 }), waitReasons: () => ['Waiting for a block'] }
    vm.createContext(sb)
    const opt = (sig) => (has(sig) ? fn(sig) : '')
    vm.runInContext(line1('const _ownTxRing') + fn('function ownTx(') + fn('function noteOwnTx(') + opt('function forgetOwnTx(') + fn('function reapplyOwnTxs(') + opt('function replayView(') +
      opt('function spendingWords(') + opt('async function rebuildFromEmpty(') + line1('const _rebuiltFor =') + fn('async function rebuildAfterReorg(') + checks + fn('async function whyWaiting(') +
      'async function __afterScan(update){\n' + syncBlock + '\n}\n' +
      'this.P = { noteOwnTx, reapplyOwnTxs, whyWaiting, __afterScan, rebuildAfterReorg, ring: () => _ownTxRing,' +
      ' checkInMempool: typeof checkInMempool === "function" ? checkInMempool : null, leftMempool: typeof leftMempool === "function" ? leftMempool : null,' +
      ' replayView: typeof replayView === "function" ? replayView : null, spendingWords: typeof spendingWords === "function" ? spendingWords : null };', sb)
    const pg = { d, sb, P: sb.P, phrase, payee, warns }
    pg.tseq = () => tseqOf(sb.wollet)
    pg.held = (id) => { try { return sb.wollet.transactions().some((t) => t.txid().toString() === id) } catch { return false } }
    pg.ringIds = () => pg.P.ring().map((e) => new lwk.Transaction(e.hex).txid().toString())
    pg.rebuilds = () => warns.filter((w) => /from empty/.test(w)).length
    // index.html _syncImpl: the scan, then the page's block after it (or, on a stale tip, rebuildAfterReorg).
    pg.sync = async () => {
      const u = await d.client.fullScan(sb.wollet).catch((e) => ({ refused: e }))
      try { await sb.P.__afterScan(u) } catch (e) { if (!reorg.isStaleTipError(e)) throw e; await sb.P.rebuildAfterReorg(e) }
      // History's checks, fired together as each unconfirmed row fires them.
      let unconf = []; try { unconf = sb.wollet.transactions().filter((t) => !t.height()).map((t) => t.txid().toString()) } catch {}
      await Promise.all(unconf.flatMap((id) => [pg.P.checkInMempool ? pg.P.checkInMempool(id).catch(() => {}) : null, pg.P.whyWaiting({ txid: id, fee: null }).catch(() => {})]))
      return !!(u && !u.refused)
    }
    // History's line for a send of the replay, as the page draws it now.
    pg.line = (id) => {
      if (pg.held(id)) {
        const t = sb.wollet.transactions().find((x) => x.txid().toString() === id)
        if (t.height()) return 'Confirmed in block ' + t.height()
        if (pg.P.leftMempool && pg.P.leftMempool(id)) return 'Dropped by the network: it will not confirm, and its coins are spendable again'
        return 'Waiting for a block'
      }
      if (!pg.P.replayView) return pg.ringIds().includes(id) ? 'NO ROW (the wallet does not hold it)' : 'NO ROW'
      const rv = pg.P.replayView()
      const q = rv.plan.find((x) => x.id === id)
      if (!q) return 'NO ROW'
      if (q.why === 'apply' || q.why === 'held') return 'Waiting for a block'
      const at = new Map(rv.entries.map((e, i) => [e.id, i]))
      const kind = !at.has(q.by) ? null : at.get(q.by) > at.get(q.id) ? 'faster' : 'earlier'
      if (q.why === 'parent') return 'Another transaction is spending the coins of ' + q.by.slice(0, 8) + '…, which this payment spends'
      return pg.P.spendingWords(q.by, q.why === 'spent' ? q.byHeight : null, kind)
    }
    pg.noteThenApply = (pset) => { pg.P.noteOwnTx(pset); try { sb.wollet.applyTransaction(pset.extractTx()) } catch {} }
    pg.build = (atoms, { rate = 2000, to = payee.addr, coins: cs = null } = {}) => {
      let b = network.txBuilder()
      if (cs) b = b.setWalletUtxos(cs.map((k) => new lwk.OutPoint(k)))
      b = b.addExplicitRecipient(new lwk.Address(to), BigInt(atoms), asset).feeRate(rate)
      return sb.wollet.finalize(d.signer.sign(b.finish(sb.wollet)))
    }
    pg.pay = async (atoms, opt) => { const fin = pg.build(atoms, opt); await d.client.broadcastTx(fin.extractTx()); pg.noteThenApply(fin); return fin.extractTx() }
    pg.bump = async (txid, rate = 8000) => {
      const fin = sb.wollet.finalize(d.signer.sign(sb.wollet.bumpFeeOf(new lwk.Txid(txid)).feeRate(rate).finish(sb.wollet)))
      await d.client.broadcastTx(fin.extractTx()); pg.noteThenApply(fin); return fin.extractTx()
    }
    pg.addr = (i) => d.wollet.address(i).address().toUnconfidential().toString()
    return pg
  }
  // The oracle, after a sync: the wallet's coins and balance against a fresh scan and the applied entries.
  const check = async (pg, what, ids = []) => {
    const fw = await scanned(pg.phrase)
    const fresh = coins(fw), mine = coins(pg.sb.wollet)
    const freshIds = new Set(fw.transactions().map((t) => t.txid().toString()))
    const ring = pg.P.ring().map((e) => ({ id: new lwk.Transaction(e.hex).txid().toString(), ins: measure.txInputs(e.hex) }))
    const applied = ring.filter((e) => pg.held(e.id) && !freshIds.has(e.id))
    const spentByApplied = new Set(applied.flatMap((e) => e.ins || []))
    const appliedIds = new Set(applied.map((e) => e.id))
    const expected = new Map([...fresh].filter(([k]) => !spentByApplied.has(k)))
    for (const [k, v] of mine) if (appliedIds.has(k.split(':')[0])) expected.set(k, v)
    const conflicts = applied.filter((e) => (e.ins || []).some((c) => !fresh.has(c) && !appliedIds.has(c.split(':')[0])))
    const sum = (m) => [...m.values()].reduce((a, b) => a + b, 0n)
    const same = mine.size === expected.size && [...mine.keys()].every((k) => expected.has(k))
    note(`${what}: the wallet ${fmt(pg.tseq())} tSEQ, a fresh scan ${fmt(tseqOf(fw))}, the fresh scan with the applied entries ${fmt(sum(expected))}` +
      `; applied: [${[...appliedIds].map((x) => x.slice(0, 8)).join(' ')}]${conflicts.length ? '; APPLIED OVER A SPENT COIN: ' + conflicts.map((e) => e.id.slice(0, 8)).join(' ') : ''}` +
      (ids.length ? '; History: ' + ids.map(([n, id]) => `${n} "${pg.line(id)}"`).join(', ') : ''))
    const good = same && !conflicts.length
    ok(good, `  ${what}: the coins are the fresh scan's with the applied entries, and no applied entry spends a coin another transaction spends`)
    return { good, mine: pg.tseq(), fresh: tseqOf(fw) }
  }
  // A reload: a new page on a wallet read from empty; its replay is empty.
  const reload = async (pg, what, ids) => {
    const p2 = page(pg.phrase, pg.payee); await p2.sync()
    await check(p2, `after a reload (${what})`, ids)
    ok(p2.P.ring().length === 0, '  the reloaded page holds no replay: the sends are not applied by it, as on main')
  }
  const device = async (phrase) => { const d = wallet(phrase); const u = await d.client.fullScan(d.wollet); if (u) d.wollet.applyUpdate(u); return d }
  const beat = async (d, cs, atoms, rate = 20000) => {
    const b = network.txBuilder().setWalletUtxos(cs.map((k) => new lwk.OutPoint(k))).addExplicitRecipient(new lwk.Address(SINK), BigInt(atoms), asset).feeRate(rate)
    const tx = d.wollet.finalize(d.signer.sign(b.finish(d.wollet))).extractTx()
    await d.client.broadcastTx(tx)
    return tx
  }
  const resetE = async () => { await restartE(); await connect(); await synced() }
  const inputsOf = (tx) => ej('decoderawtransaction', tx.toString()).vin.map((v) => `${v.txid}:${v.vout}`)
  const say = /dropped|refused|will not confirm|send (it|the payment) again|spendable again/i

  // Each case: a wallet and a payee of its own, funded now.
  const CASE = {}
  const names = [...CASES].flatMap((c) => c === 'B' ? ['B', 'Bb'] : [c])
  for (const c of names) {
    const ph = newPhrase(), py = newPhrase()
    CASE[c] = { phrase: ph, payee: { phrase: py, addr: wallet(py).wollet.address(0).address().toUnconfidential().toString() } }
  }
  let funded = 0
  for (const c of names) {
    const w = wallet(CASE[c].phrase).wollet
    for (const [i, a] of (c === 'T' ? [3, 3] : c === 'C' ? [5] : [5]).entries()) { ecli('-named', 'sendtoaddress', `address=${w.address(i).address().toUnconfidential().toString()}`, `amount=${a}`, 'fee_asset_label=bitcoin'); funded++ }
    if (funded >= 10) { await mine(1); funded = 0 }
  }
  await mine(1)
  const paid = async (c) => tseqOf(await scanned(CASE[c].payee.phrase))

  // A send A to the case's payee, then E loses it while O holds it; another device's spend X of its
  // first coin is posted to E. -> { pg, A, X, dev }
  const lostThenBeaten = async (c, atoms = 120_000_000) => {
    await resetE()
    const pg = page(CASE[c].phrase, CASE[c].payee); await pg.sync()
    const dev = await device(CASE[c].phrase)
    const A = await pg.pay(atoms); const a = A.txid().toString()
    await until(() => oj('getrawmempool').includes(a), 'O has the send')
    await disconnect(); await restartE()
    const X = await beat(dev, [inputsOf(A)[0]], atoms + 10_000_000)
    return { pg, A, a, X, x: X.txid().toString(), dev }
  }

  if (CASES.includes('Q')) {
    console.log('\n-- Q. another device\'s spend X of the send\'s coin, first in E\'s mempool, then in a block')
    const { pg, a, x } = await lostThenBeaten('Q')
    await pg.sync(); const q1 = await check(pg, 'a sync with X in E\'s mempool', [['A', a]])
    ok(pg.line(a).startsWith('Another transaction is spending the same coins: ' + x.slice(0, 8)), '  History: "Another transaction is spending the same coins: X"')
    await reload(pg, 'X in E\'s mempool', [['A', a]])
    ecli('generatetoaddress', '1', SINK)
    await pg.sync(); await check(pg, 'a sync after E mined X', [['A', a]])
    ok(pg.line(a) === 'Replaced by ' + x.slice(0, 8) + '… in a block', '  History: "Replaced by X in a block"')
    for (let k = 0; k < 2; k++) { await pg.sync(); await check(pg, `sync ${k + 2} after the block`) }
    ok(!say.test(pg.line(a)), '  never dropped, refused, "will not confirm", "send again" or "spendable again"')
    note(`reads from empty: ${pg.rebuilds()}`)
    await connect(); await synced(); void q1
  }

  if (CASES.includes('q')) {
    console.log('\n-- q. the same; then X is dropped (E restarts), a block comes, and O, which holds the send, mines it')
    const c = 'q', paid0 = await paid(c)
    const { pg, a } = await lostThenBeaten(c)
    await pg.sync(); await check(pg, 'a sync with X in E\'s mempool', [['A', a]])
    await restartE()
    const u1 = await pg.sync(); await check(pg, `a sync with X gone from E and no block yet (the scan ${u1 ? 'returned an update' : 'returned no update: SWK #119'})`, [['A', a]])
    await reload(pg, 'X gone, no block yet', [['A', a]])
    ecli('generatetoaddress', '1', SINK)
    await pg.sync(); const q3 = await check(pg, 'a sync after an empty block at E', [['A', a]])
    ok(pg.held(a), '  the send is applied again by itself, nothing posted')
    // O mines two blocks (E made one of its own meanwhile): E follows O's longer chain.
    ocli('generatetoaddress', '2', SINK_O); await connect(); await synced()
    await pg.sync(); await check(pg, 'a sync after O mined the send', [['A', a]])
    ok(ej('getrawtransaction', a, 'true').confirmations >= 1 && (await paid(c)) - paid0 === 120_000_000n, '  the send is in a block; the payee is paid once')
    void q3
  }

  if (CASES.includes('B')) {
    for (const outcome of ['a', 'b']) {
      console.log(`\n-- B${outcome}. the wallet's own fee bump; ${outcome === 'a' ? 'the bump is mined' : 'the original is mined instead'}`)
      const c = 'B'
      const cs = outcome === 'a' ? CASE[c] : CASE.Bb
      await resetE()
      const paid0 = tseqOf(await scanned(cs.payee.phrase))
      const pg = page(cs.phrase, cs.payee); await pg.sync()
      const A = await pg.pay(100_000_000); const a = A.txid().toString()
      await until(() => oj('getrawmempool').includes(a), 'O has the send')
      await pg.sync(); await check(pg, 'a sync with the send in both mempools', [['A', a]])
      if (outcome === 'b') await disconnect()
      const Bt = await pg.bump(a); const b = Bt.txid().toString()
      if (outcome === 'a') await until(() => oj('getrawmempool').includes(b), 'O has the bump')
      await pg.sync(); await check(pg, 'a sync after the bump', [['A', a], ['bump', b]])
      ok(pg.line(a).startsWith('Your faster payment ' + b.slice(0, 8)) || pg.line(a) === 'Waiting for a block', `  the original: "${pg.line(a)}"`)
      await reload(pg, 'after the bump', [['A', a], ['bump', b]])
      if (outcome === 'a') { await mine(1) } else { ocli('generatetoaddress', '2', SINK_O); await connect(); await synced() }
      for (let k = 0; k < 3; k++) { await pg.sync(); await check(pg, `sync ${k + 1} after the block`, [['A', a], ['bump', b]]) }
      if (outcome === 'a') ok(pg.line(a) === 'Replaced by your faster payment ' + b.slice(0, 8) + '… in a block', `  the original: "Replaced by your faster payment … in a block"`)
      else ok(pg.line(b) === 'Replaced by your earlier payment ' + a.slice(0, 8) + '… in a block', `  the bump: "Replaced by your earlier payment … in a block"`)
      const got = tseqOf(await scanned(cs.payee.phrase)) - paid0
      ok(got === 100_000_000n, `  the payee is paid once (${fmt(got)})`)
      note(`reads from empty: ${pg.rebuilds()}`)
    }
  }

  if (CASES.includes('C')) {
    console.log('\n-- C. a chain: A not applied (X spends its coin), and B on A\'s change not applied either; X mined')
    await resetE()
    const pg = page(CASE.C.phrase, CASE.C.payee); await pg.sync()
    const dev = await device(CASE.C.phrase)
    const A = await pg.pay(100_000_000); const a = A.txid().toString()
    const Bt = await pg.pay(50_000_000); const b = Bt.txid().toString()
    ok(inputsOf(Bt).some((k) => k.startsWith(a)), '  B spends A\'s change')
    await until(() => oj('getrawmempool').includes(b), 'O has both')
    await disconnect(); await restartE()
    const X = await beat(dev, [inputsOf(A)[0]], 110_000_000); const x = X.txid().toString()
    await pg.sync(); await check(pg, 'a sync with X in E\'s mempool', [['A', a], ['B', b]])
    ok(pg.line(a).startsWith('Another transaction is spending the same coins: ' + x.slice(0, 8)) && pg.line(b).startsWith('Another transaction is spending the coins of ' + a.slice(0, 8)), '  A: spent by X; B: the coins of A')
    await reload(pg, 'X in E\'s mempool', [['A', a], ['B', b]])
    ecli('generatetoaddress', '1', SINK)
    await pg.sync(); await check(pg, 'a sync after E mined X', [['A', a], ['B', b]])
    await connect(); await synced()
  }

  if (CASES.includes('K')) {
    console.log('\n-- K. a scan takes the applied send away while X spends its coin (SWK #118): one read from empty, never one at every sync')
    const { pg, a } = await lostThenBeaten('K')
    ok(pg.held(a), '  the send is applied in the wallet before the scan')
    await pg.sync(); await check(pg, 'the sync that brings X', [['A', a]])
    const r1 = pg.rebuilds()
    for (let k = 0; k < 3; k++) { await pg.sync(); await check(pg, `sync ${k + 2}`, [['A', a]]) }
    note(`reads from empty: ${r1} at the first sync, ${pg.rebuilds()} after four`)
    ok(pg.rebuilds() <= 1, '  at most one read from empty, and none at the syncs after it')
    await reload(pg, 'after the read from empty', [['A', a]])
    ecli('generatetoaddress', '1', SINK); await pg.sync(); await check(pg, 'after E mined X', [['A', a]])
    await connect(); await synced()
  }

  if (CASES.includes('F')) {
    console.log('\n-- F. X leaves and the send is applied again; then another spend X\' of the same coin: not applied again; X\' mined')
    const { pg, a, A, dev } = await lostThenBeaten('F')
    await pg.sync(); await check(pg, 'a sync with X in E\'s mempool', [['A', a]])
    await restartE(); ecli('generatetoaddress', '1', SINK)
    await pg.sync(); await check(pg, 'X gone, an empty block: the send applied again', [['A', a]])
    ok(pg.held(a), '  applied again')
    const X2 = await beat(dev, [inputsOf(A)[0]], 125_000_000, 40000); const x2 = X2.txid().toString()
    await pg.sync(); await check(pg, 'a sync with X\' in E\'s mempool', [['A', a]])
    ok(pg.line(a).startsWith('Another transaction is spending the same coins: ' + x2.slice(0, 8)), '  History names X\'')
    await reload(pg, 'X\' in E\'s mempool', [['A', a]])
    ecli('generatetoaddress', '1', SINK)
    await pg.sync(); await check(pg, 'a sync after E mined X\'', [['A', a]])
    ok(pg.line(a) === 'Replaced by ' + x2.slice(0, 8) + '… in a block', '  History: "Replaced by X\' in a block"')
    await connect(); await synced()
  }

  if (CASES.includes('T')) {
    console.log('\n-- T. two spenders of two inputs: X1 in E\'s mempool, X2 in a block')
    await resetE()
    const pg = page(CASE.T.phrase, CASE.T.payee); await pg.sync()
    const dev = await device(CASE.T.phrase)
    const A = await pg.pay(450_000_000); const a = A.txid().toString(); const ins = inputsOf(A)
    note(`the send spends ${ins.length} coins`)
    await until(() => oj('getrawmempool').includes(a), 'O has the send')
    await disconnect(); await restartE()
    const X1 = await beat(dev, [ins[0]], 200_000_000); const X2 = await beat(dev, [ins[1]], 200_000_000)
    const x2 = X2.txid().toString()
    const blk = JSON.parse(ecli('generateblock', SINK, JSON.stringify([x2])))
    ok(ej('getrawmempool').includes(X1.txid().toString()) && !!blk.hash, '  X1 in E\'s mempool, X2 in a block')
    await pg.sync(); await check(pg, 'a sync', [['A', a]])
    ok(pg.line(a) === 'Replaced by ' + x2.slice(0, 8) + '… in a block', '  History names X2, the one in a block')
    await reload(pg, 'X1 waiting, X2 in a block', [['A', a]])
    await connect(); await synced()
  }

  if (CASES.includes('R')) {
    console.log('\n-- R. X mined; its block taken back; then O mines the send and E follows O')
    const { pg, a, x } = await lostThenBeaten('R')
    const h = JSON.parse(ecli('generatetoaddress', '1', SINK))[0]
    await pg.sync(); await check(pg, 'a sync after E mined X', [['A', a]])
    ok(pg.line(a) === 'Replaced by ' + x.slice(0, 8) + '… in a block', '  "Replaced by X in a block"')
    ecli('invalidateblock', h)
    ok(ej('getrawmempool').includes(x), '  E took X\'s block back; X waits in its mempool')
    await pg.sync(); await check(pg, 'a sync after the block was taken back', [['A', a]])
    ok(pg.line(a).startsWith('Another transaction is spending the same coins: ' + x.slice(0, 8)), '  "Another transaction is spending the same coins: X": in no block now')
    await reload(pg, 'X\'s block taken back', [['A', a]])
    ocli('generatetoaddress', '2', SINK_O); await connect(); await synced()
    ok(ej('getrawtransaction', a, 'true').confirmations >= 1 && !ej('getrawmempool').includes(x), '  E follows O: the send in a block, X gone')
    await pg.sync(); await check(pg, 'a sync after E followed O', [['A', a]])
    ok(pg.line(a).startsWith('Confirmed in block'), `  History: "${pg.line(a)}"`)
  }

  console.log(`\nposts the page made (none is the page's own re-post: the replay does not post): ${P.posts.length}`)
} catch (e) { failures++; console.log('FAIL (aborted): ' + (e?.stack ?? e)) } finally { await cleanup() }
console.log(failures ? `${failures} failure(s)` : 'all passed')
process.exit(failures ? 1 : 0)
