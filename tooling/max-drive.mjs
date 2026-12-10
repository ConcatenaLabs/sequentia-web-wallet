#!/usr/bin/env node
// Max of tSEQ on the Send tab, driven in the page at phone width on a private regtest chain, in
// default mode and in developer mode (the plain Send tab), with the fee in tSEQ, to an address in
// the clear. In each state below, the row's figure, what Max fills and what the review shows are
// one number; the payment drains exactly the coins the row counts (no change output) and is mined:
//
//   own change   one coin in a block beside the wallet's own change from a send not in a block yet
//   own send     right after the wallet's own send: all it holds is that send's change
//   own chain    a send of its own spending its own change not in a block: counted
//   arriving     a payment from someone else not in a block yet: not in the row, not spent; and
//                when it comes into a block between Max and Review, the review fills the amount
//                again and says so
//   swap         tSEQ a swap pays the wallet, not in a block yet (the other side can still replace
//                it), and a send of its own spending that coin: neither counted, shown as arriving
//   confidential coins in a block at the wallet's confidential address beside explicit ones
// In every case the fee line under the row shows the fee the review shows and the payment pays.
//
//   SEQUENTIAD=<node> TEST_RUNNER_PORT_MIN=<port> [PAGE_ROOT=<a wallet checkout>] [PKG=<pkg dir>] \
//     node tooling/max-drive.mjs <evidence dir>
//
// PAGE_ROOT serves another checkout's page (default: this one), and PKG another kit build (default:
// PAGE_ROOT/pkg), so the same drive runs on a copy of the default branch. Screenshots and the log go
// to the evidence directory; the nodes' data to STAKE_WORK (default: <evidence dir>/nodes, removed
// at the end). The chain and its helpers are tooling/stake-records-regtest.mjs's. Nothing here is
// used by the deployed wallet.
import { createServer } from 'node:http'
import { readFileSync, existsSync, statSync, mkdirSync, rmSync } from 'node:fs'
import { join, dirname, resolve, extname } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { Page } from './cdp-page.mjs'
import { startEsploraShim } from './esplora-shim.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const root = resolve(process.env.PAGE_ROOT || resolve(here, '..'))
const pkgDir = resolve(process.env.PKG || join(root, 'pkg'))
const out = resolve(process.argv[2] || join(tmpdir(), 'max-drive'))
mkdirSync(out, { recursive: true })
const ownWork = !process.env.STAKE_WORK
if (ownWork) process.env.STAKE_WORK = join(out, 'nodes')
const H = await import('./stake-records-regtest.mjs')
const lwkm = await import('../pkg/lwk_wasm.js')
await lwkm.default({ module_or_path: readFileSync(resolve(here, '../pkg/lwk_wasm_bg.wasm')) })
const { check, log, COIN } = H
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const producer = H.randomKey()
const parent = await H.parentChain('max-parent')
const node = new H.Node('max', H.chainArgs(producer.pub, parent))
{
  // A block a minute on the chain, made in seconds: the node's clock follows the tip when needed.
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
  log(`page from ${root}; kit from ${pkgDir}`)
  await node.start(['-acceptnonstdtxn=1'])
  cleanup.push(() => node.stop(), () => parent.stop())
  const hs = await H.shim(node)
  cleanup.push(() => hs.srv.close())
  const W0 = await H.wallet(node, hs.url)
  await H.fund(node, W0, producer)
  const policy = W0.policy
  const genesis = await node.rpc('getblockhash', 0)
  const es = await startEsploraShim({ rpc: { url: `http://127.0.0.1:${node.port}`, auth: 'u:p' }, port: await H.freePort() })
  cleanup.push(() => es.close && es.close())
  const types = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.wasm': 'application/wasm',
    '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml' }
  const srv = createServer(async (req, res) => {
    const u = new URL(req.url, 'http://x')
    try {
      if (u.pathname.startsWith('/api/')) {
        let body = ''; for await (const c of req) body += c
        const r = await fetch(es.url + u.pathname + u.search, { method: req.method, body: req.method === 'POST' ? body : undefined })
        res.writeHead(r.status, { 'content-type': r.headers.get('content-type') || 'text/plain' })
        return res.end(Buffer.from(await r.arrayBuffer()))
      }
      if (u.pathname === '/feerates') { res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify(await node.rpc('getfeeexchangerates'))) }
      const am = u.pathname.match(/^\/anchor\/([0-9a-f]{64})$/)
      if (am) { res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ anchorheight: (await node.rpc('getblockheader', am[1])).anchorheight })) }
      const f = u.pathname.startsWith('/pkg/') ? join(pkgDir, decodeURIComponent(u.pathname.slice(5)))
        : join(root, u.pathname === '/' ? 'index.html' : decodeURIComponent(u.pathname))
      if (!(f.startsWith(root) || f.startsWith(pkgDir)) || !existsSync(f) || !statSync(f).isFile()) { res.writeHead(404); return res.end() }
      res.writeHead(200, { 'content-type': types[extname(f)] || 'application/octet-stream' })
      res.end(readFileSync(f))
    } catch (e) { res.writeHead(500); res.end(String(e)) }
  })
  const port = await H.freePort()
  await new Promise((ok) => srv.listen(port, '127.0.0.1', ok))
  cleanup.push(() => srv.close())
  const base = `http://127.0.0.1:${port}/`

  const X = await H.wallet(node, hs.url, lwkm, 'legal winner thank year wave sausage worth useful legal winner thank yellow')
  const pay = async (to, atoms, { blind = false, mine = true } = {}) => {
    await W0.sync()
    const b = W0.network.txBuilder()[blind ? 'addRecipient' : 'addExplicitRecipient'](to, atoms, new lwkm.AssetId(policy)).feeRate(2000).finish(W0.wollet)
    const id = await W0.broadcast(W0.wollet.finalize(W0.signer.sign(b)).extractTx().toString())
    if (mine) await H.inBlock(node, producer, [id], `  ${atoms} paid in`)
    return id
  }
  // The coins the row should count, read by the harness's own wallet: in a block, or of a
  // transaction every input of which is the wallet's, down to a block.
  const rowCoins = async (W) => {
    await W.sync()
    const txs = new Map(W.wollet.transactions().map((t) => [t.txid().toString(), t]))
    const own = (id, seen = new Set()) => {
      if (seen.has(id)) return false
      seen.add(id)
      const t = txs.get(id)
      if (!t) return false
      const ins = t.inputs()
      return ins.length > 0 && ins.every((i) => { const o = i.get(); return !!o && (o.height() != null || own(o.outpoint().txid().toString(), seen)) })
    }
    const list = typeof W.wollet.spendableUtxos === 'function' ? W.wollet.spendableUtxos() : W.wollet.utxos()
    return list.filter((u) => u.unblinded().asset().toString() === policy && (u.height() != null || own(u.outpoint().txid().toString())))
      .map((u) => ({ id: u.outpoint().txid().toString() + ':' + u.outpoint().vout(), atoms: BigInt(u.unblinded().value()) }))
  }
  const toAtoms = (s) => { const [w, f = ''] = String(s).replace(/,/g, '').split('.'); return BigInt(w) * COIN + BigInt((f + '00000000').slice(0, 8)) }

  async function openPage (mnemonic, mode) {
    if (page) { await page.stop(); page.remove() }
    page = new Page()
    await page.open()
    await page.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true })
    await page.send('Network.enable')
    await page.send('Network.setBlockedURLs', { urls: ['*sequentiatestnet.com*', '*mempool.space*', '*blockstream.info*'] })
    await page.send('Page.addScriptToEvaluateOnNewDocument', { source: `
      window.SEQ_DEV_CHAIN = ${JSON.stringify({ policyAsset: policy, genesis, recordsV2Height: 1 })};
      window.SEQ_ARCA = null;
      try { if (!localStorage.getItem('swk.sequentia.mnemonic')) {
        localStorage.setItem('swk.sequentia.mnemonic', ${JSON.stringify(mnemonic)});
        localStorage.setItem('swk.sequentia.assets', JSON.stringify({ ${JSON.stringify(policy)}: { ticker: 'tSEQ', name: 'Sequence', precision: 8, local: true } }));
        ${mode === 'developer' ? "localStorage.setItem('swk.devMode', '1');" : ''}
      } } catch {}` })
    await page.go(base)
    await page.waitFor("document.querySelector('#app') && document.querySelector('#app').offsetParent !== null", 90000)
  }
  const shot = async (file) => { await sleep(600); await page.screenshot(join(out, file)); log(`  shot ${file}`) }
  const mempool = () => node.rpc('getrawmempool')

  // Max to X once the page's row counts what the harness says it should; then the review, the
  // payment, and a block.
  async function maxCase (W, mode, what, { avoid = [], shotAs = null, beforeReview = null } = {}) {
    const coins = await rowCoins(W)
    const want = coins.reduce((s, c) => s + c.atoms, 0n)
    await page.eval("document.querySelector('[data-tab=send]').click()")
    await page.waitFor(`[...document.querySelectorAll('#recipients .rec .rasset option')].some(o=>o.value===${JSON.stringify(policy)})`, 60000)
    await page.eval(`(()=>{ const r=document.querySelector('#recipients .rec'); const s=r.querySelector('.rasset'); s.value=${JSON.stringify(policy)}; s.dispatchEvent(new Event('change'));
      const a=r.querySelector('.raddr'); a.value=${JSON.stringify(X.address())}; a.dispatchEvent(new Event('input')); r.querySelector('.ramt').value=''; return true })()`)
    let shown = ''
    for (let k = 0; k < 40; k++) {
      await page.eval("(document.getElementById('btnSync')||{click(){}}).click()")
      await sleep(2500)
      await page.eval("(()=>{ const r=document.querySelector('#recipients .rec'); r._refreshAvail && r._refreshAvail(); return true })()")
      shown = await page.eval("document.querySelector('#recipients .rec .ravail').textContent")
      const m = shown.match(/balance ([0-9.,]+) tSEQ/)
      if (m && toAtoms(m[1]) === want) break
    }
    const row = toAtoms((shown.match(/balance ([0-9.,]+) tSEQ/) || [0, '0'])[1])
    await page.eval("document.querySelector('#recipients .rec .maxbtn').click()")
    await page.waitFor("document.querySelector('#recipients .rec .ramt').value || (document.getElementById('sendErr')||{}).textContent", 60000)
    await sleep(500)
    let filled = await page.eval("document.querySelector('#recipients .rec .ramt').value")
    const err = await page.eval("(document.getElementById('sendErr')||{}).textContent||''")
    // The fee line under the row, once it is sized for the drain.
    await sleep(2500)
    const feeLine = await page.eval("((document.querySelector('#sendFeeBox .fee-summary')||{}).textContent||'').replace(/\\s+/g,' ')")
    let changed = false
    if (beforeReview) { await beforeReview(); changed = true }
    if (shotAs) { await page.eval("document.querySelector('#recipients .rec').scrollIntoView({block:'center'})"); await shot(shotAs + '-a.png') }
    await page.eval("document.getElementById('btnReview').click()")
    await page.waitFor("(()=>{ const m=document.querySelector('.modal'); return !!(m && m.querySelector('button.primary')) || (document.querySelector('#sendErr')||{}).textContent })()", 120000)
    const review = await page.eval("(([...document.querySelectorAll('.modal')].pop()||{}).innerText||'').replace(/\\s+/g,' ') + ' | ' + ((document.querySelector('#sendErr')||{}).textContent||'')")
    if (shotAs) await shot(shotAs + '-b.png')
    const filledAtMax = filled
    filled = await page.eval("document.querySelector('#recipients .rec .ramt').value")
    log(`    ${mode}, ${what}: the row "${shown}" (the harness counts ${want} in ${coins.length} coins); Max fills "${filledAtMax}"${filled !== filledAtMax ? `, at Review "${filled}"` : ''} ${err}; the fee line "${feeLine.slice(0, 60)}"; the review: ${review.slice(0, 180)}`)
    const before = new Set(await mempool())
    await page.eval("(()=>{ const b=[...document.querySelectorAll('.modal button.primary')].pop(); if(b) b.click(); return true })()")
    let sent = null
    for (let k = 0; k < 120 && !sent; k++) { sent = (await mempool()).find((id) => !before.has(id)) || null; if (!sent) await sleep(500) }
    if (!sent) {
      log('    after Confirm, nothing sent; the page: ' + (await page.eval("(([...document.querySelectorAll('.modal')].pop()||{}).innerText||'').replace(/\\s+/g,' ') + ' | ' + ((document.querySelector('#sendErr')||{}).textContent||'')")))
      log('    its console: ' + page.console.filter((l) => /refus|reject|bad-|RPC|sendrawtransaction|error/i.test(l)).slice(-6).join(' / ').slice(0, 2000))
    }
    const t = sent ? await node.rpc('getrawtransaction', sent, true) : { vin: [], vout: [] }
    const paid = t.vout.filter((o) => o.scriptPubKey && o.scriptPubKey.address === X.address()).map((o) => BigInt(Math.round(o.value * 1e8)))
    const fee = t.vout.filter((o) => !o.scriptPubKey || !o.scriptPubKey.hex).reduce((s, o) => s + BigInt(Math.round((o.value || 0) * 1e8)), 0n)
    const ins = t.vin.map((v) => v.txid + ':' + v.vout).sort().join(','), wantIns = coins.map((c) => c.id).sort().join(',')
    const fill = filled ? toAtoms(filled) : -1n
    if (!changed) {
      check(!!sent && row === want && fill === paid[0] && fill + fee === row && review.includes(filled) && t.vout.length === 2,
        `${mode}, ${what}: the row ${row}, Max fills ${fill}, the review shows it, ${paid[0]} is sent, plus a fee of ${fee}: the row's figure; no change`)
      check(!!sent && ins === wantIns && !avoid.some((id) => ins.includes(id)), `  its ${t.vin.length} input(s) are exactly the coins the row counts${avoid.length ? ', not the payment still arriving' : ''}`)
      const feeShown = (feeLine.match(/([0-9]+\.[0-9]+) tSEQ/) || [0, ''])[1]
      check(!!feeShown && toAtoms(feeShown) === fee, `  the fee line under the row shows ${feeShown}: the fee paid, ${fee}`)
    } else {
      const again = review.includes('The amount changed since you pressed Max')
      check(!!sent && filled !== filledAtMax && again && review.includes(filled) && fill === paid[0] && t.vout.length === 2,
        `${mode}, ${what}: Max filled ${filledAtMax}; at Review the field reads ${filled}, the review says so and shows it, and ${paid[0]} is sent; no change`)
    }
    await page.eval("[...document.querySelectorAll('.modal button')].forEach(b=>/Close|Cancel|Done/.test(b.textContent)&&b.click())")
    if (sent) await H.inBlock(node, producer, [sent, ...avoid], '  mined')
  }

  // MAX_MODES=default (or developer) runs one mode alone.
  for (const mode of (process.env.MAX_MODES || 'default,developer').split(',')) {
    log(`\n== Max of tSEQ, ${mode} mode ==`)
    const mnemonic = lwkm.Mnemonic.fromRandom(12).toString()
    const W = await H.wallet(node, hs.url, lwkm, mnemonic)
    await pay(new lwkm.Address(W.address()), 100_000_000n)
    await pay(new lwkm.Address(W.address()), 50_000_000n)
    await openPage(mnemonic, mode)
    // One coin in a block beside the wallet's own change: a send from the other coin alone.
    {
      await W.sync()
      const half = W.wollet.utxos().find((u) => BigInt(u.unblinded().value()) === 50_000_000n)
      const o = half.outpoint()
      const b = W.network.txBuilder().setWalletUtxos([new lwkm.OutPoint(o.txid().toString() + ':' + o.vout())])
        .addExplicitRecipient(new lwkm.Address(X.address()), 20_000_000n, new lwkm.AssetId(policy)).feeRate(2000).finish(W.wollet)
      const id = await W.broadcast(W.wollet.finalize(W.signer.sign(b)).extractTx().toString())
      log(`    the wallet's own send of 0.2 from its 0.5 coin, not in a block: ${id.slice(0, 16)}…`)
    }
    await maxCase(W, mode, 'one coin in a block beside its own change')
    // Right after its own send: all it holds is that send's change.
    await pay(new lwkm.Address(W.address()), 150_000_000n)
    {
      await W.sync()
      const b = W.network.txBuilder().addExplicitRecipient(new lwkm.Address(X.address()), 10_000_000n, new lwkm.AssetId(policy)).feeRate(2000).finish(W.wollet)
      const id = await W.broadcast(W.wollet.finalize(W.signer.sign(b)).extractTx().toString())
      log(`    the wallet's own send of 0.1, not in a block: ${id.slice(0, 16)}…`)
    }
    await maxCase(W, mode, 'right after its own send', { shotAs: `${mode}-1-after-own-send` })
    // A send of its own that spends its own change, both not in a block: counted.
    await pay(new lwkm.Address(W.address()), 80_000_000n)
    {
      const ownSend = async (atoms) => {
        await W.sync()
        const b = W.network.txBuilder().addExplicitRecipient(new lwkm.Address(X.address()), atoms, new lwkm.AssetId(policy)).feeRate(2000).finish(W.wollet)
        return W.broadcast(W.wollet.finalize(W.signer.sign(b)).extractTx().toString())
      }
      const s1 = await ownSend(10_000_000n), s2 = await ownSend(5_000_000n)
      log(`    two sends of its own, the second spending the first's change, neither in a block: ${s1.slice(0, 12)}…, ${s2.slice(0, 12)}…`)
    }
    await maxCase(W, mode, 'a send of its own spending its own change')
    // A payment from someone else not in a block yet.
    await pay(new lwkm.Address(W.address()), 100_000_000n)
    const arriving = await pay(new lwkm.Address(W.wollet.address(2).address().toUnconfidential().toString()), 30_000_000n, { mine: false })
    await maxCase(W, mode, 'a payment from someone else arriving', { avoid: [arriving], shotAs: `${mode}-2-someone-else-arriving` })
    // The same, and it comes into a block between Max and Review: the review reads Max again.
    await pay(new lwkm.Address(W.address()), 100_000_000n)
    const late = await pay(new lwkm.Address(W.wollet.address(2).address().toUnconfidential().toString()), 40_000_000n, { mine: false })
    await maxCase(W, mode, 'a payment that comes into a block between Max and Review', { shotAs: `${mode}-3-read-again`, beforeReview: async () => {
      await H.inBlock(node, producer, [late], '  the payment arriving comes into a block before Review')
      await page.eval("(document.getElementById('btnSync')||{click(){}}).click()")
      for (let k = 0; k < 40; k++) { await sleep(1500); if (await page.eval(`(()=>{ const r=document.querySelector('#recipients .rec'); r._refreshAvail && r._refreshAvail(); return /balance 1\.4/.test(r.querySelector('.ravail').textContent) })()`)) break }
    } })
    // Confidential coins beside explicit ones, all in a block.
    await pay(new lwkm.Address(W.address()), 60_000_000n)
    await pay(W.wollet.address(3).address(), 40_000_000n, { blind: true })
    await maxCase(W, mode, 'explicit and confidential coins')
    // Last: the kit cannot yet drain a confidential coin that descends from its own swap (the node
    // refuses the payment, value in != value out), so nothing in this mode follows it.
    // A swap paying it tSEQ, not in a block yet: the other side can still replace it, so it is not
    // counted, and the balance says it is arriving; nor is the change of a send of its own that
    // spends that coin.
    {
      await pay(new lwkm.Address(W.address()), 50_000_000n)
      await W.sync()
      const iss = W.network.txBuilder().issueAsset(1000n, W.wollet.address(6).address(), 0n, undefined, undefined).feeRate(2000).finish(W.wollet)
      const issId = await W.broadcast(W.wollet.finalize(W.signer.sign(iss)).extractTx().toString())
      await H.inBlock(node, producer, [issId], '  it issues an asset of its own to swap')
      await W.sync()
      const coinA = W.wollet.utxos().find((u) => u.unblinded().asset().toString() !== policy)
      const make = W.network.txBuilder().liquidexMake(coinA.outpoint(), W.wollet.address(5).address(), 25_000_000n, new lwkm.AssetId(policy)).finish(W.wollet)
      const proposal = lwkm.UnvalidatedLiquidexProposal.fromPset(W.signer.sign(make)).insecureValidate()
      await X.sync()
      const take = X.network.txBuilder().liquidexTake([proposal]).feeRate(2000).finish(X.wollet)
      const swap = await X.broadcast(X.wollet.finalize(X.signer.sign(take)).extractTx().toString())
      await W.sync()
      const swapCoin = W.wollet.utxos().find((u) => u.outpoint().txid().toString() === swap && u.unblinded().asset().toString() === policy)
      log(`    a swap pays it ${swapCoin && swapCoin.unblinded().value()} tSEQ, not in a block: ${swap.slice(0, 12)}…`)
      if (mode === 'default') {
        await page.eval("(document.getElementById('btnSync')||{click(){}}).click()")
        await page.eval("document.querySelector('[data-tab=balance]') && document.querySelector('[data-tab=balance]').click()")
        let said = ''
        for (let k = 0; k < 30 && !/arriving/i.test(said); k++) { await sleep(1500); said = await page.eval("(document.getElementById('app')||document.body).innerText.replace(/\\s+/g,' ')") }
        const m = said.match(/[^.]{0,60}arriving[^.]{0,60}/i)
        check(/arriving/i.test(said), `  the balance says it is arriving: "${m ? m[0].trim() : ''}"`)
        await shot(`${mode}-4-swap-arriving.png`)
      }
      // A send of its own that spends the swap's coin: its change is not counted either.
      const spend = W.network.txBuilder().setWalletUtxos([new lwkm.OutPoint(swap + ':' + swapCoin.outpoint().vout())])
        .addExplicitRecipient(new lwkm.Address(X.address()), 1_000_000n, new lwkm.AssetId(policy)).feeRate(2000).finish(W.wollet)
      const onSwap = await W.broadcast(W.wollet.finalize(W.signer.sign(spend)).extractTx().toString())
      log(`    a send of its own spending that coin, not in a block: ${onSwap.slice(0, 12)}…`)
      await maxCase(W, mode, 'a swap paying it, and a send spending that coin, neither in a block', { avoid: [swap, onSwap] })
    }
  }
}

let code = 0
try { await main() } catch (e) { log('  FAIL aborted: ' + (e && e.stack || e)); code = 1 }
for (const f of cleanup.reverse()) { try { await f() } catch {} }
if (page) { try { await page.stop(); page.remove() } catch {} }
if (ownWork) rmSync(process.env.STAKE_WORK, { recursive: true, force: true })
const failed = H.failureCount() + code
log(failed ? `\n${failed} failure(s)` : '\nall passed')
process.exit(failed ? 1 : 0)
