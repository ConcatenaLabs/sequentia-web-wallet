#!/usr/bin/env node
// A send that will never confirm leaves the wallet's sums, and a send that is still out is never
// taken for one that will not (web wallet #884, #885), on a private regtest chain, with the page's
// own code (index.html noteOwnTx, forgetOwnTx, reapplyOwnTxs, checkInMempool, whyWaiting and the
// sync's checks after a scan; own-txs.js) in the page's own order: the Send card and Speed up note a
// send before they apply it. The explorer over the node answers as the deployed one does
// (tooling/esplora-shim.mjs: /tx/<id> is 404 for an id it does not know, /tx/<id>/status says
// {"confirmed":false} for any id).
//
//  x. Beaten before any scan: the page sends; another device of the phrase spends the same coin
//     first, at a higher fee, and a block takes that one. The page's send leaves the replay at the
//     first scan and is never applied over the transaction that beat it.
//  z. The same through Speed up: the stuck send gets a child that pays for it; the other device's
//     spend replaces both. Parent and child leave together.
//  y. The explorer's node loses its mempool while another node still holds the send. Two misses a
//     minute apart: the send is posted again and taken; nothing is forgotten, it is mined once, and
//     History never says it will not confirm.
//  r. Refused when posted again: the explorer's node lost the send, and another device's spend of
//     its coin was mined meanwhile, before the page scanned. The node refuses it (its input is
//     spent): it leaves the replay, History says it was replaced, and the wallet is read again.
// At every step it prints the History line, whether the send is in the replay, and the wallet's
// tSEQ against what a fresh scan of the phrase shows.
//
//   SEQUENTIA_BIN=/path/to/Sequentia/src node tooling/dropped-send-regtest.mjs [workdir]
//   PAGE_REF=<commit> runs the same steps with that commit's index.html and own-txs.js.
//   CASES=xzyr (the default) or any of them: the cases to run, in that order.
//
// Needs pkg/ (the lwk_wasm build). Stops its nodes and removes the work directory it made.
import { readFileSync, mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs'
import { join, dirname, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { spawn, execFileSync } from 'node:child_process'
import { createServer } from 'node:net'
import vm from 'node:vm'
import { startEsploraShim } from './esplora-shim.mjs'

const BIN = process.env.SEQUENTIA_BIN
if (!BIN) { console.log('skipped: set SEQUENTIA_BIN'); process.exit(0) }
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const MNEMONIC = 'exist carry drive collect lend cereal occur much tiger just involve mean'   // public, test only
let failures = 0
const ok = (cond, what) => { console.log((cond ? 'ok   ' : 'FAIL ') + what); if (!cond) failures++ }
const REF = process.env.PAGE_REF || null
const CASES = process.env.CASES || 'xzyr'
const source = (f) => REF ? execFileSync('git', ['-C', root, 'show', `${REF}:${f}`], { encoding: 'utf8' }) : readFileSync(join(root, f), 'utf8')
console.log(`the page's code: ${REF || 'this tree'}`)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const dir = process.argv[2] ? (mkdirSync(process.argv[2], { recursive: true }), process.argv[2]) : mkdtempSync(join(tmpdir(), 'dropped-send-'))
const free = () => new Promise((res) => { const s = createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)) }) })
const [p2p, rpcport, pp2p, prpc, p2p2, rpc2] = [await free(), await free(), await free(), await free(), await free(), await free()]
mkdirSync(join(dir, 'parent'), { recursive: true })
const parent = spawn(join(BIN, 'sequentiad'), [`-datadir=${join(dir, 'parent')}`, '-chain=regtest', `-port=${pp2p}`, `-rpcport=${prpc}`, '-listen=0', '-server',
  '-rpcuser=drive', '-rpcpassword=drive', '-disablewallet'], { stdio: 'ignore' })
const pcli = (...a) => execFileSync(join(BIN, 'sequentia-cli'), [`-datadir=${join(dir, 'parent')}`, '-chain=regtest', `-rpcport=${prpc}`, '-rpcuser=drive', '-rpcpassword=drive', ...a], { encoding: 'utf8' }).trim()
for (let i = 0; ; i++) { try { pcli('getblockcount'); break } catch { if (i > 240) throw new Error('the parent did not start'); await sleep(500) } }
pcli('generatetodescriptor', '5', JSON.parse(pcli('getdescriptorinfo', 'raw(51)')).descriptor)
// The explorer's node (`node`, the one the explorer reads and posts to) and another node (`other`).
const conf = (port, rpc, listen) => ['chain=elementsregtest', '[elementsregtest]', 'server=1', `listen=${listen}`, ...(listen ? ['bind=127.0.0.1'] : []), `port=${port}`, `rpcport=${rpc}`,
  'rpcbind=127.0.0.1', 'rpcallowip=127.0.0.1', 'rpcuser=drive', 'rpcpassword=drive', 'initialfreecoins=2100000000000000', 'anyonecanspendaremine=1',
  'blindedaddresses=0', 'con_default_blinded_addresses=0', 'validatepegin=0', 'con_parent_chain_signblockscript=51', 'con_any_asset_fees=1',
  'par=1', 'txindex=1', 'fallbackfee=0.0001', 'maxtxfee=100', 'persistmempool=0',
  'con_bitcoin_anchor=1', 'validateanchor=1', 'mainchainrpchost=127.0.0.1', `mainchainrpcport=${prpc}`, 'mainchainrpcuser=drive', 'mainchainrpcpassword=drive',
  'parentgenesisblockhash=0f9188f13cb7b2c71f2a335e3a4fc328bf5beb436012afca590b1a11466e2206', 'anchorpollinterval=1', 'anchorminconf=1', ''].join('\n')
const dir2 = join(dir, 'other')
mkdirSync(dir2, { recursive: true })
writeFileSync(join(dir, 'elements.conf'), conf(p2p, rpcport, 0))
writeFileSync(join(dir2, 'elements.conf'), conf(p2p2, rpc2, 1))
let node = spawn(join(BIN, 'sequentiad'), [`-datadir=${dir}`], { stdio: 'ignore' })
const other = spawn(join(BIN, 'sequentiad'), [`-datadir=${dir2}`], { stdio: 'ignore' })
const cli = (...a) => execFileSync(join(BIN, 'sequentia-cli'), [`-datadir=${dir}`, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
const cli2 = (...a) => execFileSync(join(BIN, 'sequentia-cli'), [`-datadir=${dir2}`, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
const json = (...a) => JSON.parse(cli(...a))
const up = async (c) => { for (let i = 0; ; i++) { try { c('getblockchaininfo'); return } catch { if (i > 240) throw new Error('a node did not start'); await sleep(500) } } }
const until = async (cond, what, ms = 60_000) => { const end = Date.now() + ms; while (!(await cond())) { if (Date.now() > end) throw new Error('timed out: ' + what); await sleep(250) } }
const connect = async () => { cli('addnode', `127.0.0.1:${p2p2}`, 'onetry'); await until(() => JSON.parse(cli('getpeerinfo')).length > 0, 'the nodes connect') }
const synced = () => until(() => cli('getbestblockhash') === cli2('getbestblockhash'), 'the nodes agree on the tip')
let shim = null
async function cleanup () {
  try { if (shim) await shim.close() } catch {}
  for (const [c, p] of [[cli, () => node], [cli2, () => other], [pcli, () => parent]]) {
    try { c('stop') } catch { p().kill() }
    await new Promise((r) => p().exitCode !== null ? r() : p().once('exit', r))
  }
  if (!process.argv[2]) rmSync(dir, { recursive: true, force: true })
}

try {
  await up(cli); await up(cli2); await sleep(2000)
  await connect()
  cli('createwallet', 'bank')
  // One address for every payment and block: the node's wallet is not loaded again after a restart,
  // so it never puts the page's send back into the mempool itself (a wallet resubmits its own).
  const SINK = cli('getnewaddress', '')
  const mine = async (n = 1) => { cli('generatetoaddress', String(n), SINK); await synced() }
  await mine(101); cli('rescanblockchain')
  const policy = json('getsidechaininfo').pegged_asset
  const genesis = cli('getblockhash', '0')
  shim = await startEsploraShim({ rpc: { url: `http://127.0.0.1:${rpcport}/`, auth: 'drive:drive' }, port: await free() })

  const lwk = await import(pathToFileURL(join(root, 'pkg/lwk_wasm.js')).href)
  await lwk.default({ module_or_path: readFileSync(join(root, 'pkg/lwk_wasm_bg.wasm')) })
  const network = lwk.Network.regtestWithGenesis(new lwk.AssetId(policy), genesis)
  const asset = new lwk.AssetId(policy)
  const device = () => { const signer = new lwk.Signer(new lwk.Mnemonic(MNEMONIC), network); return { signer, wollet: new lwk.Wollet(network, signer.wpkhSlip77Descriptor()), client: new lwk.EsploraClient(network, shim.url, false, 1, false) } }
  const page = device(), dev2 = device()
  const me = page.wollet.address(undefined).address().toUnconfidential().toString()
  for (let i = 0; i < 4; i++) cli('-named', 'sendtoaddress', `address=${me}`, 'amount=5', 'fee_asset_label=bitcoin')
  await mine(1)

  // The page's own code, from the source chosen, in a context of its own with a clock the run moves.
  const html = source('index.html')
  const own = await import('data:text/javascript;base64,' + Buffer.from(source('own-txs.js')).toString('base64'))
  const has = (sig) => html.includes(sig)
  const fn = (sig) => { const i = html.indexOf(sig); if (i < 0) throw new Error('not in the page: ' + sig); return html.slice(i, html.indexOf('\n}\n', i) + 3) }
  let now = Date.now()
  const sb = { Map, Set, JSON, Math, Number, String, BigInt, Promise, console, Transaction: lwk.Transaction, Wollet: lwk.Wollet, wollet: page.wollet,
    reapplyUnseen: own.reapplyUnseen, heldInputs: own.heldInputs || (() => null), txInputs: own.txInputs || (() => null),
    doubleCounted: own.doubleCounted || (() => []), repostAnswer: own.repostAnswer, ESPLORA: shim.url,
    fetch: (u, o) => (String(u).startsWith('/congestion') ? Promise.reject(new Error('none')) : fetch(u, o)),
    Date: class extends Date { static now () { return now } }, renderHistory () {}, renderBalance () {},
    sync: async () => {}, feeInfo: null, _feeInfo: null, assetMeta: () => ({ ticker: 'tSEQ', precision: 8 }), waitReasons: () => ['waiting'] }
  vm.createContext(sb)
  const ringDecl = html.slice(html.indexOf('const _ownTxRing'), html.indexOf('\n', html.indexOf('const _ownTxRing')) + 1)
  // The send checks: this tree's (the verdicts, the chain, the re-post) or an earlier one's (the misses).
  const checks = has('function sendVerdict(')
    ? html.slice(html.indexOf('function sendVerdict('), html.indexOf('\n}\n', html.indexOf('async function checkInMempool(')) + 3)
    : fn('function leftMempool(') + fn('async function checkInMempool(')
  vm.runInContext('var _mempoolMiss = new Map(); var _sendVerdict = new Map(); var _rebuildNext = false; const MISS_GAP_MS = 60000;\n' + ringDecl +
    fn('function ownTx(') + fn('function noteOwnTx(') + fn('function forgetOwnTx(') + fn('function reapplyOwnTxs(') + checks + fn('async function whyWaiting(') +
    '\nthis.P = { noteOwnTx, reapplyOwnTxs, checkInMempool, whyWaiting, ring: () => _ownTxRing, rebuildNext: () => _rebuildNext, setRebuildNext: (v) => { _rebuildNext = v } };', sb)
  const P = sb.P
  // The sync's Sequentia scan, as the page has it: the update, the replay, then (this tree) the wallet
  // read again from empty when a coin is counted twice or a send was refused.
  const scanSteps = has('const twice = doubleCounted(wollet);')
  const fromEmpty = async () => { sb.wollet = new lwk.Wollet(network, page.signer.wpkhSlip77Descriptor()); const u = await page.client.fullScan(sb.wollet); if (u) sb.wollet.applyUpdate(u); P.reapplyOwnTxs() }
  const scan = async () => {
    const u = await page.client.fullScan(sb.wollet); if (u) sb.wollet.applyUpdate(u); P.reapplyOwnTxs()
    if (scanSteps) {
      if (sb.doubleCounted(sb.wollet).length) await fromEmpty()
      if (P.rebuildNext()) { P.setRebuildNext(false); await fromEmpty() }
    }
  }
  const tseqOf = (w) => { const b = w.balance().toJSON(); return BigInt(b[policy] ?? 0) }
  const fresh = async () => { const d = device(); const u = await d.client.fullScan(d.wollet); if (u) d.wollet.applyUpdate(u); return tseqOf(d.wollet) }
  // The page's order: the Send card and Speed up note a send first, then apply it in the queue.
  const noteThenApply = (pset) => { P.noteOwnTx(pset); try { sb.wollet.applyTransaction(pset.extractTx()) } catch {} }
  const pay = async (atoms, rate = 2000) => {
    const b = network.txBuilder().addExplicitRecipient(new lwk.Address(SINK), BigInt(atoms), asset).feeRate(rate)
    const fin = sb.wollet.finalize(page.signer.sign(b.finish(sb.wollet)))
    await page.client.broadcastTx(fin.extractTx())
    noteThenApply(fin)
    return fin.extractTx()
  }
  const inputsOf = (tx) => json('decoderawtransaction', tx.toString()).vin.map((v) => `${v.txid}:${v.vout}`)
  // Another device of the phrase, whose view is the one it scanned before the page's send, spends
  // `coins` at a high fee.
  const beat = async (coins, atoms, rate = 20000) => {
    const b = network.txBuilder().setWalletUtxos(coins.map((k) => new lwk.OutPoint(k))).addExplicitRecipient(new lwk.Address(SINK), BigInt(atoms), asset).feeRate(rate)
    const tx = dev2.wollet.finalize(dev2.signer.sign(b.finish(dev2.wollet))).extractTx()
    await dev2.client.broadcastTx(tx)
    return tx
  }
  const state = async (what, txid) => {
    const line = (await P.whyWaiting({ txid, fee: null }))[0]
    const inRing = P.ring().some((e) => new lwk.Transaction(e.hex).txid().toString() === txid)
    const t = tseqOf(sb.wollet), f = await fresh()
    console.log(`     ${what}: tSEQ ${t} (a fresh scan: ${f}), in the replay: ${inRing}, History: "${line}"`)
    return { line, inRing, tseq: t, fresh: f }
  }
  const twoMisses = async (txid) => { await P.checkInMempool(txid); now += 61_000; await P.checkInMempool(txid) }
  const restartExplorerNode = async () => {
    cli('stop'); await new Promise((r) => node.once('exit', r))
    // (No connection of its own: it must not hear the send again from the other node before the misses.)
    node = spawn(join(BIN, 'sequentiad'), [`-datadir=${dir}`, '-connect=0'], { stdio: 'ignore' }); await up(cli)
  }
  const syncDev2 = async () => { const u = await dev2.client.fullScan(dev2.wollet); if (u) dev2.wollet.applyUpdate(u) }
  const dropped = /no longer has it|will not confirm|Dropped|Refused|Replaced/

  await scan(); await syncDev2()
  console.log(`  the page's wallet holds ${tseqOf(sb.wollet)} tSEQ`)

  // x. Beaten before any scan returned it.
  if (CASES.includes('x')) {
  console.log('\n-- x. a send beaten by another spend of its coin before any scan returned it')
  const sx = await pay(100_000_000)
  const idx = sx.txid().toString()
  const bx = await beat([inputsOf(sx)[0]], 200_000_000)
  ok(!json('getrawmempool').includes(idx) && json('getrawmempool').includes(bx.txid().toString()), '  the other device\'s spend replaced it in the mempool')
  await mine(1)
  await state('before a scan', idx)
  await scan()
  const x1 = await state('after one scan', idx)
  await scan()
  const x2 = await state('after the next scan', idx)
  ok(!x1.inRing, '  out of the replay at the first scan: a block spent its coin by another transaction')
  ok(x1.tseq === x1.fresh, `  after one scan the wallet counts what a fresh scan does (${x1.tseq} = ${x1.fresh})`)
  ok(x2.tseq === x2.fresh, `  and after the next (${x2.tseq} = ${x2.fresh})`)
  ok(dropped.test(x1.line) && !/network no longer has it/.test(x1.line), '  History says it will not confirm, and why')

  }

  // z. The same through Speed up: a child that pays for the stuck send, both replaced.
  if (CASES.includes('z')) {
  console.log('\n-- z. a sped-up send beaten by another spend of its coin')
  await syncDev2()
  const sz = await pay(100_000_000)
  const idz = sz.txid().toString()
  const child = sb.wollet.finalize(page.signer.sign(sb.wollet.cpfpOf(new lwk.Txid(idz)).feeRate(4000).finish(sb.wollet)))
  await page.client.broadcastTx(child.extractTx())
  noteThenApply(child)
  const idc = child.extractTx().txid().toString()
  ok(json('getrawmempool').includes(idc), '  its speed-up child is in the mempool')
  const bz = await beat([inputsOf(sz)[0]], 150_000_000, 40000)
  ok(!json('getrawmempool').includes(idz) && !json('getrawmempool').includes(idc) && json('getrawmempool').includes(bz.txid().toString()), '  the other device\'s spend replaced both')
  await mine(1)
  await scan()
  const z1 = await state('after one scan', idz)
  const inRingC = P.ring().some((e) => new lwk.Transaction(e.hex).txid().toString() === idc)
  console.log(`     the child in the replay: ${inRingC}`)
  await scan(); await mine(1); await scan()
  const z2 = await state('after a block and two more scans', idz)
  ok(!z1.inRing && !inRingC, '  the send and its child leave the replay at the first scan')
  ok(z1.tseq === z1.fresh, `  after one scan the wallet counts what a fresh scan does (${z1.tseq} = ${z1.fresh})`)
  ok(z2.tseq === z2.fresh, `  and after a block and two more (${z2.tseq} = ${z2.fresh})`)

  }

  // y. The explorer's node loses its mempool while the other node holds the send.
  if (CASES.includes('y')) {
  console.log('\n-- y. the explorer\'s node loses its mempool; another node still holds the send')
  await scan()
  const sy = await pay(150_000_000)
  const idy = sy.txid().toString()
  await until(() => JSON.parse(cli2('getrawmempool')).includes(idy), 'the other node has the send')
  await restartExplorerNode()
  ok(!json('getrawmempool').includes(idy) && JSON.parse(cli2('getrawmempool')).includes(idy), '  the explorer\'s node restarted empty; the other node still holds the send')
  const y0 = await state('before a scan', idy)
  await scan()
  await state('after one scan', idy)
  await twoMisses(idy)
  const y1 = await state('after two misses a minute apart', idy)
  await scan()
  const y2 = await state('and the scan after', idy)
  ok(y1.inRing && y2.inRing, '  never forgotten: still in the replay')
  ok(json('getrawmempool').includes(idy), '  posted again: the explorer\'s node holds it again')
  ok(![y0, y1, y2].some((s) => dropped.test(s.line)), '  History never says it will not confirm')
  await connect()
  cli2('generatetoaddress', '1', SINK); await synced()
  const mined = json('getrawtransaction', idy, 'true')
  ok(mined.confirmations === 1, `  the other node mined it, once (${mined.confirmations} confirmation)`)
  await scan()
  const y3 = await state('after the block', idy)
  ok(y3.tseq === y3.fresh, `  the wallet counts what a fresh scan does (${y3.tseq} = ${y3.fresh})`)

  }

  // r. Refused when posted again: its coin was spent by another device while the explorer's node
  if (CASES.includes('r')) {
  //    had lost it, and the page has not scanned since.
  console.log('\n-- r. refused when posted again: its coin was spent elsewhere meanwhile')
  await scan(); await syncDev2()
  const sr = await pay(120_000_000)
  const idr = sr.txid().toString()
  await until(() => JSON.parse(cli2('getrawmempool')).includes(idr), 'the other node has the send')
  cli('disconnectnode', `127.0.0.1:${p2p2}`)
  await restartExplorerNode()
  const br = await beat([inputsOf(sr)[0]], 130_000_000)
  cli('generatetoaddress', '1', SINK)
  ok(json('getrawtransaction', br.txid().toString(), 'true').confirmations === 1, '  the other device\'s spend of its coin is in a block')
  await twoMisses(idr)
  const r1 = await state('after two misses a minute apart', idr)
  ok(!r1.inRing, '  posted again and refused (its input is spent): out of the replay')
  ok(/^Replaced: another transaction spent its coins/.test(r1.line), '  History says it was replaced, from the node\'s refusal')
  await scan()
  const r2 = await state('the scan after', idr)
  ok(r2.tseq === r2.fresh, `  the wallet counts what a fresh scan does (${r2.tseq} = ${r2.fresh})`)
  }
} catch (e) { failures++; console.log('FAIL (aborted): ' + (e?.stack ?? e)) }
finally { await cleanup() }
console.log(failures ? `\n${failures} failure(s)` : '\nall passed')
process.exit(failures ? 1 : 0)
