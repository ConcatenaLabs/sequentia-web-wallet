#!/usr/bin/env node
// Serves this checkout, and puts a local operator and its node behind the same origin,
// so the wallet's developer mode can be driven against a regtest operator on this
// machine with nothing else in between:
//
//   /operator/…  -> the operator's server (its /v1/ calls)
//   /node        -> the node's JSON-RPC (the wallet's chain source), with the harness node's
//                   credential when the wallet names none
//   /seqob/…     -> an order-book relay (seqobd), when --seqob names one
//   /api/…       -> an esplora HTTP API, when --esplora names one
//   /prices      -> a price feed read from a JSON file, when --prices names one
//   /feerates    -> the node's fee exchange rates (getfeeexchangerates), as the testnet serves them
//   /leafmaker/… -> a live leaf maker (tooling/lsp/leaf-maker.mjs), when --maker names one
//   /lsp/…       -> the hosted-node service (tooling/lsp/lsp-server.mjs), when --lsp names one
//
// The operator is the one the operator repository's test harness keeps running for a
// browser (bark-cli/tests/arca_operator_for_browsers.rs); this server reads where its
// server and node are from that harness's control address.
//
//   node tooling/leaves-dev-server.mjs [--control 127.0.0.1:18640] [--port 0] [--seqob URL] [--esplora URL] [--prices FILE] [--maker URL] [--lsp URL]
//
// It prints one line, `serving <url>`, once it listens. Nothing here is used by the
// deployed wallet.
import { createServer } from 'node:http'
import { readFileSync, existsSync, statSync } from 'node:fs'
import { join, extname, dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const arg = (name, dflt) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : dflt }
const control = arg('--control', process.env.ARCA_OPERATOR_CONTROL || '127.0.0.1:18640')
const port = Number(arg('--port', '0'))
const seqob = arg('--seqob', null)
const esplora = arg('--esplora', null)
const prices = arg('--prices', null)
const maker = arg('--maker', null)
const lsp = arg('--lsp', null)

const types = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.wasm': 'application/wasm',
  '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml' }

async function state () {
  const r = await fetch(`http://${control}/state`)
  if (!r.ok) throw new Error('the operator harness answered ' + r.status)
  return r.json()
}

function body (req) {
  return new Promise((ok, no) => {
    const parts = []
    req.on('data', (d) => parts.push(d))
    req.on('end', () => ok(Buffer.concat(parts)))
    req.on('error', no)
  })
}

async function proxy (req, res, target, auth) {
  const headers = {}
  // The wallet signs a request that names one of its hosted nodes (lsp-auth.js): those headers go with it.
  for (const h of ['content-type', 'authorization', 'x-seqln-device-key', 'x-seqln-timestamp', 'x-seqln-nonce', 'x-seqln-signature']) if (req.headers[h]) headers[h] = req.headers[h]
  // A wallet that names no node credential (default mode's, as on the public page, whose proxy
  // adds its own; it may send an empty one) is given the harness node's.
  const named = headers.authorization && Buffer.from(headers.authorization.replace(/^Basic\s+/i, ''), 'base64').toString() !== ':'
  if (auth && !named) headers.authorization = auth
  const b = req.method === 'GET' ? undefined : await body(req)
  try {
    const r = await fetch(target, { method: req.method, headers, body: b })
    const out = Buffer.from(await r.arrayBuffer())
    res.writeHead(r.status, { 'Content-Type': r.headers.get('content-type') || 'application/json' })
    res.end(out)
  } catch (e) {
    res.writeHead(502, { 'Content-Type': 'text/plain' })
    res.end('the proxy could not reach ' + target + ': ' + e.message)
  }
}

const srv = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x')
  let p = decodeURIComponent(url.pathname)
  try {
    if (p.startsWith('/operator/')) {
      const s = await state()
      return proxy(req, res, s.server.replace(/\/$/, '') + p.slice('/operator'.length) + url.search)
    }
    if (seqob && p.startsWith('/seqob/')) return proxy(req, res, seqob.replace(/\/$/, '') + p.slice('/seqob'.length) + url.search)
    if (lsp && p.startsWith('/lsp/')) return proxy(req, res, lsp.replace(/\/$/, '') + p.slice('/lsp'.length) + url.search)
    if (maker && p.startsWith('/leafmaker/')) return proxy(req, res, maker.replace(/\/$/, '') + p.slice('/leafmaker'.length) + url.search)
    if (esplora && p.startsWith('/api/')) return proxy(req, res, esplora.replace(/\/$/, '') + p.slice('/api'.length) + url.search)
    if (esplora && p.startsWith('/delegation/')) return proxy(req, res, esplora.replace(/\/+$/, '').replace(/\/api$/, '') + p + url.search)
    if (prices && p === '/prices') { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(readFileSync(prices)); return }
    // The node's fee exchange rates, as the testnet's /feerates serves them: the assets it takes
    // fees in, which the page's on-chain transactions pay their fee in.
    if (p === '/feerates') {
      const r = await fetch(`http://${control}/rpc`, { method: 'POST', body: JSON.stringify({ method: 'getfeeexchangerates', params: [] }) })
      res.writeHead(r.ok ? 200 : 502, { 'Content-Type': 'application/json' }); res.end(await r.text()); return
    }
    if (p === '/node' || p === '/node/') {
      const s = await state()
      return proxy(req, res, s.node_url, s.node_user ? 'Basic ' + Buffer.from(`${s.node_user}:${s.node_password}`).toString('base64') : null)
    }
  } catch (e) {
    res.writeHead(502); res.end(String(e.message)); return
  }
  if (p.endsWith('/')) p += 'index.html'
  const f = join(root, p)
  if (!f.startsWith(root) || !existsSync(f) || statSync(f).isDirectory()) { res.writeHead(404); res.end(); return }
  res.writeHead(200, { 'Content-Type': types[extname(f)] || 'application/octet-stream' })
  res.end(readFileSync(f))
})
srv.listen(port, '127.0.0.1', () => console.log(`serving http://127.0.0.1:${srv.address().port}/`))
