// Restricted-asset transfer confirmation (index.html oampReviewBroadcast, #882):
// A draft transaction carrying any confidential or unreadable output, or failing to match
// the user's transfer amounts, must be refused before any Confirm button or signature is offered.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'

const html = readFileSync(new URL('./index.html', import.meta.url), 'utf8')
const fn1 = (sig) => { const i = html.indexOf(sig); assert.ok(i >= 0, 'missing ' + sig); return html.slice(i, html.indexOf('\n}\n', i) + 3) }
const optFn = (sig) => { const i = html.indexOf(sig); return i >= 0 ? html.slice(i, html.indexOf('\n}\n', i) + 3) : '' }

const ASSET = 'aa'.repeat(32)
const POLICY = 'bb'.repeat(32)
const MY_AID = 'aid-sender'
const RECIP_AID = 'aid-recipient'
const MY_SCRIPT = '5120' + '11'.repeat(32)
const RECIP_SCRIPT = '5120' + '22'.repeat(32)
const ISSUER_SCRIPT = '5120' + '33'.repeat(32)
const DIGEST = 'cc'.repeat(32)

function runReview ({ draft, effects, atoms = 300n, recipientAid = RECIP_AID }) {
  const errEl = { textContent: '' }
  const modals = []
  const signed = []
  const completed = []
  const toasts = []
  const src = optFn('function oampTransferProblem(') + '\n' + fn1('async function oampReviewBroadcast(') + '\nthis.run = oampReviewBroadcast;'
  const sb = {
    BigInt, String, Number, Boolean, Array, JSON, Error,
    encodeURIComponent,
    OAMP_AID: MY_AID,
    POLICY_HEX: POLICY,
    assetMeta: (k) => (k === 'oamp:' + ASSET || k === ASSET ? { ticker: 'BONDX', precision: 2 } : { ticker: 'tSEQ', precision: 8 }),
    fmtAtoms: (a, p) => (Number(a) / 10 ** (p || 0)).toFixed(p || 0),
    $: (id) => (id === 'sendErr' ? errEl : { textContent: '' }),
    oampFetch: async (path, opts) => {
      if (path === '/v1/transfers') return draft
      if (path.startsWith('/v1/users/')) return { transfer_leaf: 'aa', transfer_control: 'bb', script_pubkey: MY_SCRIPT }
      if (path.endsWith('/complete')) { completed.push(JSON.parse(opts.body)); return { txid: 'dd'.repeat(32) } }
      throw new Error('unexpected path ' + path)
    },
    decodeEnclaveSpend: (_tx, prevouts) => {
      if (!prevouts || !prevouts.length) return { inputs: [{ index: 0, txid: '01'.repeat(32), vout: 0 }] }
      return effects
    },
    oampResolvePrevouts: async () => [{ asset: ASSET, value: 1000n, script: MY_SCRIPT }],
    network: { genesisBlockHash: () => '00'.repeat(32) },
    enclaveSighash: () => DIGEST,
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
  vm.runInContext(src, sb)
  return sb.run(ASSET, recipientAid, atoms, () => {}).then(() => ({ err: errEl.textContent, modals, signed, completed, toasts }))
}

const baseDraft = { id: 'draft-1', tx: '0200', to_sign: [{ input: 0, sighash: DIGEST }], convert_atoms: 10, fee_sats: 500 }

test('a restricted-asset transfer draft with any_confidential is refused: no Confirm button and no signing (#882)', async () => {
  const res = await runReview({
    draft: baseDraft,
    effects: {
      any_confidential: true,
      my_inputs_spent: [0],
      inputs: [{ index: 0, asset: ASSET, value: 1000, mine: true }],
      outputs: [
        { index: 0, asset: ASSET, value: 300, script: RECIP_SCRIPT, is_fee: false, mine: false },
        { index: 1, asset: null, value: null, script: '5120' + '99'.repeat(32), is_fee: false, mine: false },
        { index: 2, asset: POLICY, value: 500, script: '', is_fee: true, mine: false },
      ],
    },
  })
  assert.equal(res.modals.length, 0, 'must not offer a confirm modal')
  assert.equal(res.signed.length, 0, 'must not sign')
  assert.match(res.err, /confidential|refusing to sign/i)
  assert.doesNotMatch(html, /contains confidential outputs the wallet cannot fully decode; review carefully/)
})

test('an output with unreadable asset or value is refused even if any_confidential is false (#882)', async () => {
  const res = await runReview({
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
  assert.equal(res.modals.length, 0)
  assert.equal(res.signed.length, 0)
  assert.match(res.err, /unreadable|refusing to sign/i)
})

test('an explicit draft that drains more than amount + converted fee or omits the recipient payment is refused (#882)', async () => {
  // Drains 510 instead of 310 (300 + 10 convert).
  const drain = await runReview({
    draft: baseDraft,
    effects: {
      any_confidential: false,
      my_inputs_spent: [0],
      inputs: [{ index: 0, asset: ASSET, value: 1000, mine: true }],
      outputs: [
        { index: 0, asset: ASSET, value: 300, script: RECIP_SCRIPT, is_fee: false, mine: false },
        { index: 1, asset: ASSET, value: 210, script: ISSUER_SCRIPT, is_fee: false, mine: false },
        { index: 2, asset: ASSET, value: 490, script: MY_SCRIPT, is_fee: false, mine: true },
        { index: 3, asset: POLICY, value: 500, script: '', is_fee: true, mine: false },
      ],
    },
  })
  assert.equal(drain.modals.length, 0)
  assert.match(drain.err, /refusing to sign/i)

  // Sends 100 instead of 300 to recipient (diverts 200 to another non-mine output).
  const split = await runReview({
    draft: baseDraft,
    effects: {
      any_confidential: false,
      my_inputs_spent: [0],
      inputs: [{ index: 0, asset: ASSET, value: 1000, mine: true }],
      outputs: [
        { index: 0, asset: ASSET, value: 100, script: RECIP_SCRIPT, is_fee: false, mine: false },
        { index: 1, asset: ASSET, value: 210, script: ISSUER_SCRIPT, is_fee: false, mine: false },
        { index: 2, asset: ASSET, value: 690, script: MY_SCRIPT, is_fee: false, mine: true },
        { index: 3, asset: POLICY, value: 500, script: '', is_fee: true, mine: false },
      ],
    },
  })
  assert.equal(split.modals.length, 0)
  assert.match(split.err, /refusing to sign/i)
})

test('an explicit draft matching the user transfer proceeds to confirmation and signs cleanly (#882)', async () => {
  const res = await runReview({
    draft: baseDraft,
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
        { index: 3, asset: POLICY, value: 4500, script: '0014' + '44'.repeat(20), is_fee: false, mine: false },
        { index: 4, asset: POLICY, value: 500, script: '', is_fee: true, mine: false },
      ],
    },
  })
  assert.equal(res.err, '')
  assert.equal(res.modals.length, 1, 'offers confirm modal')
  assert.equal(res.signed.length, 0, 'does not sign until user clicks Confirm')
  await res.modals[0].ok.onclick()
  assert.deepEqual(res.signed, [DIGEST])
  assert.equal(res.completed.length, 1)

  // Self-transfer (recipientAid === OAMP_AID) also works cleanly.
  const selfRes = await runReview({
    draft: baseDraft,
    recipientAid: MY_AID,
    effects: {
      any_confidential: false,
      my_inputs_spent: [0],
      inputs: [{ index: 0, asset: ASSET, value: 1000, mine: true }],
      outputs: [
        { index: 0, asset: ASSET, value: 300, script: MY_SCRIPT, is_fee: false, mine: true },
        { index: 1, asset: ASSET, value: 690, script: MY_SCRIPT, is_fee: false, mine: true },
        { index: 2, asset: ASSET, value: 10, script: ISSUER_SCRIPT, is_fee: false, mine: false },
        { index: 3, asset: POLICY, value: 500, script: '', is_fee: true, mine: false },
      ],
    },
  })
  assert.equal(selfRes.err, '')
  assert.equal(selfRes.modals.length, 1)
})
