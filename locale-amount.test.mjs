import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'
const html = readFileSync('index.html', 'utf8')
const source = html.slice(html.indexOf('function fmtAtoms('), html.indexOf('// ---------- local asset labels'))
for (const locale of ['en-US', 'de-DE', 'fr-FR', 'it-IT']) {
  test(locale + ' exact input amounts', () => {
    const ctx = vm.createContext({})
    vm.runInContext(`const NF = Intl.NumberFormat; Intl.NumberFormat = function () { return new NF('${locale}') };` + source, ctx)
    const parse = (s, d = 8) => ctx.parseAtoms(s, d)
    const comma = locale !== 'en-US'
    for (const s of ['3.5', comma ? '3,5' : '3.5']) assert.equal(parse(s), 350000000n)
    if (['de-DE', 'it-IT'].includes(locale)) {
      for (const s of ['1.000', '12.500']) assert.throws(() => parse(s), /use , for decimals/)
      for (const [s, n] of [['0.001', 100000n], ['3.50', 350000000n], ['1.2500', 125000000n], ['1.000,50', 100050000000n], ['1.000,0', 100000000000n]]) assert.equal(parse(s), n)
    } else assert.equal(parse('1.000'), 100000000n)
    if (locale === 'fr-FR') for (const space of ['\u202f', '\u00a0']) assert.equal(parse('1' + space + '234,56'), 123456000000n)
    assert.equal(parse(locale === 'fr-FR' ? '1 234,56' : comma ? '1.234,56' : '1,234.56'), 123456000000n)
    for (const s of ['3,,5', '3.5.1', '3,5,1', '1e3', '1 23', '3.']) assert.throws(() => parse(s))
    for (const d of [0, 8]) for (const n of [0n, 1n, 123456789012345678n]) {
      const fill = ctx.fmtInput(n, d)
      assert.equal(parse(fill, d), n)
      assert.equal(ctx.fmtAtoms(n, d).includes(','), false)
    }
    assert.equal(ctx.fmtInput(35n, 1), comma ? '3,5' : '3.5')
    assert.throws(() => parse('1.1', 0))
    assert.throws(() => parse('0.000000001'))
  })
}
test('Trade fields and site review receive the intended formatter', () => {
  assert.match(html, /engine: userTrade, assetMeta, fmtAtoms: fmtInput, fmtShow: fmtAmount/)
  assert.match(html, /engine: userTrade, assetMeta, fmtAtoms: fmtAmount, store:/)
  assert.match(html, /const s=fmtInput\(max, m.precision\)/)
})
