#!/usr/bin/env node
// A site's signPset over the page channel on a private chain, one case per hash type (pset-scope.js):
// the page's own wallet-api.js on a channel, the page's own sitePsetRead (taken from index.html, so
// the reading under test is the page's), the wallet library (pkg/), and the repository's explorer
// shim. Each signature is put into a block by a node checking scripts one at a time.
//
//   SEQUENTIAD=/path/to/sequentiad PORT_BASE=<first of 8 free ports> [PKG=<lwk_wasm build>] \
//     [CHROME=<headless shell>] node tooling/signpset-scope-regtest.mjs [evidence-dir]
//
// W1 all: the dialog's You pay / You receive / Network fee in its asset; signed; mined; the fee
//    shown is the fee the block recorded
// W2 refused before any dialog: none and none|anyonecanpay, declared or not; single and
//    single|anyonecanpay undeclared; single with no output at its index; the rangeproof flag;
//    default on a segwit v0 key; a coin the wallet cannot read; nothing of the wallet's
// W3 single|anyonecanpay declared: the dialog shows the coin and the one payment; signed with that
//    type; the payments it leaves free changed after signing, and the result mined
// W4 a resting order (single|anyonecanpay): signed, completed by a second party, mined
// W5 a key origin the page wrote on the output paying it: counted as paid away
//
// PORT_BASE is required (no port is picked at random). With CHROME, each dialog is drawn by
// wallet-api.js's dialog() with the page's styles, headless with no GPU, into the evidence dir.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { pathToFileURL } from 'node:url'

const EXE = process.env.SEQUENTIAD, PORT_BASE = Number(process.env.PORT_BASE || 0), CHROME = process.env.CHROME || null
if (!EXE || !PORT_BASE) { console.log('SKIP: set SEQUENTIAD and PORT_BASE'); process.exit(0) }
const root = path.resolve(new URL('..', import.meta.url).pathname)
const PKG = path.resolve(process.env.PKG || path.join(root, 'pkg'))
const EVIDENCE = process.argv[2] || null
if (EVIDENCE) fs.mkdirSync(EVIDENCE, { recursive: true })
const WORK = fs.mkdtempSync(path.join(fs.existsSync('/dev/shm') ? '/dev/shm' : os.tmpdir(), 'web-signpset-scope-'))
const PHRASE = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about' // public, test only
const COIN = 100000000
const P = (k) => PORT_BASE + k
const lines = []
const say = (s) => { console.log('[web-signpset-scope] ' + s); lines.push(s) }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const { rpcCall, startEsploraShim } = await import(pathToFileURL(path.join(root, 'tooling/esplora-shim.mjs')).href)
const lwk = await import(pathToFileURL(path.join(PKG, 'lwk_wasm.js')).href)
lwk.initSync({ module: fs.readFileSync(path.join(PKG, 'lwk_wasm_bg.wasm')) })
const { mountPageApi, dialog } = await import(pathToFileURL(path.join(root, 'wallet-api.js')).href)
const { stripBip32, withoutKeyOrigins } = await import(pathToFileURL(path.join(root, 'pset-bytes.js')).href)
const { readSitePset, readAllow, planKey } = await import(pathToFileURL(path.join(root, 'wallet-api.js')).href)
const { btc } = await import(pathToFileURL(path.join(root, 'btc.js')).href)

// The PSET map editor of a site and of whoever completes or changes a transaction: test tooling.
const MAGIC = Buffer.from('70736574ff', 'hex')
const rv = (b, o) => { const x = b[o]; if (x < 0xfd) return [x, o + 1]; if (x === 0xfd) return [b.readUInt16LE(o + 1), o + 3]; return [b.readUInt32LE(o + 1), o + 5] }
const wv = (n) => { if (n < 0xfd) return Buffer.from([n]); const b = Buffer.alloc(3); b[0] = 0xfd; b.writeUInt16LE(n, 1); return b }
const readMap = (b, o) => { const m = []; for (;;) { let kl; [kl, o] = rv(b, o); if (!kl) return [m, o]; const k = Buffer.from(b.subarray(o, o + kl)); o += kl; let vl; [vl, o] = rv(b, o); m.push([k, Buffer.from(b.subarray(o, o + vl))]); o += vl } }
function parse (b64) {
  const b = Buffer.from(b64, 'base64'); let o = 5, g; [g, o] = readMap(b, o)
  const n = (t) => rv(g.find(([k]) => k.length === 1 && k[0] === t)[1], 0)[0]
  const inputs = [], outputs = []
  for (let i = 0; i < n(4); i++) { let m; [m, o] = readMap(b, o); inputs.push(m) }
  for (let i = 0; i < n(5); i++) { let m; [m, o] = readMap(b, o); outputs.push(m) }
  return { global: g, inputs, outputs }
}
const serialize = (d) => { const parts = [MAGIC]; const put = (m) => { for (const [k, v] of m) parts.push(wv(k.length), k, wv(v.length), v); parts.push(Buffer.from([0])) }; put(d.global); d.inputs.forEach(put); d.outputs.forEach(put); return Buffer.concat(parts).toString('base64') }
const set = (m, k, v) => { const i = m.findIndex(([kk]) => kk.equals(k)); if (i >= 0) m[i] = [k, v]; else m.push([k, v]) }
const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32LE(n >>> 0); return b }
const PROP_ASSET = Buffer.from('fc047073657402', 'hex')

async function warm (ask) { for (let i = 0; ; i++) { try { return await ask() } catch (e) { if (e.code !== -28 || i >= 300) throw e; await sleep(200) } } }
const procs = []
let shim = null, shotServer = null, failed = false
const rpc = { url: `http://127.0.0.1:${P(2)}/`, auth: 'u:p' }
const call = (m, p = []) => warm(() => rpcCall(rpc, m, p))
const wcall = (m, p = []) => warm(() => rpcCall({ ...rpc, url: rpc.url + 'wallet/bank' }, m, p))
const pcall = (m, p = []) => warm(() => rpcCall({ url: `http://127.0.0.1:${P(0)}/`, auth: 'u:p' }, m, p))
try {
  for (const d of ['parent', 'node']) fs.mkdirSync(path.join(WORK, d))
  procs.push(spawn(EXE, [`-datadir=${path.join(WORK, 'parent')}`, '-chain=regtest', `-rpcport=${P(0)}`, `-port=${P(1)}`, '-listen=0', '-server',
    '-printtoconsole=0', '-rpcuser=u', '-rpcpassword=p', '-disablewallet'], { stdio: 'ignore' }))
  for (let i = 0; ; i++) { try { await pcall('getblockcount'); break } catch (e) { if (i > 300) throw e; await sleep(200) } }
  const burn = (await pcall('getdescriptorinfo', ['raw(51)'])).descriptor
  await pcall('generatetodescriptor', [5, burn])
  procs.push(spawn(EXE, [`-datadir=${path.join(WORK, 'node')}`, '-chain=elementsregtest', '-con_bitcoin_anchor=1', '-validateanchor=1', '-mainchainrpchost=127.0.0.1',
    `-mainchainrpcport=${P(0)}`, '-mainchainrpcuser=u', '-mainchainrpcpassword=p', '-parentgenesisblockhash=0f9188f13cb7b2c71f2a335e3a4fc328bf5beb436012afca590b1a11466e2206',
    '-anchorpollinterval=1', '-anchorminconf=1', `-rpcport=${P(2)}`, `-port=${P(3)}`, '-listen=0', '-server',
    '-printtoconsole=0', '-rpcuser=u', '-rpcpassword=p', '-txindex=1', '-par=1', '-initialfreecoins=2100000000000000',
    '-anyonecanspendaremine=1', '-blindedaddresses=0', '-con_default_blinded_addresses=0', '-validatepegin=0', '-con_parent_chain_signblockscript=51',
    '-con_any_asset_fees=1', '-fallbackfee=0.0001', '-maxtxfee=100'], { stdio: 'ignore' }))
  for (let i = 0; ; i++) { try { await call('getblockcount'); break } catch (e) { if (i > 300) throw e; await sleep(200) } }
  await sleep(2000)
  await call('createwallet', ['bank'])
  const mine = async (n = 1) => call('generatetoaddress', [n, await wcall('getnewaddress')])
  await mine(101); await wcall('rescanblockchain')
  const policy = (await call('getsidechaininfo')).pegged_asset
  const genesis = await call('getblockhash', [0])
  const issue = async (n) => { const a = (await wcall('issueasset', { assetamount: n, tokenamount: 0, blind: false, fee_asset: 'bitcoin' })).asset; await mine(1); return a }
  const X = await issue(1000), Y = await issue(1000)
  const rates = await call('getfeeexchangerates'); rates[X] = COIN; rates[Y] = COIN
  await call('setfeeexchangerates', [rates])
  shim = await startEsploraShim({ rpc, port: P(4) })
  say(`chain: X (GOLD) ${X}, Y (USDX) ${Y}, node pids ${procs.map((p) => p.pid).join(', ')}`)

  // ---- the page's wallet: its library objects, and the site functions of index.html ----
  const network = lwk.Network.regtestWithGenesis(new lwk.AssetId(policy), genesis)
  const signer = new lwk.Signer(new lwk.Mnemonic(PHRASE), network)
  const wollet = new lwk.Wollet(network, signer.wpkhSlip77Descriptor())
  const client = new lwk.EsploraClient(network, shim.url, false, 1, false)
  const sync = async () => { const u = await client.fullScan(wollet); if (u) wollet.applyUpdate(u) }
  const me = wollet.address(0).address().toUnconfidential().toString()
  // The page's own reading, as index.html writes it.
  const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8')
  const src = html.match(/\nfunction sitePsetRead\(b64\)\{[\s\S]*?\n\}\n/)[0]
  const sitePsetRead = new Function('Pset', 'withoutKeyOrigins', 'wollet', src + '\nreturn sitePsetRead;')(lwk.Pset, withoutKeyOrigins, wollet)
  const site = {
    unlocked: () => true, account: () => ({ network: 'sequentia-regtest', address: me }),
    detailed: (b64) => sitePsetRead(b64).detailed,
    scriptAddress: (hex) => { try { return btc.Address({ bech32: me.split('1')[0], pubKeyHash: 0x6f, scriptHash: 0xc4, wif: 0xef }).encode(btc.OutScript.decode(Buffer.from(hex, 'hex'))) } catch { return null } },
    // index.html's signPset, its body as written there.
    signPset: async (b64, allowSighash, shownKey) => {
      const { p, detailed } = sitePsetRead(b64)
      if (planKey(readSitePset(detailed, readAllow(allowSighash))) !== shownKey) throw new Error('the transaction is not the one shown; nothing was signed')
      return stripBip32(signer.sign(p).toString())
    },
  }
  const meta = (h) => (h === X ? { ticker: 'GOLD', precision: 8 } : h === Y ? { ticker: 'USDX', precision: 8 } : {})
  const fmt = (a, p) => { const b = 10n ** BigInt(p); const f = (a % b).toString().padStart(p, '0').replace(/0+$/, ''); return (a / b).toString() + (f ? '.' + f : '') }
  const posted = [], shown = []
  let decide = true
  const ch = { postMessage: (m) => posted.push(m), onmessage: null }
  mountPageApi({ leaves: { mode: () => 'user', isOpen: () => false }, assetMeta: meta, fmtAtoms: fmt, confirm: async (d) => { shown.push(d); return decide }, channel: ch, site })
  const askCh = async (msg) => { const n = posted.length; ch.onmessage({ data: msg }); for (let i = 0; i < 4000 && posted.length === n; i++) await sleep(5); return posted[posted.length - 1] }
  ch.onmessage({ data: { type: 'hello', from: 's' } })
  const wid = posted.pop().wallet
  const page = 'https://sequentiatestnet.com/lending/'
  let id = 1
  const req = (method, params) => askCh({ type: 'request', id: id++, from: 's', wallet: wid, page, method, params })
  await req('connect'); shown.length = 0

  // Dialog screenshots: dialog() with the page's styles, drawn in a headless shell.
  let shot = async () => {}
  if (CHROME && EVIDENCE) {
    const style = (html.match(/<style>[\s\S]*?<\/style>/) || [''])[0]
    let current = null
    shotServer = http.createServer((q, res) => {
      const f = path.normalize(path.join(root, q.url.split('?')[0]))
      if (f.startsWith(root + path.sep) && /\.(m?js|json)$/.test(f) && fs.existsSync(f)) {
        res.writeHead(200, { 'content-type': f.endsWith('.json') ? 'application/json' : 'text/javascript' }); res.end(fs.readFileSync(f)); return
      }
      res.writeHead(200, { 'content-type': 'text/html' })
      res.end(`<!doctype html><html><head><meta charset="utf-8">${style}</head><body><script type="module">
        import { dialog } from '/wallet-api.js'
        const el = (t,c,h)=>{const e=document.createElement(t); if(c)e.className=c; if(h!=null)e.textContent=h; return e;}
        dialog(document, el, ${JSON.stringify(current)})
      </script></body></html>`)
    })
    await new Promise((r) => shotServer.listen(P(6), '127.0.0.1', r))
    shot = async (name, d) => {
      current = d
      const file = path.join(EVIDENCE, name + '.png')
      const profile = fs.mkdtempSync(path.join(WORK, 'chrome-'))
      const c = spawn(CHROME, ['--headless', '--disable-gpu', '--use-angle=swiftshader', `--user-data-dir=${profile}`, '--no-first-run', '--hide-scrollbars',
        '--window-size=520,900', '--virtual-time-budget=4000', `--screenshot=${file}`, `http://127.0.0.1:${P(6)}/`], { stdio: 'ignore' })
      assert.equal(await new Promise((r) => c.once('exit', r)), 0)
      say(`  screenshot ${name}.png (pid ${c.pid}, exited)`)
    }
  }
  const rows = (d) => d.rows.map(([k, v]) => `${k}: ${v}`).join('\n    ')

  // ---- coins ----
  const other = await wcall('getnewaddress', ['', 'bech32']), other2 = await wcall('getnewaddress', ['', 'bech32'])
  const coins = []
  for (let k = 0; k < 8; k++) coins.push(await wcall('sendtoaddress', { address: me, amount: 10, assetlabel: X, fee_asset_label: 'bitcoin' }))
  await mine(1); await sync()
  let next = 0
  const coin = async () => { const txid = coins[next++]; const t = await call('getrawtransaction', [txid, true]); return { txid, vout: t.vout.findIndex((o) => o.scriptPubKey && o.scriptPubKey.address === me) } }
  say(`the page's wallet ${me} holds 8 coins of 10 GOLD`)
  async function sitePset (ins, outs) {
    assert.ok([-1, outs.length - 1].includes(outs.findIndex((o) => o.address === 'fee')), 'the fee output goes last')
    const p = await call('createpsbt', [ins, outs.map((o) => (o.address === 'fee' ? { fee: o.amount } : { [o.address]: o.amount, asset: o.asset || X }))])
    const d = parse(await call('utxoupdatepsbt', [p]))
    for (const [n, o] of outs.entries()) set(d.outputs[n], PROP_ASSET, Buffer.from(o.asset || X, 'hex').reverse())
    return d
  }
  const withType = (d, i, t) => { if (t != null) set(d.inputs[i], Buffer.from([0x03]), u32(t)); return d }
  const sigType = (b64, i) => { const s = parse(b64).inputs[i].find(([k]) => k[0] === 0x02 && k.length === 34); return s ? s[1][s[1].length - 1] : null }
  const sigOnto = (from, d) => { for (const [k, v] of parse(from).inputs[0]) if (k[0] === 0x02 && k.length === 34) set(d.inputs[0], k, v) }
  async function refused (label, params, want) {
    const before = shown.length
    const a = await req('signPset', params)
    assert.equal(a.ok, false, label + ': refused'); assert.match(a.error, want)
    assert.equal(shown.length, before, label + ': no dialog')
    say(`W2 ${label}: refused before any dialog: ${a.error}`)
  }

  // ---- W1 all ----
  {
    const c = await coin()
    const d = await sitePset([c], [{ address: other, amount: 3 }, { address: me, amount: 6.999 }, { address: 'fee', amount: 0.001 }])
    const a = await req('signPset', { pset: serialize(d) })
    const dl = shown.pop(); await shot('W1_all', dl)
    say(`W1 all: 3 GOLD away, 6.999 GOLD change, 0.001 GOLD fee; dialog:\n    ${rows(dl)}`)
    assert.ok(a.ok, a.error)
    assert.deepEqual(dl.rows.slice(0, 2), [['You pay', '3 GOLD'], ['Network fee', '0.001 GOLD']])
    assert.equal(sigType(a.result.pset, 0), 0x01)
    const fin = await call('finalizepsbt', [a.result.pset])
    const blk = await call('generateblock', [other, [fin.hex]])
    const tx = await call('getrawtransaction', [(await call('decoderawtransaction', [fin.hex])).txid, true, blk.hash])
    const feeOut = tx.vout.find((o) => o.scriptPubKey.type === 'fee')
    assert.equal(feeOut.value, 0.001); assert.equal(feeOut.asset, X)
    say(`  signed with 0x01, mined in ${blk.hash}; the block records a fee of ${feeOut.value} GOLD, the fee shown`)
  }
  // ---- W2 refused ----
  const one = async (t, allow) => { const c = await coin(); next--; const d = withType(await sitePset([c], [{ address: other, amount: 3 }, { address: me, amount: 6.999 }, { address: 'fee', amount: 0.001 }]), 0, t); return { pset: serialize(d), ...(allow ? { allowSighash: allow } : {}) } }
  await refused('none (0x02)', await one(0x02), /cover none of the outputs/)
  await refused('none|anyonecanpay (0x82), declared as single|anyonecanpay', await one(0x82, 'single|anyonecanpay'), /cover none of the outputs/)
  await refused('none declared', await one(0x02, 'none'), /never signs it/)
  await refused('single (0x03) undeclared', await one(0x03), /which the site did not declare \(allowSighash: "single"\)/)
  await refused('single|anyonecanpay (0x83) undeclared', await one(0x83), /which the site did not declare \(allowSighash: "single\|anyonecanpay"\)/)
  await refused('the rangeproof flag (0xc3)', await one(0xc3, 'single|anyonecanpay'), /the rangeproof flag/)
  await refused('default (0x00) on a segwit v0 key', await one(0x00), /hash type 0x00, which this wallet does not sign with/)
  {
    const cs = [await coin(), await coin(), await coin()]
    const d = withType(await sitePset(cs, [{ address: other, amount: 29.999 }, { address: 'fee', amount: 0.001 }]), 2, 0x83)
    await refused('single|anyonecanpay declared on input 2 of a transaction with two outputs', { pset: serialize(d), allowSighash: 'single|anyonecanpay' }, /has no output 2: the signature would cover no output/)
    next -= 3
  }
  {
    const c = await coin(); next--
    const d = await sitePset([c], [{ address: other, amount: 9.999 }, { address: 'fee', amount: 0.001 }])
    const wu = d.inputs[0].find(([k]) => k.length === 1 && k[0] === 0x01)[1]
    set(d.inputs[0], Buffer.from([0x01]), Buffer.concat([wu.subarray(0, 33), Buffer.from('0879be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798', 'hex'), wu.subarray(42)]))
    await refused('the wallet\'s coin read as a commitment', { pset: serialize(d) }, /spends a confidential coin of this wallet/)
    await refused('not a PSET', { pset: 'bm90IGEgcHNldA==' }, /^this wallet cannot read that transaction, so it signs nothing$/)
  }
  // ---- W3 single|anyonecanpay declared, changed where the dialog said it could be ----
  {
    const c = await coin()
    const d = withType(await sitePset([c], [{ address: other, amount: 1 }, { address: me, amount: 8.999 }, { address: 'fee', amount: 0.001 }]), 0, 0x83)
    const a = await req('signPset', { pset: serialize(d), allowSighash: 'single|anyonecanpay' })
    const dl = shown.pop(); await shot('W3_single_anyonecanpay', dl)
    say(`W3 single|anyonecanpay declared: 1 GOLD away at output 0, 8.999 GOLD change at output 1; dialog:\n    ${rows(dl)}`)
    assert.ok(a.ok, a.error)
    assert.deepEqual(dl.rows.find(([k]) => k === 'You pay'), ['You pay', '10 GOLD'])
    assert.ok(!dl.rows.some(([k]) => k === 'You receive'))
    assert.equal(sigType(a.result.pset, 0), 0x83)
    const d2 = await sitePset([c], [{ address: other, amount: 1 }, { address: other2, amount: 8.999 }, { address: 'fee', amount: 0.001 }])
    sigOnto(a.result.pset, d2)
    const fin = await call('finalizepsbt', [serialize(d2)])
    const blk = await call('generateblock', [other, [fin.hex]])
    say(`  signed with 0x83; output 1 then paid elsewhere, as the dialog said it could be; mined in ${blk.hash}`)
  }
  // ---- W4 a resting order completed by a second party ----
  {
    const c = await coin()
    const d = withType(await sitePset([c], [{ address: me, amount: 5, asset: Y }]), 0, 0x83)
    const a = await req('signPset', { pset: serialize(d), allowSighash: 'single|anyonecanpay' })
    const dl = shown.pop(); await shot('W4_resting_order', dl)
    say(`W4 resting order: sell 10 GOLD for 5 USDX; dialog:\n    ${rows(dl)}`)
    assert.ok(a.ok, a.error)
    assert.deepEqual(dl.rows.find(([k]) => k === 'You receive'), ['You receive', '5 USDX'])
    const u = (await wcall('listunspent')).find((x) => x.asset === Y && x.amount >= 6)
    const fill = await sitePset([c, { txid: u.txid, vout: u.vout }], [{ address: me, amount: 5, asset: Y }, { address: other, amount: 10 }, { address: other2, amount: u.amount - 5 - 0.001, asset: Y }, { address: 'fee', amount: 0.001, asset: Y }])
    sigOnto(a.result.pset, fill)
    const fin = await call('finalizepsbt', [(await wcall('walletprocesspsbt', [serialize(fill)])).psbt])
    assert.ok(fin.complete)
    const blk = await call('generateblock', [other, [fin.hex]])
    const tx = await call('decoderawtransaction', [fin.hex])
    assert.equal(tx.vout[0].scriptPubKey.address, me); assert.equal(tx.vout[0].value, 5)
    say(`  signed with 0x83; completed by the other wallet, ${tx.txid} in block ${blk.hash}: 5 USDX to the page's wallet, 10 GOLD to the taker`)
  }
  // ---- W5 a key origin the page wrote on its own output ----
  {
    const c = await coin()
    const d = await sitePset([c], [{ address: other, amount: 9.999 }, { address: 'fee', amount: 0.001 }])
    d.outputs[0].push([Buffer.from('020279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798', 'hex'), Buffer.from('deadbeef', 'hex')])
    decide = false
    const a = await req('signPset', { pset: serialize(d) })
    decide = true
    const dl = shown.pop(); await shot('W5_page_written_origin', dl)
    say(`W5 a key origin the page wrote on the output paying it; dialog (rejected):\n    ${rows(dl)}`)
    assert.deepEqual(dl.rows.find(([k]) => k === 'You pay'), ['You pay', '9.999 GOLD'])
    assert.equal(a.error, 'the user rejected the request')
  }
  say('every case passed')
} catch (e) {
  failed = true
  say('FAILED: ' + (e.stack || e.message))
} finally {
  try { if (shotServer) await new Promise((r) => shotServer.close(r)) } catch {}
  try { await shim?.close() } catch {}
  try { await call('stop') } catch {}
  try { await pcall('stop') } catch {}
  for (const p of procs) if (p.exitCode == null) await new Promise((r) => p.once('exit', r))
  if (EVIDENCE) fs.writeFileSync(path.join(EVIDENCE, 'signpset-scope.txt'), lines.join('\n') + '\n')
  fs.rmSync(WORK, { recursive: true, force: true })
  setTimeout(() => process.exit(failed ? 1 : 0), 200)
}
