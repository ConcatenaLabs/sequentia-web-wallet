// An acceptance whose completion the operator refuses is answered at once that the offer is gone,
// with whose coin the operator named and the offer made in its place (web wallet #685). Live,
// 2026-11-12: the taker's coin had been given to a round by its second device; the maker's library
// released its own coins and left the swap open, and every hand-over of the same acceptance for
// the next 163 s was refused "coin … is live now, not held for the swap".
import test from 'node:test'
import assert from 'node:assert/strict'
import { completionRefused, reconcileRefusedCompletion, acceptSwapId, validateAcceptRequest, httpRefusalBody, goneAnswer, againWant, notOpenAnswer } from './leaf-maker.mjs'
import { serializeWorkerError } from '../leaf-node.mjs'
import { acceptRefusalGone } from '../../user-trade.js'

test('a refusal of the operator is a refused completion; the operator not reached is not', () => {
  assert.equal(completionRefused({ kind: 'swap_refused', message: 'refused: the operator refused the swap\'s completion' }), true)
  // A library that leaves the offer open answers the server's refusal as it is.
  assert.equal(completionRefused({ kind: 'server_refused', code: 'double_spend', message: 'the server refused cosign_transfer (409 double_spend)' }), true)
  // The request stands and may still be co-signed: the offer is not gone.
  assert.equal(completionRefused({ kind: 'unreachable', message: 'cannot reach the server' }), false)
  // The maker's own coin is still sending a completion posted before: not gone either.
  assert.equal(completionRefused({ kind: 'refused', message: 'refused: coin ab is sending now, not held for the swap' }), false)
  assert.equal(completionRefused(null), false)
})

test('the gone answer names whose coin, and carries the offer made in its place', () => {
  const e = { kind: 'swap_refused', code: 'double_spend', whose: 'taker', coin: 'c0'.repeat(32), message: 'refused: …' }
  const again = { swap: 'ee'.repeat(32), offer: 'arca-offer:…', give: '511116118', want: '9999992', expires_at: 1794500000 }
  assert.deepEqual(goneAnswer('aa'.repeat(32), e, again), { error: 'refused: …', swap: 'aa'.repeat(32), gone: true, code: 'double_spend',
    whose: 'taker', coin: 'c0'.repeat(32), offer: again })
  const none = goneAnswer('aa'.repeat(32), { kind: 'server_refused', code: 'margin', message: 'm' }, null)
  assert.equal(none.gone, true)
  assert.equal(none.whose, null)
  assert.equal('offer' in none, false, 'no offer when the maker cannot make one')
})

test('the offer made in place of a gone one asks the live price, and only when that asks no more than before', () => {
  // The live price asks less: the taker gets the better price.
  assert.equal(againWant('9999992', '9999000'), 9999000n)
  assert.equal(againWant('9999992', '9999992'), 9999992n)
  // The price moved against the taker since: no offer, so a refused acceptance never holds a
  // stale price; the taker asks for a new one.
  assert.equal(againWant('9999992', '10000001'), null)
  // The maker cannot price it now (it does not hold that much, the asset is capped, no room).
  assert.equal(againWant('9999992', null), null)
})

test('a swap not open here and never refused is not called gone: it may have been co-signed', () => {
  // The maker cancelled it at its lapse, its completion's answer lost and taken by a later sync:
  // a wallet that re-priced on "gone" would trade twice.
  const a = notOpenAnswer('cancelled')
  assert.equal(a.gone, undefined)
  assert.equal(a.state, 'cancelled')
  assert.equal(notOpenAnswer(undefined).gone, undefined)
})

test('422 margin and local top-up margin refusals are terminal gone answers with code "margin" (#693)', () => {
  const assetA = 'e3'.repeat(32), assetB = 'c8'.repeat(32)
  const opMarginMsg = `the server refused cosign_transfer (422 margin): a margin is outside the bounds: the reassignment leaves no margin that pays its fee: at least 580 of asset ${assetA}, or 3684 of asset ${assetB}`
  const cpMarginMsg = `a margin is outside the bounds: input 0's checkpoint leaves 10 of asset ${assetA} for its fee; the operator takes 48 to 1200`
  const topUpDropMsg = `refused: the acceptance takes 576 of asset ${assetA} out of what the offer gives into the margin; its coins beyond the first take at most 288 at the operator's floor now`
  const topUpOneMsg = `refused: the acceptance takes 100 of asset ${assetA} out of what the offer gives into the margin, and pays from one coin, which the offer's margin covers`

  assert.equal(completionRefused({ kind: 'swap_refused', code: 'margin', message: opMarginMsg }), true)
  assert.equal(completionRefused({ kind: 'refused', message: opMarginMsg }), true)
  assert.equal(completionRefused({ kind: ' REFUSED ', message: ' 422 margin ' }), true)
  assert.equal(completionRefused({ kind: 'refused', message: cpMarginMsg }), true)
  assert.equal(completionRefused({ kind: 'refused', message: `a margin is outside the bounds: the reassignment leaves 5000 of asset ${assetA} for its fee; the operator takes at most 1200` }), true)
  assert.equal(completionRefused({ kind: 'refused', message: topUpDropMsg }), true)
  assert.equal(completionRefused({ kind: 'refused', message: topUpOneMsg }), true)
  assert.equal(completionRefused({ kind: 'refused', code: ' MARGIN ', message: 'margin refused' }), true)

  // Non-refusal kinds, short or full sending uncertainty, malformed field types, and historical/truncated/near-miss prose must never match.
  assert.equal(completionRefused({ kind: 'unreachable', code: 'margin', message: opMarginMsg }), false)
  assert.equal(completionRefused({ kind: 'internal', message: opMarginMsg }), false)
  assert.equal(completionRefused({ kind: 'timeout', message: topUpDropMsg }), false)
  assert.equal(completionRefused({ kind: 'refused', code: 'margin', message: 'refused: coin abcdef is sending now, not held for the swap' }), false)
  assert.equal(completionRefused({ kind: 'refused', code: 'margin', message: 'coin ab is sending now, not held for the swap' }), false)
  assert.equal(completionRefused({ kind: 'refused', code: 'margin', message: 'coin ab is sending now, not  held for the swap' }), false)
  assert.equal(completionRefused({ kind: 'refused', code: ['margin'], message: 'malformed code' }), false)
  assert.equal(completionRefused({ kind: ['refused'], message: opMarginMsg }), false)
  assert.equal(completionRefused({ kind: 'refused', message: 'refused: still waiting after previous (422 margin)' }), false)
  assert.equal(completionRefused({ kind: 'refused', message: 'earlier 409 double_spend; current result unknown' }), false)
  assert.equal(completionRefused({ kind: 'refused', message: '409 double_spend' }), true)
  assert.equal(completionRefused({ kind: 'refused', message: 'leaf abcdefNOTHEX is already spent' }), false)
  assert.equal(completionRefused({ kind: 'refused', message: 'coin abcdef??? is live now, not held for the swap' }), false)
  assert.equal(completionRefused({ kind: 'refused', message: 'the server refused cosign_transfer (422 margin) on an earlier attempt; current result unknown' }), false)
  assert.equal(completionRefused({ kind: 'refused', message: 'a margin is outside the bounds: the reassignment leaves' }), false)
  assert.equal(completionRefused({ kind: 'refused', message: '422 margin-adjusted units' }), false)
  assert.equal(completionRefused({ kind: 'refused', message: 'a margin is outside the bounds' }), false)
  assert.equal(completionRefused({ kind: 'refused', message: 'the exit delay asked for is outside the bounds the wallet accepts' }), false)

  const g1 = goneAnswer('aa'.repeat(32), { kind: 'refused', message: opMarginMsg }, null)
  assert.equal(g1.gone, true)
  assert.equal(g1.code, 'margin')
  assert.equal(g1.coin, null, 'asset ids in margin refusals are never misparsed as coin ids')
  assert.equal(g1.whose, null)

  // Mixed-case code and explicit or extracted uppercase coin IDs are canonicalized to lowercase.
  const gNorm = goneAnswer('cc'.repeat(32), { kind: 'refused', code: ' MARGIN ', message: 'refused: leaf ABCDEF is already spent' }, null)
  assert.equal(gNorm.code, 'margin')
  assert.equal(gNorm.coin, 'abcdef')
  const gExplicitCoin = goneAnswer('cc'.repeat(32), { kind: 'refused', code: ' MARGIN ', coin: ' ABCDEF ', message: 'm' }, null)
  assert.equal(gExplicitCoin.coin, 'abcdef')

  const again = { swap: 'ff'.repeat(32), offer: 'arca-offer:fresh', give: '500000', want: '1000000', expires_at: 1794500000 }
  const g2 = goneAnswer('bb'.repeat(32), { kind: 'refused', message: topUpDropMsg }, again)
  assert.deepEqual(g2, { error: topUpDropMsg, swap: 'bb'.repeat(32), gone: true, code: 'margin', whose: null, coin: null, offer: again })
})

test('reconcileRefusedCompletion checks swap_cancel before answering gone and rejects contradictory or held results', async () => {
  let cancelCalls = 0
  // swap_refused with an explicit matching swap id already cancelled inside the library;
  // mismatched/null swap ids return uncertain, and an omitted swap id falls through to cancel().
  assert.equal(await reconcileRefusedCompletion('s1', { kind: ' SWAP_REFUSED ', swap: 's1' }, async () => { cancelCalls++; return { cancelled: true } }), 'gone')
  assert.equal(cancelCalls, 0)
  assert.equal(await reconcileRefusedCompletion('s1', { kind: 'swap_refused', swap: 'other' }, async () => { cancelCalls++; return { cancelled: true } }), 'uncertain')
  assert.equal(await reconcileRefusedCompletion('s1', { kind: 'swap_refused', swap: null }, async () => { cancelCalls++; return { cancelled: true } }), 'uncertain')
  assert.equal(cancelCalls, 0)
  assert.equal(await reconcileRefusedCompletion('s1', { kind: 'swap_refused' }, async () => { cancelCalls++; return { swap: 's1', cancelled: true } }), 'gone')
  assert.equal(cancelCalls, 1)

  // Local refusal whose swap_cancel confirms cancellation.
  assert.equal(await reconcileRefusedCompletion('s2', { kind: 'refused' }, async () => ({ swap: 's2', cancelled: true, freed: ['c1'] })), 'gone')

  // Local refusal whose swap_cancel discovers this exact swap is already done.
  assert.equal(await reconcileRefusedCompletion('s3', { kind: 'refused' }, async () => ({ swap: 's3', cancelled: false, done: true })), 'done')
  assert.equal(await reconcileRefusedCompletion('s4', { kind: 'refused' }, async () => { throw new Error('refused: swap s4 is done') }), 'done')

  // Held (sending/unread), contradictory flags, mismatched swap IDs, non-boolean done, or unrelated errors stay uncertain.
  assert.equal(await reconcileRefusedCompletion('s5', { kind: 'refused' }, async () => ({ held: 'sending' })), 'uncertain')
  assert.equal(await reconcileRefusedCompletion('s5', { kind: 'refused' }, async () => ({ held: 'unread', error: new Error('db') })), 'uncertain')
  assert.equal(await reconcileRefusedCompletion('s5', { kind: 'refused' }, async () => ({ swap: 's5', cancelled: false, unknown: true })), 'uncertain')
  assert.equal(await reconcileRefusedCompletion('s5', { kind: 'refused' }, async () => ({ swap: 's5', cancelled: true, unknown: true })), 'uncertain')
  assert.equal(await reconcileRefusedCompletion('s5', { kind: 'refused' }, async () => ({ swap: 's5', cancelled: true, done: true })), 'uncertain')
  assert.equal(await reconcileRefusedCompletion('s5', { kind: 'refused' }, async () => ({ swap: 's5', cancelled: true, done: 'true' })), 'uncertain')
  assert.equal(await reconcileRefusedCompletion('s5', { kind: 'refused' }, async () => ({ swap: 's5', cancelled: true, unknown: 'true' })), 'uncertain')
  assert.equal(await reconcileRefusedCompletion('s5', { kind: 'refused' }, async () => ({ swap: 's5', done: 'false' })), 'uncertain')
  assert.equal(await reconcileRefusedCompletion('s5', { kind: 'refused' }, async () => ({ swap: 'other', cancelled: true })), 'uncertain')
  assert.equal(await reconcileRefusedCompletion('s5', { kind: 'refused' }, async () => ({ swap: ['s5'], cancelled: true })), 'uncertain')
  assert.equal(await reconcileRefusedCompletion('s5', { kind: 'refused' }, async () => ({ swap: null, cancelled: true })), 'uncertain')
  assert.equal(await reconcileRefusedCompletion('s5', { kind: 'refused' }, async () => { throw new Error('cannot tell whether swap other is done') }), 'uncertain')
  assert.equal(await reconcileRefusedCompletion('s5', { kind: 'refused' }, async () => { throw new Error('refused: swap other is done') }), 'uncertain')
  assert.equal(await reconcileRefusedCompletion('s5', { kind: 'refused' }, async () => { throw Object.assign(new Error('refused: swap s5 is done'), { kind: 'uncertain' }) }), 'uncertain')
  assert.equal(await reconcileRefusedCompletion('s5', { kind: 'refused' }, async () => { throw Object.assign(new Error('refused: swap s5 is done'), { swap: 'other' }) }), 'uncertain')
  assert.equal(await reconcileRefusedCompletion('s5', { kind: 'refused' }, async () => { throw Object.assign(new Error('refused: swap s5 is done'), { swap: null }) }), 'uncertain')
  assert.equal(await reconcileRefusedCompletion('s6', { kind: 'refused' }, async () => { throw new Error('database busy') }), 'uncertain')

  // acceptSwapId and validateAcceptRequest fail closed on unreadable acceptances, type-coercion bypasses, and mismatched swap ids.
  const hex = Buffer.from(JSON.stringify({ kind: 'swap-accept', swap: 's-accept' })).toString('hex')
  const acceptText = 'arca-accept:' + hex
  const badSwapHex = Buffer.from(JSON.stringify({ kind: 'swap-accept', swap: ['s-accept'] })).toString('hex')
  assert.equal(acceptSwapId(acceptText), 's-accept')
  assert.equal(acceptSwapId('x'), null)
  assert.deepEqual(validateAcceptRequest({ swap: 's-accept', accept: acceptText }), { swap: 's-accept', accept: acceptText })
  assert.ok(validateAcceptRequest({ swap: 's-accept', accept: 'x' }).error, 'unreadable acceptance rejected fail-closed')
  assert.ok(validateAcceptRequest({ swap: 's-accept', accept: 'arca-accept:' + badSwapHex }).error, 'non-string embedded swap rejected')
  assert.ok(validateAcceptRequest({ swap: 's-other', accept: acceptText }).error, 'mismatched swap id rejected')
  assert.ok(validateAcceptRequest({ swap: 's-other', accept: [acceptText] }).error, 'array coercion bypass rejected')
  assert.ok(validateAcceptRequest({ swap: ['s-accept'], accept: acceptText }).error, 'non-string swap rejected')
  assert.ok(validateAcceptRequest({ swap: '', accept: acceptText }).error, 'empty swap rejected')
  assert.ok(validateAcceptRequest({ swap: 's-accept', accept: '' }).error, 'empty accept rejected')
})

test('leaf-node worker serialization preserves malformed error types so refusal and reconciliation guards fail closed', async () => {
  // Array thrown as exception becomes kind: 'error', never classified as a terminal refusal.
  const arrErr = serializeWorkerError(['422 margin'])
  assert.equal(arrErr.kind, 'error')
  assert.equal(completionRefused(arrErr), false)

  // Explicit falsy kind (false, 0) is preserved across BOTH worker and HTTP error boundaries so
  // neither maker nor wallet classifies it as a terminal refusal.
  const falseKind = serializeWorkerError({ kind: false, code: 'margin', message: '422 margin' })
  assert.equal(falseKind.kind, false)
  assert.equal(completionRefused(falseKind), false)
  const httpBody = httpRefusalBody(falseKind)
  assert.equal(httpBody.kind, false)
  assert.equal(acceptRefusalGone({ status: 409, message: httpBody.error, body: httpBody }, 's1'), null)

  const zeroKindDone = serializeWorkerError({ kind: 0, message: 'refused: swap s1 is done' })
  assert.equal(zeroKindDone.kind, 0)
  assert.equal(await reconcileRefusedCompletion('s1', { kind: 'refused' }, async () => { throw zeroKindDone }), 'uncertain')

  // Explicit null swap id on swap_refused is preserved and rejected as uncertain.
  const nullSwap = serializeWorkerError({ kind: 'swap_refused', swap: null, message: '422 margin' })
  assert.equal('swap' in nullSwap && nullSwap.swap === null, true)
  assert.equal(await reconcileRefusedCompletion('s1', nullSwap, async () => ({ swap: 's1', cancelled: true })), 'uncertain')

  // Empty kind, non-4xx status, non-string code/coin/whose, and array/primitive httpRefusalBody all fail closed.
  assert.equal(completionRefused({ kind: '', message: '422 margin' }), false)
  assert.equal(completionRefused({ status: 503, code: 'margin', message: 'timeout' }), false)
  assert.equal(completionRefused({ code: ['margin'], message: '422 margin' }), false)
  assert.equal(completionRefused({ coin: ['ab'], message: '422 margin' }), false)
  assert.equal(completionRefused({ whose: ['maker'], message: '422 margin' }), false)
  const arrHttp = httpRefusalBody(['422 margin'])
  assert.equal(arrHttp.kind, 'error')
  assert.equal(acceptRefusalGone({ status: 409, message: arrHttp.error, body: arrHttp }, 's1'), null)

  // Worker serialization preserves malformed coin/whose even when swap is absent.
  const badCoinNoSwap = serializeWorkerError({ coin: [], kind: 'refused', message: '422 margin' })
  assert.deepEqual(badCoinNoSwap.coin, [])
  assert.equal(completionRefused(badCoinNoSwap), false)

  // Non-terminal maker errors with status: 503 or code: [] stay non-gone through httpRefusalBody -> acceptRefusalGone.
  for (const err of [
    { status: 503, kind: 'refused', message: '422 margin' },
    { code: [], kind: 'refused', message: '422 margin' },
    { coin: [], kind: 'refused', message: '422 margin' },
  ]) {
    assert.equal(completionRefused(err), false)
    const body = httpRefusalBody(err)
    assert.equal(acceptRefusalGone({ status: 409, message: body.error, body }, 's1'), null)
    const acceptBody = httpRefusalBody(err, false, true)
    assert.equal(acceptBody.gone, false)
    assert.equal(acceptRefusalGone({ status: 409, message: acceptBody.error, body: acceptBody }, 's1'), null)
  }
})
