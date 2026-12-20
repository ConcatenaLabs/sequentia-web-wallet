import test from 'node:test'
import assert from 'node:assert/strict'
import { btcTrades } from './user-trade-btc.js'

for (const kind of ['amount', 'expiry', 'price', 'fresh', 'fresh-bad']) test(`BTC buying check: ${kind}`, async () => {
  const logs = [], posts = []
  let reads = 0
  const entry = { source: 'btc-gateway', maker: 'desk', id: 'desk', rateNum: 1n, rateDen: 1n, minReceive: 1n, maxReceive: 1000n }
  const moved = ['price', 'fresh', 'fresh-bad'].includes(kind)
  const want = moved ? '110' : '100'
  const t = btcTrades({ run: async (cmd, a) => cmd === 'lightning_receive_quote' ? { claimed: a.amount } : { after: a.value },
    deps: { btc: { decode: async () => ({ sats: kind === 'amount' ? '99' : want, expires_at: kind === 'expiry' ? 2399 : 5000 }) },
      fetchJson: async (url) => { posts.push(url); return { want, invoice: 'invoice', swap: 'swap' } } },
    put: () => {}, log: (s) => logs.push(s), now: () => 0, maxFeePpm: 1000, firmMarginMs: 0 })
  const q = await t.firm(entry, 'BTC', 'asset', 200n, 200n, { receive: 100n }, null, null, async () => {
    reads++
    return [{ ...entry, rateNum: kind === 'fresh' ? 2n : 1n }]
  })
  assert.equal(!!q, kind === 'fresh')
  assert.equal(reads, moved ? 1 : 0)
  const check = moved ? 'price' : kind
  assert.ok(logs.some((s) => s.includes(`invoice ${check}:`) && s.includes(check === 'price' ? 'want=110 book=100' : check === 'amount' ? 'invoice=99 want=100' : 'left=2399 required=2400')))
  if (!q) assert.ok(posts.some((p) => p.endsWith('/release')))
  else assert.equal(q.entry.rateNum, 2n)
})
