// A site's signPset over the page channel is read and signed by the wallet kit and nothing else:
// when the kit refuses (site.scope answers a refusal, or the page's kit has no reading), the
// refusal is what the site hears, before any dialog, and nothing is signed. No byte reader is left
// for a refusal to fall back to. The refusals with a stand-in kit are in wallet-api.test.mjs; with
// the real kit, on a private chain, in tooling/signpset-scope-regtest.mjs and in the extension's
// test/regtest/signpset-scope.mjs, which puts every request through this page's wallet-api.js.
//   node --test site-pset-no-fallback.test.mjs
import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync, readdirSync } from 'node:fs'

const here = (f) => new URL('./' + f, import.meta.url)
const api = readFileSync(here('wallet-api.js'), 'utf8')

test('the page channel reads a site\'s PSET only through the kit, and a refusal ends the request', () => {
  const f = api.slice(api.indexOf('function readPset ('), api.indexOf('function psetRows ('))
  assert.match(f, /if \(typeof ctx\.site\.scope !== 'function'\) throw new Error\(PSET_WORDS\.unreadable\)/)
  assert.match(f, /if \(scope && scope\.refusal\) throw new Error\(refusalWords\(scope\.refusal\)\)/)
  const c = api.slice(api.indexOf("case 'signPset': {"), api.indexOf("case 'broadcast': {"))
  const read = c.indexOf('readPset(pset, allow)')
  const ask = c.indexOf('await approved(')
  assert.ok(read > 0 && ask > read, 'the kit reads it before the dialog')
  assert.ok(!/\btry\b/.test(c.slice(0, ask)), 'nothing catches the kit\'s refusal before the dialog')
  assert.match(c, /site\.signPset\(pset, allow, scope\.digest\)/, 'signed only as the digest shown')
})

test('no module reads a site\'s PSET from its bytes', () => {
  assert.ok(!existsSync(here('pset-bytes.js')), 'the byte reader is gone')
  for (const f of readdirSync(new URL('./', import.meta.url)).filter((n) => /\.(m?js|html)$/.test(n) && n !== 'site-pset-no-fallback.test.mjs')) {
    const s = readFileSync(here(f), 'utf8')
    assert.ok(!/pset-bytes|describeTransparent/.test(s.replace(/^\/\/.*$/gm, '')), f)
  }
})
