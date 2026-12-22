// Firm offers the maker still holds are capped per source and in total. The cap is the offers in
// the list: one stays until it is taken, released or swept, because its coins stay held.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { firmReservationRefusal, checkConfig } from './leaf-maker.mjs'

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
  const firm = src.slice(src.indexOf("if (p === '/v1/firm') return admitFirm"))
  assert.match(firm.slice(0, 600), /firmReservationRefusal\(firm\.values\(\), src, cfg\)/)
  assert.match(firm.slice(0, 1200), /source: src/)
  const stopped = src.slice(src.indexOf("if (p === '/v1/firm' || p === '/v1/btc/firm') {"))
  assert.match(stopped.slice(0, 300), /if \(stopped\) return send\(res, 503, \{ error: stopped, stopped: true \}\)/)
})
