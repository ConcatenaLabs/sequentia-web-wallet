#!/usr/bin/env node
// Only a block, or another transaction that spends one of its coins, ends a send of the wallet
// (web wallet #884, #885). On a private regtest chain, with the page's own code (index.html
// noteOwnTx, forgetOwnTx, reapplyOwnTxs, the send checks from `_mempoolMiss` to checkInMempool,
// whyWaiting, and the sync's checks after a scan; own-txs.js) in the page's own order: the Send card
// and Speed up note a send before they apply it. Two nodes: E, the explorer's node (behind
// tooling/esplora-shim.mjs, which answers as the deployed explorer does, and a proxy that counts
// posts, can answer 404 for chosen ids as an index rebuilding does, and can answer a post as another
// node's policy would), and O, another node. Each case has a wallet of its own; a payee wallet shows
// what was paid. At every step it prints the History line, whether the send is in the replay, its
// verdict, and the wallet's tSEQ against a fresh scan of the phrase.
//
//  I. The coins a transaction spends, read from its bytes (txInputs), against the node's decode, for
//     a transaction with an issuance on its first input and two more inputs after it.
//  x. Beaten before any scan: another device's spend of the same coin is mined; the send leaves at
//     the first scan, named, and is never applied over the transaction that beat it.
//  z. The same through Speed up: the send and its child leave together.
//  y. E loses its mempool while O holds the send: posted again, taken; never said over; mined once.
//  r. E lost the send, and a block at E holds another device's spend of its coin: the explorer names
//     that spender; the send is said replaced by it.
//  Q. The same with the spender only in E's mempool: "being replaced by" it, nothing forgotten and
//     nothing posted, until a block holds it.
//  M. E loses a send and its PARENT (sent before a reload, so not in the replay); the post is
//     answered "missing or spent": nothing ends, O mines both, the payee is paid once.
//  S. The explorer's index lags behind a block: 404 for twelve sends, one of them in a block with
//     every output spent: none is said replaced, and each costs a few posts, not one a minute.
//  F. E restarts with a raised fee floor while O holds the send: refused for its fee there; nothing
//     ends, nothing is freed, History never says to send again; O mines it, the balance is right.
//  P. E's answers "mempool min fee not met" and "too-long-mempool-chain" (one node's policy, given
//     by the proxy) while O holds the send: the same.
//
//   SEQUENTIA_BIN=/path/to/Sequentia/src node tooling/dropped-send-regtest.mjs [workdir]
//   PAGE_REF=<commit> runs the cases with that commit's index.html and own-txs.js.
//   CASES=IxzyrQMSFPVDLGEKRfRsRlRj (the default) or any of them, in that order.
//
// Needs pkg/ (the lwk_wasm build). Stops its nodes and removes the work directory it made.
import { readFileSync, mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs'
import { join, dirname, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { spawn, execFileSync } from 'node:child_process'
import { createServer } from 'node:net'
import http from 'node:http'
import vm from 'node:vm'
import { startEsploraShim } from './esplora-shim.mjs'

const BIN = process.env.SEQUENTIA_BIN
if (!BIN) { console.log('skipped: set SEQUENTIA_BIN'); process.exit(0) }
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
let failures = 0
const ok = (cond, what) => { console.log((cond ? 'ok   ' : 'FAIL ') + what); if (!cond) failures++ }
const note = (s) => console.log('     ' + s)
const REF = process.env.PAGE_REF || null
const CASES = process.env.CASES || 'IxzyrQMSFPVDLGEKRfRsRlRj'
const source = (f) => REF ? execFileSync('git', ['-C', root, 'show', `${REF}:${f}`], { encoding: 'utf8' }) : readFileSync(join(root, f), 'utf8')
// The modules (the trade engine, the FILL's status, the staking module) from the same commit as the page.
let modRoot = root
console.log(`the page's code: ${REF || 'this tree'}; cases ${CASES}`)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const dir = process.argv[2] ? (mkdirSync(process.argv[2], { recursive: true }), process.argv[2]) : mkdtempSync(join(tmpdir(), 'dropped-send-'))
const free = () => new Promise((res) => { const s = createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)) }) })
if (REF) { modRoot = join(dir, 'src-' + REF.replace(/[^0-9a-z]/gi, '')); mkdirSync(modRoot, { recursive: true }); execFileSync('sh', ['-c', `git -C '${root}' archive '${REF}' | tar -x -C '${modRoot}'`]) }
const [ep2p, erpc, pp2p, prpc, op2p, orpc, proxyPort] = [await free(), await free(), await free(), await free(), await free(), await free(), await free()]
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
// E restarted with an empty mempool and no connection of its own (it must not hear a send again
// from O before the misses), with settings of its own. Its wallet is not loaded again, so it never
// puts a send back into its mempool itself.
const restartE = async (extra = []) => {
  ecli('stop'); await new Promise((r) => enode.once('exit', r))
  enode = spawn(join(BIN, 'sequentiad'), [`-datadir=${dir}`, '-connect=0', ...extra], { stdio: 'ignore' }); await up(ecli)
}
let shim = null, proxy = null
async function cleanup () {
  try { if (proxy) await new Promise((r) => proxy.close(r)) } catch {}
  try { if (shim) await shim.close() } catch {}
  for (const [c, p] of [[ecli, () => enode], [ocli, () => onode], [pcli, () => parent]]) {
    try { c('stop') } catch { p().kill() }
    await new Promise((r) => p().exitCode !== null ? r() : p().once('exit', r))
  }
  if (!process.argv[2]) rmSync(dir, { recursive: true, force: true })
}

try {
  await up(ecli); await up(ocli); await sleep(1500)
  await connect()
  ecli('createwallet', 'bank')
  const SINK = ecli('getnewaddress', '')
  // O mines to an address of its own: a block O makes then never equals one E made (and invalidated).
  const SINK_O = ecli('getnewaddress', '')
  const mine = async (n = 1) => { ecli('generatetoaddress', String(n), SINK); await synced() }
  await mine(101); ecli('rescanblockchain')
  const policy = ej('getsidechaininfo').pegged_asset
  const genesis = ecli('getblockhash', '0')
  const shimPort = await free()
  shim = await startEsploraShim({ rpc: { url: `http://127.0.0.1:${erpc}/`, auth: 'drive:drive' }, port: shimPort })
  // The proxy the page and the kit read through.
  const P = { lag: new Set(), answer: new Map(), posts: [], outspend: new Map(), clock: () => Date.now() }
  proxy = http.createServer((req, res) => {
    const chunks = []
    req.on('data', (c) => chunks.push(c))
    req.on('end', () => {
      const body = Buffer.concat(chunks), path = req.url
      const m = path.match(/^\/tx\/([0-9a-f]{64})$/)
      if (req.method === 'GET' && m && P.lag.has(m[1])) { res.writeHead(404); return res.end('Transaction not found') }
      // An outspend answered as the proxy is told (an explorer that lies or fails).
      if (req.method === 'GET' && P.outspend.has(path)) { const [st, b] = P.outspend.get(path); res.writeHead(st); return res.end(b) }
      if (req.method === 'POST' && path === '/tx') {
        const hex = body.toString().trim()
        let id = null; try { id = new lwk.Transaction(hex).txid().toString() } catch {}
        P.posts.push({ hex, id, at: P.clock() })
        if (P.answer.has(hex)) { const [st, text] = P.answer.get(hex); P.posts.at(-1).answer = st + ' ' + text; res.writeHead(st); return res.end(text) }
      }
      const up2 = http.request({ host: '127.0.0.1', port: shimPort, path, method: req.method, headers: { 'content-type': req.headers['content-type'] || 'text/plain' } }, (r) => {
        const out = []; r.on('data', (c) => out.push(c)); r.on('end', () => { const b = Buffer.concat(out); if (req.method === 'POST' && path === '/tx') P.posts.at(-1).answer = r.statusCode + ' ' + b.toString().slice(0, 160); res.writeHead(r.statusCode, r.headers); res.end(b) })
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
  const has = (sig) => html.includes(sig)
  const fn = (sig) => { const i = html.indexOf(sig); if (i < 0) throw new Error('not in the page: ' + sig); return html.slice(i, html.indexOf('\n}\n', i) + 3) }
  const ringDecl = html.slice(html.indexOf('const _ownTxRing'), html.indexOf('\n', html.indexOf('const _ownTxRing')) + 1)
  // The send checks, from `_mempoolMiss` to the end of checkInMempool, as the page has them.
  const checks = html.slice(html.indexOf('const _mempoolMiss = new Map();'), html.indexOf('\n}\n', html.indexOf('async function checkInMempool(')) + 3)
  const tseqOf = (w) => BigInt(w.balance().toJSON()[policy] ?? 0)
  const wallet = (phrase) => { const signer = new lwk.Signer(new lwk.Mnemonic(phrase), network); return { signer, wollet: new lwk.Wollet(network, signer.wpkhSlip77Descriptor()), client: new lwk.EsploraClient(network, URL_, false, 4, false) } }
  const fresh = async (phrase) => { const d = wallet(phrase); const u = await d.client.fullScan(d.wollet); if (u) d.wollet.applyUpdate(u); return tseqOf(d.wollet) }
  const PAYEE = 'zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo wrong'
  const payeeAddr = wallet(PAYEE).wollet.address(0).address().toUnconfidential().toString()
  const received = () => fresh(PAYEE)
  let now = Date.now()
  P.clock = () => now
  // One page: a context of its own (a reload is a new page), the page's functions, the sync's checks.
  const twiceAfterUpdate = has('const twice = update ? doubleCounted(wollet)')
  const page = (phrase) => {
    const d = wallet(phrase)
    const sb = { Map, Set, JSON, Math, Number, String, BigInt, Promise, console: { log () {}, warn () {}, info () {} }, Transaction: lwk.Transaction, Wollet: lwk.Wollet, wollet: d.wollet,
      reapplyUnseen: own.reapplyUnseen, heldInputs: own.heldInputs || (() => null), txInputs: own.txInputs || (() => null), btcTxInputs: own.btcTxInputs, doubleCounted: own.doubleCounted || (() => []),
      repostAnswer: own.repostAnswer, spentElsewhere: own.spentElsewhere, walletInputs: own.walletInputs, inBlockNow: own.inBlockNow, ENDED_KEEP_BLOCKS: own.ENDED_KEEP_BLOCKS, ESPLORA: URL_,
      queued: async (n, f) => f(), network, signer: d.signer, client: d.client, idbPut: async () => { await sleep(20) }, wolletKey: () => 'w', _cacheRestored: true, _cachePersisted: true,
      fetch: (u, o) => (String(u).startsWith('/congestion') ? Promise.reject(new Error('none')) : fetch(String(u).startsWith('/api/') ? URL_ + String(u).slice(4) : u, o)),
      Date: class extends Date { static now () { return now } }, renderHistory () {}, renderBalance () {},
      sync: async () => {}, feeInfo: null, _feeInfo: null, assetMeta: () => ({ ticker: 'tSEQ', precision: 8 }), waitReasons: () => ['waiting'] }
    vm.createContext(sb)
    vm.runInContext('var _sendVerdict = new Map(); var _rebuildNext = false;\n' + ringDecl + fn('function ownTx(') + fn('function noteOwnTx(') + fn('function forgetOwnTx(') +
      fn('function reapplyOwnTxs(') + checks + fn('async function whyWaiting(') + (has('async function rebuildFromEmpty(') ? fn('async function rebuildFromEmpty(') : '') +
      '\nthis.P = { noteOwnTx, reapplyOwnTxs, checkInMempool, whyWaiting, sendVerdict: typeof sendVerdict === \'function\' ? sendVerdict : () => null, ring: () => _ownTxRing, rebuildNext: () => _rebuildNext, setRebuildNext: (v) => { _rebuildNext = v },' +
      ' ownTxChain: typeof ownTxChain === \'function\' ? ownTxChain : () => [], rebuildFromEmpty: typeof rebuildFromEmpty === \'function\' ? rebuildFromEmpty : null };', sb)
    const pg = { d, sb, P: sb.P, phrase, rebuilds: 0 }
    pg.fromEmpty = async () => { pg.rebuilds++; const w = new lwk.Wollet(network, d.signer.wpkhSlip77Descriptor()); const u = await d.client.fullScan(w); if (u) w.applyUpdate(u); sb.wollet = w; pg.P.reapplyOwnTxs() }
    // index.html _syncImpl: the update, the replay, then the read from empty when a coin is counted twice.
    pg.scan = async () => {
      const u = await d.client.fullScan(sb.wollet); if (u) sb.wollet.applyUpdate(u); pg.P.reapplyOwnTxs()
      if (pg.P.rebuildNext()) { pg.P.setRebuildNext(false); await pg.fromEmpty() }
      const twice = (!twiceAfterUpdate || u) ? sb.doubleCounted(sb.wollet) : []
      if (twice.length) await pg.fromEmpty()
    }
    pg.tseq = () => tseqOf(sb.wollet)
    pg.held = (id) => { try { return sb.wollet.transactions().some((t) => t.txid().toString() === id) } catch { return false } }
    pg.noteThenApply = (pset) => { pg.P.noteOwnTx(pset); try { sb.wollet.applyTransaction(pset.extractTx()) } catch {} }
    pg.build = (atoms, { rate = 2000, to = payeeAddr, coins = null } = {}) => {
      let b = network.txBuilder()
      if (coins) b = b.setWalletUtxos(coins.map((k) => new lwk.OutPoint(k)))
      b = b.addExplicitRecipient(new lwk.Address(to), BigInt(atoms), asset).feeRate(rate)
      return sb.wollet.finalize(d.signer.sign(b.finish(sb.wollet)))
    }
    pg.pay = async (atoms, opt) => { const fin = pg.build(atoms, opt); await d.client.broadcastTx(fin.extractTx()); pg.noteThenApply(fin); return fin.extractTx() }
    pg.inRing = (id) => pg.P.ring().some((e) => new lwk.Transaction(e.hex).txid().toString() === id)
    pg.state = async (what, id) => {
      const line = (await pg.P.whyWaiting({ txid: id, fee: null }))[0]
      const v = pg.P.sendVerdict(id)
      const f = await fresh(phrase)
      note(`${what}: tSEQ ${pg.tseq()} (fresh scan ${f}${pg.tseq() === f ? ', equal' : ', DIFFERENT'}), in the replay: ${pg.inRing(id)}, verdict: ${v ? JSON.stringify(v) : 'none'}, History: "${line}"`)
      return { line, v, tseq: pg.tseq(), fresh: f, inRing: pg.inRing(id) }
    }
    pg.twoMisses = async (id) => { await pg.P.checkInMempool(id); now += 61_000; await pg.P.checkInMempool(id) }
    pg.addr = (i) => d.wollet.address(i).address().toUnconfidential().toString()
    return pg
  }
  // Another device of the same phrase, whose view is the one it scanned last, spends `coins`.
  const device = async (phrase) => { const d = wallet(phrase); const u = await d.client.fullScan(d.wollet); if (u) d.wollet.applyUpdate(u); return d }
  const beat = async (d, coins, atoms, rate = 20000) => {
    const b = network.txBuilder().setWalletUtxos(coins.map((k) => new lwk.OutPoint(k))).addExplicitRecipient(new lwk.Address(SINK), BigInt(atoms), asset).feeRate(rate)
    const tx = d.wollet.finalize(d.signer.sign(b.finish(d.wollet))).extractTx()
    await d.client.broadcastTx(tx)
    return tx
  }
  const resetE = async () => { await restartE(); await connect(); await synced() }
  const inputsOf = (tx) => ej('decoderawtransaction', tx.toString()).vin.map((v) => `${v.txid}:${v.vout}`)
  const over = /no longer has it|will not confirm|Dropped|Refused|Replaced|spendable again|send the payment again/i
  const PH = {
    x: 'legal winner thank year wave sausage worth useful legal winner thank yellow',
    z: 'letter advice cage absurd amount doctor acoustic avoid letter advice cage above',
    y: 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about',
    r: 'exist carry drive collect lend cereal occur much tiger just involve mean',
    Q: 'scheme spot photo card baby mountain device kick cradle pact join borrow',
    M: 'cat swing flag economy stadium alone churn speed unique patch report train',
    S: 'ozone drill grab fiber curtain grace pudding thank cruise elder eight picnic',
    F: 'vessel ladder alter error federal sibling chat ability sun glass valve picture',
    P: 'void come effort suffer camp survey warrior heavy shoot primary clutch crush open amazing screen patrol group space point ten exist slush involve unfold',
    V: 'gravity machine north sort system female filter attitude volume fold club stay feature office ecology stable narrow fog',
    D: 'hamster diagram private dutch cause delay private meat slide toddler razor book happy fancy gospel tennis maple dilemma loan word shrug inflict delay length',
    L: 'panda eyebrow bullet gorilla call smoke muffin taste mesh discover soft ostrich alcohol speed nation flash devote level hobby quick inner drive ghost inside',
    G: 'scissors invite lock maple supreme raw rapid void congress muscle digital elegant little brisk hair mango congress clump',
    E: 'beyond stage sleep clip because twist token leaf atom beauty genius food business side grid unable middle armed observe pair crouch tonight away coconut',
    K: 'zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo when',
    Rf: 'all hour make first leader extend hole alien behind guard gospel lava path output census museum junior mass reopen famous sing advance salt reform',
    Rs: 'jelly better achieve collect unaware mountain thought cargo oxygen act hood bridge',
    Rl: 'dignity pass list indicate nasty swamp pool script soccer toe leaf photo multiply desk host tomato cradle drill spread actor shine dismiss champion exotic',
    Rj: 'afford alter spike radar gate glance object seek swamp infant panel yellow',
  }

  // ---------------------------------------------------------------------------------------------
  if (CASES.includes('I')) {
    console.log('\n-- I. the coins a transaction spends, with an issuance on its first input and two more after it')
    // Three coins of the node's wallet, so that two inputs follow the one with the issuance.
    {
      const coins0 = ej('listunspent', '0')
      const big = coins0.filter((u) => u.asset === policy).sort((p, q) => q.amount - p.amount)[0]
      if (!big) throw new Error('the node\'s wallet shows no coin: ' + JSON.stringify(coins0.slice(0, 3)) + ' balance ' + ecli('getbalance'))
      const outs = [0, 1, 2].map(() => ({ [ecli('getnewaddress', '')]: 1 }))
      outs.push({ [ecli('getnewaddress', '')]: Number((big.amount - 3 - 0.001).toFixed(8)) }, { fee: 0.001 })
      const split = ej('signrawtransactionwithwallet', ecli('createrawtransaction', JSON.stringify([{ txid: big.txid, vout: big.vout }]), JSON.stringify(outs))).hex
      ecli('sendrawtransaction', split)
    }
    await mine(1)
    const us = ej('listunspent').filter((u) => u.asset === policy).slice(0, 3)
    if (us.length < 3) throw new Error('the node\'s wallet has not three coins: ' + JSON.stringify(ej('listunspent').map((u) => [u.asset.slice(0, 6), u.amount, u.confirmations])) + ' policy ' + policy.slice(0, 6))
    const sum = us.reduce((a, u) => a + u.amount, 0)
    let raw = ecli('createrawtransaction', JSON.stringify(us.map((u) => ({ txid: u.txid, vout: u.vout }))), JSON.stringify([{ [SINK]: Number((sum - 0.001).toFixed(8)) }, { fee: 0.001 }]))
    note(`the coins: ${us.length}`)
    const iss = JSON.parse(ecli('rawissueasset', raw, JSON.stringify([{ asset_amount: 1, asset_address: SINK, token_amount: 1, token_address: SINK, blind: false }])))
    raw = iss[0].hex
    const signed = ej('signrawtransactionwithwallet', raw).hex
    const vin = ej('decoderawtransaction', signed).vin.map((v) => `${v.txid}:${v.vout}`)
    const got = own.txInputs ? own.txInputs(signed) : null
    note(`the node decodes ${vin.length} inputs (the first with an issuance): ${vin.map((k) => k.slice(0, 8) + '…' + k.split(':')[1]).join(', ')}`)
    note(`txInputs reads: ${got ? got.map((k) => k.slice(0, 8) + '…' + k.split(':')[1]).join(', ') : got}`)
    ok(JSON.stringify(got) === JSON.stringify(vin), '  txInputs equals the node\'s decode, inputs after the issuance included')
    writeFileSync(join(dir, 'issuance-tx.hex'), signed)
  }

  // Every case's wallet is funded now, after the node's own coins served case I: E's wallet is not loaded again after a restart.
  const fund = (phrase, amounts) => { const w = wallet(phrase); amounts.forEach((a, i) => ecli('-named', 'sendtoaddress', `address=${w.wollet.address(i % 5).address().toUnconfidential().toString()}`, `amount=${a}`, 'fee_asset_label=bitcoin')) }
  const FUNDS = { x: [5, 5], z: [5, 5], y: [5], r: [5], Q: [5], M: [20], S: Array(12).fill(2), F: [5, 5, 5, 30], P: [5, 5],
    V: [20], D: [20], L: [5, 5, 5], G: [5], E: [5], K: [5], Rf: [5], Rs: [5], Rl: [5], Rj: [5] }
  // (A block every few cases: the node's wallet chains at most 25 sends on unconfirmed change.)
  let funded = 0
  for (const c of Object.keys(FUNDS)) if (CASES.includes(c)) { fund(PH[c], FUNDS[c]); funded += FUNDS[c].length; if (funded >= 10) { await mine(1); funded = 0 } }
  await mine(1)

  // ---------------------------------------------------------------------------------------------
  if (CASES.includes('x')) {
    console.log('\n-- x. a send beaten by another device\'s spend of its coin before any scan returned it')
    const pg = page(PH.x); await pg.scan()
    const dev = await device(PH.x)
    const s = await pg.pay(100_000_000)
    const id = s.txid().toString()
    const b = await beat(dev, [inputsOf(s)[0]], 200_000_000)
    ok(!ej('getrawmempool').includes(id) && ej('getrawmempool').includes(b.txid().toString()), '  the other device\'s spend replaced it')
    await mine(1)
    await pg.scan(); const x1 = await pg.state('after one scan', id)
    await pg.scan(); const x2 = await pg.state('after the next scan', id)
    ok(!x1.inRing && x1.v && x1.v.by === b.txid().toString(), '  out of the replay at the first scan, the spender named')
    ok(x1.tseq === x1.fresh && x2.tseq === x2.fresh, '  the wallet counts what a fresh scan does after each scan')
    ok(/^Replaced by /.test(x1.line), '  History: "Replaced by …"')
  }

  // ---------------------------------------------------------------------------------------------
  if (CASES.includes('z')) {
    console.log('\n-- z. a sped-up send beaten by another device\'s spend of its coin')
    const pg = page(PH.z); await pg.scan()
    const dev = await device(PH.z)
    const s = await pg.pay(100_000_000)
    const id = s.txid().toString()
    const child = pg.sb.wollet.finalize(pg.d.signer.sign(pg.sb.wollet.cpfpOf(new lwk.Txid(id)).feeRate(4000).finish(pg.sb.wollet)))
    await pg.d.client.broadcastTx(child.extractTx()); pg.noteThenApply(child)
    const cid = child.extractTx().txid().toString()
    const b = await beat(dev, [inputsOf(s)[0]], 150_000_000, 40000)
    ok(!ej('getrawmempool').includes(id) && !ej('getrawmempool').includes(cid), '  the other device\'s spend replaced both')
    await mine(1)
    await pg.scan(); const z1 = await pg.state('after one scan', id)
    const c1 = await pg.state('its child', cid)
    await pg.scan(); await mine(1); await pg.scan(); const z2 = await pg.state('after a block and two more scans', id)
    ok(!z1.inRing && !c1.inRing, '  the send and its child leave the replay at the first scan')
    ok(z1.v && z1.v.by === b.txid().toString() && c1.v && c1.v.kind === 'parent', '  each in its own words: replaced by the spender; its child, by its parent')
    ok(z1.tseq === z1.fresh && z2.tseq === z2.fresh, '  the wallet counts what a fresh scan does after each scan')
  }

  // ---------------------------------------------------------------------------------------------
  if (CASES.includes('y')) {
    console.log('\n-- y. E loses its mempool; O still holds the send')
    await resetE()
    const pg = page(PH.y); await pg.scan()
    const paid0 = await received()
    const s = await pg.pay(150_000_000)
    const id = s.txid().toString()
    await until(() => oj('getrawmempool').includes(id), 'O has the send')
    await disconnect(); await restartE()
    ok(!ej('getrawmempool').includes(id) && oj('getrawmempool').includes(id), '  E restarted empty; O holds the send')
    await pg.scan(); const y0 = await pg.state('after one scan', id)
    await pg.twoMisses(id); const y1 = await pg.state('after two misses a minute apart', id)
    ok(y1.inRing && ej('getrawmempool').includes(id), '  posted again and taken: still in the replay, back at E')
    await connect()
    ocli('generatetoaddress', '1', SINK); await synced()
    await pg.scan(); const y2 = await pg.state('after O\'s block', id)
    ok(![y0, y1, y2].some((x) => x.v || over.test(x.line)), '  History never says it is over')
    ok(ej('getrawtransaction', id, 'true').confirmations === 1 && (await received()) - paid0 === 150_000_000n, '  mined once; the payee paid once')
    ok(y2.tseq === y2.fresh, '  the wallet counts what a fresh scan does')
  }

  // ---------------------------------------------------------------------------------------------
  for (const c of ['r', 'Q']) {
    if (!CASES.includes(c)) continue
    const inBlock = c === 'r'
    console.log(`\n-- ${c}. E lost the send; another device's spend of its coin is ${inBlock ? 'in a block' : 'in E\'s mempool only'}`)
    await resetE()
    const pg = page(PH[c]); await pg.scan()
    const dev = await device(PH[c])
    const s = await pg.pay(120_000_000)
    const id = s.txid().toString()
    await until(() => oj('getrawmempool').includes(id), 'O has the send')
    await disconnect(); await restartE()
    const b = await beat(dev, [inputsOf(s)[0]], 130_000_000)
    const bid = b.txid().toString()
    if (inBlock) ecli('generatetoaddress', '1', SINK)
    const posts0 = P.posts.length
    await pg.twoMisses(id)
    const q1 = await pg.state('after two misses a minute apart', id)
    if (inBlock) ok(P.posts.length === posts0, '  not posted again: a block holds another transaction spending its coin')
    else ok(P.posts.slice(posts0).every((q) => q.id === id) && P.posts.length > posts0 && !ej('getrawmempool').includes(id), `  posted again on the back-off (${P.posts.length - posts0}), refused by E, which holds the spender: parked`)
    if (inBlock) {
      ok(!q1.inRing && q1.v && q1.v.kind === 'beaten' && q1.v.by === bid, '  a block holds the spender: out of the replay, the spender named')
      ok(q1.line.startsWith('Replaced by ' + bid.slice(0, 8)), '  History: "Replaced by <the spender>"')
    } else {
      ok(q1.inRing && !q1.v, '  the spender is not in a block: nothing forgotten, no verdict')
      ok(q1.line.startsWith('Being replaced by ' + bid.slice(0, 8)), '  History: "Being replaced by <the spender>"')
      // A scan now holds the spender, in no block: parked, never final, never "will not confirm".
      await pg.scan(); const qs = await pg.state('after a scan that holds the spender (in no block)', id)
      ok(qs.inRing && !qs.v && !/will not confirm/.test(qs.line), '  the scan parks it: no verdict while the spender is in no block')
      ok(qs.tseq === qs.fresh, '  and counts nothing twice (equal to a fresh scan)')
      ecli('generatetoaddress', '1', SINK)
      now += 61_000; await pg.P.checkInMempool(id)
      const q2 = await pg.state('after a block holds the spender', id)
      ok(!q2.inRing && q2.v && q2.v.by === bid, '  now out of the replay, the spender named')
    }
    await pg.scan(); const q3 = await pg.state('the scan after', id)
    ok(q3.tseq === q3.fresh, '  the wallet counts what a fresh scan does')
  }

  // ---------------------------------------------------------------------------------------------
  if (CASES.includes('M')) {
    console.log('\n-- M. E loses a send and its parent; the parent is not in the replay (sent before a reload)')
    await resetE()
    const pg0 = page(PH.M); await pg0.scan()
    const paid0 = await received()
    const p = await pg0.pay(100_000_000)
    const pid = p.txid().toString()
    const pg = page(PH.M); await pg.scan()   // the reload: a new page, its replay empty
    const c = await pg.pay(200_000_000)
    const cid = c.txid().toString()
    note(`the send spends ${inputsOf(c).map((k) => k.slice(0, 8) + '…' + k.split(':')[1]).join(', ')} (its parent is ${pid.slice(0, 8)}…)`)
    await until(() => oj('getrawmempool').includes(pid) && oj('getrawmempool').includes(cid), 'O has both')
    await disconnect(); await restartE()
    ok(!ej('getrawmempool').includes(cid) && oj('getrawmempool').includes(cid) && oj('getrawmempool').includes(pid), '  E restarted empty; O holds the parent and the send')
    await pg.scan(); const m0 = await pg.state('after one scan (the page counts the replay\'s view)', cid)
    await pg.twoMisses(cid)
    note('the post: ' + (P.posts.at(-1) || {}).answer)
    const m1 = await pg.state('after two misses a minute apart', cid)
    ok(m1.inRing && !m1.v, '  "missing or spent" (its parent is missing at E) ends nothing')
    await pg.scan(); const m2 = await pg.state('the sync after', cid)
    await connect()
    ocli('generatetoaddress', '1', SINK); await synced()
    const cp = ej('getrawtransaction', pid, 'true').confirmations || 0, cc = ej('getrawtransaction', cid, 'true').confirmations || 0
    const paid = (await received()) - paid0
    note(`O's block: the parent ${cp} confirmation, the send ${cc}; the payee received ${paid}`)
    ok(![m0, m1, m2].some((x) => x.v || over.test(x.line)), '  History never says it is over')
    ok(paid === 300_000_000n, '  the payee is paid once for each')
    await pg.scan(); const m3 = await pg.state('after the block', cid)
    ok(m3.tseq === m3.fresh, '  the wallet counts what a fresh scan does')
  }

  // ---------------------------------------------------------------------------------------------
  if (CASES.includes('S')) {
    console.log('\n-- S. the explorer\'s index lags behind a block: 404 for twelve sends, one in a block with every output spent')
    await resetE()
    const pg = page(PH.S); await pg.scan()
    const T = await pg.pay(100_000_000, { to: pg.addr(20) })
    const tid = T.txid().toString()
    const tOuts = ej('decoderawtransaction', T.toString()).vout.map((o, n) => ({ n, spk: o.scriptPubKey && o.scriptPubKey.hex })).filter((o) => o.spk).map((o) => `${tid}:${o.n}`)
    const T2 = await pg.pay(150_000_000, { coins: tOuts })
    const t2id = T2.txid().toString()
    await mine(1)
    const ids = [tid, t2id]
    for (let i = 0; i < 10; i++) { const x = await pg.pay(10_000_000); ids.push(x.txid().toString()) }
    for (const id of ids) P.lag.add(id)
    const before = P.posts.length
    for (let minute = 0; minute <= 10; minute++) { for (const id of ids) await pg.P.checkInMempool(id); now += 60_500 }
    const storm = P.posts.slice(before)
    note(`over 11 minutes: ${storm.length} posts for ${ids.length} sends`)
    const said = ids.filter((id) => pg.P.sendVerdict(id))
    note(`said over: ${said.length} of ${ids.length}; History for the one in a block: "${(await pg.P.whyWaiting({ txid: tid, fee: null }))[0]}"`)
    ok(said.length === 0, '  none is said over')
    ok(storm.length <= ids.length * 6, `  each send posted a few times over eleven minutes, not every minute (${storm.length} posts)`)
    P.lag.clear()
    await pg.scan(); const s1 = await pg.state('after the index is back and a scan', ids[5])
    ok(s1.tseq === s1.fresh, '  the wallet counts what a fresh scan does')
  }

  // ---------------------------------------------------------------------------------------------
  const policyCase = async (c, what, setup) => {
    console.log(`\n-- ${c}. ${what}`)
    await resetE()
    const pg = page(PH[c]); await pg.scan()
    const paid0 = await received()
    const s = await pg.pay(150_000_000)
    const id = s.txid().toString()
    await until(() => oj('getrawmempool').includes(id), 'O has the send')
    await disconnect()
    await setup(s)
    ok(!ej('getrawmempool').includes(id) && oj('getrawmempool').includes(id), '  E does not hold the send; O does')
    await pg.scan(); const f0 = await pg.state('after one scan', id)
    await pg.twoMisses(id)
    note('the post: ' + (P.posts.at(-1) || {}).answer)
    const f1 = await pg.state('after two misses a minute apart', id)
    ok(f1.inRing && !f1.v, '  one node\'s policy ends nothing: still in the replay, no verdict')
    ok(!/send (it|the payment) again/i.test(f1.line) || /Do not send/i.test(f1.line), '  History never says to send it again')
    await pg.scan(); const f2 = await pg.state('the sync after', id)
    ok(f2.tseq === f1.tseq, '  its coins stay spent: nothing is freed')
    P.answer.clear()
    await connect()
    ocli('generatetoaddress', '1', SINK); await synced()
    ecli('generatetoaddress', '1', SINK); await synced()
    const paid = (await received()) - paid0
    const conf = ej('getrawtransaction', id, 'true').confirmations || 0
    ok(conf >= 1 && paid === 150_000_000n, `  O mined it; the payee paid once (${conf} confirmations; the payee received ${paid})`)
    ok(![f0, f1, f2].some((x) => x.v || over.test(x.line)), '  History never says it is over')
    await pg.scan(); const f3 = await pg.state('after the blocks', id)
    ok(f3.tseq === f3.fresh, '  the wallet counts what a fresh scan does')
  }
  if (CASES.includes('F')) await policyCase('F', 'E restarts with a raised fee floor while O holds the send', async () => { await restartE(['-minrelaytxfee=0.0002']) })
  if (CASES.includes('P')) {
    for (const words of ['mempool min fee not met, 1062 < 10620', 'too-long-mempool-chain, too many unconfirmed ancestors [limit: 25]']) {
      await policyCase('P', `E answers "${words.split(',')[0]}" (one node's policy) while O holds the send`, async (s) => { await restartE(); P.answer.set(s.toString(), [400, `sendrawtransaction RPC error: {"code":-26,"message":"${words}"}`]) })
    }
  }

  // ---------------------------------------------------------------------------------------------
  // The send a module keeps (a fill, a bond, a funding), beaten in a block at E while O holds it.
  const beatenInBlock = async (c, atoms = 120_000_000) => {
    await resetE()
    const pg = page(PH[c]); await pg.scan()
    const dev = await device(PH[c])
    const fin = pg.build(atoms)
    const s = fin.extractTx()
    await pg.d.client.broadcastTx(s)
    const id = s.txid().toString()
    await until(() => oj('getrawmempool').includes(id), 'O has the send')
    await disconnect(); await restartE()
    const x = await beat(dev, [inputsOf(s)[0]], atoms + 10_000_000)
    const xb = JSON.parse(ecli('generatetoaddress', '1', SINK))[0]
    return { pg, s, id, hex: s.toString(), x: x.txid().toString(), xb }
  }
  // The block that ended it taken back at E; O then mines the send, and E follows O.
  const takeBackThenOther = async (xb) => {
    ecli('invalidateblock', xb)
    note(`E invalidated the block that held the spender; its tip ${ecli('getblockcount')}`)
  }
  const otherWay = async () => {
    ocli('generatetoaddress', '2', SINK_O); await connect()
    // (Should E not ask O for its headers, O's blocks are handed to E: E follows O's chain either way.)
    try { await until(() => ecli('getbestblockhash') === ocli('getbestblockhash'), 'E follows O', 20_000) } catch {
      const top = Number(ocli('getblockcount'))
      for (let h = Number(ecli('getblockcount')) - 2; h <= top; h++) { let r; try { r = ecli('submitblock', ocli('getblock', ocli('getblockhash', String(h)), '0')) } catch (e) { r = String(e.stderr || e.message).slice(0, 120) } note(`submitblock ${h}: ${r || 'accepted'}`) }
    }
    try { await synced() } catch (e) { note(`E ${ecli('getblockcount')} ${ecli('getbestblockhash').slice(0, 8)}, O ${ocli('getblockcount')} ${ocli('getbestblockhash').slice(0, 8)}, peers ${ej('getpeerinfo').length}; E's tips: ${JSON.stringify(ej('getchaintips').map((t) => [t.height, t.status]))}`); throw e }
  }

  if (CASES.includes('V')) {
    console.log('\n-- V. E loses ten live sends (O holds them); their chain starts with a send in a block whose outputs are all spent')
    await resetE()
    const pg = page(PH.V); await pg.scan()
    const T = await pg.pay(100_000_000, { to: pg.addr(20) })
    const tid = T.txid().toString()
    const tOuts = ej('decoderawtransaction', T.toString()).vout.map((o, n) => ({ n, spk: o.scriptPubKey && o.scriptPubKey.hex })).filter((o) => o.spk).map((o) => `${tid}:${o.n}`)
    const T2 = await pg.pay(150_000_000, { coins: tOuts })
    await mine(1)
    const ids = []
    for (let i = 0; i < 10; i++) ids.push((await pg.pay(10_000_000)).txid().toString())
    await until(() => ids.every((x) => oj('getrawmempool').includes(x)), 'O has the ten')
    await disconnect(); await restartE()
    await pg.scan()
    ok(ids.every((x) => !ej('getrawmempool').includes(x)), '  E lost the ten')
    const before = P.posts.length
    for (let minute = 0; minute <= 20; minute++) { await Promise.all(ids.map((id) => pg.P.checkInMempool(id))); now += 60_500 }
    const posts = P.posts.slice(before), per = new Map(); for (const q of posts) per.set(q.id, (per.get(q.id) || 0) + 1)
    note(`over 20 minutes, checks concurrent: ${posts.length} posts; T ${per.get(tid) || 0}, T2 ${per.get(T2.txid().toString()) || 0}, the ten: ${ids.map((x) => per.get(x) || 0).join(',')}`)
    ok(!per.get(tid) && !per.get(T2.txid().toString()), '  the two in a block are never posted')
    ok(ids.every((x) => per.get(x) > 0), '  every lost send is posted again')
    ok(ids.every((x) => ej('getrawmempool').includes(x)), '  E holds all ten again')
    const lines = []
    for (const id of ids) lines.push((await pg.P.whyWaiting({ txid: id, fee: null }))[0])
    ok(ids.every((id) => !pg.P.sendVerdict(id)) && !lines.some((l) => /missingorspent|Replaced|will not confirm/.test(l)), '  none said over; no line shows a parent\'s answer')
    await connect()
  }

  if (CASES.includes('D')) {
    console.log('\n-- D. twelve pending sends, one chain; the explorer\'s index lags for an hour; History checks them all at once')
    await resetE()
    const pg = page(PH.D); await pg.scan()
    const ids = []
    for (let i = 0; i < 12; i++) ids.push((await pg.pay(5_000_000)).txid().toString())
    for (const id of ids) P.lag.add(id)
    const before = P.posts.length
    for (let t = 0; t < 60 * 60_000; t += 60_500) { await Promise.all(ids.slice().reverse().map((id) => pg.P.checkInMempool(id))); now += 60_500 }
    const posts = P.posts.slice(before), per = new Map(); for (const q of posts) per.set(q.id, (per.get(q.id) || 0) + 1)
    note(`an hour: ${posts.length} posts for 12 sends; per send, oldest first: ${ids.map((x) => per.get(x) || 0).join(',')}`)
    ok(Math.max(...per.values()) <= 10, '  no send posted more than 10 times in the hour (the cap)')
    ok(posts.length <= 12 * 10, `  ${posts.length} posts: under 12 x 10`)
    ok(ids.every((id) => !pg.P.sendVerdict(id)), '  nothing ended')
    P.lag.clear()
  }

  if (CASES.includes('L')) {
    console.log('\n-- L. the explorer lies or fails about the spender')
    const fake = 'ab'.repeat(32)
    for (const [what, body, st] of [['spent:true, a txid that does not exist, said confirmed', JSON.stringify({ spent: true, txid: fake, vin: 0, status: { confirmed: true, block_height: 5 } }), 200],
      ['spent:true, a txid that does not exist, unconfirmed', JSON.stringify({ spent: true, txid: fake, vin: 0, status: { confirmed: false } }), 200],
      ['spent:true naming this send itself in upper case', null, 200],
      ['a 503 on outspend', 'unavailable', 503]]) {
      await resetE()
      const pg = page(PH.L); await pg.scan()
      const s = await pg.pay(50_000_000)
      const id = s.txid().toString()
      P.lag.add(id)
      for (const k of inputsOf(s)) { const [t, n] = k.split(':'); P.outspend.set(`/tx/${t}/outspend/${n}`, [st, body || JSON.stringify({ spent: true, txid: id.toUpperCase(), vin: 0, status: { confirmed: true } })]) }
      const posts0 = P.posts.length
      await pg.twoMisses(id)
      for (let k = 0; k < 4; k++) { now += 61_000; await pg.P.checkInMempool(id) }
      const l1 = await pg.state(what, id)
      note(`  posts: ${P.posts.length - posts0}`)
      ok(!l1.v && l1.inRing, '  nothing ends')
      ok(P.posts.length - posts0 > 0, '  posted again, as any send the explorer does not show')
      P.outspend.clear(); P.lag.clear()
    }
  }

  if (CASES.includes('G')) {
    console.log('\n-- G. a send ended by a spender in a block; that block taken back; O mines the send')
    const b = await beatenInBlock('G')
    const pg = b.pg
    pg.noteThenApply({ extractTx: () => b.s })
    await pg.twoMisses(b.id)
    const g1 = await pg.state('after two misses (the spender in a block at E)', b.id)
    ok(g1.v && g1.v.by === b.x, '  replaced by the spender, named')
    await takeBackThenOther(b.xb)
    await pg.scan(); const g2 = await pg.state('after the reorganisation, a scan', b.id)
    ok(!g2.v, '  the verdict is withdrawn: its block left the chain')
    await otherWay()
    await pg.scan(); const g3 = await pg.state('after O mined the send', b.id)
    note(`E: the send ${b.id.slice(0, 8)} ${ej('getrawtransaction', b.id, 'true').confirmations || 0} confirmations; the wallet's transactions: ${pg.sb.wollet.transactions().map((t) => t.txid().toString().slice(0, 8) + '@' + t.height()).join(' ')}`)
    const inWallet = pg.sb.wollet.transactions().find((t) => t.txid().toString() === b.id)
    ok(inWallet && inWallet.height() != null && g3.tseq === g3.fresh && !g3.v, '  the send is confirmed the other way, in the wallet with a height, counted as a fresh scan counts it')
  }

  if (CASES.includes('K')) {
    console.log('\n-- K. another device\'s spend in E\'s mempool parks the send; it leaves E; the send is taken again and mined')
    await resetE()
    const pg = page(PH.K); await pg.scan()
    const dev = await device(PH.K)
    const s = await pg.pay(120_000_000)
    const id = s.txid().toString()
    await until(() => oj('getrawmempool').includes(id), 'O has the send')
    await disconnect(); await restartE()
    const x = await beat(dev, [inputsOf(s)[0]], 130_000_000)
    await pg.twoMisses(id)
    await pg.scan(); const k1 = await pg.state('parked by the spender in E\'s mempool', id)
    ok(k1.inRing && !k1.v && /^Being replaced by/.test(k1.line), '  "Being replaced", parked')
    // E restarts: the spender is gone from it; the send is posted again and taken.
    await restartE()
    for (let k = 0; k < 6; k++) { now += 61_000; await pg.P.checkInMempool(id) }
    const k2 = await pg.state('after E lost the spender and the send was posted again', id)
    ok(ej('getrawmempool').includes(id) && !k2.v, '  taken again: live, E holds it')
    await connect(); await mine(1)
    await pg.scan(); const k3 = await pg.state('after a block', id)
    ok(ej('getrawtransaction', id, 'true').confirmations >= 1 && k3.tseq === k3.fresh, '  mined; the wallet counts what a fresh scan does')
    void x
  }

  if (CASES.includes('E')) {
    console.log('\n-- E. the read from empty: the wallet as it is meanwhile, and a scan that fails midway')
    await resetE()
    const pg = page(PH.E); await pg.scan()
    const s = await pg.pay(80_000_000)
    const id = s.txid().toString()
    await until(() => oj('getrawmempool').includes(id), 'O has the send')
    await disconnect(); await restartE()
    const before = pg.tseq()
    if (!pg.P.rebuildFromEmpty) { ok(false, '  the page has no read from empty to drive') } else {
      const seen = []
      const tick = setInterval(() => { try { seen.push(String(tseqOf(pg.sb.wollet)) + '/' + pg.held(id)) } catch { seen.push('throws') } }, 2)
      await pg.P.rebuildFromEmpty()
      clearInterval(tick)
      const uniq = [...new Set(seen)]
      note(`the wallet meanwhile (tSEQ/holds the pending send): ${uniq.join(' -> ')}`)
      ok(uniq.every((x) => x === `${before}/true`), '  the pending send counted at every moment; no other figure shown')
      const realScan = pg.sb.client
      pg.sb.client = { fullScan: async () => { throw new Error('the explorer failed midway (503)') } }
      let threw = null; try { await pg.P.rebuildFromEmpty() } catch (e) { threw = String(e?.message || e).slice(0, 50) }
      pg.sb.client = realScan
      ok(threw && pg.tseq() === before && pg.held(id), `  a read whose scan fails changes nothing (${threw})`)
    }
    await connect()
  }

  // The four states a block ends, each taken back by a reorganisation, live again, then confirmed the other way.
  const mods = REF ? modRoot : root
  if (CASES.includes('Rf')) {
    console.log('\n-- Rf. a FILL returned by a block; that block taken back: Sent again; then confirmed the other way')
    const { createEngine } = await import(pathToFileURL(join(mods, 'user-trade.js')).href)
    const { makeUserOnchain } = await import(pathToFileURL(join(mods, 'user-onchain.js')).href)
    const b = await beatenInBlock('Rf')
    const store = { m: {}, getItem (k) { return this.m[k] ?? null }, setItem (k, v) { this.m[k] = v } }
    const onchain = makeUserOnchain({ esploraFetch: (path, o) => fetch(URL_ + path, o) })
    const engine = createEngine({ leaves: { command () { return [] } }, fetchJson: async () => ({}), makers: () => [], relayBook: async () => [], store, now: () => now,
      admitted: () => ({ pairs: { chains: {} } }), onchain, tag: () => 'regtest' })
    store.setItem('swk.usertrade.regtest', JSON.stringify([{ id: 'f1', source: 'onchain-fill', state: 'sent', txid: b.id, fillHex: b.hex, at: now, sentAt: now, ticket: {} }]))
    const key = Object.keys(store.m)[0]
    const rec = () => (engine.records()[0] || JSON.parse(store.m[key])[0])
    await engine.advance(rec())
    note(`after the block: ${rec().state}, ended by ${rec().endedBy ? rec().endedBy.by.slice(0, 8) : 'none'}`)
    ok(rec().state === 'returned' && rec().endedBy && rec().endedBy.by === b.x, '  returned, the spender in a block recorded')
    await takeBackThenOther(b.xb)
    await engine.resume()
    ok(rec().state === 'sent', `  that block taken back: Sent again (${rec().state})`)
    await otherWay()
    await engine.advance(rec())
    ok(rec().state === 'settled', `  confirmed the other way: Settled (${rec().state})`)
  }

  if (CASES.includes('Rs')) {
    console.log('\n-- Rs. a stake ended by a block; that block taken back: on the list again; then confirmed the other way')
    const b = await beatenInBlock('Rs')
    const store = {}
    const one = (sig) => { const i = html.indexOf(sig); return i < 0 ? '' : html.slice(i, html.indexOf('\n', i) + 1) }
    const opt = (sig) => (html.includes(sig) ? fn(sig) : '')
    const src = 'const _existsAt = new Map(); const MISS_GAP_MS = 60000;\n' + one('function existsDue(') + one('const STAKES_ENDED =') + opt('function endStake(') +
      one('const POST_BACKOFF_MIN =') + one('const _stakePost =') +
      opt('async function rederiveEndedStakes(') + fn('async function refreshStakes(') + '\nthis.refresh = refreshStakes;'
    const sb = { Map, Set, JSON, Math, Number, String, BigInt, Promise, console: { warn () {}, log () {} }, Date: class extends Date { static now () { return now } },
      localStorage: { getItem: (k) => store[k] ?? null, setItem: (k, v) => { store[k] = String(v) } }, STAKES: 'stakes', STAKE_CSV: 1, STAKE_PERIOD_LABEL: 'x',
      stakeRecords: { STAKE_CSVS: [], findStakes: async () => [], unbondingSupported: () => false }, stakeCtx: () => ({}), tipHeight: async () => 0,
      STAKE_STATES: new Map(), renderStake () {}, renderBalance () {}, renderPools () {}, askIfIdle: async () => {}, ESPLORA: URL_, repostAnswer: own.repostAnswer, spentElsewhere: own.spentElsewhere,
      inBlockNow: own.inBlockNow, ENDED_KEEP_BLOCKS: own.ENDED_KEEP_BLOCKS, ownTxChain: () => [], lwk: {}, txInputs: own.txInputs,
      fetch: (u, o) => fetch(String(u).startsWith('/api/') ? URL_ + String(u).slice(4) : u, o) }
    vm.createContext(sb); vm.runInContext(src, sb)
    store.stakes = JSON.stringify([{ txid: b.id, hex: b.hex, time: 0 }])
    await sb.refresh()
    const listed = () => JSON.parse(store.stakes || '[]').some((x) => x.txid === b.id)
    ok(!listed(), '  ended by the block: off the list')
    await takeBackThenOther(b.xb)
    now += 61_000; await sb.refresh()
    ok(listed(), '  that block taken back: on the list again')
    await otherWay()
    now += 61_000; await sb.refresh()
    const st = JSON.parse(store.stakes || '[]').find((x) => x.txid === b.id)
    ok(st && st.confirmed === true, '  confirmed the other way: listed, confirmed')
  }

  if (CASES.includes('Rl')) {
    console.log('\n-- Rl. a channel funding ended by a block; that block taken back: pending again; then confirmed the other way')
    const b = await beatenInBlock('Rl')
    const store = { ln: JSON.stringify({ chain: 'seq', txid: b.id, hex: b.hex }) }
    const opt = (sig) => (html.includes(sig) ? fn(sig) : '')
    const src = fn('async function lnRebroadcastFunding(') + opt('async function lnRederiveFunding(') + '\nthis.go = async () => { if (typeof lnRederiveFunding === "function") await lnRederiveFunding(); await lnRebroadcastFunding() };'
    const sb = { Map, Set, JSON, Math, Number, String, Promise, console: { warn () {}, info () {}, log () {} }, $: () => null, LN_FUNDING_KEY: 'ln', T4_API: '/t4', ESPLORA: URL_,
      localStorage: { getItem: (k) => store[k] ?? null, setItem: (k, v) => { store[k] = String(v) }, removeItem: (k) => { delete store[k] } },
      lnPendingFunding: () => (store.ln ? JSON.parse(store.ln) : null), lnClearFunding: () => { delete store.ln },
      repostAnswer: own.repostAnswer, spentElsewhere: own.spentElsewhere, inBlockNow: own.inBlockNow, ENDED_KEEP_BLOCKS: own.ENDED_KEEP_BLOCKS, txInputs: own.txInputs, btcTxInputs: own.btcTxInputs, fetch }
    vm.createContext(sb); vm.runInContext(src, sb)
    await sb.go()
    ok(!store.ln, '  ended by the block: no longer pending')
    await takeBackThenOther(b.xb)
    await sb.go()
    ok(store.ln && JSON.parse(store.ln).txid === b.id, '  that block taken back: pending again, its bytes back')
    await otherWay()
    await sb.go()
    ok(!store.ln && ej('getrawtransaction', b.id, 'true').confirmations >= 1, '  confirmed the other way: in a block, cleared')
  }

  if (CASES.includes('Rj')) {
    console.log('\n-- Rj. a join whose record is in a block; that block taken back: live again; then confirmed the other way')
    const SR = await import(pathToFileURL(join(mods, 'stake-records.js')).href)
    await resetE()
    const pg = page(PH.Rj); await pg.scan()
    const auth = await pg.pay(60_000_000, { to: pg.addr(30) })
    const create = await pg.pay(30_000_000)
    await until(() => oj('getrawmempool').includes(create.txid().toString()), 'O has both')
    await disconnect(); await restartE()
    for (const t of [auth, create]) { try { ecli('sendrawtransaction', t.toString()) } catch {} }
    const cb = JSON.parse(ecli('generatetoaddress', '1', SINK))[0]
    const store = { m: {}, getItem (k) { return this.m[k] ?? null }, setItem (k, v) { this.m[k] = v }, removeItem (k) { delete this.m[k] } }
    const ctx = { store, esplora: (path) => fetch(URL_ + path), broadcast: async (hex) => { const r = await fetch(URL_ + '/tx', { method: 'POST', body: hex }); const t = await r.text(); if (!r.ok) throw new Error(t); return t },
      tipHeight: async () => Number(ecli('getblockcount')), stakerPublicKey: () => '02' + '11'.repeat(32), now: () => now }
    store.setItem(SR.PENDING_JOIN_KEY, JSON.stringify({ authHex: auth.toString(), authTxid: auth.txid().toString(), createHex: create.toString(), createTxid: create.txid().toString(), time: 0 }))
    const r1 = await SR.resumeJoin(ctx)
    ok(r1 === 'confirmed' && JSON.parse(store.getItem(SR.PENDING_JOIN_KEY) || 'null'), `  its record in a block: ${r1}, the stored join kept`)
    ecli('invalidateblock', cb)
    const r2 = await SR.resumeJoin(ctx)
    ok(r2 === 'waiting' || r2 === 'rebroadcast', `  that block taken back: live again (${r2})`)
    await otherWay()
    const r3 = await SR.resumeJoin(ctx)
    ok(r3 === 'confirmed', `  confirmed the other way (${r3})`)
  }
} catch (e) { failures++; console.log('FAIL (aborted): ' + (e?.stack ?? e)) }
finally { await cleanup() }
console.log(failures ? `\n${failures} failure(s)` : '\nall passed')
process.exit(failures ? 1 : 0)
