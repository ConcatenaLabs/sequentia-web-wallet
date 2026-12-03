// Whether the wallet has a name for an asset is its own record's answer: index.html's assetMeta
// marks the answer it makes up for an asset it has no record of (shown by the start of its id) as
// unnamed, and the page channel passes "no name" for it to the shared words, which count it in its
// smallest units and say so. A name the person or the registry gave is a name, whatever it looks
// like (wallet-api.test.mjs runs both through the dialog).
//   node --test asset-no-name.test.mjs
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const read = (f) => readFileSync(new URL('./' + f, import.meta.url), 'utf8')

test('assetMeta marks an asset it has no record of as unnamed, and only that answer', () => {
  const html = read('index.html')
  const f = html.slice(html.indexOf('function assetMeta(hex){'), html.indexOf('function assetRegistered(hex){'))
  assert.match(f, /\|\| \{ticker:hex\.slice\(0,8\)\+'…', name:'Asset', precision:0, unnamed:true\}; \}/)
  assert.equal(f.match(/unnamed:true/g).length, 1, 'a record the wallet has is never marked unnamed')
})

test('the page channel passes no name exactly when assetMeta says unnamed', () => {
  assert.match(read('wallet-api.js'), /const ticker = \(h\) => \{ let m = \{\}; try \{ m = ctx\.assetMeta\(h\) \|\| \{\} \} catch \{\} return m\.unnamed \? null : \(m\.ticker \|\| null\) \}/)
})
