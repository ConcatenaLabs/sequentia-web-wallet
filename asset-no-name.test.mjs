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
