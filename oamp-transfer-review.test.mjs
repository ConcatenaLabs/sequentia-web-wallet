// Restricted-asset transfer review and Max send (index.html oampReviewBroadcast / fillMax, #882):
// Covers confidential/unreadable output refusal, local enclave script provenance & recipient
// script verification, bounded convert_atoms / decoded is_fee accounting, negative input
// rejection, Max send with fee_mode:"convert", merged self-transfer, and real lwk_wasm decoding.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath, pathToFileURL } from 'node:url'
import vm from 'node:vm'
import { oampDeriveEnclave as deriveEnclave, oampBuildEnclaveScript as buildEnclaveScript, verifyEnclave } from './oamp-enclave.js'
import { asset, issuance, issuanceVectors } from './oamp-enclave-fixtures.mjs'
import { verifyAssetContract } from './oamp-enclave.js'
import { schnorr, sha256 } from './btc.js'

const html = readFileSync(new URL('./index.html', import.meta.url), 'utf8')
const fn1 = (sig) => { const i = html.indexOf(sig); assert.ok(i >= 0, 'missing ' + sig); return html.slice(i, html.indexOf('\n}\n', i) + 3) }
const optFn = (sig) => { const i = html.indexOf(sig); return i >= 0 ? html.slice(i, html.indexOf('\n}\n', i) + 3) : '' }

// Spec 0.2 AID: first 20 bytes of sha256("openamp-aid-v1" || sorted lowercase x-only pubkeys).
function computeAidJs (pubkeys) {
  const sorted = [...pubkeys].map((p) => String(p).trim().toLowerCase()).sort()
  return createHash('sha256').update('openamp-aid-v1' + sorted.join('')).digest('hex').slice(0, 40)
}

// Golden OpenAMP enclave keys & scripts (pinned against openampd taproot vectors).
const ASSET = asset.id
const POLICY = 'bb'.repeat(32)
const MY_XONLY = '1b84c5567b126440995d3ed5aaba0565d71e1834604819ff9c17f5e9d5dd078f'
const POLICY_X = '4d4b6cd1361032ca9bd2aeb9d900aa4d45d9ead80ac9423374c451a7254d0766'
const ISSUER_X = '531fe6068134503d2723133227c867ac8fa6c83c537e9a44c3c5bdbdcb1fe337'
const RECIP_XONLY = '79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798' // G.x
const MY_AID = computeAidJs([MY_XONLY])
const RECIP_AID = computeAidJs([RECIP_XONLY])
const MY_LEAF = '20' + MY_XONLY + 'ad20' + POLICY_X + 'ac'
const MY_CONTROL = 'c450929b74c1a04954b78b4b6035e97a5e078a5a0f28ec96d547bfee9ace803ac07c6f03515d27cc7b1d13740c343648ce451ed4de790b9b677b7e1691fb44348d'
const MY_SCRIPT = '51208349d6e1cca7a163a8f68d896cea8e67bcb48cd01d1e3fd43a84b333e8b05313'
const CLAW_SIBLING = '7c6f03515d27cc7b1d13740c343648ce451ed4de790b9b677b7e1691fb44348d'
const NUMS_HEX = '50929b74c1a04954b78b4b6035e97a5e078a5a0f28ec96d547bfee9ace803ac0'
const DIGEST = 'cc'.repeat(32)

// Independently derive an OpenAMP enclave scriptPubKey for any x-only pubkey under (POLICY_X, CLAW_SIBLING).
function deriveScript (userX, sibling = CLAW_SIBLING) {
  const hb = (h) => Buffer.from(h, 'hex')
  const tagged = (tag, ...chunks) => { const th = sha256(Buffer.from(tag)); return sha256(Buffer.concat([th, th, ...chunks])) }
  const leaf = hb('20' + userX + 'ad20' + POLICY_X + 'ac')
  let root = tagged('TapLeaf/elements', Buffer.from([0xc4, leaf.length]), leaf)
  if (sibling) {
    const sib = hb(sibling)
    root = Buffer.compare(root, sib) <= 0 ? tagged('TapBranch/elements', root, sib) : tagged('TapBranch/elements', sib, root)
  }
  const internal = hb(NUMS_HEX)
  const tw = BigInt('0x' + Buffer.from(tagged('TapTweak/elements', internal, root)).toString('hex'))
  const P = schnorr.utils.lift_x(BigInt('0x' + NUMS_HEX))
  const { x } = P.add(schnorr.Point.BASE.multiply(tw)).toAffine()
  return '5120' + x.toString(16).padStart(64, '0')
}

const RECIP_SCRIPT = deriveScript(RECIP_XONLY)
const ISSUER_SCRIPT = deriveScript(ISSUER_X)
const ATTACKER_SCRIPT = '5120' + '99'.repeat(32)

function extractOampReviewSrc () {
  const parts = [
    optFn('function oampParseAtoms('),
    optFn('function oampExpectedConvertAtoms('),
    optFn('function oampBuildEnclaveScript('),
    optFn('function oampTransferProblem('),
    fn1('async function oampReviewBroadcast('),
    'this.run = oampReviewBroadcast;',
  ]
  return parts.join('\n')
}

function runReview ({
  draft, effects, atoms = 300n, recipientAid = RECIP_AID,
  myAddrResp, recipAddrResp, recipUserResp,
  prevouts, feeConvertAtoms = 10,
  realLwk = null, genesis = '77'.repeat(32), metadata = asset, issuanceTx = issuance,
}) {
  const ASSET = metadata.id
  const errEl = { textContent: '' }
  const modals = []
  const signed = []
  const completed = []
  const toasts = []
  const defaultMyAddr = { transfer_leaf: MY_LEAF, transfer_control: MY_CONTROL, script_pubkey: MY_SCRIPT, user_pubkey: MY_XONLY }
  const defaultRecipAddr = { script_pubkey: RECIP_SCRIPT, user_pubkey: RECIP_XONLY }
  const defaultPrevouts = prevouts || [{ asset: ASSET, value: 1000n, script: MY_SCRIPT }]

  const sb = {
    BigInt, String, Number, Boolean, Array, Set, JSON, Error, Uint8Array, TextEncoder,
    encodeURIComponent,
    restrictedHost: () => ({ policy: () => ({ asset: async () => verifyAssetContract(ASSET, metadata, async () => issuanceTx) }) }),
    schnorr, sha256, deriveEnclave, buildEnclaveScript, verifyEnclave,
    hexToBytes: (hex) => { hex = (hex || '').replace(/^0x/, ''); if (hex.length % 2) throw new Error('bad hex length'); const out = new Uint8Array(hex.length / 2); for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.substr(i * 2, 2), 16); return out },
    bytesToHex: (b) => { let s = ''; for (const x of b) s += x.toString(16).padStart(2, '0'); return s },
    openampComputeAid: realLwk ? realLwk.openampComputeAid : computeAidJs,
    OAMP_AID: MY_AID,
    OAMP_XONLY: MY_XONLY,
    POLICY_HEX: POLICY,
    oampAssets: { [ASSET]: { id: ASSET, ticker: 'BONDX', precision: 2, rules: { fee_convert_atoms: feeConvertAtoms } } },
    assetMeta: (k) => (k === 'oamp:' + ASSET || k === ASSET ? { ticker: 'BONDX', precision: 2 } : { ticker: 'tSEQ', precision: 8 }),
    fmtInput: (a, p) => (Number(a) / 10 ** (p || 0)).toFixed(p || 0),
    fmtAtoms: (a, p) => (Number(a) / 10 ** (p || 0)).toFixed(p || 0),
    $: (id) => (id === 'sendErr' ? errEl : { textContent: '' }),
    oampFetch: async (path, opts) => {
      if (path.startsWith('/v1/assets/')) return { policy_pub: POLICY_X, issuer_pub: ISSUER_X, clawback: true };
      if (path === '/v1/transfers') return draft
      if (path === `/v1/users/${encodeURIComponent(MY_AID)}/address?asset=${encodeURIComponent(ASSET)}`) return myAddrResp || defaultMyAddr
      if (path === `/v1/users/${encodeURIComponent(recipientAid)}/address?asset=${encodeURIComponent(ASSET)}`) return recipAddrResp || defaultRecipAddr
      if (path === `/v1/users/${encodeURIComponent(recipientAid)}`) return recipUserResp || { aid: recipientAid, pubkeys: [RECIP_XONLY] }
      if (path.endsWith('/complete')) { completed.push(JSON.parse(opts.body)); return { txid: 'dd'.repeat(32) } }
      throw new Error('unexpected path ' + path)
    },
    decodeEnclaveSpend: realLwk ? realLwk.decodeEnclaveSpend : (_tx, p, myScripts) => {
      if (!p || !p.length) return { inputs: defaultPrevouts.map((_, i) => ({ index: i, txid: '01'.repeat(32), vout: i })) }
      if (typeof effects === 'function') return effects(p, myScripts)
      return effects
    },
    oampResolvePrevouts: async () => defaultPrevouts,
    network: { genesisBlockHash: () => genesis },
    enclaveSighash: realLwk ? realLwk.enclaveSighash : () => DIGEST,
    modalRows: (cfg) => {
      const ok = { disabled: false, onclick: null }
      const st = { className: '', innerHTML: '', textContent: '' }
      const m = { removed: false, remove () { this.removed = true } }
      modals.push({ cfg, ok, st, m })
      return { m, ok, st }
    },
    signer: { openampSignSighash: (d) => { signed.push(d); return 'ee'.repeat(64) } },
    toast: (...args) => toasts.push(args),
    oampRefreshBalances: async () => {},
    renderBalance () {},
    refreshRecipientAssets () {},
  }
  vm.createContext(sb)
  vm.runInContext(extractOampReviewSrc(), sb)
  return sb.run(ASSET, recipientAid, atoms, () => {}).then(() => ({ err: errEl.textContent, modals, signed, completed, toasts }))
}

const baseDraft = { id: 'draft-1', tx: '0200', to_sign: [{ input: 0, sighash: DIGEST }], convert_atoms: 10, fee_sats: 500 }

test('a restricted-asset transfer draft with any_confidential or unreadable output is refused (#882)', async () => {
  const res = await runReview({
    draft: baseDraft,
    effects: {
      any_confidential: true,
      my_inputs_spent: [0],
      inputs: [{ index: 0, asset: ASSET, value: 1000, mine: true }],
      outputs: [
        { index: 0, asset: ASSET, value: 300, script: RECIP_SCRIPT, is_fee: false, mine: false },
        { index: 1, asset: null, value: null, script: ATTACKER_SCRIPT, is_fee: false, mine: false },
        { index: 2, asset: POLICY, value: 500, script: '', is_fee: true, mine: false },
      ],
    },
  })
  assert.equal(res.modals.length, 0)
  assert.equal(res.signed.length, 0)
  assert.match(res.err, /confidential|refusing to sign/i)
  assert.doesNotMatch(html, /contains confidential outputs the wallet cannot fully decode; review carefully/)

  const unreadable = await runReview({
    draft: baseDraft,
    effects: {
      any_confidential: false,
      my_inputs_spent: [0],
      inputs: [{ index: 0, asset: ASSET, value: 1000, mine: true }],
      outputs: [
        { index: 0, asset: ASSET, value: 300, script: RECIP_SCRIPT, is_fee: false, mine: false },
        { index: 1, asset: ASSET, value: null, script: MY_SCRIPT, is_fee: false, mine: true },
        { index: 2, asset: POLICY, value: 500, script: '', is_fee: true, mine: false },
      ],
    },
  })
  assert.equal(unreadable.modals.length, 0)
  assert.match(unreadable.err, /unreadable|refusing to sign/i)
})

test('server-forged script_pubkey or prevout script mismatch is refused (#882)', async () => {
  const validEffects = {
    any_confidential: false,
    my_inputs_spent: [0],
    inputs: [{ index: 0, asset: ASSET, value: 1000, mine: true }],
    outputs: [
      { index: 0, asset: ASSET, value: 300, script: RECIP_SCRIPT, is_fee: false, mine: false },
      { index: 1, asset: ASSET, value: 690, script: MY_SCRIPT, is_fee: false, mine: true },
      { index: 2, asset: ASSET, value: 10, script: ISSUER_SCRIPT, is_fee: false, mine: false },
      { index: 3, asset: POLICY, value: 500, script: '', is_fee: true, mine: false },
    ],
  }
  // Server lies about addr.script_pubkey (pointing to attacker script so decodeEnclaveSpend would mark attacker's output mine).
  const forgedAddr = await runReview({
    draft: baseDraft,
    myAddrResp: { transfer_leaf: MY_LEAF, transfer_control: MY_CONTROL, script_pubkey: ATTACKER_SCRIPT, user_pubkey: MY_XONLY },
    effects: validEffects,
  })
  assert.equal(forgedAddr.modals.length, 0, 'must refuse server-forged script_pubkey')
  assert.equal(forgedAddr.signed.length, 0)
  assert.match(forgedAddr.err, /script_pubkey|derived|enclave/i)

  // Server sends a leaf/control whose user key is NOT OAMP_XONLY.
  const wrongLeaf = await runReview({
    draft: baseDraft,
    myAddrResp: { transfer_leaf: '20' + RECIP_XONLY + 'ad20' + POLICY_X + 'ac', transfer_control: MY_CONTROL, script_pubkey: RECIP_SCRIPT },
    effects: validEffects,
  })
  assert.equal(wrongLeaf.modals.length, 0, 'must refuse leaf embedding another pubkey')

  // On-chain prevout for the input being signed does not match our locally derived enclave script.
  const wrongPrevout = await runReview({
    draft: baseDraft,
    prevouts: [{ asset: ASSET, value: 1000n, script: ATTACKER_SCRIPT }],
    effects: validEffects,
  })
  assert.equal(wrongPrevout.modals.length, 0, 'must refuse prevout script mismatch')
  assert.match(wrongPrevout.err, /prevout script/i)
})

test('server-forged recipient script or diverted payment is refused (#882)', async () => {
  // Draft pays 300 to ATTACKER_SCRIPT instead of verified RECIP_SCRIPT.
  const diverted = await runReview({
    draft: baseDraft,
    effects: {
      any_confidential: false,
      my_inputs_spent: [0],
      inputs: [{ index: 0, asset: ASSET, value: 1000, mine: true }],
      outputs: [
        { index: 0, asset: ASSET, value: 300, script: ATTACKER_SCRIPT, is_fee: false, mine: false },
        { index: 1, asset: ASSET, value: 690, script: MY_SCRIPT, is_fee: false, mine: true },
        { index: 2, asset: ASSET, value: 10, script: ISSUER_SCRIPT, is_fee: false, mine: false },
        { index: 3, asset: POLICY, value: 500, script: '', is_fee: true, mine: false },
      ],
    },
  })
  assert.equal(diverted.modals.length, 0, 'must refuse output diverted away from verified recipient script')
  assert.match(diverted.err, /verified recipient|refusing to sign/i)

  // Server lies about recipient's user_pubkey (does not hash to recipientAid).
  const forgedRecipPub = await runReview({
    draft: baseDraft,
    recipAddrResp: { script_pubkey: ISSUER_SCRIPT, user_pubkey: ISSUER_X },
    recipUserResp: { aid: RECIP_AID, pubkeys: [ISSUER_X] },
    effects: {
      any_confidential: false,
      my_inputs_spent: [0],
      inputs: [{ index: 0, asset: ASSET, value: 1000, mine: true }],
      outputs: [
        { index: 0, asset: ASSET, value: 300, script: ISSUER_SCRIPT, is_fee: false, mine: false },
        { index: 1, asset: ASSET, value: 690, script: MY_SCRIPT, is_fee: false, mine: true },
        { index: 2, asset: ASSET, value: 10, script: ISSUER_SCRIPT, is_fee: false, mine: false },
        { index: 3, asset: POLICY, value: 500, script: '', is_fee: true, mine: false },
      ],
    },
  })
  assert.equal(forgedRecipPub.modals.length, 0, 'must refuse recipient pubkey that does not match recipient AID')
  assert.match(forgedRecipPub.err, /recipient.*AID|verified/i)
})

test('excessive convert_atoms drain, negative mine input, and restricted asset in is_fee are refused (#882)', async () => {
  // Server inflates draft.convert_atoms to 600 (asset rules only allow 10) to drain change.
  const excessiveConv = await runReview({
    draft: { ...baseDraft, convert_atoms: 600 },
    feeConvertAtoms: 10,
    effects: {
      any_confidential: false,
      my_inputs_spent: [0],
      inputs: [{ index: 0, asset: ASSET, value: 1000, mine: true }],
      outputs: [
        { index: 0, asset: ASSET, value: 300, script: RECIP_SCRIPT, is_fee: false, mine: false },
        { index: 1, asset: ASSET, value: 600, script: ISSUER_SCRIPT, is_fee: false, mine: false },
        { index: 2, asset: ASSET, value: 100, script: MY_SCRIPT, is_fee: false, mine: true },
        { index: 3, asset: POLICY, value: 500, script: '', is_fee: true, mine: false },
      ],
    },
  })
  assert.equal(excessiveConv.modals.length, 0, 'must refuse excessive convert_atoms drain')
  assert.match(excessiveConv.err, /converted fee.*exceeds|refusing to sign/i)

  // Negative mine input value must be explicitly refused.
  const negIn = await runReview({
    draft: baseDraft,
    effects: {
      any_confidential: false,
      my_inputs_spent: [0],
      inputs: [{ index: 0, asset: ASSET, value: -100, mine: true }],
      outputs: [
        { index: 0, asset: ASSET, value: 300, script: RECIP_SCRIPT, is_fee: false, mine: false },
        { index: 1, asset: POLICY, value: 500, script: '', is_fee: true, mine: false },
      ],
    },
  })
  assert.equal(negIn.modals.length, 0, 'must refuse negative mine input')
  assert.match(negIn.err, /invalid amount|refusing to sign/i)

  // Restricted asset placed in an is_fee output must be refused.
  const feeDrain = await runReview({
    draft: baseDraft,
    effects: {
      any_confidential: false,
      my_inputs_spent: [0],
      inputs: [{ index: 0, asset: ASSET, value: 1000, mine: true }],
      outputs: [
        { index: 0, asset: ASSET, value: 300, script: RECIP_SCRIPT, is_fee: false, mine: false },
        { index: 1, asset: ASSET, value: 690, script: MY_SCRIPT, is_fee: false, mine: true },
        { index: 2, asset: ASSET, value: 10, script: '', is_fee: true, mine: false },
      ],
    },
  })
  assert.equal(feeDrain.modals.length, 0, 'must refuse restricted asset in is_fee output')
  assert.match(feeDrain.err, /fee output|refusing to sign/i)
})

test('Max send with fee_mode:convert deducts conversion fee in fillMax and passes review with zero change (#882)', async () => {
  // 1) fillMax deducts fee_convert_atoms so Max never asks openampd for balance + fee > balance.
  const maxSrc = optFn('function oampParseAtoms(') + '\n' + optFn('function oampExpectedConvertAtoms(') + '\n' + fn1('async function fillMax(') + '\nthis.fillMax = fillMax;'
  const runMax = async (balance, feeConvertAtoms) => {
    const amt = { value: '', _refMode: false, dispatchEvent () {} }
    const errEl = { textContent: '' }
    const btn = { disabled: false }
    const row = {
      querySelector: (sel) => (sel === '.rasset' ? { value: 'oamp:' + ASSET }
        : sel === '.ramt' ? amt
        : sel === '.maxbtn' ? btn
        : sel === '.raddr' ? { value: RECIP_AID } : null),
    }
    const sb = {
      BigInt, Number, String, Error,
      Event: class { constructor (t) { this.type = t } },
      $: (id) => (id === 'sendErr' ? errEl : { children: [row] }),
      oampAssets: { [ASSET]: { id: ASSET, rules: { fee_convert_atoms: feeConvertAtoms } } },
      isOampAsset: (v) => String(v).startsWith('oamp:'),
      oampId: (v) => String(v).slice(5),
      feeMeta: () => ({ precision: 2, ticker: 'BONDX' }),
      availableFor: () => balance,
      devMode: () => false,
      leavesApi: null,
      sendFee: null,
      payCodeDestination: (s) => s,
      fmtInput: (a, p) => (Number(a) / 10 ** (p || 0)).toFixed(p || 0),
      fmtAtoms: (a, p) => (Number(a) / 10 ** (p || 0)).toFixed(p || 0),
      plainErr: (e) => String((e && e.message) || e),
    }
    vm.createContext(sb)
    vm.runInContext(maxSrc, sb)
    await sb.fillMax(row)
    return { val: amt.value, err: errEl.textContent }
  }
  const okMax = await runMax(1000n, 10)
  assert.equal(okMax.err, '')
  assert.equal(okMax.val, '9.90', 'Max of 10.00 BONDX with 0.10 fee_convert_atoms fills 9.90')
  const dustMax = await runMax(10n, 10)
  assert.match(dustMax.err, /nothing left to send after the fee/i)

  // 2) Zero-change Max send review (990 to recipient + 10 convert = 1000 input, 0 change).
  const res = await runReview({
    atoms: 990n,
    draft: baseDraft,
    effects: {
      any_confidential: false,
      my_inputs_spent: [0],
      inputs: [{ index: 0, asset: ASSET, value: 1000, mine: true }],
      outputs: [
        { index: 0, asset: ASSET, value: 990, script: RECIP_SCRIPT, is_fee: false, mine: false },
        { index: 1, asset: ASSET, value: 10, script: ISSUER_SCRIPT, is_fee: false, mine: false },
        { index: 2, asset: POLICY, value: 500, script: '', is_fee: true, mine: false },
      ],
    },
  })
  assert.equal(res.err, '')
  assert.equal(res.modals.length, 1, 'legitimate zero-change Max send must be accepted')
})

test('explicit transfer displays total outflow, converted fee, decoded is_fee output, and accepts merged self-transfer (#882)', async () => {
  // Valid transfer where server lies about draft.fee_sats (500) while actual is_fee output is 1234.
  const res = await runReview({
    draft: { ...baseDraft, fee_sats: 500 },
    effects: {
      any_confidential: false,
      my_inputs_spent: [0],
      inputs: [
        { index: 0, asset: ASSET, value: 1000, mine: true },
        { index: 1, asset: POLICY, value: 5000, mine: false },
      ],
      outputs: [
        { index: 0, asset: ASSET, value: 300, script: RECIP_SCRIPT, is_fee: false, mine: false },
        { index: 1, asset: ASSET, value: 690, script: MY_SCRIPT, is_fee: false, mine: true },
        { index: 2, asset: ASSET, value: 10, script: ISSUER_SCRIPT, is_fee: false, mine: false },
        { index: 3, asset: POLICY, value: 3766, script: '0014' + '44'.repeat(20), is_fee: false, mine: false },
        { index: 4, asset: POLICY, value: 1234, script: '', is_fee: true, mine: false },
      ],
    },
  })
  assert.equal(res.err, '')
  assert.equal(res.modals.length, 1)
  const kv = res.modals[0].cfg.kv
  const findVal = (k) => kv.find(([key]) => key === k)?.[1]
  assert.equal(findVal('Total leaving your enclave'), '3.10 BONDX', 'shows total net outflow including conversion fee')
  assert.match(findVal('Fee (converted)') || '', /0\.10 BONDX/)
  assert.equal(findVal('Network fee'), '0.00001234 tSEQ', 'shows decoded is_fee output rather than server draft.fee_sats')
  const outRows = kv.filter(([k]) => k === 'Output').map(([, v]) => v)
  assert.ok(outRows.some((v) => v.includes('3.00 BONDX') && v.includes('to recipient')), 'verified recipient output labelled to recipient')
  assert.ok(outRows.some((v) => v.includes('0.10 BONDX') && !v.includes('to recipient')), 'issuer conversion output is NOT mislabelled to recipient')
  const warnRows = kv.filter(([k]) => k === 'Warning').map(([, v]) => v)
  assert.ok(
    warnRows.some((v) => v.includes('0.10 BONDX') && v.includes(ISSUER_SCRIPT)),
    'non-zero convert output to third-party script displays explicit warning with exact script and amount',
  )

  await res.modals[0].ok.onclick()
  assert.deepEqual(res.signed, [DIGEST])
  assert.equal(res.completed.length, 1)

  // Merged self-transfer: payment (300) + change (690) merged into ONE 990 mine output.
  const mergedSelf = await runReview({
    draft: baseDraft,
    recipientAid: MY_AID,
    atoms: 300n,
    effects: {
      any_confidential: false,
      my_inputs_spent: [0],
      inputs: [{ index: 0, asset: ASSET, value: 1000, mine: true }],
      outputs: [
        { index: 0, asset: ASSET, value: 990, script: MY_SCRIPT, is_fee: false, mine: true },
        { index: 1, asset: ASSET, value: 10, script: ISSUER_SCRIPT, is_fee: false, mine: false },
        { index: 2, asset: POLICY, value: 500, script: '', is_fee: true, mine: false },
      ],
    },
  })
  assert.equal(mergedSelf.err, '')
  assert.equal(mergedSelf.modals.length, 1, 'valid merged self-transfer must be accepted')
})

test('multi-key recipient AID prefers verified rAddr.user_pubkey and refuses forged key, hostile key-order, or mismatched script_pubkey', async () => {
  const KEY0 = 'c6047f9441ed7d6d3045406e95c07cd85c778e4b8cef3ca7abac09b95c709ee5'
  const KEY1 = RECIP_XONLY
  const MULTI_AID = computeAidJs([KEY0, KEY1])
  const KEY0_SCRIPT = deriveScript(KEY0)
  const KEY1_SCRIPT = deriveScript(KEY1)
  const makeEffects = (script) => ({
    any_confidential: false,
    my_inputs_spent: [0],
    inputs: [{ index: 0, asset: ASSET, value: 1000, mine: true }],
    outputs: [
      { index: 0, asset: ASSET, value: 300, script, is_fee: false, mine: false },
      { index: 1, asset: ASSET, value: 690, script: MY_SCRIPT, is_fee: false, mine: true },
      { index: 2, asset: ASSET, value: 10, script: ISSUER_SCRIPT, is_fee: false, mine: false },
      { index: 3, asset: POLICY, value: 500, script: '', is_fee: true, mine: false },
    ],
  })

  // 1) Valid multi-key: rAddr.user_pubkey === pubs[1] matching script_pubkey -> accepted.
  const okMulti = await runReview({
    draft: baseDraft,
    recipientAid: MULTI_AID,
    recipAddrResp: { user_pubkey: KEY1, script_pubkey: KEY1_SCRIPT },
    recipUserResp: { aid: MULTI_AID, pubkeys: [KEY0, KEY1] },
    effects: makeEffects(KEY1_SCRIPT),
  })
  assert.equal(okMulti.err, '', 'valid multi-key recipient with rAddr.user_pubkey === pubs[1] must pass')
  assert.equal(okMulti.modals.length, 1)

  // 2) Valid multi-key: script_pubkey omitted, but rAddr.user_pubkey === pubs[1] verified in pubs -> accepted.
  const okNoScript = await runReview({
    draft: baseDraft,
    recipientAid: MULTI_AID,
    recipAddrResp: { user_pubkey: KEY1 },
    recipUserResp: { aid: MULTI_AID, pubkeys: [KEY0, KEY1] },
    effects: makeEffects(KEY1_SCRIPT),
  })
  assert.equal(okNoScript.err, '', 'multi-key with verified rAddr.user_pubkey and omitted script_pubkey must pass')
  assert.equal(okNoScript.modals.length, 1)

  // 3) Refusal: rAddr.user_pubkey is present and NOT in pubs (even when script_pubkey is omitted).
  const forgedPub = await runReview({
    draft: baseDraft,
    recipientAid: MULTI_AID,
    recipAddrResp: { user_pubkey: ISSUER_X },
    recipUserResp: { aid: MULTI_AID, pubkeys: [KEY0, KEY1] },
    effects: makeEffects(KEY0_SCRIPT),
  })
  assert.equal(forgedPub.modals.length, 0, 'must refuse rAddr.user_pubkey not in pubs')
  assert.match(forgedPub.err, /user_pubkey|member|AID/i)

  // 4) Refusal: hostile key-order / ambiguous multi-key with BOTH user_pubkey and script_pubkey omitted.
  const ambiguous = await runReview({
    draft: baseDraft,
    recipientAid: MULTI_AID,
    recipAddrResp: {},
    recipUserResp: { aid: MULTI_AID, pubkeys: [KEY0, KEY1] },
    effects: makeEffects(KEY0_SCRIPT),
  })
  assert.equal(ambiguous.modals.length, 0, 'must refuse multi-key address omitting both user_pubkey and script_pubkey')
  assert.match(ambiguous.err, /multi-key|user_pubkey|script_pubkey/i)

  // 5) Refusal: hostile key-order where user_pubkey is omitted and script_pubkey does not match pubs[0].
  const badOrder = await runReview({
    draft: baseDraft,
    recipientAid: MULTI_AID,
    recipAddrResp: { script_pubkey: KEY1_SCRIPT },
    recipUserResp: { aid: MULTI_AID, pubkeys: [KEY0, KEY1] },
    effects: makeEffects(KEY1_SCRIPT),
  })
  assert.equal(badOrder.modals.length, 0, 'must refuse mismatched script_pubkey under hostile key-order')
  assert.match(badOrder.err, /script_pubkey|derived/i)

  // 6) Refusal: rAddr.user_pubkey === pubs[1], but rAddr.script_pubkey matches pubs[0] instead.
  const mismatchedScript = await runReview({
    draft: baseDraft,
    recipientAid: MULTI_AID,
    recipAddrResp: { user_pubkey: KEY1, script_pubkey: KEY0_SCRIPT },
    recipUserResp: { aid: MULTI_AID, pubkeys: [KEY0, KEY1] },
    effects: makeEffects(KEY1_SCRIPT),
  })
  assert.equal(mismatchedScript.modals.length, 0, 'must refuse script_pubkey disagreeing with verified rAddr.user_pubkey')
  assert.match(mismatchedScript.err, /script_pubkey|derived/i)
})

test('oampExpectedConvertAtoms preserves explicit 0 as 0n and defaults to 1n only when unset', async () => {
  const src = optFn('function oampParseAtoms(') + '\n' + optFn('function oampExpectedConvertAtoms(') + '\nthis.calc = oampExpectedConvertAtoms;'
  const calcFor = (rules) => {
    const sb = { BigInt, Number, String, oampAssets: rules === undefined ? {} : { [ASSET]: { id: ASSET, rules } } }
    vm.createContext(sb)
    vm.runInContext(src, sb)
    return sb.calc(ASSET)
  }
  assert.equal(calcFor({ fee_convert_atoms: 0 }), 0n, 'explicit numeric 0 must return 0n, not 1n')
  assert.equal(calcFor({ fee_convert_atoms: '0' }), 0n, 'explicit string "0" must return 0n, not 1n')
  assert.equal(calcFor({ fee_convert_atoms: 0n }), 0n, 'explicit BigInt 0n must return 0n, not 1n')
  assert.equal(calcFor({ fee_convert_atoms: 15 }), 15n)
  assert.equal(calcFor({ fee_convert_atoms: null }), 1n, 'null defaults to 1n')
  assert.equal(calcFor({ fee_convert_atoms: '' }), 1n, 'empty string defaults to 1n')
  assert.equal(calcFor({}), 1n, 'missing field defaults to 1n')
  assert.equal(calcFor(undefined), 1n, 'missing asset defaults to 1n')

  // End-to-end review with explicit fee_convert_atoms: 0 refuses convert_atoms: 1 and accepts convert_atoms: 0 without warning.
  const drainAttempt = await runReview({
    draft: { ...baseDraft, convert_atoms: 1 },
    feeConvertAtoms: 0,
    effects: {
      any_confidential: false,
      my_inputs_spent: [0],
      inputs: [{ index: 0, asset: ASSET, value: 1000, mine: true }],
      outputs: [
        { index: 0, asset: ASSET, value: 300, script: RECIP_SCRIPT, is_fee: false, mine: false },
        { index: 1, asset: ASSET, value: 699, script: MY_SCRIPT, is_fee: false, mine: true },
        { index: 2, asset: ASSET, value: 1, script: ISSUER_SCRIPT, is_fee: false, mine: false },
        { index: 3, asset: POLICY, value: 500, script: '', is_fee: true, mine: false },
      ],
    },
  })
  assert.equal(drainAttempt.modals.length, 0, 'explicit fee_convert_atoms: 0 must refuse 1-atom convert drain')
  assert.match(drainAttempt.err, /converted fee.*exceeds|refusing to sign/i)

  const zeroOk = await runReview({
    draft: { ...baseDraft, convert_atoms: 0 },
    feeConvertAtoms: 0,
    effects: {
      any_confidential: false,
      my_inputs_spent: [0],
      inputs: [{ index: 0, asset: ASSET, value: 1000, mine: true }],
      outputs: [
        { index: 0, asset: ASSET, value: 300, script: RECIP_SCRIPT, is_fee: false, mine: false },
        { index: 1, asset: ASSET, value: 700, script: MY_SCRIPT, is_fee: false, mine: true },
        { index: 2, asset: POLICY, value: 500, script: '', is_fee: true, mine: false },
      ],
    },
  })
  assert.equal(zeroOk.err, '')
  assert.equal(zeroOk.modals.length, 1)
  assert.equal(zeroOk.modals[0].cfg.kv.filter(([k]) => k === 'Warning').length, 0, 'zero-convert transfer has no third-party warning')
})

const pkgDir = process.env.OPENAMP_WASM_DIR || fileURLToPath(new URL('./pkg', import.meta.url))
test('real lwk_wasm decodeEnclaveSpend + enclaveSighash end-to-end review (#882)', {
  skip: !existsSync(pkgDir + '/lwk_wasm.js') && 'pkg/ not built (see README.md)',
}, async () => {
  const lwk = await import(pathToFileURL(pkgDir + '/lwk_wasm.js'))
  await lwk.default(readFileSync(pkgDir + '/lwk_wasm_bg.wasm'))
  // Real serialized explicit Elements transaction from openampd golden vectors:
  // Input 0: 10,000,000,000 ASSET at MY_SCRIPT; Input 1: 100,000,000 POLICY at server P2WPKH.
  // Output 0: 6,000,000,000 ASSET change to MY_SCRIPT; Output 1: 4,000,000,000 ASSET to single-leaf recipient;
  // Output 2: 99,995,000 POLICY change; Output 3: 5,000 POLICY explicit fee output.
  // Note: Output 1 in the golden vector pays the 1-leaf script of MY_XONLY, so build a fresh explicit tx
  // paying RECIP_SCRIPT (4,000,000,000) + MY_SCRIPT change (5,999,999,990) + ISSUER_SCRIPT convert (10) + fee (5,000).
  const assetWire = Buffer.from(ASSET, 'hex').reverse().toString('hex')
  const txHex =
    '0200000000' + // version 2, flag 0
    '02' + // 2 inputs
    '11'.repeat(32) + '00000000' + '00' + '00000000' +
    '22'.repeat(32) + '03000000' + '00' + '00000000' +
    '05' + // 5 outputs
    // out 0: 4,000,000,000 (0xee6b2800) ASSET to RECIP_SCRIPT
    '01' + assetWire + '0100000000ee6b2800' + '00' + '22' + RECIP_SCRIPT +
    // out 1: 5,999,999,990 (0x0165a0bbf6) ASSET change to MY_SCRIPT
    '01' + assetWire + '010000000165a0bbf6' + '00' + '22' + MY_SCRIPT +
    // out 2: 10 (0x0a) ASSET convert fee to ISSUER_SCRIPT
    '01' + assetWire + '01000000000000000a' + '00' + '22' + ISSUER_SCRIPT +
    // out 3: 99,995,000 (0x05f5cd78) POLICY change
    '01' + POLICY + '010000000005f5cd78' + '00' + '160014' + '33'.repeat(20) +
    // out 4: 5,000 (0x1388) POLICY explicit fee (empty script)
    '01' + POLICY + '010000000000001388' + '00' + '00' +
    '00000000' // locktime
  const prevouts = [
    { asset: ASSET, value: 10000000000n, script: MY_SCRIPT },
    { asset: POLICY, value: 100000000n, script: '0014' + '33'.repeat(20) },
  ]
  const genesis = '77'.repeat(32)
  const realDigest = lwk.enclaveSighash(txHex, 0, prevouts, MY_LEAF, MY_CONTROL, genesis)
  const draft = { id: 'real-1', tx: txHex, to_sign: [{ input: 0, sighash: realDigest }], convert_atoms: 10, fee_sats: 5000 }

  // Valid explicit transfer passes with real lwk_wasm decodeEnclaveSpend + enclaveSighash.
  const ok = await runReview({ draft, atoms: 4000000000n, prevouts, feeConvertAtoms: 10, realLwk: lwk, genesis })
  assert.equal(ok.err, '')
  assert.equal(ok.modals.length, 1)
  assert.equal(ok.modals[0].cfg.kv.find(([k]) => k === 'Network fee')?.[1], '0.00005000 tSEQ')

  // Server-forged script_pubkey fails with real lwk_wasm.
  const forged = await runReview({
    draft, atoms: 4000000000n, prevouts, feeConvertAtoms: 10, realLwk: lwk, genesis,
    myAddrResp: { transfer_leaf: MY_LEAF, transfer_control: MY_CONTROL, script_pubkey: ATTACKER_SCRIPT, user_pubkey: MY_XONLY },
  })
  assert.equal(forged.modals.length, 0)
  assert.match(forged.err, /script_pubkey|derived/i)
})


test('issuance-backed transfer-only asset passes review and signing', async () => {
  const v = issuanceVectors[0]
  let myAddrResp
  for (const parity of ['c4', 'c5']) {
    const control = parity + MY_CONTROL.slice(2, 66)
    try { myAddrResp = { transfer_leaf: MY_LEAF, transfer_control: control, script_pubkey: deriveEnclave(MY_LEAF, control, MY_XONLY).script }; break } catch {}
  }
  const res = await runReview({
    metadata: v.asset, issuanceTx: v.tx, myAddrResp, recipientAid: MY_AID,
    draft: { ...baseDraft, convert_atoms: 0 }, feeConvertAtoms: 0,
    prevouts: [{ asset: v.asset.id, value: 1000n, script: myAddrResp.script_pubkey }],
    effects: { any_confidential: false, my_inputs_spent: [0],
      inputs: [{ index: 0, asset: v.asset.id, value: 1000, mine: true }],
      outputs: [{ index: 0, asset: v.asset.id, value: 1000, script: myAddrResp.script_pubkey, mine: true, is_fee: false },
        { index: 1, asset: POLICY, value: 500, script: '', mine: false, is_fee: true }] },
  })
  assert.equal(res.err, '')
  assert.equal(res.modals.length, 1)
  await res.modals[0].ok.onclick()
  assert.deepEqual(res.signed, [DIGEST])
})


test('transfer review refuses metadata contradicting the issuance before signing', async () => {
  const res = await runReview({ draft: baseDraft, metadata: { ...asset, issuer_pub: RECIP_XONLY } })
  assert.match(res.err, /contradicts committed issuer_pub/)
  assert.equal(res.modals.length, 0)
  assert.equal(res.signed.length, 0)
})
