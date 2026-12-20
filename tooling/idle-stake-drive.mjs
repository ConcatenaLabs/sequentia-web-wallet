#!/usr/bin/env node
// The idle-stake question (idle-stake.js) and the Stake tab's reviews, driven in the page at phone
// width on a private regtest chain, each answer carried to its end on the node:
//
//   A  Join              -> the join is reviewed, signed, mined; the node lends the stake to the pool
//   B  Take back (now)   -> its review, signed, mined; once it can return, the return's review is
//                           shown by itself, confirmed, mined: the coins are back
//   C  Take back later   -> nothing is signed; once the lock passes the take-back review is shown by
//                           itself, confirmed; then the return's, confirmed
//   D  Not now           -> not asked again; a join an earlier version stored is dropped and said
//                           once; a coin at the staking address funds a join, paying nothing more
//   E  A reminder dropped: taken back later, then joined: at the lock nothing is shown; Keep staked
//   F  Move and leave    -> their reviews; at tSEQ priced 12 times lower, moves until one is refused
//                           with the way forward, then the leave
//   H  Two stakes        -> Take back handles one, named; the other is asked about next time
//   R  The pool card     -> each of its ten rows reached on the chain: its words and its buttons, in order
//
//   SEQUENTIAD=<node> TEST_RUNNER_PORT_MIN=<port> node tooling/idle-stake-drive.mjs <evidence dir>
//
// Screenshots and the log go to the evidence directory; the nodes' data to STAKE_WORK (default:
// <evidence dir>/nodes, removed at the end). The chain and its helpers are those of
// tooling/stake-records-regtest.mjs. Nothing here is used by the deployed wallet.
import { createServer } from 'node:http'
import { readFileSync, existsSync, statSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { join, dirname, resolve, extname } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { Page } from './cdp-page.mjs'
import { startEsploraShim } from './esplora-shim.mjs'
import { IDLE_WORDS } from '../idle-stake.js'
import { STAKE_WORDS } from '../stake-words.js'
import * as SR from '../stake-records.js'
import { boardOf, poolLike } from './pool-board-fixture.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const root = resolve(here, '..')
const out = resolve(process.argv[2] || join(tmpdir(), 'idle-stake-drive'))
mkdirSync(out, { recursive: true })
const ownWork = !process.env.STAKE_WORK
if (ownWork) process.env.STAKE_WORK = join(out, 'nodes')
const H = await import('./stake-records-regtest.mjs')
const lwkm = await import('../pkg/lwk_wasm.js')
await lwkm.default({ module_or_path: readFileSync(join(root, 'pkg/lwk_wasm_bg.wasm')) })
const { check, log, COIN, UNBONDING } = H
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

// The pool board the page reads, in the board's real shape (tooling/pool-board-fixture.mjs: copies
// of the pool board's own listpools sample, only existing fields changed). P and Q produce their
// share (P the smaller), U produces too but holds over half of all stake, R is unrated, S
// produces for itself without declaring a pool, and T has announced a policy not yet in force.
// The question offers P, then Q. `empty` is a board on which no pool may be offered.
const P = H.randomKey().pub, Q = H.randomKey().pub, R = H.randomKey().pub, S = H.randomKey().pub
const T = H.randomKey().pub, U = H.randomKey().pub
const asPool = (signer, weight, changes = {}, opts) => poolLike({ signer, weight: Number(weight), delegators: 0, ...changes }, opts)
const BOARDS = {
  full: boardOf([
    asPool(U, 1100n * COIN, { reliability: 0.99 }),
    asPool(Q, 400n * COIN, { reliability: 0.95, policy_pending: [] }),
    asPool(P, 200n * COIN, { reliability: 0.98, policy_pending: [] }),
    asPool(R, 100n * COIN, { reliability: undefined, blocks_produced: 0 }),
    asPool(S, 150n * COIN, {}, { self: true }),
    asPool(T, 50n * COIN, { policy_in_force: undefined }),
  ]),
  empty: boardOf([asPool(R, 100n * COIN, { reliability: undefined, blocks_produced: 0 }), asPool(U, 1100n * COIN)]),
}
// tSEQ priced this many times lower on the node itself (its fee exchange rate): the node's own
// minimum and the page's rate in force (read from /feerates, the node's rates) both follow.
let setSeqPrice = async () => {}
// What /feerates answers: the node's rates ('node'), nothing yet ('hold', until released), an
// error ('fail'), or rates of its own ('fixed', as a page holding an earlier visit's rates sees).
let feeRatesServe = { mode: 'node' }
let apiFail = false
// A record's broadcast that fails before any node has it (the connection drops, as a network
// error does), and the page's statements rule height (null: not known to bind).
let failRecord = false, recordFailed = 0
// Every send cut before any node has it (the connection drops): a payment, a record, a leave.
let failSend = false
let devRuleHeight = 1
// Group O: the pool board does not answer.
let boardFail = false
// Group K: the kit served from another build (OLD_PKG), as a page deployed with an older pkg/ is.
let pkgDir = null
let releaseHeld = () => {}
// DRIVE_ONLY=A,B,... runs those groups alone (A includes F, which moves A's membership).
const ONLY = (process.env.DRIVE_ONLY || '').split(',').filter(Boolean)
const run = (k) => !ONLY.length || ONLY.includes(k)
let board = BOARDS.full

const producer = H.randomKey()
const parent = await H.parentChain('idle-parent')
const node = new H.Node('idle', H.chainArgs(producer.pub, parent))
// A block a minute on the chain, made in seconds here: once the blocks run two hours ahead of the
// node's clock (group G's wait for an expiry makes 144), the clock is moved to the tip's time, as
// the regtest's time-locked stake case does.
{
  const made = node.produce.bind(node)
  node.produce = async (wif) => {
    try { return await made(wif) } catch (e) {
      if (!/time-too-new/.test(String(e?.message))) throw e
      await node.rpc('setmocktime', (await node.rpc('getblockheader', await node.rpc('getbestblockhash'))).time)
      return made(wif)
    }
  }
}
const cleanup = []
let page = null

async function main () {
  if (process.env.DRIVE_HEARTBEAT) setInterval(() => log('    (the drive is alive)'), 30000).unref()
  await node.start(['-acceptnonstdtxn=1'])
  cleanup.push(() => node.stop(), () => parent.stop())
  const hs = await H.shim(node)
  cleanup.push(() => hs.srv.close())
  const W0 = await H.wallet(node, hs.url)
  await H.fund(node, W0, producer)
  const policy = W0.policy
  const genesis = await node.rpc('getblockhash', 0)
  setSeqPrice = async (cheaper) => {
    await node.rpc('setfeeexchangerates', { [policy]: Math.floor(100_000_000 / cheaper) })
    log(`    tSEQ priced ${cheaper} times lower on the node: ${JSON.stringify(await node.rpc('getfeeexchangerates'))}`)
  }
  // The page's explorer: the shim the page drives use, over the node as restarted by the funding.
  let es = await startEsploraShim({ rpc: { url: `http://127.0.0.1:${node.port}`, auth: 'u:p' }, port: await H.freePort() })
  cleanup.push(() => es.close && es.close())
  // The node restarted with nothing kept of its mempool (group N), and the page's explorer on it.
  const restartNode = async () => {
    // Started at the chain tip's time: earlier groups' blocks may run ahead of the clock, and a
    // node refuses to load blocks from its future.
    const tipTime = (await node.rpc('getblockheader', await node.rpc('getbestblockhash'))).time
    await node.stop(); await node.start(['-acceptnonstdtxn=1', `-mocktime=${tipTime}`])
    try { es.close && es.close() } catch {}
    es = await startEsploraShim({ rpc: { url: `http://127.0.0.1:${node.port}`, auth: 'u:p' }, port: await H.freePort() })
  }
  // The page, its explorer under /api and the pool board, on one origin.
  const types = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.wasm': 'application/wasm',
    '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml' }
  const srv = createServer(async (req, res) => {
    const u = new URL(req.url, 'http://x')
    try {
      if (u.pathname.startsWith('/api/')) {
        // An explorer that does not answer the lookups the pool card needs.
        if (apiFail && req.method === 'GET' && /\/tx\/[0-9a-f]{64}(\/status)?$/.test(u.pathname)) { res.writeHead(503); return res.end('unavailable') }
        let body = ''; for await (const c of req) body += c
        if (failRecord && req.method === 'POST' && u.pathname === '/api/tx' && body.includes('6a06534551524543')) { recordFailed++; return req.socket.destroy() }
        if (failSend && req.method === 'POST' && u.pathname === '/api/tx') return req.socket.destroy()
        const r = await fetch(es.url + u.pathname + u.search, { method: req.method, body: req.method === 'POST' ? body : undefined })
        res.writeHead(r.status, { 'content-type': r.headers.get('content-type') || 'text/plain' })
        return res.end(Buffer.from(await r.arrayBuffer()))
      }
      if (u.pathname.startsWith('/delegation/')) {
        if (apiFail) { res.writeHead(503); return res.end('unavailable') }
        const r = await fetch(es.url + u.pathname + u.search)
        res.writeHead(r.status, { 'content-type': r.headers.get('content-type') || 'application/json' })
        return res.end(Buffer.from(await r.arrayBuffer()))
      }
      // The node's fee exchange rates, as the testnet's /feerates serves them.
      if (u.pathname === '/feerates') {
        if (feeRatesServe.mode === 'hold') await new Promise((ok) => { const prev = releaseHeld; releaseHeld = () => { prev(); ok() } })
        if (feeRatesServe.mode === 'fail') { res.writeHead(503, { 'content-type': 'text/plain' }); return res.end('unavailable') }
        const r = feeRatesServe.mode === 'fixed' ? feeRatesServe.rates : await node.rpc('getfeeexchangerates')
        res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify(r))
      }
      // The anchor of a block, as the testnet's /anchor/<hash> serves it.
      const am = u.pathname.match(/^\/anchor\/([0-9a-f]{64})$/)
      if (am) { res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ anchorheight: (await node.rpc('getblockheader', am[1])).anchorheight })) }
      if (u.pathname === '/pools/pools.json' && boardFail) { res.writeHead(503); return res.end('unavailable') }
      if (u.pathname === '/pools/pools.json') { res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify(board)) }
      const f = (pkgDir && u.pathname.startsWith('/pkg/')) ? join(pkgDir, decodeURIComponent(u.pathname.slice(5)))
        : join(root, u.pathname === '/' ? 'index.html' : decodeURIComponent(u.pathname))
      if (!(f.startsWith(root) || (pkgDir && f.startsWith(pkgDir))) || !existsSync(f) || !statSync(f).isFile()) { res.writeHead(404); return res.end() }
      res.writeHead(200, { 'content-type': types[extname(f)] || 'application/octet-stream' })
      res.end(readFileSync(f))
    } catch (e) { res.writeHead(500); res.end(String(e)) }
  })
  const port = await H.freePort()
  await new Promise((ok) => srv.listen(port, '127.0.0.1', ok))
  cleanup.push(() => srv.close())
  const base = `http://127.0.0.1:${port}/`
  log(`page ${base}; chain ${genesis}; pools P ${P.slice(0, 12)}… (smallest producing), Q ${Q.slice(0, 12)}…`)

  // A phrase of its own per answer, paid from the funded wallet, with one stake bonded.
  async function phrase (name, { csv, keyCoin = false }) {
    const mnemonic = lwkm.Mnemonic.fromRandom(12).toString()
    const W = await H.wallet(node, hs.url, lwkm, mnemonic)
    await W0.sync()
    const pset = W0.network.txBuilder().addExplicitRecipient(new lwkm.Address(W.address()), 100n * COIN, new lwkm.AssetId(policy))
      .feeRate(2000).finish(W0.wollet)
    const pay = await W0.broadcast(W0.wollet.finalize(W0.signer.sign(pset)).extractTx().toString())
    await H.inBlock(node, producer, [pay], `${name}: the phrase paid 100 tSEQ`)
    await W.sync()
    const bondTxid = await H.bond(node, W, producer, 50n * COIN, csv)
    if (keyCoin) {
      // A join interrupted after its payment, in a browser that no longer remembers it.
      await W.sync()
      const a = await W.payKey(W.signer.stakerPublicKey(), 100_750n)
      await W.broadcast(a.hex)
      await H.inBlock(node, producer, [a.txid], `${name}: a payment to the staking key, with no record after it`)
    }
    await W.sync()
    const me = W.signer.stakerPublicKey()
    // The page finds stakes under the network's two locks by itself; one under this chain's short
    // test lock is remembered for it, as the page remembers a stake it bonded.
    const stakes = csv === UNBONDING ? [{ pubkey: me, csv, period: 'test', atoms: String(50n * COIN), txid: bondTxid, time: Date.now() }] : []
    return { W, mnemonic, me, bondTxid, stakes }
  }

  // A tab at phone width on this chain: nothing of the public testnet reached, the page's
  // configuration set before it loads.
  // A page call that does not answer within a minute: the page's script is paused and where it
  // runs is logged, then the call fails rather than wait for ever.
  function watch (pg) {
    const send = pg.send.bind(pg)
    let paused = null
    const prev = pg.ws.onmessage
    pg.ws.onmessage = (ev) => { try { const m = JSON.parse(ev.data); if (m.method === 'Debugger.paused' && paused) paused(m.params) } catch {} prev(ev) }
    pg.send = (method, params) => {
      const p = send(method, params)
      if (method.startsWith('Debugger.')) return p
      let t
      const late = new Promise((_, no) => { t = setTimeout(async () => {
        log(`  WATCHDOG: ${method} has not answered in 60 s; pausing the page's script`)
        try {
          await Promise.race([send('Debugger.enable'), sleep(10000)])
          const where = await Promise.race([new Promise((ok) => { paused = ok; send('Debugger.pause').catch(() => {}) }), sleep(15000).then(() => null)])
          if (where) {
            for (const f of where.callFrames.slice(0, 12)) log(`    at ${f.functionName || '(anonymous)'} ${f.url.replace(/^.*\//, '')}:${f.location.lineNumber + 1}:${f.location.columnNumber + 1}`)
            await send('Debugger.resume').catch(() => {})
          } else log('    the page did not pause')
        } catch (e) { log('    ' + e.message) }
        no(new Error('the page did not answer ' + method))
      }, 60000) })
      return Promise.race([p, late]).finally(() => clearTimeout(t))
    }
  }
  async function prepare (pg, ph) {
    watch(pg)
    await pg.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true })
    await pg.send('Network.enable')
    await pg.send('Network.setBlockedURLs', { urls: ['*sequentiatestnet.com*', '*mempool.space*', '*blockstream.info*'] })
    await pg.send('Page.addScriptToEvaluateOnNewDocument', { source: initScript(ph) })
  }
  async function openPage (ph) {
    if (page) { await page.stop(); page.remove() }
    page = new Page()
    await page.open()
    await prepare(page, ph)
    await page.go(base)
    await page.waitFor("document.querySelector('#app') && document.querySelector('#app').offsetParent !== null", 90000)
  }
  function initScript (ph) {
    return `
      window.SEQ_DEV_CHAIN = ${JSON.stringify({ policyAsset: policy, genesis, recordsV2Height: 1, unbondDepth: H.UNBOND_DEPTH, stakeAuthHeight: devRuleHeight })};
      window.SEQ_ARCA = null;
      try { if (!localStorage.getItem('swk.sequentia.mnemonic')) {
        localStorage.setItem('swk.sequentia.mnemonic', ${JSON.stringify(ph.mnemonic)});
        localStorage.setItem('swk.sequentia.assets', JSON.stringify({ ${JSON.stringify(policy)}: { ticker: 'tSEQ', name: 'Sequence', precision: 8, local: true } }));
        localStorage.setItem('swk.sequentia.stakes', ${JSON.stringify(JSON.stringify(ph.stakes))});
      } } catch {}`
  }
  const shot = async (file) => { await sleep(600); await page.screenshot(join(out, file)); log(`  shot ${file}`) }
  const text = (sel) => page.eval(`(document.querySelector(${JSON.stringify(sel)})||{}).textContent||''`)
  const question = () => page.waitFor("document.querySelector('#idleStakeQ')", 180000)
  const openStake = async () => {
    await page.eval("document.querySelector('[data-tab=stake]').click()")
    await sleep(1500)
  }
  const confirmModal = async (title) => {
    try { await page.waitFor(`[...document.querySelectorAll('.modal')].some(m=>m.textContent.includes(${JSON.stringify(title)}))`, 90000) }
    catch (e) {
      const why = await page.eval("['delegErr','stakeErr'].map(i=>i+': '+((document.getElementById(i)||{}).textContent||'')).join(' | ') + ' | modals: ' + [...document.querySelectorAll('.modal')].map(m=>m.textContent.slice(0,200)).join(' / ')")
      await page.screenshot(join(out, 'failed-' + title.replace(/\W+/g, '-') + '.png'))
      throw new Error(e.message + ' — the page: ' + why)
    }
  }
  // The question's card scrolls at phone height: its top, then its foot.
  const shotQuestion = async (stem) => {
    await shot(stem + '-a.png')
    await page.eval("(()=>{ const c=document.querySelector('#idleStakeQ .card'); c.scrollTop=c.scrollHeight; return true })()")
    await shot(stem + '-b.png')
    await page.eval("(()=>{ document.querySelector('#idleStakeQ .card').scrollTop=0; return true })()")
  }
  const clickConfirm = () => page.eval("[...document.querySelectorAll('.modal button.primary')].pop().click()")
  const mempool = () => node.rpc('getrawmempool')
  const staked = async (me) => me in (await node.rpc('getstakerinfo', false, true))
  // The page's own reading, as a person would make it: open the Stake tab again until `cond`.
  async function untilPage (cond, what, rounds = 60) {
    for (let i = 0; i < rounds; i++) {
      if (await page.eval(cond)) return true
      await openStake(); await sleep(1000)
    }
    const card = await page.eval("['delegStatus','delegAlerts','delegErr'].map(i=>i+': '+((document.getElementById(i)||{}).textContent||'')).join(' | ') + ' | Join ' + (document.getElementById('btnDelegate')||{}).disabled + ', Leave ' + (document.getElementById('btnUndelegate')||{}).disabled").catch(() => '?')
    throw new Error('the page never showed: ' + what + ' — the card: ' + card)
  }
  // Blocks, with the parent chain advanced, until `f` holds.
  async function untilChain (f, what, rounds = 30) {
    for (let i = 0; i < rounds; i++) {
      if (await f()) return true
      await H.advanceParent(parent, 1); await node.produce(producer.wif); await openStake(); await sleep(1500)
    }
    throw new Error('never: ' + what)
  }

  // A staking button is clicked once it is enabled: after a reload it waits for the session's first
  // rate read and for a fresh reading of where the wallet stands.
  const clickReady = async (id) => { await page.waitFor(`!document.getElementById(${JSON.stringify(id)}).disabled`, 90000); await page.eval(`document.getElementById(${JSON.stringify(id)}).click()`) }
  // Confirm a review and wait until its transaction is in the mempool; a review that opens again on a
  // fresh reading (its figures changed) is logged with what it says, and confirmed again.
  const confirmSent = async (title) => {
    const before = (await mempool()).length
    await clickConfirm()
    for (let k = 0; k < 120 && (await mempool()).length <= before; k++) {
      if (await page.eval("!!document.getElementById('stakeReviewChanged')")) {
        log('    the review opened again: ' + await page.eval("document.getElementById('stakeReviewChanged').textContent"))
        await clickConfirm(); await sleep(1000)
      }
      await sleep(1000)
    }
    await gone(title)
  }
  const modalWith = (t) => `[...document.querySelectorAll('.modal')].some(m=>m.textContent.includes(${JSON.stringify(t)}))`
  // The page keeps the fee rates it last read (swk.feeRatesCache) until its sync reads them again:
  // after a price change, wait until it has.
  const pageRateIs = (cheaper) => page.waitFor(`(JSON.parse(localStorage.getItem('swk.feeRatesCache')||'{}')[${JSON.stringify(policy)}]||{}).rate === ${Math.floor(100_000_000 / cheaper)}`, 120000)
  const gone = async (t) => {
    try { return await page.waitFor('!' + modalWith(t), 120000) }
    catch (e) { throw new Error(e.message + ' — the review says: ' + await page.eval("[...document.querySelectorAll('.modal .status')].map(x=>x.textContent).join(' / ')")) }
  }
  const asked = (me) => page.eval(`JSON.parse(localStorage.getItem('swk.sequentia.idleAsked.${me}')||'null')`)
  const reload = async () => {
    log('    reload: navigating'); await page.go(base)
    log('    reload: waiting for the wallet'); await page.waitFor("document.querySelector('#app') && document.querySelector('#app').offsetParent !== null", 90000)
    log('    reload: done')
  }

  if (run('A')) {
  // ---------- A: Join ----------
  log('\n== A: join ==')
  board = BOARDS.full
  const A = await phrase('A', { csv: 43200 })
  await openPage(A)
  await question()
  const qa = await text('#idleStakeQ')
  check(qa.includes(IDLE_WORDS.title) && qa.includes(IDLE_WORDS.joinHead) && qa.includes(IDLE_WORDS.takeBackHead), 'the question is asked, with both answers')
  const offered = await page.eval("[...document.querySelectorAll('#idleStakeQ input[name=idlePool]')].map(r=>r.value)")
  check(JSON.stringify(offered) === JSON.stringify([P, Q]), 'offered: producing, declared, policy in force; smallest first (not T, whose policy is not in force)', offered.map((x) => x.slice(0, 8)))
  check(await page.eval("document.querySelector('#idleStakeQ input[name=idlePool]').checked"), 'the first is the one chosen')
  check((await text('#idleWithdraw')) === IDLE_WORDS.takeBackLaterButton, 'taking back waits for the lock (43,200 blocks)')
  check((await mempool()).length === 0, 'asking signs nothing')
  await shotQuestion('A1-question')
  await page.eval("document.querySelector('#idleDelegate').click()")
  await confirmModal('Join Pool ' + P.slice(0, 8))
  await shot('A2-join-review.png')
  // Cancelled: nothing is kept, the question is still there.
  await page.eval("[...document.querySelectorAll('.modal')].pop().querySelector('button.ghost').click()")
  await sleep(500)
  check(await asked(A.me) === null && await page.eval("!!document.querySelector('#idleStakeQ')"), 'a cancelled review keeps no answer; the question stays')
  await page.eval("document.querySelector('#idleDelegate').click()")
  await confirmModal('Join Pool ' + P.slice(0, 8))
  await clickConfirm()
  await gone('Join Pool ')
  check((await mempool()).length === 2, 'the join sent: the payment and the record')
  check(JSON.stringify(Object.values((await asked(A.me)).answers)) === '["join"]', 'the answer is kept once the join is signed')
  await node.produce(producer.wif)
  check((await H.delegatedTo(node, A.me)) === P, 'node: the stake is lent to P, the pool chosen')
  await untilPage("document.querySelector('#delegStatus').textContent.startsWith('In Pool ')", 'delegated')
  await shot('A3-in-the-pool.png')

  // ---------- F: move and leave, and a move the membership cannot afford ----------
  log('\n== F: move and leave ==')
  await page.waitFor("!document.getElementById('btnDelegate').disabled", 90000)
  await page.eval(`(()=>{ const i=document.getElementById('delegSigner'); i.value=${JSON.stringify(Q)}; document.getElementById('btnDelegate').click(); return true })()`)
  await confirmModal('Move to Pool ' + Q.slice(0, 8))
  check((await mempool()).length === 0, 'nothing sent before the move is confirmed')
  await shot('F1-move-review.png')
  await clickConfirm()
  await gone('Move to Pool ')
  await node.produce(producer.wif)
  check((await H.delegatedTo(node, A.me)) === Q, 'node: moved to Q')
  await untilPage("document.querySelector('#btnUndelegate').style.display!=='none' && document.querySelector('#delegStatus').textContent.startsWith('In Pool ')", 'moved')
  await clickReady('btnUndelegate')
  await confirmModal('Leave this pool?')
  check((await mempool()).length === 0, 'nothing sent before leaving is confirmed')
  await shot('F2-leave-review.png')
  await confirmSent('Leave this pool?')
  await node.produce(producer.wif)
  check((await H.delegatedTo(node, A.me)) === undefined, 'node: left')
  // tSEQ priced twelve times lower: a join puts in more; moves until one is refused.
  await setSeqPrice(12)
  await reload(); await pageRateIs(12); await openStake()
  await untilPage("document.querySelector('#delegStatus').textContent==='You are not in a pool.'", 'not in a pool')
  await page.waitFor("!document.getElementById('btnDelegate').disabled", 90000)
  await page.eval(`(()=>{ const i=document.getElementById('delegSigner'); i.value=${JSON.stringify(P)}; document.getElementById('btnDelegate').click(); return true })()`)
  await confirmModal('Join Pool ' + P.slice(0, 8))
  await clickConfirm(); await gone('Join Pool '); await node.produce(producer.wif)
  check((await H.delegatedTo(node, A.me)) === P, 'joined at the lower price')
  const ctx12 = A.W.ctx({ feeRate: 24000, hints: () => [[P, Q], []] })
  let moves = 0
  for (let tgt = Q; ; tgt = tgt === Q ? P : Q) {
    const d = await SR.findDelegation(ctx12)
    let mv; try { mv = await SR.buildMove(ctx12, d, tgt) } catch (e) { if (e.code !== 'move-unaffordable') throw e; break }
    await A.W.broadcast(mv.rawHex); await node.produce(producer.wif); moves++
  }
  const last = await SR.findDelegation(ctx12)
  log(`  ${moves} moves made (from Node, at the same rate); ${last.atoms} left with the pool`)
  await reload(); await openStake()
  await untilPage("document.querySelector('#btnUndelegate').style.display!=='none'", 'in a pool')
  const other = last.signer === P ? Q : P
  await page.waitFor("!document.getElementById('btnDelegate').disabled", 90000)
  await page.eval(`(()=>{ const i=document.getElementById('delegSigner'); i.value=${JSON.stringify(other)}; document.getElementById('btnDelegate').click(); return true })()`)
  await page.waitFor(`document.getElementById('delegErr').textContent.includes('Leave this pool, then join the other one')`, 60000)
  check((await mempool()).length === 0 && !(await page.eval(modalWith('Move to'))), 'the move is refused before any review or signature, with the way forward')
  await page.eval("document.getElementById('delegErr').scrollIntoView({block:'center'})")
  await shot('F3-move-refused.png')
  // tSEQ priced 500 times lower: even the network's minimum costs more than the membership holds.
  await setSeqPrice(500)
  await reload(); await pageRateIs(500); await openStake()
  await untilPage("document.querySelector('#btnUndelegate').style.display!=='none'", 'in a pool')
  await clickReady('btnUndelegate')
  await page.waitFor(`document.getElementById('delegErr').textContent.includes('leaving this pool costs more than the membership holds')`, 60000)
  check((await mempool()).length === 0 && !(await page.eval(modalWith('Leave this pool?'))), 'leaving at that price: refused in Ambra\'s words, nothing signed')
  await page.eval("document.getElementById('delegErr').scrollIntoView({block:'center'})")
  await shot('F4-leave-unaffordable.png')
  // 200 times lower: the wallet's rate is more than it holds, the minimum is not: it pays what it holds.
  await setSeqPrice(200)
  await reload(); await pageRateIs(200); await openStake()
  await untilPage("document.querySelector('#btnUndelegate').style.display!=='none'", 'in a pool')
  log('    the page reads /feerates: ' + await page.eval("fetch('/feerates').then(r=>r.text())"))
  await clickReady('btnUndelegate')
  await confirmModal('Leave this pool?')
  await shot('F5-leave-pays-what-it-holds.png')
  await clickConfirm(); await gone('Leave this pool?')
  const lvId = (await mempool())[0]
  const lvTx = await node.rpc('getrawtransaction', lvId, true)
  const back = lvTx.vout.reduce((t, o) => t + (o.scriptPubKey && o.scriptPubKey.type !== 'fee' && o.value ? Math.round(o.value * 1e8) : 0), 0)
  log(`  the leave pays ${Number(last.atoms) - back} of the ${last.atoms} the membership holds; ${back} comes back`)
  const floorBack = Number(SR.returnFloorAtoms({ policyRate: Math.floor(100_000_000 / 200) }))
  check(back === floorBack, `it pays what the membership holds above the ${floorBack} that comes back (the node's dust at that price)`)
  await node.produce(producer.wif)
  check((await H.delegatedTo(node, A.me)) === undefined, 'and that leave is mined')
  await setSeqPrice(1)

  }
  if (run('B')) {
  // ---------- B: take back now; no pool producing ----------
  log('\n== B: take back now ==')
  board = BOARDS.empty
  const B = await phrase('B', { csv: UNBONDING })
  for (let i = 0; i < UNBONDING; i++) await node.produce(producer.wif)
  await openPage(B)
  await question()
  const qb = await text('#idleStakeQ')
  check(qb.includes(IDLE_WORDS.noPoolFits) && qb.includes(IDLE_WORDS.takeBackNow), 'a pool is making blocks but none can be suggested: said so; the lock has passed: take back at once')
  check(await page.eval("document.querySelector('#idleDelegate').disabled"), 'Join cannot be pressed with no pool to offer')
  await shotQuestion('B1-question-no-pools')
  await page.eval("document.querySelector('#idleWithdraw').click()")
  await confirmModal('Take back 50 tSEQ?')
  check((await mempool()).length === 0, 'nothing sent before the confirmation')
  await shot('B2-take-back-review.png')
  await clickConfirm()
  await gone('Take back 50 tSEQ?')
  check((await mempool()).length === 1, 'the take-back is sent')
  await node.produce(producer.wif)
  check(!(await staked(B.me)), 'node: no longer staked')
  await untilPage("document.querySelector('#stakeList').textContent.includes('Taking back')", 'taking back')
  await shot('B3-taking-back.png')
  await untilChain(async () => page.eval("!!document.querySelector('#stakeStepNotice')"), 'a notice once it can return')
  check((await mempool()).length === 0 && !(await page.eval(modalWith('to your wallet?'))), 'a notice only: nothing built, nothing sent')
  await shot('B4-return-notice.png')
  await page.eval("document.querySelector('#stepNoticeGo').click()")
  await confirmModal('to your wallet?')
  await shot('B5-return-review.png')
  await clickConfirm()
  await gone('to your wallet?')
  check((await mempool()).length === 1, 'the return is sent once confirmed')
  await node.produce(producer.wif)
  await B.W.sync()
  check(BigInt(B.W.wollet.balance().toJSON()[policy] || 0) > 99n * COIN, 'the stake is back in the wallet')

  }
  if (run('C')) {
  // ---------- C: take back when it unlocks ----------
  log('\n== C: take back when it unlocks ==')
  board = BOARDS.full
  const C = await phrase('C', { csv: UNBONDING })
  await openPage(C)
  await question()
  check((await text('#idleStakeQ')).includes('It is locked until about'), 'the lock has not passed: a reminder')
  check((await text('#idleWithdraw')) === IDLE_WORDS.takeBackLaterButton, 'the button says so')
  await shotQuestion('C1-question-locked')
  await page.eval("document.querySelector('#idleWithdraw').click()")
  await sleep(1500)
  check((await mempool()).length === 0, 'nothing is signed now')
  await openStake()
  check((await text('#stakeList')).includes(IDLE_WORDS.reminderSet) && (await text('#stakeList')).includes(IDLE_WORDS.keepStaked), 'the stake says it will be asked about, and offers Keep staked')
  await shot('C2-reminder-set.png')
  await untilChain(async () => page.eval("!!document.querySelector('#stakeStepNotice')"), 'a notice once the lock passes')
  check((await text('#stakeStepNotice')).includes(IDLE_WORDS.dueTitle) && !(await page.eval(modalWith('Take back 50 tSEQ?'))) && (await mempool()).length === 0,
    'a notice only: "Your stake\u2019s lock has passed.", nothing built, nothing sent')
  await shot('C3-reminder-notice.png')
  await page.eval("document.querySelector('#stepNoticeGo').click()")
  await confirmModal('Take back 50 tSEQ?')
  await shot('C4-take-back-review.png')
  await clickConfirm(); await gone('Take back 50 tSEQ?')
  await node.produce(producer.wif)
  check(!(await staked(C.me)), 'node: taken back once confirmed')
  await untilChain(async () => page.eval("!!document.querySelector('#stakeStepNotice')"), 'then a notice to return it')
  await page.eval("document.querySelector('#stepNoticeGo').click()")
  await confirmModal('to your wallet?')
  await clickConfirm(); await gone('to your wallet?')
  await node.produce(producer.wif)
  await C.W.sync()
  check(BigInt(C.W.wollet.balance().toJSON()[policy] || 0) > 99n * COIN, 'the stake is back in the wallet')

  }
  if (run('E')) {
  // ---------- E: a reminder, then a join before the lock passes ----------
  log('\n== E: reminder dropped ==')
  const E = await phrase('E', { csv: UNBONDING })
  await openPage(E)
  await question()
  await page.eval("document.querySelector('#idleWithdraw').click()")
  await sleep(1000)
  await openStake()
  await page.waitFor("!document.getElementById('btnDelegate').disabled", 90000)
  await page.eval(`(()=>{ const i=document.getElementById('delegSigner'); i.value=${JSON.stringify(P)}; document.getElementById('btnDelegate').click(); return true })()`)
  await confirmModal('Join Pool ' + P.slice(0, 8))
  await clickConfirm(); await gone('Join Pool '); await node.produce(producer.wif)
  check((await H.delegatedTo(node, E.me)) === P, 'joined before the lock passed')
  for (let i = 0; i < UNBONDING + 1; i++) await node.produce(producer.wif)
  await reload(); await openStake(); await sleep(8000); await openStake(); await sleep(4000)
  check(!(await page.eval(modalWith('Take back'))) && !(await page.eval("!!document.querySelector('#stakeStepNotice')")) && (await mempool()).length === 0, 'at the lock: no notice, no review, nothing sent')
  check(await page.eval("JSON.parse(localStorage.getItem('swk.sequentia.stakes')).every(s=>!s.withdraw)"), 'the reminder is dropped without a word')
  await shot('E1-reminder-dropped.png')

  }
  if (run('D')) {
  // ---------- D: Not now; a coin set aside by an interrupted join ----------
  log('\n== D: not now ==')
  board = BOARDS.full
  const D = await phrase('D', { csv: 43200 })
  await openPage(D)
  await question()
  await shotQuestion('D1-question')
  await page.eval("document.querySelector('#idleLater').click()")
  check(!(await page.eval("!!document.querySelector('#idleStakeQ')")), 'Not now closes it')
  // A join stored by an earlier version of the wallet, as it kept them: dropped at the first start,
  // and said once; its coin at the staking address is counted like any other.
  await page.eval("(()=>{ localStorage.setItem('swk.sequentia.pendingDelegation', JSON.stringify({ authHex: '00', createHex: '00', createTxid: '00', time: 1 })); return true })()")
  await reload()
  await openStake()
  await untilPage(`document.querySelector('#delegAlerts').textContent.includes(${JSON.stringify(STAKE_WORDS.noticeEarlier)})`, 'the one sentence about the earlier join')
  check(await page.eval("localStorage.getItem('swk.sequentia.pendingDelegation') === null"), 'the stored join is dropped')
  check((await text('#delegStatus')) === STAKE_WORDS.notInPool, 'the pool card: not in a pool')
  check(!(await text('#delegAlerts')).includes('set aside'), 'no sentence about a waiting coin')
  await shot('D2-not-now-stake-tab.png')
  await reload(); await openStake(); await sleep(3000)
  check(!(await text('#delegAlerts')).includes(STAKE_WORDS.noticeEarlier), '  said once')
  await reload()
  await sleep(20000)
  check(!(await page.eval("!!document.querySelector('#idleStakeQ')")), 'reloaded: not asked again')
  // A second stake arrives: only it is asked about.
  const d2 = await H.bond(node, D.W, producer, 30n * COIN, 43200)
  await reload()
  await question()
  check((await text('#idleStakeQ')).includes('Your 30 tSEQ stake'), 'a new stake: asked about it alone')
  await page.eval("document.querySelector('#idleLater').click()")
  void d2
  // A join another browser of the phrase did not finish: its payment is at the staking address, no
  // record after it. Later, from the Stake tab, a join from that coin, paying nothing more.
  await D.W.sync()
  const unfinished = await D.W.payKey(D.me, 100_750n)
  await D.W.broadcast(unfinished.hex)
  await H.inBlock(node, producer, [unfinished.txid], 'D: a payment to the staking address, with no record after it')
  await reload()
  await openStake()
  await page.waitFor("!document.getElementById('btnDelegate').disabled", 90000)
  await page.eval(`(()=>{ const i=document.getElementById('delegSigner'); i.value=${JSON.stringify(P)}; document.getElementById('btnDelegate').click(); return true })()`)
  await confirmModal('Join Pool ' + P.slice(0, 8))
  check(!(await page.eval(modalWith('Uses'))) && !(await page.eval(modalWith('set aside'))), 'the review names no coin: the pool, what is kept, the fee')
  await shot('D3-join-from-the-staking-address.png')
  await D.W.sync()
  const fits = await SR.keyCoinFor(D.W.ctx())
  await clickConfirm(); await gone('Join Pool ')
  check((await mempool()).length === (fits ? 1 : 2), fits ? 'one transaction: the record, from the coin at the staking address'
    : 'no coin at the staking address fits: the join pays first, two transactions')
  await node.produce(producer.wif)
  check((await H.delegatedTo(node, D.me)) === P, 'node: lent to P')

  }
  if (run('I')) {
  // ---------- I: what this session's fees, a moved price and a waiting record change ----------
  log('\n== I: fees not read yet, a price that moves before Confirm, a refusal, a replaced record ==')
  board = BOARDS.full
  await setSeqPrice(1)
  const Ii = await phrase('I', { csv: UNBONDING })
  // 1. The page opens before this session's fees are read: the Stake tab's buttons wait.
  feeRatesServe = { mode: 'hold' }
  await openPage(Ii)
  await openStake()
  await page.waitFor(`(document.getElementById('stakeRatesLine')||{}).textContent && document.getElementById('stakeRatesLine').textContent.includes(${JSON.stringify(STAKE_WORDS.ratesReading)})`, 90000)
  check(await page.eval("document.getElementById('btnDelegate').disabled"), 'before the fees are read: Join waits, with a plain line')
  check(!(await page.eval("!!document.querySelector('#idleStakeQ')")) && (await mempool()).length === 0, '  no question asked, nothing built')
  await page.eval("document.getElementById('stakeRatesLine').scrollIntoView({block:'center'})")
  await shot('I1-fees-being-read.png')
  // 2. The read fails: said so, with Try again.
  feeRatesServe = { mode: 'fail' }; releaseHeld(); releaseHeld = () => {}
  await page.waitFor("!!document.getElementById('stakeRatesRetry')", 90000)
  check((await text('#stakeRatesLine')).includes(STAKE_WORDS.ratesFailed), 'a failed read is said so, with Try again')
  await page.eval("document.getElementById('stakeRatesLine').scrollIntoView({block:'center'})")
  await shot('I2-fees-not-read.png')
  feeRatesServe = { mode: 'node' }
  await page.eval("document.getElementById('stakeRatesRetry').click()")
  await page.waitFor("document.getElementById('stakeRatesLine').style.display==='none' && !document.getElementById('btnDelegate').disabled", 60000)
  check(true, '  Try again reads them, and the buttons are ready')
  await sleep(4000)
  if (await page.eval("!!document.querySelector('#idleStakeQ')")) await page.eval("document.querySelector('#idleLater').click()")
  // 3. A join reviewed at one price, confirmed after tSEQ fell 25 times on the node: nothing is
  // sent, and the review opens again with today's figures.
  await page.waitFor("!document.getElementById('btnDelegate').disabled", 90000)
  await page.eval(`(()=>{ const i=document.getElementById('delegSigner'); i.value=${JSON.stringify(P)}; document.getElementById('btnDelegate').click(); return true })()`)
  await confirmModal('Join Pool ' + P.slice(0, 8))
  const shownBefore = await page.eval("[...document.querySelectorAll('.modal')].pop().textContent")
  await setSeqPrice(25)
  await clickConfirm()
  await page.waitFor("!!document.getElementById('stakeReviewChanged')", 90000)
  check((await mempool()).length === 0, 'the price fell before Confirm: nothing sent')
  check((await text('#stakeReviewChanged')) === SR.STEP_CHANGED, '  the review opens again, saying why')
  check((await page.eval("[...document.querySelectorAll('.modal')].pop().textContent")) !== shownBefore, '  with the new figures')
  await shot('I3-review-again.png')
  await clickConfirm(); await gone('Join Pool ')
  check((await mempool()).length === 2, '  confirmed again: sent')
  await node.produce(producer.wif)
  check((await H.delegatedTo(node, Ii.me)) === P, '  and mined')
  // 4. A refusal by the network, in plain words: the page holds rates the node no longer uses.
  await untilPage("document.querySelector('#btnUndelegate').style.display!=='none' && document.querySelector('#delegStatus').textContent.startsWith('In Pool ')", 'in a pool')
  feeRatesServe = { mode: 'fixed', rates: { bitcoin: 100_000_000 } }
  await clickReady('btnUndelegate')
  await confirmModal('Leave this pool?')
  await clickConfirm()
  // The rule's sentence for a send the node refused, its reason in plain words.
  await page.waitFor(`[...document.querySelectorAll('.modal .status')].some(x=>x.textContent===${JSON.stringify(STAKE_WORDS.notTaken('leave', STAKE_WORDS.reasonFee))})`, 90000)
  const said = await page.eval("[...document.querySelectorAll('.modal .status')].map(x=>x.textContent).join(' ')")
  check((await mempool()).length === 0 && !/relay|insufficient|RPC|sendrawtransaction/.test(said), 'the network refused the leave: said in plain words, nothing moved')
  check(await page.eval("[...document.querySelectorAll('.modal button.primary')].pop().disabled"), '  and that review cannot be confirmed again')
  await shot('I4-refused-plain-words.png')
  await page.eval("[...document.querySelectorAll('.modal')].pop().querySelector('button.ghost').click()")
  feeRatesServe = { mode: 'node' }
  await clickReady('btnUndelegate')
  await confirmModal('Leave this pool?')
  // Planned on the rates the page read last (those served fixed), Confirm reads the node's: the
  // review opens again with today's figures, and that one is sent.
  await clickConfirm()
  // Either the leave is sent, or its review opens again (after a fresh reading, so there is a
  // moment with no review on screen): wait for one of the two, then confirm the new review.
  for (let k = 0; k < 120 && !(await mempool()).length; k++) {
    if (await page.eval("!!document.getElementById('stakeReviewChanged')")) { log('    the leave\'s review opened again on today\'s rates'); await clickConfirm(); break }
    await sleep(1000)
  }
  await gone('Leave this pool?')
  for (let k = 0; k < 60 && !(await mempool()).length; k++) await sleep(1000)
  log('    the card says: ' + (await text('#delegErr')) + ' | ' + (await text('#delegStatus')))
  await node.produce(producer.wif)
  check((await H.delegatedTo(node, Ii.me)) === undefined, '  the leave at today\'s rates is mined')
  // 5. A join waiting for the network: the card says so, with the time by which the network drops
  // it, and offers no pool step until it is taken.
  await setSeqPrice(1)
  await reload(); await pageRateIs(1); await openStake()
  await untilPage("document.querySelector('#delegStatus').textContent==='You are not in a pool.'", 'not in a pool')
  await page.waitFor("!document.getElementById('btnDelegate').disabled", 90000)
  await page.eval(`(()=>{ const i=document.getElementById('delegSigner'); i.value=${JSON.stringify(P)}; document.getElementById('btnDelegate').click(); return true })()`)
  await confirmModal('Join Pool ' + P.slice(0, 8))
  await clickConfirm(); await gone('Join Pool ')
  await reload(); await openStake()
  await untilPage("document.querySelector('#delegStatus').textContent.startsWith('Joining Pool ')", 'joining, waiting')
  check((await text('#delegStatus')).endsWith(': waiting for a block.') && await page.eval("(b=>b.style.display==='none'||b.disabled)(document.getElementById('btnDelegate'))"), 'joining: waiting for a block; no pool step offered')
  check(!(await page.eval("document.querySelector('#stakeList button[data-step]') && document.querySelector('#stakeList button[data-step]').disabled")), '  taking a stake back stays available')
  await shot('I5-join-waiting.png')
  await node.produce(producer.wif)
  check((await H.delegatedTo(node, Ii.me)) === P, '  mined')
  // 7. An explorer that stops answering on an open page: "could not read", nothing about pools
  // offered, nothing concluded, and the figures keep the membership the last reading found.
  await untilPage("document.querySelector('#delegStatus').textContent.startsWith('In Pool ')", 'in a pool')
  const headBefore = await text('#balTotal')
  apiFail = true
  await untilPage(`document.querySelector('#delegStatus').textContent === ${JSON.stringify(STAKE_WORDS.couldNotRead)}`, 'could not read')
  check(await page.eval("document.getElementById('btnDelegate').disabled && document.getElementById('btnUndelegate').style.display==='none'"), 'could not read: no pool step, and not "not in a pool"')
  check((await text('#balTotal')) === headBefore, `  the headline keeps the membership: ${headBefore}`)
  await shot('I7-could-not-read.png')
  apiFail = false
  await reload(); await openStake()
  // 6. The pool list: an announced change in the card's words; the key field in plain words.
  await untilPage("document.querySelector('#delegStatus').textContent.startsWith('In Pool ')", 'in a pool')
  const list = await text('#poolList')
  check(list.includes('This pool has announced a change to what it pays') && !list.includes('binds in'), 'the pool list says an announced change as the card does')
  check((await page.eval("document.querySelector('label[for], .field .lbl') && [...document.querySelectorAll('.field .lbl')].some(l=>l.textContent==='Or paste a pool’s key')")) &&
        (await page.eval("document.getElementById('delegSigner').placeholder")) === '', '  "Or paste a pool’s key", with no key format shown')
  await page.eval("document.getElementById('poolList').scrollIntoView({block:'start'})")
  await shot('I6-pool-list.png')
  }

  if (run('J')) {
  // ---------- J: the Stake page's list in the question's order; a pool at a third or more ----------
  log('\n== J: the pool list\'s order, and a pool at a third or more ==')
  board = BOARDS.full
  await setSeqPrice(1)
  const Jj = await phrase('J', { csv: UNBONDING })
  await openPage(Jj)
  await openStake()
  await page.waitFor("document.querySelectorAll('#poolList .item').length >= 3 && !document.getElementById('btnDelegate').disabled", 90000)
  if (await page.eval("!!document.querySelector('#idleStakeQ')")) await page.eval("document.querySelector('#idleLater').click()")
  const names = await page.eval("[...document.querySelectorAll('#poolList .item .mono')].map(x=>x.textContent)")
  const lines = await page.eval("[...document.querySelectorAll('#poolList .item')].map(x=>x.textContent)")
  check(names.indexOf('Pool ' + P.slice(0, 8)) < names.indexOf('Pool ' + Q.slice(0, 8)), 'producing their share, the smallest first: P before Q', names.join(', '))
  check(names[names.length - 1] === 'Pool ' + U.slice(0, 8), 'the pool at 55% is listed, last')
  const uLine = lines[lines.length - 1]
  // As the node counts weight: the fixture's pools and this stake are all under its minimum stake
  // (40,000), so none of them is re-counted and all stake stays 2,000: 1,150 of 2,000.
  check(uLine.includes('With your stake in it, this pool would hold 57.5% of all stake: a third or more.'), '  with the line that says so (1,150 of 2,000)')
  check(lines.slice(0, -1).every((l) => !l.includes('a third or more')), '  and only that one')
  await page.eval("document.querySelectorAll('#poolList .item')[document.querySelectorAll('#poolList .item').length-1].scrollIntoView({block:'center'})")
  await shot('J1-pool-list-order.png')
  await page.eval("(()=>{ const it=[...document.querySelectorAll('#poolList .item')].pop(); it.click(); document.getElementById('btnDelegate').click(); return true })()")
  await confirmModal('Join Pool ' + U.slice(0, 8))
  const rv = await page.eval("[...document.querySelectorAll('.modal')].pop().textContent")
  check(rv.includes('Its size') && rv.includes('a third or more.'), 'the join\'s review carries the same line as a row')
  check((await mempool()).length === 0, '  nothing signed or sent by the review')
  await shot('J2-join-review-large-pool.png')
  await page.eval("[...document.querySelectorAll('.modal')].pop().querySelector('button.ghost').click()")
  }

  if (run('H')) {
  // ---------- H: two stakes in no pool; Take back handles one, named ----------
  log('\n== H: two stakes ==')
  board = BOARDS.full
  const Hh = await phrase('H', { csv: UNBONDING })
  const second = await H.bond(node, Hh.W, producer, 45n * COIN, UNBONDING)
  Hh.stakes.push({ pubkey: Hh.me, csv: UNBONDING, period: 'test', atoms: String(45n * COIN), txid: second, time: Date.now() })
  for (let i = 0; i < UNBONDING; i++) await node.produce(producer.wif)
  await openPage(Hh)
  await question()
  const qh = await text('#idleStakeQ')
  check(qh.includes('Your 2 stakes, 95 tSEQ in all, are in no pool') && /This takes back your (50|45) tSEQ stake\. Your other stakes stay as they are/.test(qh), 'two stakes: the question says so, and names the one Take back handles')
  await shotQuestion('H1-two-stakes')
  await page.eval("document.querySelector('#idleWithdraw').click()")
  await confirmModal('Take back ')
  await clickConfirm(); await gone('Take back ')
  check((await mempool()).length === 1, 'one stake taken back')
  await node.produce(producer.wif)
  const left = await page.eval("JSON.parse(localStorage.getItem('swk.sequentia.idleAsked.' + " + JSON.stringify(Hh.me) + "))")
  check(Object.keys(left.answers).length === 1, 'only that stake is answered')
  await reload()
  await question()
  check(/Your (45|50) tSEQ stake/.test(await text('#idleStakeQ')) && !(await text('#idleStakeQ')).includes('Your 95 tSEQ'), 'the other is asked about next time, alone')
  await shotQuestion('H2-the-other-stake')
  await page.eval("document.querySelector('#idleLater').click()")
  }

  if (run('L')) {
  // ---------- L: a join whose tSEQ is confidential, or not in a block yet ----------
  log('\n== L: where the tSEQ for a join is ==')
  board = BOARDS.full
  const fresh = async (name) => {
    const mnemonic = lwkm.Mnemonic.fromRandom(12).toString()
    const W = await H.wallet(node, hs.url, lwkm, mnemonic)
    return { W, mnemonic, me: W.signer.stakerPublicKey(), stakes: [] }
  }
  const joinP = async () => {
    await page.waitFor("!document.getElementById('btnDelegate').disabled", 90000)
    await page.eval(`(()=>{ const i=document.getElementById('delegSigner'); i.value=${JSON.stringify(P)}; document.getElementById('btnDelegate').click(); return true })()`)
  }
  const saysErr = (w, what) => page.waitFor(`(document.getElementById('delegErr').childNodes[0]||{}).nodeValue === ${JSON.stringify(w)}`, 120000).then(() => check(true, what))
  // 1. Its tSEQ in three states, none enough alone: 50,000 explicit, 60,000 at its confidential
  // address, 30,000 not in a block yet.
  const Lc = await fresh('L')
  const payL = async (to, atoms, blind) => {
    await W0.sync()
    const b = W0.network.txBuilder()[blind ? 'addRecipient' : 'addExplicitRecipient'](to, atoms, new lwkm.AssetId(policy)).feeRate(2000).finish(W0.wollet)
    return W0.broadcast(W0.wollet.finalize(W0.signer.sign(b)).extractTx().toString())
  }
  await H.inBlock(node, producer, [await payL(new lwkm.Address(Lc.W.address()), 50_000n, false)], 'L: 50,000 explicit')
  await H.inBlock(node, producer, [await payL(Lc.W.wollet.address(1).address(), 60_000n, true)], 'L: 60,000 to its confidential address')
  const lArriving = await payL(new lwkm.Address(Lc.W.wollet.address(2).address().toUnconfidential().toString()), 30_000n, false)
  log('    L: 30,000 more, not in a block yet: ' + lArriving)
  const lHeld = async () => { await Lc.W.sync(); return Lc.W.joinCoins().filter((c) => c.asset === policy).map((c) => `${c.atoms} ${c.explicit ? 'explicit' : 'confidential'}${c.height == null ? ' (not in a block)' : ''}`).join(', ') }
  log('    it holds: ' + await lHeld())
  await openPage(Lc)
  await openStake()
  await joinP()
  await saysErr(STAKE_WORDS.joinCoinsConfidential, 'its join says the tSEQ is in confidential coins, and how to make it spendable')
  check(!(await page.eval("!!document.querySelector('.modal')")) && (await mempool()).filter((id) => id !== lArriving).length === 0, '  no review is opened, nothing is sent')
  await page.eval("document.getElementById('delegErr').scrollIntoView({block:'center'})")
  await shot('L1-join-confidential-coins.png')
  check(await page.eval(`(()=>{ const b=document.querySelector('#delegErr button.wayout'); return !!b && b.textContent===${JSON.stringify(STAKE_WORDS.sendAllToSelf)} })()`), `  and under it, the button: "${STAKE_WORDS.sendAllToSelf}"`)
  // The button, with 30,000 from someone else still arriving: the Send tab's review of all of its
  // tSEQ to its own address in the clear; the payment still arriving is not spent.
  await page.eval("document.querySelector('#delegErr button.wayout').click()")
  await page.waitFor("(()=>{ const m=document.querySelector('.modal'); return !!(m && m.querySelector('button.primary')) || (document.querySelector('#sendErr')||{}).textContent })()", 120000)
  const lRow = await page.eval("document.querySelector('#recipients .rec .ravail').textContent + ' | amount ' + document.querySelector('#recipients .rec .ramt').value + ' | to ' + document.querySelector('#recipients .rec .raddr').value")
  const lReview = await page.eval("(([...document.querySelectorAll('.modal')].pop()||{}).innerText||'').replace(/\\s+/g,' ') + ' | ' + ((document.querySelector('#sendErr')||{}).textContent||'')")
  log('    the button: the Send row ' + lRow + '; the review: ' + lReview.slice(0, 200))
  await shot('L4-send-all-to-myself-review.png')
  await page.eval("[...document.querySelectorAll('.modal button.primary')].pop().click()")
  let selfPay = null
  for (let k = 0; k < 120 && !selfPay; k++) { selfPay = (await mempool()).find((id) => id !== lArriving) || null; if (!selfPay) await sleep(500) }
  if (!selfPay) log('    after Confirm: ' + (await page.eval("(([...document.querySelectorAll('.modal')].pop()||{}).innerText||'').replace(/\\s+/g,' ') + ' | ' + ((document.querySelector('#sendErr')||{}).textContent||'')")))
  const sp = selfPay ? await node.rpc('getrawtransaction', selfPay, true) : { vin: [], vout: [] }
  const outs = sp.vout
  const filledL = (lRow.match(/amount ([0-9.]+)/) || [0, ''])[1]
  check(!!selfPay && lReview.includes(filledL) && /tSEQ/.test(lReview) && /Fee/.test(lReview), `  all of its tSEQ to itself, through the ordinary review (amount ${filledL}, its fee in tSEQ)`)
  check(outs.length === 2 && outs.every((o) => o.value != null) && outs.filter((o) => o.scriptPubKey && o.scriptPubKey.hex).length === 1 &&
    BigInt(Math.round(outs.find((o) => o.scriptPubKey && o.scriptPubKey.hex).value * 1e8)) === BigInt(Math.round(Number(filledL) * 1e8)),
    `  one output in the clear (${outs.map((o) => o.value != null ? Math.round(o.value * 1e8) + ' explicit' : 'confidential').join(', ')}) to the wallet's own address, and the fee; no change`)
  check(!sp.vin.some((v) => v.txid === lArriving), '  the payment from someone else still arriving is not spent')
  await H.inBlock(node, producer, [selfPay, lArriving].filter(Boolean), '  that payment and the 30,000, in a block')
  await Lc.W.sync()
  check(Lc.W.wollet.utxos().some((u) => u.outpoint().txid().toString() === selfPay), '  it lands at an address of the wallet\'s own')
  log('    it then holds: ' + await lHeld())
  await page.eval("document.querySelector('[data-tab=receive]').click()")
  await page.eval("document.querySelector('.modal button.ghost') && [...document.querySelectorAll('.modal button')].forEach(b=>/Close|Cancel/.test(b.textContent)&&b.click())")
  await sleep(4000)
  await openStake()
  await joinP()
  await confirmModal('Join Pool ' + P.slice(0, 8))
  await shot('L2-join-after-paying-itself.png')
  await clickConfirm(); await gone('Join Pool ')
  const lj = await mempool()
  const ins = []
  for (const id of lj) for (const v of (await node.rpc('getrawtransaction', id, true)).vin) ins.push(v.txid)
  check(lj.length === 2 && ins.includes(selfPay), '  once that is in a block, the join is made from it')
  await node.produce(producer.wif)
  check((await H.delegatedTo(node, Lc.me)) === P, '  and mined')
  log('    after the join it holds: ' + await lHeld())
  // 2. Its tSEQ not in a block yet.
  const La = await fresh('L2')
  await W0.sync()
  const apay = W0.network.txBuilder().addExplicitRecipient(new lwkm.Address(La.W.address()), 100n * COIN, new lwkm.AssetId(policy)).feeRate(2000).finish(W0.wollet)
  const aid = await W0.broadcast(W0.wollet.finalize(W0.signer.sign(apay)).extractTx().toString())
  await openPage(La)
  await openStake()
  await joinP()
  await saysErr(STAKE_WORDS.joinCoinsArriving, 'a wallet whose tSEQ is not in a block yet: its join says so, with no amount or fee to change')
  check(!(await page.eval("!!document.querySelector('.modal')")) && (await mempool()).length === 1, '  no review is opened, nothing is sent')
  await page.eval("document.getElementById('delegErr').scrollIntoView({block:'center'})")
  await shot('L3-join-coins-arriving.png')
  await H.inBlock(node, producer, [aid], '  its tSEQ is in a block')
  await sleep(4000)
  await joinP()
  await confirmModal('Join Pool ' + P.slice(0, 8))
  check(true, '  then the join\'s review opens')
  await page.eval("[...document.querySelectorAll('.modal')].pop().querySelector('button.ghost').click()")
  }

  if (run('M')) {
  // ---------- M: Max of tSEQ, with one coin and with many ----------
  log('\n== M: Max of tSEQ drains the wallet ==')
  board = BOARDS.full
  const Mm = await phrase('M', { csv: UNBONDING })
  const X = await H.wallet(node, Mm.W.url, undefined, 'legal winner thank year wave sausage worth useful legal winner thank yellow')
  const maxTo = async (what) => {
    await page.eval("document.querySelector('[data-tab=send]').click()")
    await page.waitFor(`[...document.querySelectorAll('#recipients .rec .rasset option')].some(o=>o.value===${JSON.stringify(policy)})`, 60000)
    await page.eval(`(()=>{ const r=document.querySelector('#recipients .rec'); const s=r.querySelector('.rasset'); s.value=${JSON.stringify(policy)}; s.dispatchEvent(new Event('change'));
      const a=r.querySelector('.raddr'); a.value=${JSON.stringify(X.address())}; a.dispatchEvent(new Event('input')); return true })()`)
    await page.eval("(document.getElementById('btnSync')||{click(){}}).click()")
    await sleep(4000)
    await page.eval("document.querySelector('#recipients .rec .maxbtn').click()")
    await sleep(2000)
    log('    the send row: ' + (await page.eval("document.querySelector('#recipients .rec').innerText.replace(/\\s+/g,' ') + ' | amount ' + document.querySelector('#recipients .rec .ramt').value")))
    await page.eval("document.getElementById('btnReview').click()")
    await page.waitFor("(()=>{ const m=document.querySelector('.modal'); return !!(m && m.querySelector('button.primary')) || (document.querySelector('#sendErr')||{}).textContent })()", 120000)
    const review = await page.eval("(([...document.querySelectorAll('.modal')].pop()||{}).innerText||'').replace(/\\s+/g,' ') + ' | ' + ((document.querySelector('#sendErr')||{}).textContent||'')")
    log('    its review: ' + review)
    await page.eval("[...document.querySelectorAll('.modal button.primary')].pop().click()")
    let sent = null
    for (let k = 0; k < 120 && !sent; k++) { sent = (await mempool())[0] || null; if (!sent) await sleep(500) }
    if (!sent) log('    after Confirm: ' + (await page.eval("(([...document.querySelectorAll('.modal')].pop()||{}).innerText||'').replace(/\\s+/g,' ')")))
    const t = sent ? await node.rpc('getrawtransaction', sent, true) : { vin: [], vout: [] }
    const paid = t.vout.filter((o) => o.scriptPubKey && o.scriptPubKey.hex).map((o) => Math.round(o.value * 1e8))
    check(!!sent && paid.length === 1 && t.vout.length === 2,
      `Max of tSEQ, ${what}: accepted under the node's default relay policy; ${t.vin.length} input(s), one output of ${paid[0]} to the address and the fee, no change`)
    check(!!sent && review.includes(String(paid[0] / 1e8).replace(/0+$/, '')), '  its review shows what is sent')
    if (sent) { await node.produce(producer.wif); check((await node.rpc('getrawtransaction', sent, true)).confirmations >= 1, '  mined') }
    await page.eval("[...document.querySelectorAll('.modal button')].forEach(b=>/Close|Cancel/.test(b.textContent)&&b.click())")
  }
  // One coin (what is left of the phrase's payment after its stake).
  await openPage(Mm)
  await question()
  await page.eval("document.querySelector('#idleLater').click()")
  await maxTo('one coin')
  // Many coins, every one explicit (where a 1-atom change was refused as too small before).
  for (const atoms of [30_000_000n, 20_000_000n, 10_000_000n, 7_000_000n]) {
    await W0.sync()
    const b = W0.network.txBuilder().addExplicitRecipient(new lwkm.Address(Mm.W.wollet.address(3).address().toUnconfidential().toString()), atoms, new lwkm.AssetId(policy)).feeRate(2000).finish(W0.wollet)
    await H.inBlock(node, producer, [await W0.broadcast(W0.wollet.finalize(W0.signer.sign(b)).extractTx().toString())], `M: ${atoms} more`)
  }
  await maxTo('four explicit coins')
  await shot('M1-max-drains.png')
  // tSEQ still arriving beside coins in a block: Max fills what its row shows, and the review shows
  // the same; the payment still arriving is not among what is sent.
  const payPage = async (atoms, mine) => {
    await W0.sync()
    const b = W0.network.txBuilder().addExplicitRecipient(new lwkm.Address(Mm.W.wollet.address(4).address().toUnconfidential().toString()), atoms, new lwkm.AssetId(policy)).feeRate(2000).finish(W0.wollet)
    const id = await W0.broadcast(W0.wollet.finalize(W0.signer.sign(b)).extractTx().toString())
    if (mine) await H.inBlock(node, producer, [id], `M: ${atoms} in a block`)
    return id
  }
  const maxArriving = async (mode) => {
    await payPage(200_000_000n, true)
    const arriving = await payPage(30_000_000n, false)
    await page.eval("(document.getElementById('btnSync')||{click(){}}).click()")
    await sleep(5000)
    await page.eval("document.querySelector('[data-tab=send]').click()")
    await page.waitFor(`[...document.querySelectorAll('#recipients .rec .rasset option')].some(o=>o.value===${JSON.stringify(policy)})`, 60000)
    await page.eval(`(()=>{ const r=document.querySelector('#recipients .rec'); const s=r.querySelector('.rasset'); s.value=${JSON.stringify(policy)}; s.dispatchEvent(new Event('change'));
      const a=r.querySelector('.raddr'); a.value=${JSON.stringify(X.address())}; a.dispatchEvent(new Event('input')); r.querySelector('.ramt').value=''; return true })()`)
    await sleep(1500)
    await page.eval("document.querySelector('#recipients .rec .maxbtn').click()")
    await sleep(2500)
    const shown = await page.eval("document.querySelector('#recipients .rec .ravail').textContent")
    const filled = await page.eval("document.querySelector('#recipients .rec .ramt').value")
    await page.eval("document.getElementById('btnReview').click()")
    await page.waitFor("(()=>{ const m=document.querySelector('.modal'); return !!(m && m.querySelector('button.primary')) || (document.querySelector('#sendErr')||{}).textContent })()", 120000)
    const review = await page.eval("(([...document.querySelectorAll('.modal')].pop()||{}).innerText||'').replace(/\\s+/g,' ') + ' | ' + ((document.querySelector('#sendErr')||{}).textContent||'')")
    log(`    ${mode}: the row shows "${shown}", Max fills ${filled}; the review: ${review.slice(0, 120)}`)
    await page.eval("(()=>{ const b=[...document.querySelectorAll('.modal button.primary')].pop(); if(b) b.click(); return true })()")
    let sent = null
    for (let k = 0; k < 120 && !sent; k++) { sent = (await mempool()).find((id) => id !== arriving) || null; if (!sent) await sleep(500) }
    const t = sent ? await node.rpc('getrawtransaction', sent, true) : { vin: [], vout: [] }
    const toX = t.vout.filter((o) => o.scriptPubKey && o.scriptPubKey.hex && o.scriptPubKey.address === X.address()).map((o) => Math.round(o.value * 1e8))
    const filledAtoms = Math.round(Number(filled) * 1e8)
    check(!!sent && review.includes(filled) && toX[0] === filledAtoms,
      `Max of tSEQ, ${mode}, with ${30_000_000} still arriving: Max fills ${filled}, the review shows it, and ${toX[0]} is sent`)
    const ridesOn = t.vin.some((v) => v.txid === arriving)
    check(!!sent && !ridesOn && t.vout.length === 2, `  the payment still arriving is ${ridesOn ? '' : 'not '}among its inputs; ${t.vout.length - 1} output(s) besides the fee`)
    log(`    its ${t.vin.length} input(s) ${ridesOn ? 'include' : 'leave out'} the payment still arriving; outputs: ${t.vout.length}`)
    await H.inBlock(node, producer, [arriving, sent].filter(Boolean), '  both, in a block')
    await page.eval("[...document.querySelectorAll('.modal button')].forEach(b=>/Close|Cancel/.test(b.textContent)&&b.click())")
  }
  await maxArriving('default mode')
  await shot('M2-max-with-tseq-arriving.png')
  // The plain Send tab: developer mode.
  await page.eval("(()=>{ localStorage.setItem('swk.devMode','1'); return true })()")
  await reload()
  await maxArriving('developer mode')
  }

  if (run('R')) {
  // ---------- R: the pool card, row by row (the rule's R4), each row reached on the chain ----------
  log('\n== R: the pool card, row by row ==')
  board = BOARDS.full
  const R = await phrase('R', { csv: UNBONDING })
  await openPage(R)
  await page.eval("(q=>q&&q.remove())(document.getElementById('idleStakeQ'))")
  const W = STAKE_WORDS, name = (k) => 'Pool ' + k.slice(0, 8)
  // What the card shows: its sentence, and the buttons a person sees, in the order they come.
  const cardNow = async () => JSON.parse(await page.eval(`JSON.stringify({ st: document.getElementById('delegStatus').textContent,
    buttons: [...document.querySelectorAll('#delegNext button')].map(b => b.textContent)
      .concat(['btnDelegate','btnUndelegate'].map(i => document.getElementById(i)).filter(b => b.style.display!=='none').map(b => b.textContent)) })`))
  const rowIs = async (n, words, buttons, file) => {
    await untilPage(`document.getElementById('delegStatus').textContent === ${JSON.stringify(words)}`, `row ${n}: ${words}`)
    await page.eval("(q=>q&&q.remove())(document.getElementById('idleStakeQ'))")
    const c = await cardNow()
    check(c.st === words && JSON.stringify(c.buttons) === JSON.stringify(buttons), `row ${n}: "${words}" with [${buttons.join(', ')}]`, JSON.stringify(c))
    await page.eval("document.getElementById('delegStatus').scrollIntoView({block:'center'})")
    await shot(file)
  }
  const closeReview = () => page.eval("[...document.querySelectorAll('.modal')].forEach(m => m.remove())")
  const confirmAndWait = async (title) => {
    await confirmModal(title); await clickConfirm()
    await page.waitFor(`!${modalWith(title)} || [...document.querySelectorAll('.modal .status.err')].some(x=>x.textContent.length)`, 120000)
    await sleep(500); await closeReview()
  }
  const joinFromCard = async (signer) => {
    await page.waitFor("!document.getElementById('btnDelegate').disabled", 90000)
    await page.eval(`(()=>{ document.getElementById('delegSigner').value=${JSON.stringify(signer)}; document.getElementById('btnDelegate').click(); return true })()`)
  }
  const clickNext = (id) => page.eval(`document.getElementById(${JSON.stringify(id)}).click()`)
  const joinRows = [W.joinAgain, W.chooseAnother, W.sendAllToSelf]

  await rowIs(10, W.notInPool, [W.joinButton], 'R10-not-in-a-pool.png')
  // A join whose payment and record never reach a node: the network has not shown it.
  failSend = true
  await joinFromCard(P); await confirmAndWait('Join ' + name(P))
  failSend = false
  check((await mempool()).length === 0, 'the join cut before any node had it')
  await rowIs(9, W.joinUnseen, joinRows, 'R9-not-shown.png')
  await clickNext('stakeChooseAnother')
  check(JSON.stringify((await cardNow()).buttons) === JSON.stringify([...joinRows, W.joinButton]), 'Choose another pool: the list\'s Join is offered')
  // Its last block passes, where the statements rule binds.
  const tip0 = await node.tip()
  while ((await node.tip()) < tip0 + 145) await node.produce(producer.wif)
  await rowIs(6, W.joinLate, joinRows, 'R6-not-in-time.png')
  // Join again: its payment spends the noted payment's coins.
  await clickNext('stakeJoinAgain'); await confirmAndWait('Join ' + name(P))
  await rowIs(5, W.joinHeld(name(P)), [], 'R5-joining.png')
  await node.produce(producer.wif)
  await rowIs(4, W.inPoolRow(name(P)), [W.moveButton, W.leaveButton], 'R4-in-a-pool.png')
  // A move whose record never reaches a node, then Move again.
  failRecord = true
  await joinFromCard(Q); await confirmAndWait('Move to ' + name(Q))
  failRecord = false
  await rowIs(3, W.stepUnseen('move') + ' ' + W.stepAgain, [W.moveAgain, W.leaveButton], 'R3-move-not-shown.png')
  await clickNext('stakeMoveAgain'); await confirmAndWait('Move to ' + name(Q))
  await rowIs(2, W.stepHeld('move', name(Q)), [], 'R2-moving.png')
  await node.produce(producer.wif)
  await rowIs(4, W.inPoolRow(name(Q)), [W.moveButton, W.leaveButton], 'R4-in-the-new-pool.png')
  // A leave that never reaches a node, then Leave again.
  failSend = true
  await clickReady('btnUndelegate'); await confirmAndWait(W.leaveTitle)
  failSend = false
  await rowIs(3, W.stepUnseen('leave') + ' ' + W.stepAgain, [W.leaveAgain, W.moveButton], 'R3-leave-not-shown.png')
  await clickNext('stakeLeaveAgain'); await confirmAndWait(W.leaveTitle)
  await rowIs(2, W.stepHeld('leave', name(Q)), [], 'R2-leaving.png')
  await node.produce(producer.wif)
  await rowIs(10, W.notInPool, [W.joinButton], 'R10-left.png')
  // A join whose payment reaches the network and whose record does not.
  failRecord = true
  await joinFromCard(P); await confirmAndWait('Join ' + name(P))
  failRecord = false
  await rowIs(8, W.joinPayHeld, joinRows, 'R8-payment-waiting.png')
  await node.produce(producer.wif)
  await rowIs(7, W.joinPaid, joinRows, 'R7-payment-in-a-block.png')
  await clickNext('stakeJoinAgain'); await confirmAndWait('Join ' + name(P))
  await rowIs(5, W.joinHeld(name(P)), [], 'R5-joining-again.png')
  await node.produce(producer.wif)
  await rowIs(4, W.inPoolRow(name(P)), [W.moveButton, W.leaveButton], 'R4-joined.png')
  // The explorer does not answer.
  apiFail = true
  await rowIs(1, W.couldNotRead, [W.reload], 'R1-could-not-read.png')
  apiFail = false
  await clickNext('stakeReload')
  await rowIs(4, W.inPoolRow(name(P)), [W.moveButton, W.leaveButton], 'R4-read-again.png')
  }

  if (run('O')) {
  // ---------- O: the pool board does not answer; another device of the phrase moved the membership ----------
  log('\n== O: the pool board does not answer, after another device of the phrase moved the membership ==')
  board = BOARDS.full
  boardFail = false
  const Oo = await phrase('O', { csv: UNBONDING })
  await openPage(Oo)
  await question()
  await page.eval("document.querySelector('#idleLater').click()")
  await openStake()
  await page.waitFor("!document.getElementById('btnDelegate').disabled", 90000)
  await page.eval(`(()=>{ const i=document.getElementById('delegSigner'); i.value=${JSON.stringify(P)}; document.getElementById('btnDelegate').click(); return true })()`)
  await confirmModal('Join Pool ' + P.slice(0, 8))
  await clickConfirm(); await gone('Join Pool ')
  await H.inBlock(node, producer, await mempool(), '  this page joins pool P')
  await untilPage("document.querySelector('#delegStatus').textContent.startsWith('In Pool ')", 'in a pool')
  // Another device of the phrase moves the membership to Q.
  await Oo.W.sync()
  const od = await SR.findDelegation(Oo.W.ctx({ hints: () => [[P, Q], []] }))
  const omv = await SR.buildMove(Oo.W.ctx(), od, Q)
  await Oo.W.broadcast(omv.rawHex)
  await H.inBlock(node, producer, [omv.txid], '  another device moves it to pool Q')
  boardFail = true
  const readCard = async () => {
    const st = await text('#delegStatus'), pool = await text('#delegPool'), join = await page.eval("!document.getElementById('btnDelegate').disabled && document.getElementById('btnDelegate').textContent")
    return { st, pool, join }
  }
  for (const [what, forget] of [['a page that remembers pool P', false], ['a page that remembers no pool', true]]) {
    if (forget) await page.eval("(()=>{ localStorage.removeItem('swk.sequentia.signerHints'); return true })()")
    await reload(); await openStake()
    await untilPage("(()=>{ const t=document.querySelector('#delegStatus').textContent; return t.startsWith('In Pool ') || t==='You are not in a pool.' || t===" + JSON.stringify(STAKE_WORDS.couldNotRead) + " })()", 'a reading')
    await sleep(4000); await openStake(); await sleep(3000)
    const c = await readCard()
    log(`    ${what}, the board not answering: status "${c.st.slice(0, 80)}", pool "${c.pool}", Join offered: ${c.join || 'no'}`)
    const right = (c.st.startsWith('In Pool ') && c.pool.includes(Q.slice(0, 8))) || c.st === STAKE_WORDS.couldNotRead
    check(right && c.st !== STAKE_WORDS.notInPool, `${what}: in pool Q or "could not read", never in no pool with Join offered`)
    await page.eval("document.getElementById('delegStatus').scrollIntoView({block:'center'})")
    await shot(forget ? 'O2-board-down-no-hints.png' : 'O1-board-down.png')
  }
  boardFail = false
  }

  if (run('K') && process.env.OLD_PKG) {
  // ---------- K: a kit whose wallet does not hold the staking address's coins ----------
  log('\n== K: a kit without the staking address ==')
  board = BOARDS.full
  const Kk = await phrase('K', { csv: UNBONDING })
  pkgDir = resolve(process.env.OLD_PKG)
  try {
    await openPage(Kk)
    await untilPage(`document.querySelector('#delegStatus').textContent === ${JSON.stringify(STAKE_WORDS.notInThisBuild)}`, 'not available in this build')
    check(await page.eval("document.getElementById('btnStake').disabled && document.getElementById('btnDelegate').disabled"), 'an older kit: staking is not available in this build; no new stake and no pool step')
    await page.eval("document.getElementById('delegStatus').scrollIntoView({block:'center'})")
    await shot('K1-not-in-this-build.png')
  } finally { pkgDir = null }
  }

}

let fatal = null
try { await main() } catch (e) { fatal = e; check(false, 'aborted: ' + (e?.stack ?? e)) }
if (page) { try { writeFileSync(join(out, 'console.log'), page.console.join('\n')) } catch {} ; await page.stop(); page.remove() }
for (const f of cleanup.reverse()) { try { await f() } catch {} }
if (ownWork) rmSync(process.env.STAKE_WORK, { recursive: true, force: true })
log(H.failureCount() ? `\n${H.failureCount()} failure(s)` : '\nall passed')
process.exit(H.failureCount() ? 1 : 0)
