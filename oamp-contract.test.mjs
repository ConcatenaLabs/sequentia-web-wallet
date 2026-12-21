import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { sha256 } from './btc.js'
import { issuanceMidstate, verifyAssetContract, makeVerifiedAssetCache, verifyEnclave, oampDeriveEnclave } from './oamp-enclave.js'
import { asset, issuance, issuanceVectors, walletKey, response } from './oamp-enclave-fixtures.mjs'
import { makeRestrictedHost } from './restricted-host.js'

const hex = b => Buffer.from(b).toString('hex')
const rev = b => Buffer.from(b).reverse().toString('hex')
const clone = x => JSON.parse(JSON.stringify(x))

// Independent registry compression vectors plus a captured live BONDX issuance.
// oamp-issuance-vectors.json uses Go-compatible HTML escaping for the synthetic contracts.
for (const [i, v] of issuanceVectors.entries()) test(`issuance contract vector ${i}: object and exact raw bytes`, async () => {
  const verified = await verifyAssetContract(v.asset.id, v.asset, async () => v.tx)
  assert.equal(verified.clawback, v.asset.clawback)
  assert.equal(verified.policy_pub, v.asset.policy_pub)
  assert.ok(Object.isFrozen(verified))
  const raw = await verifyAssetContract(v.asset.id, { ...v.asset, contract: verified.contract }, async () => v.tx)
  assert.equal(raw.policy_pub, verified.policy_pub)
  await assert.rejects(verifyAssetContract(v.asset.id, { ...v.asset, contract: verified.contract + ' ' }, async () => v.tx), /hash mismatch/)
})

test('single-compression SHA-256 matches openampd golden issuance vector', () => {
  // openampd/internal/elements/testdata/vectors.json (internal byte order).
  const v = JSON.parse(readFileSync(new URL('./oamp-fastmerkle-vector.json', import.meta.url)))
  const prev = Buffer.alloc(36); Buffer.from(v.prevout_hash_internal, 'hex').copy(prev); prev.writeUInt32LE(v.vout, 32)
  const entropy = issuanceMidstate(sha256(sha256(prev)), Buffer.from(v.contract_digest, 'hex'))
  assert.equal(hex(entropy), v.entropy)
  assert.equal(hex(issuanceMidstate(entropy, new Uint8Array(32))), v.asset)
})

function rebuilt(metadata) {
  const leaf = '20' + walletKey + 'ad20' + metadata.policy_pub + 'ac'
  let sibling = ''
  if (metadata.clawback) {
    const tag = sha256(new TextEncoder().encode('TapLeaf/elements'))
    sibling = hex(sha256(Buffer.concat([tag, tag, Buffer.from('c44420' + metadata.issuer_pub + 'ad20' + metadata.policy_pub + 'ac', 'hex')])))
  }
  for (const parity of ['c4', 'c5']) {
    const control = parity + response.transfer_control.slice(2, 66) + sibling
    try { return { transfer_leaf: leaf, transfer_control: control, script_pubkey: oampDeriveEnclave(leaf, control, walletKey).script, user_pubkey: walletKey } } catch {}
  }
  throw Error('invalid test tree')
}
function host(metadata, tx = issuance, address = rebuilt(metadata)) {
  return makeRestrictedHost({ aid: () => 'mine', oampXonly: () => walletKey, policyBase: () => 'policy',
    fetchJson: async url => url.includes('/v1/assets/') ? metadata : address, esplora: async () => tx })
}

test('case A: colluding asset/address metadata cannot add or replace the committed clawback key', async () => {
  for (const v of issuanceVectors.slice(0, 2)) {
    const metadata = { ...v.asset, clawback: true, issuer_pub: walletKey }
    const h = host(metadata, v.tx)
    await assert.rejects(h.enclave(metadata.id), /contradicts/)
    await assert.rejects(h.policy().enclaveScript('mine', metadata.id), /contradicts/)
    await assert.rejects(h.policy().enclaveScript('other', metadata.id), /contradicts/)
  }
})

test('case B: replacing both keys and the contract cannot rename an existing asset', async () => {
  const forged = clone(asset)
  forged.policy_pub = walletKey; forged.issuer_pub = walletKey
  forged.contract.openamp.policy_pubkey = walletKey; forged.contract.issuer_pubkey = walletKey
  // Even a self-consistent replacement contract, hash and tree must fail the chain binding.
  forged.contract = JSON.stringify(forged.contract)
  forged.contract_hash = rev(sha256(new TextEncoder().encode(forged.contract)))
  await assert.rejects(host(forged).enclave(asset.id), /issuance commitment/)
  // Do not rely on the explorer's reported asset_id: recompute it from the prevout.
  const alteredTx = clone(issuance)
  alteredTx.vin[0].issuance.contract_hash = forged.contract_hash
  delete alteredTx.vin[0].issuance.asset_entropy
  await assert.rejects(verifyAssetContract(asset.id, forged, async () => alteredTx), /does not derive asset ID/)
})

test('case C: policy metadata is memoized across all enclave entry points', async () => {
  let reads = 0, chainReads = 0
  const h = makeRestrictedHost({ aid: () => 'mine', oampXonly: () => walletKey, policyBase: () => 'policy',
    fetchJson: async url => url.includes('/v1/assets/') ? (++reads === 1 ? asset : { ...asset, policy_pub: walletKey, issuer_pub: walletKey }) : response,
    esplora: async () => { chainReads++; return issuance } })
  const p = h.policy()
  const [a, b] = await Promise.all([p.asset(asset.id), p.asset(asset.id)])
  assert.equal(a, b)
  assert.equal((await h.enclave(asset.id)).policyX, a.policy_pub)
  await p.enclaveScript('mine', asset.id)
  assert.equal(reads, 1); assert.equal(chainReads, 1)
})

test('cache scopes assets by policy URL and evicts failures', async () => {
  let reads = 0, chain = 0
  const get = makeVerifiedAssetCache(async () => { if (++reads === 1) throw Error('offline'); return asset }, async () => { chain++; return issuance })
  await assert.rejects(get(asset.id, 'A'), /offline/)
  assert.equal(await get(asset.id, 'A'), await get(asset.id, 'A'))
  await get(asset.id, 'B')
  assert.equal(reads, 3); assert.equal(chain, 2)
})

test('missing, reissued, wrong prevout, wrong entropy and wrong input index fail closed', async () => {
  for (const patch of [{ contract: null }, { contract_hash: null }, { issue_txid: null }, { issue_vin: 1 }])
    await assert.rejects(verifyAssetContract(asset.id, { ...asset, ...patch }, async () => issuance))
  for (const change of [t => t.vin[0].issuance.is_reissuance = true, t => t.vin[0].vout++, t => t.vin[0].issuance.asset_entropy = '00'.repeat(32), t => t.txid = '00'.repeat(32)]) {
    const tx = clone(issuance); change(tx)
    await assert.rejects(verifyAssetContract(asset.id, asset, async () => tx))
  }
})

test('blinded issuance amounts leave the asset commitment unchanged', async () => {
  const tx = clone(issuance)
  tx.vin[0].issuance.assetamountcommitment = '08' + '11'.repeat(32)
  tx.vin[0].issuance.tokenamountcommitment = '09' + '22'.repeat(32)
  assert.equal((await verifyAssetContract(asset.id, asset, async () => tx)).policy_pub, asset.policy_pub)
})

test('one and two leaf issuance-backed assets work through restricted host', async () => {
  for (const v of issuanceVectors.slice(0, 3)) {
    const e = await host(v.asset, v.tx).enclave(v.asset.id)
    assert.equal(e.policyX, v.asset.policy_pub)
    assert.equal(e.script, rebuilt(v.asset).script_pubkey)
  }
})

test('DAMP is reported as an unsupported covenant flow before parsing a transfer leaf', async () => {
  for (const patch of [{ enforcement: 'damp' }, { kind: 'damp' }, { standard: 'opendamp' }])
    await assert.rejects(host({ ...asset, ...patch }, issuance, {}).enclave(asset.id), /OpenDAMP covenant/)
})

test('supervised issuance binds its descriptor as the third entropy leaf', async () => {
  const v = JSON.parse(readFileSync(new URL('./oamp-supervised-vector.json', import.meta.url)))
  await verifyAssetContract(v.asset.id, v.asset, async () => v.tx)
  const bad = clone(v.tx)
  bad.vout[0].scriptpubkey = bad.vout[0].scriptpubkey.replace('010000', '010200')
  await assert.rejects(verifyAssetContract(v.asset.id, v.asset, async () => bad), /issuance commitment/)
  await assert.rejects(verifyAssetContract(v.asset.id, v.asset, async () => ({ ...v.tx, vout: [] })), /issuance commitment/)
})
