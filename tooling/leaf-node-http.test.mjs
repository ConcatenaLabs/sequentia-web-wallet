import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { EventEmitter } from 'node:events'
import { Worker } from 'node:worker_threads'
import { leafLibraryThread } from './leaf-node.mjs'

async function startServer () {
  const sockets = new Set()
  const srv = createServer((req, res) => {
    if (req.url === '/ok') {
      res.writeHead(200, { 'content-type': 'text/plain' })
      res.end('pong')
      return
    }
    if (req.url === '/large') {
      res.writeHead(200, { 'content-type': 'application/octet-stream' })
      res.end(Buffer.alloc(4096, 0x41))
      return
    }
    if (req.url === '/hang') {
      return
    }
    res.writeHead(404)
    res.end('not found')
  })
  srv.on('connection', (s) => {
    sockets.add(s)
    s.on('close', () => sockets.delete(s))
  })
  await new Promise((r) => srv.listen(0, '127.0.0.1', r))
  const { port } = srv.address()
  return {
    url: `http://127.0.0.1:${port}`,
    close: async () => {
      for (const s of sockets) s.destroy()
      await new Promise((r) => srv.close(r))
    },
  }
}

function runInWorker (code, workerData, timeoutMs = 5000) {
  return new Promise((resolve, reject) => {
    const w = new Worker(code, { eval: true, workerData })
    let settled = false
    const done = (fn, val) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      fn(val)
    }
    const timer = setTimeout(() => {
      try { Promise.resolve(w.terminate()).catch(() => {}) } catch {}
      done(reject, new Error(`worker watchdog fired after ${timeoutMs} ms`))
    }, timeoutMs)
    w.on('message', (m) => done(resolve, m))
    w.on('error', (e) => done(reject, e))
    w.on('exit', (c) => done(reject, new Error(`worker exited with ${c}`)))
  })
}

const LEAF_NODE_URL = new URL('./leaf-node.mjs', import.meta.url).href

test('SyncXMLHttpRequest aborts stalled requests at timeout and recovers for subsequent calls', async () => {
  const srv = await startServer()
  try {
    const out = await runInWorker(`
      const { parentPort, workerData } = require('node:worker_threads')
      import(workerData.mod).then(({ SyncXMLHttpRequest, resetHttpSyncHelper }) => {
        try {
          const xhr = new SyncXMLHttpRequest()
          xhr.open('GET', workerData.url + '/hang', false)
          xhr.timeout = 150
          let errName = null, errMsg = ''
          try { xhr.send(null) } catch (e) { errName = e && e.name; errMsg = String(e && e.message) }

          const xhr2 = new SyncXMLHttpRequest()
          xhr2.open('GET', workerData.url + '/ok', false)
          xhr2.timeout = 2000
          xhr2.send(null)
          parentPort.postMessage({ errName, errMsg, status: xhr2.status, body: xhr2.responseText })
        } finally {
          resetHttpSyncHelper()
        }
      })
    `, { mod: LEAF_NODE_URL, url: srv.url })
    assert.equal(out.errName, 'NetworkError')
    assert.doesNotMatch(out.errMsg, /timed out after/)
    assert.equal(out.status, 200)
    assert.equal(out.body, 'pong')
  } finally {
    await srv.close()
  }
})

test('httpSync normalizes zero, negative, NaN, Infinity, and oversized timeouts', async () => {
  const srv = await startServer()
  try {
    const out = await runInWorker(`
      const { parentPort, workerData } = require('node:worker_threads')
      import(workerData.mod).then(({ httpSync, resetHttpSyncHelper }) => {
        try {
          const cases = [
            { timeout: 0, opts: { defaultTimeoutMs: 120, guardMs: 1000 } },
            { timeout: -5, opts: { defaultTimeoutMs: 120, guardMs: 1000 } },
            { timeout: NaN, opts: { defaultTimeoutMs: 120, guardMs: 1000 } },
            { timeout: Infinity, opts: { defaultTimeoutMs: 120, guardMs: 1000 } },
            { timeout: 'Infinity', opts: { defaultTimeoutMs: 120, guardMs: 1000 } },
            { timeout: 120, opts: { defaultTimeoutMs: NaN, guardMs: NaN } },
          ]
          const results = cases.map((c) => httpSync({ method: 'GET', url: workerData.url + '/hang', headers: {}, body: null, timeout: c.timeout }, c.opts))
          parentPort.postMessage(results)
        } finally {
          resetHttpSyncHelper()
        }
      })
    `, { mod: LEAF_NODE_URL, url: srv.url })
    for (const r of out) {
      assert.equal(r.status, 0)
      assert.doesNotMatch(r.text, /timed out after/, 'fetch abort should fire before outer guard')
    }
  } finally {
    await srv.close()
  }
})

test('httpSync terminates wedged helper past guard deadline and isolates late writes from next call', async () => {
  const srv = await startServer()
  try {
    const out = await runInWorker(`
      const { parentPort, workerData } = require('node:worker_threads')
      import(workerData.mod).then(({ httpSync, resetHttpSyncHelper }) => {
        try {
          const lateWriter = \`
            const { parentPort, workerData } = require('node:worker_threads')
            const ctl = new Int32Array(workerData.ctl)
            const data = new Uint8Array(workerData.data)
            parentPort.on('message', () => {
              setTimeout(() => {
                const enc = new TextEncoder().encode('CORRUPT')
                data.set(enc)
                ctl[1] = 200; ctl[2] = enc.length
                Atomics.store(ctl, 0, 1); Atomics.notify(ctl, 0)
              }, 220)
            })
          \`
          const r1 = httpSync(
            { method: 'GET', url: workerData.url + '/ok', headers: {}, body: null, timeout: 60 },
            { guardMs: 40, helperCode: lateWriter },
          )
          const r2 = httpSync({ method: 'GET', url: workerData.url + '/ok', headers: {}, body: null, timeout: 2000 })
          parentPort.postMessage({ r1, r2 })
        } finally {
          resetHttpSyncHelper()
        }
      })
    `, { mod: LEAF_NODE_URL, url: srv.url })
    assert.equal(out.r1.status, 0)
    assert.match(out.r1.text, /timed out/)
    assert.equal(out.r2.status, 200)
    assert.equal(out.r2.text, 'pong')
  } finally {
    await srv.close()
  }
})

test('httpSync ignores spurious/stale Atomics.notify while ctl[0] is still 0', async () => {
  const out = await runInWorker(`
    const { parentPort, workerData } = require('node:worker_threads')
    import(workerData.mod).then(({ httpSync, resetHttpSyncHelper }) => {
      try {
        const spuriousHelper = \`
          const { parentPort, workerData } = require('node:worker_threads')
          const ctl = new Int32Array(workerData.ctl)
          const data = new Uint8Array(workerData.data)
          parentPort.on('message', () => {
            // Wake caller spuriously while ctl[0] is still 0, then publish real payload later.
            setTimeout(() => Atomics.notify(ctl, 0), 30)
            setTimeout(() => {
              const enc = new TextEncoder().encode('real-b')
              data.set(enc)
              ctl[1] = 200; ctl[2] = enc.length
              Atomics.store(ctl, 0, 1); Atomics.notify(ctl, 0)
            }, 90)
          })
        \`
        const r = httpSync({ method: 'GET', url: 'http://127.0.0.1:1/unused', headers: {}, body: null, timeout: 500 }, { guardMs: 500, helperCode: spuriousHelper })
        parentPort.postMessage(r)
      } finally {
        resetHttpSyncHelper()
      }
    })
  `, { mod: LEAF_NODE_URL })
  assert.equal(out.status, 200)
  assert.equal(out.text, 'real-b')
})

test('httpSync enforces maxBodyBytes while streaming and recreates helper when cap changes', async () => {
  const srv = await startServer()
  try {
    const out = await runInWorker(`
      const { parentPort, workerData } = require('node:worker_threads')
      import(workerData.mod).then(({ httpSync, resetHttpSyncHelper }) => {
        try {
          const rDefault1 = httpSync({ method: 'GET', url: workerData.url + '/large', headers: {}, body: null, timeout: 2000 })
          const rSmall = httpSync(
            { method: 'GET', url: workerData.url + '/large', headers: {}, body: null, timeout: 2000 },
            { maxBodyBytes: 1024 },
          )
          const rDefault2 = httpSync({ method: 'GET', url: workerData.url + '/large', headers: {}, body: null, timeout: 2000 })
          parentPort.postMessage({
            s1: rDefault1.status, l1: rDefault1.text.length,
            s2: rSmall.status, t2: rSmall.text,
            s3: rDefault2.status, l3: rDefault2.text.length,
          })
        } finally {
          resetHttpSyncHelper()
        }
      })
    `, { mod: LEAF_NODE_URL, url: srv.url })
    assert.equal(out.s1, 200)
    assert.equal(out.l1, 4096)
    assert.equal(out.s2, 0)
    assert.equal(out.t2, 'answer too large')
    assert.equal(out.s3, 200)
    assert.equal(out.l3, 4096)
  } finally {
    await srv.close()
  }
})

test('leafLibraryThread settles in-flight, queued, post-exit, and uncloneable calls cleanly', async () => {
  class FakeWorker extends EventEmitter {
    constructor () { super(); this.posted = [] }
    postMessage (m) {
      if (m.args && m.args.mnemonic === 'throw-clone') throw new Error('DataCloneError')
      this.posted.push(m)
    }
    terminate () { return Promise.resolve(0) }
  }
  const fw = new FakeWorker()
  const lib = await leafLibraryThread('/tmp/unused-store', { worker: fw })

  // Uncloneable postMessage failure settles immediately without wedging subsequent jobs.
  await assert.rejects(() => lib.exists('throw-clone'), /DataCloneError/)

  // Job A is in flight, Job B is queued behind it; worker exits unexpectedly.
  const pA = lib.exists('a')
  const pB = lib.exists('b')
  await new Promise((r) => setImmediate(r))
  assert.equal(fw.posted.length, 1, 'job A must be in flight when worker exits')
  fw.emit('exit', 137)
  await assert.rejects(() => pA, /exited with code 137/)
  await assert.rejects(() => pB, /exited with code 137/)

  // Calls submitted after worker exit fail immediately instead of hanging.
  await assert.rejects(() => lib.exists('c'), /exited with code 137/)
})
