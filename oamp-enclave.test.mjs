import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import vm from 'node:vm'
import { pathToFileURL } from 'node:url'
import { btc } from './btc.js'
const btcAddress = btc.Address
import { verifyAssetContract, verifyEnclave, oampDeriveEnclave, verifyEnclaveAddress } from './oamp-enclave.js'
import { walletKey, asset, response, issuance, issuanceVectors } from './oamp-enclave-fixtures.mjs'
import { makeRestrictedHost } from './restricted-host.js'
import { takeDvP } from './restricted-trade.js'

const verified = await verifyAssetContract(asset.id, asset, async () => issuance);
const singleVerified = await verifyAssetContract(issuanceVectors[0].asset.id, issuanceVectors[0].asset, async () => issuanceVectors[0].tx);
const wrong = '5120' + '11'.repeat(32)
const mutations = {
  script: { script_pubkey: wrong },
  wallet: { transfer_leaf: response.transfer_leaf.replace(walletKey, asset.issuer_pub) },
  policy: { transfer_leaf: response.transfer_leaf.replace(asset.policy_pub, asset.issuer_pub) },
  leaf: { transfer_leaf: undefined },
  control: { transfer_control: undefined },
  internal: { transfer_control: response.transfer_control.slice(0, 2) + walletKey + response.transfer_control.slice(66) },
  version: { transfer_control: 'c0' + response.transfer_control.slice(2) },
  parity: { transfer_control: 'c5' + response.transfer_control.slice(2) },
  sibling: { transfer_control: response.transfer_control.slice(0, 66) + '00'.repeat(32) },
  malformed: { transfer_leaf: response.transfer_leaf.slice(0, -2) + 'zz' },
}

test('OpenAMP pinned two-leaf vector and API/contract metadata', () => {
  assert.equal(verifyEnclave(response, walletKey, verified).script, response.script_pubkey)
  assert.throws(() => verifyEnclave(response, walletKey, asset), /not been verified/)
  for (const patch of Object.values(mutations)) assert.throws(() => verifyEnclave({ ...response, ...patch }, walletKey, verified))
  assert.throws(() => verifyEnclave(response, walletKey, { ...asset, clawback: false }))
  assert.throws(() => verifyEnclave(response, walletKey, { ...asset, issuer_pub: walletKey }))
})

function singleLeaf() {
  for (const prefix of ['c4', 'c5']) {
    const r = { ...response, transfer_control: prefix + response.transfer_control.slice(2, 66) }
    try { return { ...r, script_pubkey: oampDeriveEnclave(r.transfer_leaf, r.transfer_control, walletKey).script } } catch {}
  }
  throw new Error('no valid parity')
}
test('transfer-only enclave has no clawback sibling', () => {
  const r = singleLeaf()
  assert.equal(verifyEnclave(r, walletKey, singleVerified).script, r.script_pubkey)
  assert.throws(() => verifyEnclave(r, walletKey, verified))
})

function hostFor(r) {
  return makeRestrictedHost({
    aid: () => 'mine', oampXonly: () => walletKey, policyBase: () => 'P',
    fetchJson: async url => url.includes('/v1/assets/') ? asset : r,
    esplora: async () => issuance,
    courier: async () => { throw new Error('must refuse before courier') },
  })
}
for (const [name, patch] of Object.entries(mutations)) test('host refuses ' + name + ' on every own-enclave entry point', async () => {
  const h = hostFor({ ...response, ...patch })
  await assert.rejects(h.enclave(asset.id))
  await assert.rejects(h.enclaveCoins(asset.id), e => !e.message.includes('explorer'))
  await assert.rejects(h.policy().enclaveScript('mine', asset.id))
  await assert.rejects(h.policy().address('mine', asset.id))
  await assert.rejects(takeDvP(h, { raw: {
    pair: { base_asset: asset.id, quote_asset: 'quote' }, trade_dir: 'TRADE_DIR_BUY', base_amount: '1', offer_amount: '2',
    restricted: { policy_server: 'P', policy_x: asset.policy_pub, maker_aid: 'maker' },
  } }, { feeAsset: 'fee' }), e => /enclave/.test(e.message))
})

const html = readFileSync(new URL('./index.html', import.meta.url), 'utf8')
const start = html.indexOf('async function oampShowDepositAddr(){')
const source = html.slice(start, html.indexOf('\n}\n', start) + 3)
async function receive(r, metadata = asset, AddressClass = null) {
  const out = { textContent: '' }; const qr = []
  const sandbox = {
    restrictedHost: () => ({ policy: () => ({ asset: async () => { const v = issuanceVectors.find(v => v.asset.id === metadata.id); return verifyAssetContract(metadata.id, metadata, async () => v.tx) } }) }),
    OAMP_AID: 'mine', OAMP_XONLY: walletKey, verifyEnclave, verifyEnclaveAddress, encodeURIComponent,
    $: id => id === 'recvOampAsset' ? { value: metadata.id } : out,
    oampFetch: async path => path.includes('/v1/assets/') ? metadata : r,
    oampSetQr: (_, payload) => qr.push(payload),
    Address: AddressClass || class {
      constructor(a) { this.a = a }
      scriptPubkey() {
        const hrp = this.a.slice(0, this.a.lastIndexOf('1'))
        const d = btcAddress({ bech32: hrp }).decode(this.a)
        assert.equal(d.type, 'tr')
        return '5120' + Buffer.from(d.pubkey).toString('hex')
      }
    },
  }
  vm.createContext(sandbox)
  await vm.runInContext(source + '\noampShowDepositAddr()', sandbox)
  return { text: out.textContent, qr: qr.at(-1) }
}
const address = (script, hrp) => btcAddress({ bech32: hrp }).encode({ type: 'tr', pubkey: Buffer.from(script.slice(4), 'hex') })
for (const hrp of ['tb', 'bc', 'tex', 'ex']) test('Receive verifies ' + hrp + ' P2TR address', async () => {
  for (const r of [response, singleLeaf()]) {
    const a = address(r.script_pubkey, hrp)
    const got = await receive({ ...r, address: a }, issuanceVectors[r.transfer_control.length === 130 ? 1 : 0].asset)
    assert.deepEqual(got, { text: a, qr: a })
  }
})
for (const [name, patch] of Object.entries({ ...mutations, address: { address: address(wrong, 'tb') }, missingAddress: { address: undefined } })) test('Receive clears QR and reports error for ' + name, async () => {
  const got = await receive({ ...response, address: address(response.script_pubkey, 'tb'), ...patch })
  assert.match(got.text, /^Unavailable:/)
  assert.equal(got.qr, '')
})

// Blech32m witness-v1 encoder for exercising the wallet library's actual decoder.
function confidentialAddress(script, hrp) {
  const bytes = Buffer.from('02' + walletKey + script.slice(4), 'hex')
  const data = [1]; let acc = 0; let bits = 0
  for (const b of bytes) { acc = (acc << 8) | b; bits += 8; while (bits >= 5) { bits -= 5; data.push((acc >>> bits) & 31) } }
  if (bits) data.push((acc << (5 - bits)) & 31)
  const expanded = [...hrp].map(c => c.charCodeAt(0) >> 5).concat([0], [...hrp].map(c => c.charCodeAt(0) & 31))
  const generators = [0x7d52fba40bd886n, 0x5e8dbf1a03950cn, 0x1c3a3c74072a18n, 0x385d72fa0e5139n, 0x7093e5a608865bn]
  let chk = 1n
  for (const v of [...expanded, ...data, ...Array(12).fill(0)]) {
    const top = chk >> 55n; chk = ((chk & 0x7fffffffffffffn) << 5n) ^ BigInt(v)
    for (let i = 0; i < 5; i++) if ((top >> BigInt(i)) & 1n) chk ^= generators[i]
  }
  chk ^= 0x455972a3350f7a1n
  for (let i = 11; i >= 0; i--) data.push(Number((chk >> BigInt(5 * i)) & 31n))
  return hrp + '1' + data.map(x => 'qpzry9x8gf2tvdw0s3jn54khce6mua7l'[x]).join('')
}
const pkg = process.env.OPENAMP_WASM_DIR ? pathToFileURL(process.env.OPENAMP_WASM_DIR.replace(/\/$/, '') + '/') : new URL('./pkg/', import.meta.url)
test('Receive validates confidential and unblinded addresses with the actual wallet library', { skip: !existsSync(new URL('lwk_wasm_bg.wasm', pkg)) && 'pkg/ is absent' }, async () => {
  const m = await import(new URL('lwk_wasm.js', pkg))
  await m.default({ module_or_path: readFileSync(new URL('lwk_wasm_bg.wasm', pkg)) })
  for (const r of [response, singleLeaf()]) {
    const metadata = issuanceVectors[r.transfer_control.length === 130 ? 1 : 0].asset
    for (const hrp of ['lq', 'tlq', 'tsqb']) {
      const a = confidentialAddress(r.script_pubkey, hrp)
      assert.deepEqual(await receive({ ...r, address: a }, metadata, m.Address), { text: a, qr: a })
      for (const bad of [confidentialAddress(wrong, hrp), a.slice(0, -1) + (a.endsWith('q') ? 'p' : 'q')]) {
        const got = await receive({ ...r, address: bad }, metadata, m.Address)
        assert.match(got.text, /^Unavailable:/); assert.equal(got.qr, '')
      }
    }
    for (const hrp of ['tb', 'bc', 'tex', 'ex']) {
      const a = address(r.script_pubkey, hrp)
      assert.deepEqual(await receive({ ...r, address: a }, metadata, m.Address), { text: a, qr: a })
    }
  }
})

test('self-consistent trees cannot substitute the listed policy or clawback key', () => {
  for (const [patch, expected] of [
    [{ transfer_leaf: response.transfer_leaf.replace(asset.policy_pub, asset.issuer_pub) }, /policy key/],
    [{ transfer_control: response.transfer_control.slice(0, 66) + '00'.repeat(32) }, /clawback leaf/],
  ]) {
    let rebuilt
    for (const prefix of ['c4', 'c5']) {
      const r = { ...response, ...patch }
      r.transfer_control = prefix + r.transfer_control.slice(2)
      try { rebuilt = { ...r, script_pubkey: oampDeriveEnclave(r.transfer_leaf, r.transfer_control, walletKey).script }; break } catch {}
    }
    assert.ok(rebuilt)
    assert.throws(() => verifyEnclave(rebuilt, walletKey, verified), expected)
  }
})

for (const fail of [true, false]) test(`Receive ignores stale ${fail ? 'failure' : 'success'} after switching assets`, async () => {
  const out = { textContent: '' }, select = { value: 'A' }; let qr = '', finish
  const slow = new Promise((resolve, reject) => { finish = () => fail ? reject(Error('late failure')) : resolve({ ...response, address: address(response.script_pubkey, 'tb') }) })
  const good = { ...response, address: address(response.script_pubkey, 'tb') }
  const sb = {
    OAMP_AID: 'mine', OAMP_XONLY: walletKey, verifyEnclave, verifyEnclaveAddress, encodeURIComponent,
    restrictedHost: () => ({ policy: () => ({ asset: async () => verified }) }),
    $: id => id === 'recvOampAsset' ? select : out,
    oampFetch: async path => path.endsWith('asset=A') ? slow : good,
    oampSetQr: (_, value) => { qr = value },
  }
  vm.createContext(sb); vm.runInContext(source, sb)
  const first = sb.oampShowDepositAddr()
  select.value = 'B'
  await sb.oampShowDepositAddr()
  assert.equal(out.textContent, good.address); assert.equal(qr, good.address)
  finish(); await first
  assert.equal(out.textContent, good.address); assert.equal(qr, good.address)
})


test('Receive refuses a colluding asset response and matching clawback address', async () => {
  const got = await receive({ ...response, address: address(response.script_pubkey, 'tb') }, { ...issuanceVectors[0].asset, clawback: true })
  assert.match(got.text, /contradicts committed clawback/)
  assert.equal(got.qr, '')
})
