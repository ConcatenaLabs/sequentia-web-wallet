// Firm offers the maker still holds are capped per source and in total. The cap is the offers in
// the list: one stays until it is taken, released or swept, because its coins stay held.
import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { readFileSync } from 'node:fs'
import { firmReservationRefusal, checkConfig, firmOfferResponse } from './leaf-maker.mjs'

const offer = (source) => ({ give_asset: 'aa'.repeat(32), give: 1n, source })

test('firm reservations are capped per source and in total', () => {
  assert.equal(firmReservationRefusal([], 'a'), null)
  assert.equal(firmReservationRefusal([offer('a')], 'a'), null)
  assert.match(firmReservationRefusal([offer('a'), offer('a')], 'a'), /this source/)
  assert.equal(firmReservationRefusal([offer('a'), offer('a')], 'b'), null, 'another source still has room')
  assert.match(firmReservationRefusal([offer('a'), { ...offer('a'), expires: 1 }], 'a'), /this source/, 'an offer still in the list counts')
  assert.match(firmReservationRefusal([{}, {}], undefined), /this source/, 'a missing source is one source')
  assert.match(firmReservationRefusal(Array.from({ length: 32 }, (_, i) => offer('s' + i)), 'new'), /total/)
  assert.match(firmReservationRefusal([offer('a')], 'a', { max_open_firm_per_source: 1, max_open_firm_total: 10 }), /this source/)
  const book = new Map([['one', offer('a')], ['two', offer('a')]])
  assert.match(firmReservationRefusal(book, 'a'), /this source/)
})

test('firm reservation limits are positive integers when named', () => {
  const base = {
    wallet: 'leaf-maker-1', mnemonic_file: '/tmp/phrase', store_dir: '/tmp/store', listen: '127.0.0.1:9',
    operator: { server: 'https://op.example', node_url: 'https://node.example' },
  }
  assert.equal(checkConfig({ ...base }).wallet, 'leaf-maker-1')
  assert.equal(checkConfig({ ...base, max_open_firm_per_source: 2, max_open_firm_total: 32 }).max_open_firm_total, 32)
  assert.throws(() => checkConfig({ ...base, max_open_firm_per_source: 0 }), /max_open_firm_per_source/)
  assert.throws(() => checkConfig({ ...base, max_open_firm_total: 1.5 }), /max_open_firm_total/)
})

test('the firm route counts before it holds coins, and the header names the caps', () => {
  const src = readFileSync(new URL('./leaf-maker.mjs', import.meta.url), 'utf8')
  assert.match(src.slice(0, src.indexOf('import ')), /"max_open_firm_per_source"/)
  assert.match(src.slice(0, src.indexOf('import ')), /"max_open_firm_total"/)
  const firm = src.slice(src.indexOf("if (p === '/v1/firm') return await firmOfferResponse"))
  assert.match(firm.slice(0, 800), /firmReservationRefusal\(firm\.values\(\), src, cfg\)/)
  assert.match(firm.slice(0, 1400), /source: src/)
  const gate = src.slice(src.indexOf('export async function firmOfferResponse'))
  assert.match(gate.slice(0, 300), /return await admit\(work\)/)
  const stopped = src.slice(src.indexOf("if (p === '/v1/firm' || p === '/v1/btc/firm') {"))
  assert.match(stopped.slice(0, 300), /if \(stopped\) return send\(res, 503, \{ error: stopped, stopped: true \}\)/)
})

test('a firm offer whose terms or swap_offer reject is an HTTP error, not an unhandled rejection', async () => {
  const crashes = []
  const onCrash = (e) => crashes.push(e)
  process.on('unhandledRejection', onCrash)
  const admit = async (fn) => fn()
  try {
    for (const [kind, message] of [['firmTerms', 'the terms could not be read'], ['swap_offer', 'the offer could not be made']]) {
      const err = Object.assign(new Error(message), { kind })
      const out = await firmOfferResponse(admit, async () => { throw err }, (e) => ({ code: 409, error: e.message, kind: e.kind || null }))
      assert.equal(out.code, 409)
      assert.equal(out.error, message)
      assert.equal(out.kind, kind)
    }
    const err = Object.assign(new Error('swap_offer refused the coins'), { kind: 'swap_offer' })
    const srv = createServer(async (req, res) => {
      try {
        return await firmOfferResponse(admit, async () => { throw err }, (e) => { throw e })
      } catch (e) {
        res.writeHead(409, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ error: e.message, kind: e.kind || null }))
      }
    })
    await new Promise((ok) => srv.listen(0, '127.0.0.1', ok))
    try {
      const r = await fetch(`http://127.0.0.1:${srv.address().port}/v1/firm`, { method: 'POST', body: '{}' })
      const j = await r.json()
      assert.equal(r.status, 409)
      assert.equal(j.error, err.message)
      assert.equal(j.kind, 'swap_offer')
    } finally { await new Promise((ok) => srv.close(ok)) }
    await new Promise((ok) => setImmediate(ok))
    assert.deepEqual(crashes, [])
  } finally { process.off('unhandledRejection', onCrash) }
})
