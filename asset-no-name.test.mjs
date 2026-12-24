// Whether the wallet has a name for an asset is its own record's answer: every ticker index.html's
// assetMeta makes up rather than reads from a record (the start of the id for an asset it has no
// record of, "?" for a restricted asset with no record or no ticker in it, "—" for no asset) is
// marked unnamed, and the page channel passes no name for it to the shared words, which count it
// in its smallest units and say so. A name the person or the registry gave is a name, whatever it
// looks like. The assetMeta here is index.html's own, run as the page runs it, and the dialog is
// wallet-api.js's.
//   node --test asset-no-name.test.mjs
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { mountPageApi } from './wallet-api.js'

const html = readFileSync(new URL('./index.html', import.meta.url), 'utf8')
const src = html.slice(html.indexOf('function assetMeta(hex){'), html.indexOf('// Asset TRUST signals'))
const LABELS = {}
const assetMeta = new Function('labels', 'REGISTRY_ASSETS', 'DEFAULT_ASSETS', 'oampAssets', 'POLICY_HEX', src + '\nreturn assetMeta')(
  () => LABELS, {}, {}, { known: { name: 'Has no ticker', precision: 2 } }, 'f'.repeat(64))

// You send in the page's dialog for a site's transaction that spends 100000000 atoms of `asset`.
async function youSend (asset) {
  const posted = [], shown = []
  const ch = { postMessage: (m) => posted.push(m), onmessage: null }
  const scope = { signedTxid: 't', lockTime: 0, digest: 'D', covered: [], coversAllOutputs: false, coversAllInputs: false, issuances: [], fees: [],
    signed: [], outputs: [], balance: { [asset]: '-100000000' } }
  const site = { unlocked: () => true, account: () => ({ network: 'sequentia-testnet', address: 'tb1qx' }), network: () => ({}),
    address: async () => ({}), utxos: async () => [], scope: () => scope, scriptAddress: () => null, signPset: async () => 'SIGNED' }
  mountPageApi({ leaves: { mode: () => 'user', isOpen: () => false }, assetMeta, fmtAtoms: (a, p) => (Number(a) / 10 ** p).toString(), confirm: async (d) => { shown.push(d); return true }, channel: ch, site })
  const ask = async (msg) => { const n = posted.length; ch.onmessage({ data: msg }); for (let i = 0; i < 50 && posted.length === n; i++) await new Promise((r) => setTimeout(r, 1)); return posted[posted.length - 1] }
  ch.onmessage({ data: { type: 'hello', from: 's' } })
  const W = posted.pop().wallet
  const req = (id, method, params) => ask({ type: 'request', id, from: 's', wallet: W, page: 'https://sequentiatestnet.com/lending/', method, params })
  await req(1, 'connect')
  const a = await req(2, 'signPset', { pset: 'cHNldP8=' })
  assert.deepEqual(a.result, { pset: 'SIGNED' })
  return shown.pop().rows.find(([k]) => k === 'You send')[1]
}
const NONAME = (asset) => '100 000 000 of the smallest units of an asset this wallet has no name for (' + asset.slice(0, 8) + '…)'

test('every ticker assetMeta makes up reads as no name in the dialog', async () => {
  for (const asset of ['841a695e'.padEnd(64, '0'), 'oamp:unknown', 'oamp:known', '']) {
    assert.equal(assetMeta(asset).unnamed, true, JSON.stringify(asset))
    assert.equal(await youSend(asset), NONAME(asset), JSON.stringify(asset))
  }
})

test('a name the person gave is a name, whatever it looks like', async () => {
  for (const [asset, ticker] of [['abcdef12'.padEnd(64, '0'), 'abcdef12…'], ['3f'.padEnd(64, '1'), '?'], ['4e'.padEnd(64, '2'), '—']]) {
    LABELS[asset] = { ticker, name: 'Mine', precision: 8 }
    assert.ok(!assetMeta(asset).unnamed)
    assert.equal(await youSend(asset), '1 ' + ticker)
  }
})

test('built-in DEFAULT_ASSETS carry current testnet genesis ids with official Sequence name and no SBTC', () => {
  const m = html.match(/const DEFAULT_ASSETS = (\{[\s\S]*?\n\});/)
  assert.ok(m, 'DEFAULT_ASSETS literal present in index.html')
  const defaults = new Function(`return (${m[1]})`)()
  assert.deepEqual(defaults, {
    'c8eccacf0953e1931cd31e434d8319101cc36e6c38b0e2104d8687552fae3e40': { ticker: 'tSEQ', name: 'Sequence', precision: 8 },
    '2a515539da5e6a60caa7766ecd65bac0c10d15717ddd2088844ba58f4d04b9de': { ticker: 'USDX', name: 'USD Stablecoin', precision: 8 },
    'e39685e718516156679088d9400d11a1eb82bf7cc27c5b9f5a614b8c91246d13': { ticker: 'EURX', name: 'Euro Stablecoin', precision: 8 },
    '3a0f9192219db59f8d7f87d93ac6311095dfe1255d149727b87baaa7d2cc71a1': { ticker: 'GOLD', name: 'Gold (troy ounce)', precision: 8 },
    '57dfa6b0eff594cc3ef1de5555e0526d1eb5590289e014e7663b292edcd63f48': { ticker: 'SILVR', name: 'Silver (troy ounce)', precision: 8 },
    '4dfe69c334a9cdf4005ddf3889bba1bc397703fa8da669254877f3209caf7c8f': { ticker: 'OILX', name: 'Crude Oil (barrel)', precision: 8 },
  })
  assert.ok(!Object.values(defaults).some((v) => v.ticker === 'SBTC'), 'DEFAULT_ASSETS must not include SBTC')
  for (const stale of [
    '048c7943385563c3f74982760f88654a4acb1ecc0bd49803c2f52b304ee7ce11',
    '701aae7392509f7d0dc9c281ac821c9e5fb523e07673957c093b7a6f724ac92b',
    'f30edec8211e1f395ddd44d380f70b5bea74989df952604fac636d9bb926bc30',
    'df66fc977b42c2c049184422a27e38aea2c3ce60e91a56d0b2c5d63256fc835d',
  ]) assert.equal(defaults[stale], undefined, 'pre-genesis id removed: ' + stale)
})
