import test from 'node:test'
import assert from 'node:assert/strict'
import { receiveFeeText } from './receive-fee.js'
import { tradeRows } from './instant-history.js'

test('receive quote displays net and deducted fee, including zero and large exact integers', () => {
  for (const [net, fee] of [['950', '50'], ['1000', '0'], ['9007199254740993', '1']]) {
    assert.equal(receiveFeeText({ net, fee }), `Expected net: ${net} BTC. Ark Lightning receive fee: ${fee} BTC (deducted).`)
  }
})
test('missing or invalid quote never implies a free receive', () => {
  for (const q of [null, {}, { fee: '0' }, { fee: '-1', net: '10' }, { fee: 'x', net: '1' }]) {
    assert.match(receiveFeeText(q), /fee unavailable.*deducted/)
  }
})
test('purchase History uses actual net and a separate fee, with old records unchanged', () => {
  const old = { state: 'settled', ticket: { payAsset: 'asset', receiveAsset: 'BTC', amountIn: '20', amountOut: '1000', fees: [{ asset: 'asset', atoms: '2' }] } }
  const [row] = tradeRows([{ ...old, btcNet: '950', btcReceiveFee: '50' }])
  assert.deepEqual(row.legs, [{ asset: 'asset', atoms: '-20' }, { asset: 'BTC', atoms: '950' }])
  assert.deepEqual(row.fees, [{ asset: 'asset', atoms: '2' }, { asset: 'BTC', atoms: '50' }])
  assert.equal(tradeRows([old])[0].legs[1].atoms, '1000')
  assert.deepEqual(tradeRows([old])[0].fees, old.ticket.fees)
  assert.equal(tradeRows([{ ...old, btcNet: '1000', btcReceiveFee: '0' }])[0].fees.length, 1)
})

test('History renders the received BTC and fee on separate amount and fee lines', async () => {
  const { readFileSync } = await import('node:fs')
  const html = readFileSync(new URL('./index.html', import.meta.url), 'utf8')
  const source = html.slice(html.indexOf('function histAmounts('), html.indexOf('let _histAsset'))
  const el = (tag, className, textContent) => ({ tag, className, textContent, children: [], appendChild(child) { this.children.push(child) } })
  const render = new Function('el', 'assetMeta', 'fmtAtoms', 'histValue', source + '; return histAmounts;')(el, () => ({ precision: 8, ticker: 'BTC' }), n => String(n), () => '')
  const box = render([{ hex: 'BTC', atoms: '950' }], [{ hex: 'BTC', atoms: '50' }])
  assert.equal(box.children[0].textContent, '+950 BTC')
  assert.equal(box.children[2].className, 'fee')
  assert.equal(box.children[2].textContent, 'fee 50 BTC')
})

import { readFileSync } from 'node:fs'
const html = readFileSync(new URL('./index.html', import.meta.url), 'utf8')
test('invoice watching starts despite a quote that never resolves', async () => {
  const src = html.slice(html.indexOf('async function btcArkReceive('), html.indexOf('// The one step that lets'))
  let watched = 0
  const st = {}, out = {}
  const ark = { invoice: async () => ({ invoice: 'invoice', payment_hash: 'hash', expires_at: Date.now()/1000 + 100 }),
    receiveFee: () => new Promise(() => {}), received: async () => { watched++; return { state: 'paid', amount: '1000' } } }
  const f = new Function('btcArk', '$', 'oampSetQr', 'BTC_WORDS', 'fmtAtoms', 'receiveFeeText', 'renderBalance',
    'let _lnRecvWatchStop; ' + src + '; return btcArkReceive;')(ark, () => ({ classList: { add(){}, remove(){} } }), () => {}, { received: () => 'Paid' }, String, receiveFeeText, () => {})
  await f(1000n, st, out)
  assert.equal(watched, 1)
  assert.equal(st.textContent, 'Paid')
})
test('rapid amount changes discard old quotes including a return to the original amount', async () => {
  const src = html.slice(html.indexOf('const receiveFeeReads ='), html.indexOf("$('lnRecvAmt').addEventListener"))
  const els = { input: { value: '1' }, asset: { value: 'BTC' }, output: {} }, pending = []
  const paint = new Function('$', 'btcArkRoutes', 'parseAtoms', 'arkDirectWhy', 'btcArk', 'receiveFeeText', 'fmtAtoms',
    src + '; return paintBtcReceiveFee;')(id => els[id], () => true, BigInt, () => false,
    { receiveFee: () => new Promise(resolve => pending.push(resolve)) }, receiveFeeText, String)
  const a = paint('input', 'asset', 'output')
  els.input.value = '2'; const b = paint('input', 'asset', 'output')
  els.input.value = '1'; const c = paint('input', 'asset', 'output')
  pending[2]({ fee: '3', net: '7' }); await c
  const expected = els.output.textContent
  pending[0]({ fee: '9', net: '1' }); pending[1]({ fee: '8', net: '2' }); await Promise.all([a,b])
  assert.equal(els.output.textContent, expected)
})
test('composer omits zero and negative receive fees', () => {
  const src = readFileSync(new URL('./user-composer.js', import.meta.url), 'utf8').match(/const feesOf = .*\n/)[0]
  const feesOf = new Function(src + '; return feesOf')()
  for (const fee of ['0', 0n, '-1', null]) assert.deepEqual(feesOf({ ticket: {}, btcReceiveFee: fee }), [])
  assert.deepEqual(feesOf({ ticket: {}, btcReceiveFee: '5' }), [{ asset: 'BTC', atoms: '5' }])
})
