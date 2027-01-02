#!/usr/bin/env node
// Writes docs/MESSAGES_INDEX.md: everything the page's code can say, read from the code itself, by
// file. docs/MESSAGES.md explains the messages; this list keeps it honest (messages.test.mjs).
//   node --expose-internals tooling/messages-index.mjs           rewrites it
//   node --expose-internals tooling/messages-index.mjs --check   exits 1 when it is out of date
// The parser is the one inside Node, so nothing is installed.
import { createRequire } from 'node:module'; import fs from 'node:fs'; import path from 'node:path'; import { fileURLToPath } from 'node:url'
const require = createRequire(import.meta.url)
const acorn = require('internal/deps/acorn/acorn/dist/acorn'), walk = require('internal/deps/acorn/acorn-walk/dist/walk')
const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), out = []
// Libraries, whose errors nobody words here.
const VENDORED = ['jsqr.js', 'noble-ciphers.js', 'btc.js', 'seqln-keys.js']
const files = fs.readdirSync(dir).filter(f => f.endsWith('.js') && !VENDORED.includes(f)).map(f => [f, fs.readFileSync(path.join(dir, f), 'utf8'), 0])
const html = fs.readFileSync(path.join(dir, 'index.html'), 'utf8')
for (const m of html.matchAll(/<script type="module"[^>]*>([\s\S]*?)<\/script>/g)) files.push(['index.html', m[1], html.slice(0, m.index + m[0].indexOf(m[1])).split('\n').length - 1])
const lit = (n) => { if (!n) return []
  if (n.type === 'Literal') return typeof n.value === 'string' ? [n.value] : []
  if (n.type === 'TemplateLiteral') return [n.quasis.map((q, i) => q.value.cooked + (i < n.expressions.length ? '…' : '')).join('')]
  if (n.type === 'BinaryExpression' && n.operator === '+') { const a = lit(n.left), b = lit(n.right); return [(a[0] ?? '…') + (b[0] ?? '…')] }
  if (n.type === 'ConditionalExpression') return [...lit(n.consequent), ...lit(n.alternate)]
  if (n.type === 'LogicalExpression') return [...lit(n.left), ...lit(n.right)]
  return [] }
const nameOf = (c) => c.type === 'Identifier' ? c.name : c.type === 'MemberExpression' ? nameOf(c.object) + '.' + (c.property.name || '') : ''
for (const [f, src, off] of files) {
  let ast; try { ast = acorn.parse(src, { ecmaVersion: 'latest', sourceType: 'module', locations: true, allowAwaitOutsideFunction: true }) } catch (e) { console.error(f, e.message); continue }
  const add = (n, how, texts) => { for (const t of texts) { const s = t.replace(/\s+/g, ' ').trim(); if (/[a-z]{2,}.*[ .…]/i.test(s) && s.replace(/…/g,'').length > 3) out.push({ f, l: n.loc.start.line + off, how, t: s }) } }
  // Any sentence, wherever it is written: rules in arrays, rows of a review, returned objects.
  const sentence = (n) => { for (const t of lit(n)) if (/^(?:· |[A-Z“⚡]).*\s\S+\s/.test(t.trim())) add(n, 'text', [t]) }
  walk.ancestor(ast, {
    Literal: sentence, TemplateLiteral: sentence,
    BinaryExpression: sentence,
    CallExpression(n, _s, anc) { const c = nameOf(n.callee)
      const last = c.split('.').pop()
      if (['toast','notice','say','bounceToComposer','setStepStatus','askingCard','showErr','setErr','err','status','setStatus','msg','note','abortTerms','fail','refuse'].includes(last)) add(n, last, n.arguments.flatMap(lit))
      if (last === 'el' && n.arguments[2]) add(n, 'el.' + (lit(n.arguments[1])[0] || ''), lit(n.arguments[2]))
      if (last === 'confirm') add(n, 'confirm', n.arguments.flatMap(lit)) },
    ThrowStatement(n) { if (n.argument?.type === 'NewExpression' || n.argument?.type === 'CallExpression') add(n, 'throw', n.argument.arguments.flatMap(lit)) },
    ReturnStatement(n, _s, anc) { const fn = [...anc].reverse().find(a => a.type === 'FunctionDeclaration'); if (n.argument && fn && /text|reason|refus|err|why|words|describe|line|verdict/i.test(fn.id.name)) add(n, 'return ' + fn.id.name, lit(n.argument)) },
    AssignmentExpression(n) { if (n.left.type === 'MemberExpression' && ['textContent','innerText','innerHTML','title'].includes(n.left.property.name)) add(n, 'set ' + (nameOf(n.left.object) || (n.left.object.arguments ? '#' + (lit(n.left.object.arguments[0])[0] || '') : '')) + '.' + n.left.property.name, lit(n.right)) },
    VariableDeclarator(n) { if (n.id.name && /WORDS|TEXT|COPY|_MSG|WAIT/.test(n.id.name) && n.init) { const walkO = (o, p) => { if (!o) return
        if (o.type === 'CallExpression') return walkO(o.arguments[0], p)
        if (o.type === 'ObjectExpression') { for (const pr of o.properties) if (pr.value) walkO(pr.value, p + '.' + (pr.key.name || pr.key.value)) ; return }
        if (o.type === 'ArrowFunctionExpression') { if (o.body.type !== 'BlockStatement') add(o, 'words ' + p, lit(o.body)); else walk.simple(o.body, { ReturnStatement(r) { add(r, 'words ' + p, lit(r.argument)) } }); return }
        add(o, 'words ' + p, lit(o)) }; walkO(n.init, n.id.name) } },
  })
}
const KIND = { toast: 'notice', notice: 'swap notice', throw: 'error', confirm: 'browser question', say: 'status', note: 'status', status: 'status', setStepStatus: 'status', askingCard: 'status', fail: 'told to the other side', abortTerms: 'error', bounceToComposer: 'swap notice', err: 'error' }
const kind = (how) => { const [a, b] = how.split(' '); return KIND[a] || (a === 'words' ? '`' + b + '`' : a === 'return' ? '`' + b + '()`' : a === 'set' ? '`' + b + '`' : 'text') }
const clean = (t) => t.replace(/<[^>]*>/g, ' ').replace(/\|/g, '\\|').replace(/\s+/g, ' ').trim()
const files2 = new Map()
for (const o of out) { const t = clean(o.t); if (t.replace(/[…\s]/g, '').length < 4) continue; const m = files2.get(o.f) || files2.set(o.f, new Map()).get(o.f); const k = kind(o.how); if (!m.has(t)) m.set(t, new Set()); m.get(t).add(k) }
let md = '# Everything the wallet can say\n\nWritten by `tooling/messages-index.mjs` from the code: do not edit it by hand. What the messages mean, when\nand where they show is in [MESSAGES.md](MESSAGES.md). An **error** listed here is what the code throws;\nthe page may show other words for it, and keeps this under "Technical details".\n'
for (const f of [...files2.keys()].sort()) { md += `\n## ${f}\n\n| Text | Kind |\n|---|---|\n`; for (const t of [...files2.get(f).keys()].sort()) md += `| ${t} | ${[...files2.get(f).get(t)].sort().join(', ')} |\n` }
const to = path.join(dir, 'docs', 'MESSAGES_INDEX.md')
if (process.argv.includes('--check')) { const was = fs.existsSync(to) ? fs.readFileSync(to, 'utf8') : ''; if (was !== md) { const had = new Set(was.split('\n')), has = new Set(md.split('\n')); console.error([...has].filter((l) => !had.has(l)).slice(0, 8).map((l) => '+ ' + l).concat([...had].filter((l) => !has.has(l)).slice(0, 8).map((l) => '- ' + l)).join('\n')); process.exit(1) } } else fs.writeFileSync(to, md)
