#!/usr/bin/env node
// A send that will never confirm leaves the wallet's sums (web wallet #884), on a private regtest
// chain, with the page's own code (index.html noteOwnTx, forgetOwnTx, reapplyOwnTxs, checkInMempool,
// whyWaiting; own-txs.js) and an explorer over the node that answers as the deployed one does
// (tooling/esplora-shim.mjs: /tx/<id>/status gives {"confirmed":false} for an id it does not know).
//
//  1. Beaten: the page sends; another device of the phrase spends the same coin first, and a block
//     takes that one. The page's send is out of its replay after the next scan.
//  2. Dropped: the page sends; the node restarts with an empty mempool. Nothing else spends its coin,
//     so only the misses tell: two misses a minute apart forget it, and the next scan gives its coin back.
// Each prints the History line and the wallet's tSEQ before, after one scan, and after two misses.
//
//   SEQUENTIA_BIN=/path/to/Sequentia/src node tooling/dropped-send-regtest.mjs [workdir]
//   PAGE_REF=origin/main runs the same steps with that commit's index.html and own-txs.js.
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
const source = (f) => REF ? execFileSync('git', ['-C', root, 'show', `${REF}:${f}`], { encoding: 'utf8' }) : readFileSync(join(root, f), 'utf8')
console.log(`the page's code: ${REF || 'this tree'}`)

const dir = process.argv[2] ? (mkdirSync(process.argv[2], { recursive: true }), process.argv[2]) : mkdtempSync(join(tmpdir(), 'dropped-send-'))
const free = () => new Promise((res) => { const s = createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)) }) })
const [p2p, rpcport, pp2p, prpc] = [await free(), await free(), await free(), await free()]
mkdirSync(join(dir, 'parent'), { recursive: true })
const parent = spawn(join(BIN, 'sequentiad'), [`-datadir=${join(dir, 'parent')}`, '-chain=regtest', `-port=${pp2p}`, `-rpcport=${prpc}`, '-listen=0', '-server',
  '-rpcuser=drive', '-rpcpassword=drive', '-disablewallet'], { stdio: 'ignore' })
const pcli = (...a) => execFileSync(join(BIN, 'sequentia-cli'), [`-datadir=${join(dir, 'parent')}`, '-chain=regtest', `-rpcport=${prpc}`, '-rpcuser=drive', '-rpcpassword=drive', ...a], { encoding: 'utf8' }).trim()
for (let i = 0; ; i++) { try { pcli('getblockcount'); break } catch { if (i > 240) throw new Error('the parent did not start'); await new Promise(r => setTimeout(r, 500)) } }
pcli('generatetodescriptor', '5', JSON.parse(pcli('getdescriptorinfo', 'raw(51)')).descriptor)
writeFileSync(join(dir, 'elements.conf'), ['chain=elementsregtest', '[elementsregtest]', 'server=1', 'listen=0', `port=${p2p}`, `rpcport=${rpcport}`,
  'rpcbind=127.0.0.1', 'rpcallowip=127.0.0.1', 'rpcuser=drive', 'rpcpassword=drive', 'initialfreecoins=2100000000000000', 'anyonecanspendaremine=1',
  'blindedaddresses=0', 'con_default_blinded_addresses=0', 'validatepegin=0', 'con_parent_chain_signblockscript=51', 'con_any_asset_fees=1',
  'par=1', 'txindex=1', 'fallbackfee=0.0001', 'maxtxfee=100', 'persistmempool=0',
  'con_bitcoin_anchor=1', 'validateanchor=1', 'mainchainrpchost=127.0.0.1', `mainchainrpcport=${prpc}`, 'mainchainrpcuser=drive', 'mainchainrpcpassword=drive',
  'parentgenesisblockhash=0f9188f13cb7b2c71f2a335e3a4fc328bf5beb436012afca590b1a11466e2206', 'anchorpollinterval=1', 'anchorminconf=1', ''].join('\n'))
let node = spawn(join(BIN, 'sequentiad'), [`-datadir=${dir}`], { stdio: 'ignore' })
const cli = (...a) => execFileSync(join(BIN, 'sequentia-cli'), [`-datadir=${dir}`, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
const json = (...a) => JSON.parse(cli(...a))
const up = async () => { for (let i = 0; ; i++) { try { cli('getblockchaininfo'); return } catch { if (i > 240) throw new Error('the node did not start'); await new Promise(r => setTimeout(r, 500)) } } }
let shim = null
async function cleanup () {
  try { if (shim) await shim.close() } catch {}
  try { cli('stop') } catch { node.kill() }
  await new Promise((r) => node.exitCode !== null ? r() : node.once('exit', r))
  try { pcli('stop') } catch { parent.kill() }
  await new Promise((r) => parent.exitCode !== null ? r() : parent.once('exit', r))
  if (!process.argv[2]) rmSync(dir, { recursive: true, force: true })
}

try {
  await up(); await new Promise(r => setTimeout(r, 2000))
  cli('createwallet', 'bank')
  const mine = (n) => cli('generatetoaddress', String(n), cli('getnewaddress'))
  mine(101); cli('rescanblockchain')
  const policy = json('getsidechaininfo').pegged_asset
  const genesis = cli('getblockhash', '0')
  shim = await startEsploraShim({ rpc: { url: `http://127.0.0.1:${rpcport}/`, auth: 'drive:drive' }, port: await free() })

  const lwk = await import(pathToFileURL(join(root, 'pkg/lwk_wasm.js')).href)
  await lwk.default({ module_or_path: readFileSync(join(root, 'pkg/lwk_wasm_bg.wasm')) })
  const network = lwk.Network.regtestWithGenesis(new lwk.AssetId(policy), genesis)
  const asset = new lwk.AssetId(policy)
  const device = () => { const signer = new lwk.Signer(new lwk.Mnemonic(MNEMONIC), network); return { signer, wollet: new lwk.Wollet(network, signer.wpkhSlip77Descriptor()), client: new lwk.EsploraClient(network, shim.url, false, 1, false) } }
  const page = device(), other = device()
  const me = page.wollet.address(undefined).address().toUnconfidential().toString()
  cli('-named', 'sendtoaddress', `address=${me}`, 'amount=5', 'fee_asset_label=bitcoin')
  cli('-named', 'sendtoaddress', `address=${me}`, 'amount=5', 'fee_asset_label=bitcoin')
  mine(1)

  // The page's own code, from the source chosen, in a context of its own with a clock the run moves.
  const html = source('index.html')
  const own = await import('data:text/javascript;base64,' + Buffer.from(source('own-txs.js')).toString('base64'))
  const fn = (sig) => { const i = html.indexOf(sig); if (i < 0) throw new Error('not in the page: ' + sig); return html.slice(i, html.indexOf('\n}\n', i) + 3) }
  let now = Date.now()
  const sb = { Map, Set, JSON, Math, Number, String, BigInt, Promise, console, Transaction: lwk.Transaction, wollet: page.wollet,
    reapplyUnseen: own.reapplyUnseen, heldInputs: own.heldInputs || (() => null), ESPLORA: shim.url,
    fetch: (u, o) => (String(u).startsWith('/congestion') ? Promise.reject(new Error('none')) : fetch(u, o)),
    Date: class extends Date { static now () { return now } }, renderHistory () {}, renderBalance () {}, sync: async () => {},
    feeInfo: null, _feeInfo: null, assetMeta: () => ({ ticker: 'tSEQ', precision: 8 }), waitReasons: () => ['waiting'] }
  vm.createContext(sb)
  const ring = html.slice(html.indexOf('const _ownTxRing'), html.indexOf('\n', html.indexOf('const _ownTxRing')) + 1)
  vm.runInContext('var _mempoolMiss = new Map(); const MISS_GAP_MS = 60000;\n' + ring + fn('function ownTx(') + fn('function noteOwnTx(') +
    fn('function forgetOwnTx(') + fn('function reapplyOwnTxs(') + fn('function leftMempool(') + fn('async function checkInMempool(') +
    fn('async function whyWaiting(') + '\nthis.P = { noteOwnTx, reapplyOwnTxs, checkInMempool, whyWaiting, ring: () => _ownTxRing };', sb)
  const P = sb.P
  const scan = async (d = page) => { const u = await d.client.fullScan(d.wollet); if (u) d.wollet.applyUpdate(u); if (d === page) P.reapplyOwnTxs() }
  const tseq = () => { const b = page.wollet.balance().toJSON(); return BigInt(b[policy] ?? 0) }
  const send = async (d, atoms, utxos = null) => {
    let b = d.wollet && network.txBuilder()
    if (utxos) b = b.setWalletUtxos(utxos)
    b = b.addExplicitRecipient(new lwk.Address(cli('getnewaddress')), BigInt(atoms), asset).feeRate(utxos ? 9000 : 2000)
    const tx = d.wollet.finalize(d.signer.sign(b.finish(d.wollet))).extractTx()
    await d.client.broadcastTx(tx)
    return tx
  }
  const state = async (what, txid) => {
    const line = (await P.whyWaiting({ txid, fee: null }))[0]
    const inRing = P.ring().some((e) => new lwk.Transaction(e.hex).txid().toString() === txid)
    console.log(`     ${what}: tSEQ ${tseq()}, in the replay: ${inRing}, History: "${line}"`)
    return { line, inRing, tseq: tseq() }
  }
  const twoMisses = async (txid) => { await P.checkInMempool(txid); now += 61_000; await P.checkInMempool(txid) }

  await scan(); await scan(other)
  const start = tseq()
  console.log(`  the page's wallet holds ${start} tSEQ`)

  // 1. Beaten by another device's spend of the same coin.
  console.log('\n-- 1. a send beaten by another spend of its coin')
  const s1 = await send(page, 100_000_000)
  page.wollet.applyTransaction(s1); P.noteOwnTx(s1)
  const id1 = s1.txid().toString()
  const coin = (() => { const t = page.wollet.transactions().find((x) => x.txid().toString() === id1); return t.inputs().map((i) => i.get()).filter(Boolean)[0].outpoint() })()
  // The other device has not heard of the page's send: its view is the one scanned before it.
  const s2 = await send(other, 200_000_000, [new lwk.OutPoint(`${coin.txid().toString()}:${coin.vout()}`)])
  ok(!json('getrawmempool').includes(id1) && json('getrawmempool').includes(s2.txid().toString()), '  the other device\'s spend replaced it in the mempool')
  mine(1)
  const b1 = await state('before a scan', id1)
  await scan()
  const a1 = await state('after one scan', id1)
  await twoMisses(id1)
  const m1 = await state('after two misses', id1)
  await scan()
  const e1 = await state('and the scan after', id1)
  ok(!a1.inRing, '  out of the replay at the first scan: a block spent its coin by another transaction')
  ok(/no longer has it|will not confirm/.test(m1.line), '  History says it will not confirm, after two misses')
  const fee2 = BigInt(s2.fee(asset))
  ok(e1.tseq === start - 200_000_000n - fee2, `  the wallet counts the other device's spend, not the page's (${e1.tseq} = ${start} - 200000000 - ${fee2})`)

  // 2. Dropped: the node restarts with an empty mempool.
  console.log('\n-- 2. a send that leaves the mempool')
  await scan()
  const before2 = tseq()
  const s3 = await send(page, 150_000_000)
  page.wollet.applyTransaction(s3); P.noteOwnTx(s3)
  const id3 = s3.txid().toString()
  cli('stop'); await new Promise((r) => node.once('exit', r))
  node = spawn(join(BIN, 'sequentiad'), [`-datadir=${dir}`], { stdio: 'ignore' }); await up()
  ok(!json('getrawmempool').includes(id3), '  restarted with an empty mempool: the send is gone')
  const b3 = await state('before a scan', id3)
  await scan()
  const a3 = await state('after one scan', id3)
  await twoMisses(id3)
  const m3 = await state('after two misses', id3)
  await scan()
  const e3 = await state('and the scan after', id3)
  ok(a3.inRing && a3.tseq < before2, '  one scan cannot tell: it is still counted, as sent')
  ok(!m3.inRing, '  two misses a minute apart: out of the replay')
  ok(e3.tseq === before2, `  the scan after gives its coins back (${e3.tseq} = ${before2})`)
  void b1; void b3
} catch (e) { failures++; console.log('FAIL (aborted): ' + (e?.stack ?? e)) }
finally { await cleanup() }
console.log(failures ? `\n${failures} failure(s)` : '\nall passed')
process.exit(failures ? 1 : 0)
