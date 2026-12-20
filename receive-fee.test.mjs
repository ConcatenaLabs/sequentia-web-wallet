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
