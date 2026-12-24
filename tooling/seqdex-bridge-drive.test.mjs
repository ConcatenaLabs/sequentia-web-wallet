// Unit checks for tooling/seqdex-bridge-drive.mjs dialog & status expectations against
// site-orders.js's current USER_WORDS / SITE_WORDS approval copy.
import test from 'node:test'
import assert from 'node:assert/strict'
import { makeSiteOrders } from '../site-orders.js'
import {
  tradeDialogExpectations,
  restDialogExpectations,
  checkFilledPayAmount,
  isDeclinedTradeStatus,
  parseReceivedAmount,
} from './seqdex-bridge-drive.mjs'

const EURX = 'e39685e718516156679088d9400d11a1eb82bf7cc27c5b9f5a614b8c91246d13'
const USDX = '2a515539da5e6a60caa7766ecd65bac0c10d15717ddd2088844ba58f4d04b9de'

function renderDialog (display) {
  return [display.title, display.text, ...(display.rows || []).map(([k, v]) => `${k}\t${v}`)].join('\n')
}

function fmtAtoms (atoms, p = 8) {
  const s = BigInt(atoms).toString().padStart(p + 1, '0')
  const whole = s.slice(0, -p)
  const frac = s.slice(-p).replace(/0+$/, '')
  return frac ? `${whole}.${frac}` : whole
}

test('trade dialog expectations match site-orders output with You receive and book-filled amount', async () => {
  const mem = new Map()
  const orders = makeSiteOrders({
    engine: {
      quote: async () => ({
        ok: true,
        choice: { id: 'c1' },
        ticket: {
          payAsset: EURX,
          receiveAsset: USDX,
          amountIn: '99999998', // 0.99999998 EURX filled for a 1 EURX ask
          amountOut: '107000000', // 1.07 USDX
          fees: [{ asset: EURX, atoms: '12' }],
        },
      }),
      drop: () => {},
    },
    leaves: { command: async () => ({}) },
    store: { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, v) },
    assetMeta: (h) => (h === EURX ? { ticker: 'EURX', precision: 8 } : { ticker: 'USDX', precision: 8 }),
    fmtAtoms,
    now: () => 1_700_000_000_000,
  })

  const q = await orders.quote({ type: 'market', base: EURX, quote: USDX, side: 'sell', amount: '100000000' }, 'http://127.0.0.1:8791/dex/')
  const text = renderDialog(q.display)

  for (const exp of tradeDialogExpectations({ sellAmount: '1', baseTk: 'EURX', includeFees: true })) {
    assert.ok(exp.test(text), `expected ${exp} to match:\n${text}`)
  }
  assert.equal(parseReceivedAmount(text), 1.07, 'parses received amount from You receive row')
})

test('checkFilledPayAmount accepts exact and book-filled amounts and rejects over-ask, zero, or wrong ticker', () => {
  assert.equal(checkFilledPayAmount('You pay\t0.99999998 EURX\nYou receive\t1.07 USDX', '1', 'EURX'), true)
  assert.equal(checkFilledPayAmount('You pay\t1 EURX\nYou receive\t1.07 USDX', '1', 'EURX'), true)
  assert.equal(checkFilledPayAmount('You pay\t1,000.5 EURX\nYou receive\t1,070 USDX', '1000.5', 'EURX'), true)
  assert.equal(checkFilledPayAmount('You pay\t1.00000001 EURX\nYou receive\t1.07 USDX', '1', 'EURX'), false)
  assert.equal(checkFilledPayAmount('You pay\t1.000000001 EURX\nYou receive\t1.07 USDX', '1', 'EURX'), false)
  assert.equal(checkFilledPayAmount('You pay\t0 EURX\nYou receive\t0 USDX', '1', 'EURX'), false)
  assert.equal(checkFilledPayAmount('You pay\t0.99999998 USDX\nYou receive\t1 EURX', '1', 'EURX'), false)
})

test('isDeclinedTradeStatus matches current site declined copy and legacy rejected copy', () => {
  assert.equal(isDeclinedTradeStatus('err: You declined in the wallet. Nothing was traded.'), true)
  assert.equal(isDeclinedTradeStatus('err: User rejected the request'), true)
  assert.equal(isDeclinedTradeStatus('ok: Traded with 1 order'), false)
  assert.equal(isDeclinedTradeStatus('err: network error'), false)
})

test('rest dialog expectations match site-orders limit-order dialog', async () => {
  const mem = new Map()
  const orders = makeSiteOrders({
    engine: { quote: async () => ({ ok: false, why: 'not-offered' }), drop: () => {} },
    leaves: {
      command: async (cmd) => {
        if (cmd === 'schedule') return { now: 1_700_000_000 }
        if (cmd === 'order_quote') return { full_price: '2000000000', min_lot: '10000000', fee: { asset: EURX, amount: '50' }, expiry_locktime: 1_700_086_400 }
        return {}
      },
    },
    store: { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, v) },
    assetMeta: (h) => (h === EURX ? { ticker: 'EURX', precision: 8 } : { ticker: 'USDX', precision: 8 }),
    fmtAtoms,
    now: () => 1_700_000_000_000,
  })

  const q = await orders.quote({ type: 'limit', base: EURX, quote: USDX, side: 'sell', amount: '100000000', price: '2000000000' }, 'http://127.0.0.1:8791/dex/')
  const text = renderDialog(q.display)
  for (const exp of restDialogExpectations()) {
    assert.ok(exp.test(text), `expected ${exp} to match:\n${text}`)
  }
})
