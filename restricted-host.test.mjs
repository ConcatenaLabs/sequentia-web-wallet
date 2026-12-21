import { walletKey, asset, response, issuance } from './oamp-enclave-fixtures.mjs'
// restricted-host.js: what the page's host asks the chain's explorer.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { makeRestrictedHost } from './restricted-host.js'
import { explorerScriptHash } from './explorer-script-hash.js'

// An enclave on the testnet holding RSTB, and the id the testnet's explorer answers its coins by
// (its /api/scripthash/<id>/utxo lists them; the reversed form lists none).
const ENCLAVE = '5120092086c67f869fdec674bc65d7efb1a9b28bd3890467ddd4fe9e8d1e37a4d3b8'
const ESPLORA_ID = '66c4ede582b57132081ef120208acd3494144fdf7d234be1ee94defa48566748'.match(/../g).reverse().join('')

test('a script\'s explorer id is its SHA-256 as computed, never reversed', async () => {
  assert.equal(await explorerScriptHash(ENCLAVE), createHash('sha256').update(Buffer.from(ENCLAVE, 'hex')).digest('hex'))
  assert.equal(await explorerScriptHash(ENCLAVE), ESPLORA_ID)
})

test('the coins at the wallet\'s enclave are read where the explorer lists them (a sale finds what it sells)', async () => {
  const asked = []
  const RSTB = asset.id
  const ctx = {
    oampXonly: () => walletKey, aid: () => 'AID', policyBase: () => 'http://policy',
    fetchJson: async (url) => { if (/\/address\?asset=/.test(url)) return response; if (url.includes('/v1/assets/')) return asset; throw new Error('no ' + url) },
    esplora: async (path) => {
      asked.push(path)
      if (path === `/tx/${asset.issue_txid}`) return issuance
      if (path === `/scripthash/${await explorerScriptHash(response.script_pubkey)}/utxo`) return [{ txid: '01'.repeat(32), vout: 0 }]
      if (path.startsWith('/scripthash/')) return []
      if (path === `/tx/${'01'.repeat(32)}`) return { vout: [{ value: 100, asset: RSTB, scriptpubkey: response.script_pubkey }] }
      if (path.includes('/outspend/')) return { spent: false }
      throw new Error('no ' + path)
    },
  }
  const coins = await makeRestrictedHost(ctx).enclaveCoins(RSTB)
  assert.deepEqual(coins.map((c) => [c.asset, c.value]), [[RSTB, 100n]], 'asked: ' + asked.join(' '))
})

test('status checks /tx/<id> for existence: 404 is unknown even when /tx/<id>/status answers 200 {confirmed:false}, while 5xx/network errors throw (#888)', async () => {
  const known = {
    ['11'.repeat(32)]: { confirmed: true, block_height: 10 },
    ['22'.repeat(32)]: { confirmed: false },
  }
  const asked = []
  const host = makeRestrictedHost({
    esplora: async (path) => {
      asked.push(path)
      let m
      if ((m = path.match(/^\/tx\/([0-9a-f]{64})\/status$/))) return known[m[1]] || { confirmed: false }
      if ((m = path.match(/^\/tx\/([0-9a-f]{64})$/))) {
        if (m[1] === '44'.repeat(32)) { const e = new Error('explorer: HTTP 502'); e.status = 502; throw e }
        if (m[1] === '55'.repeat(32)) throw new TypeError('fetch failed')
        if (m[1] === '66'.repeat(32)) { const e = new Error('explorer: HTTP 404'); e.status = 404; throw e }
        if (!known[m[1]]) return null
        return { txid: m[1], status: known[m[1]] }
      }
      throw new Error('unexpected ' + path)
    },
  })
  assert.equal(await host.status('11'.repeat(32)), 'confirmed')
  assert.equal(await host.status('22'.repeat(32)), 'pending')
  assert.equal(await host.status('33'.repeat(32)), 'unknown')
  assert.equal(await host.status('66'.repeat(32)), 'unknown')
  await assert.rejects(() => host.status('44'.repeat(32)), /502/)
  await assert.rejects(() => host.status('55'.repeat(32)), /fetch failed/)
  assert.ok(asked.every((p) => !p.endsWith('/status')), 'must query /tx/<id>, not /status: ' + asked.join(', '))

  // index.html's restrictedHost esplora helper must return null on 404 and throw on 5xx,
  // and restrictedAdvance must never mark a broadcast trade returned during an explorer outage.
  const { readFileSync } = await import('node:fs')
  const html = readFileSync(new URL('./index.html', import.meta.url), 'utf8')
  const { restrictedAdvance } = await import('./restricted-engine.js')
  assert.match(html, /r\.status\s*===\s*404\)\s*return\s*null/, 'restrictedHost esplora helper returns null on 404')
  let t = 0
  const rec = { id: 'r1', state: 'sent', txid: '44'.repeat(32) }
  const put = (x) => x
  const R = { status: async () => { throw new Error('explorer: HTTP 502') } }
  await restrictedAdvance(R, rec, put, { now: () => t, uncertainMs: 60_000 })
  assert.equal(rec.state, 'sent')
  assert.equal(rec.missingSince ?? null, null)
  t = 120_000
  await restrictedAdvance(R, rec, put, { now: () => t, uncertainMs: 60_000 })
  assert.equal(rec.state, 'sent', 'explorer outage must never mark a restricted trade returned')
})
