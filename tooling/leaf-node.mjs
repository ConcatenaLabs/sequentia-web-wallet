// The leaf wallet library (leaves/pkg, the same wasm the page's leaves/worker.js runs) in
// Node, for the programs in tooling/ that hold leaves outside a browser: the live leaf maker
// (leaf-maker.mjs) and the user-mode drill (user-mode-drill.mjs).
//
// The library expects a browser worker: it blocks on synchronous XMLHttpRequests and keeps
// its SQLite store on the origin private file system (OPFS) through synchronous access
// handles. This module gives it both, and nothing else:
//
//   • a synchronous XMLHttpRequest whose request runs on a helper thread (worker_threads),
//     the calling thread waiting on a shared buffer (Atomics.wait) until the answer is in;
//   • navigator.storage.getDirectory() over a directory on disk, whose files' synchronous
//     access handles read and write the file in place, so every write the library commits
//     is on disk before its next statement, as on OPFS.
//
// No amount, script or decision is computed here: the library answers, and this module
// passes its JSON through. One process holds one store directory.
//
//   import { leafLibrary } from './leaf-node.mjs'
//   const lib = await leafLibrary('/path/to/store-dir')
//   const w = lib.create(mnemonic, { server, node_url, node_user, node_password })
//   w.run('balance')   // -> the library's { result, start }
import { Worker } from 'node:worker_threads'
import { openSync, closeSync, readSync, writeSync, fstatSync, ftruncateSync, fsyncSync, mkdirSync, readdirSync, statSync, rmSync, readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))

// ---------------------------------------------------------------------------
// Synchronous HTTP on a helper thread
// ---------------------------------------------------------------------------

const MAX_BODY = 64 * 1024 * 1024
const MAX_TIMER_MS = 2_147_483_647
export const DEFAULT_HTTP_TIMEOUT_MS = 120_000
export const HTTP_SYNC_GUARD_MS = 15_000

function normalizePosMs (value, fallback) {
  const n = Number(value)
  return Number.isFinite(n) && n > 0 ? Math.min(n, MAX_TIMER_MS) : fallback
}

const HELPER = `
const { parentPort, workerData } = require('node:worker_threads')
const ctl = new Int32Array(workerData.ctl)
const data = new Uint8Array(workerData.data)
parentPort.on('message', async (req) => {
  let status = 0, len = 0
  let t = null
  const writeErr = (msg) => {
    status = 0
    const enc = new TextEncoder().encode(String(msg || 'network error'))
    len = Math.min(enc.length, data.length)
    data.set(enc.subarray(0, len))
  }
  try {
    const ac = new AbortController()
    const rawTimeout = Number(req && req.timeout)
    const timeoutMs = Number.isFinite(rawTimeout) && rawTimeout > 0 ? Math.min(rawTimeout, ${MAX_TIMER_MS}) : ${DEFAULT_HTTP_TIMEOUT_MS}
    t = setTimeout(() => ac.abort(), timeoutMs)
    const r = await fetch(req.url, { method: req.method, headers: req.headers, body: req.body == null ? undefined : req.body, signal: ac.signal })
    if (r.body && typeof r.body.getReader === 'function') {
      const reader = r.body.getReader()
      let tooLarge = false
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        if (value && value.byteLength) {
          if (len + value.byteLength > data.length) {
            tooLarge = true
            try { await reader.cancel() } catch {}
            break
          }
          data.set(value, len)
          len += value.byteLength
        }
      }
      if (tooLarge) writeErr('answer too large')
      else status = r.status
    } else {
      const body = new Uint8Array(await r.arrayBuffer())
      if (body.length > data.length) writeErr('answer too large')
      else { data.set(body); len = body.length; status = r.status }
    }
  } catch (e) {
    writeErr(e && e.message || e)
  } finally {
    if (t) clearTimeout(t)
    ctl[1] = status
    ctl[2] = len
    Atomics.store(ctl, 0, 1)
    Atomics.notify(ctl, 0)
  }
})
`
let helper = null
let helperCap = 0
let helperSrc = null
let ctl = null
let data = null

export function resetHttpSyncHelper () {
  if (helper) {
    const dead = helper
    helper = null
    helperCap = 0
    helperSrc = null
    ctl = null
    data = null
    try { Promise.resolve(dead.terminate()).catch(() => {}) } catch {}
  }
}

export function httpSync (req, { defaultTimeoutMs = DEFAULT_HTTP_TIMEOUT_MS, guardMs = HTTP_SYNC_GUARD_MS, helperCode = HELPER, maxBodyBytes = MAX_BODY } = {}) {
  const defMs = normalizePosMs(defaultTimeoutMs, DEFAULT_HTTP_TIMEOUT_MS)
  const timeoutMs = normalizePosMs(req && req.timeout, defMs)
  const rawGuard = Number(guardMs)
  const guard = Number.isFinite(rawGuard) ? Math.min(Math.max(0, rawGuard), MAX_TIMER_MS) : HTTP_SYNC_GUARD_MS
  const waitMs = Math.max(1, timeoutMs + guard)
  const bodyCap = Math.max(1, Math.floor(normalizePosMs(maxBodyBytes, MAX_BODY)))
  if (helper && (helperCap !== bodyCap || helperSrc !== helperCode)) {
    resetHttpSyncHelper()
  }
  if (!helper) {
    const ctlBuf = new SharedArrayBuffer(16), dataBuf = new SharedArrayBuffer(bodyCap)
    ctl = new Int32Array(ctlBuf); data = new Uint8Array(dataBuf)
    const w = new Worker(helperCode, { eval: true, workerData: { ctl: ctlBuf, data: dataBuf } })
    w.on('exit', () => { if (helper === w) { helper = null; helperCap = 0; helperSrc = null; ctl = null; data = null } })
    w.on('error', () => { if (helper === w) { helper = null; helperCap = 0; helperSrc = null; ctl = null; data = null } })
    w.unref()
    helper = w
    helperCap = bodyCap
    helperSrc = helperCode
  }
  const curCtl = ctl
  const curData = data
  Atomics.store(curCtl, 0, 0)
  helper.postMessage({ ...req, timeout: timeoutMs })
  const deadline = performance.now() + waitMs
  while (Atomics.load(curCtl, 0) === 0) {
    const remaining = deadline - performance.now()
    if (remaining <= 0) {
      // Bound the wait even if fetch/undici or the helper worker wedges on a stalled socket:
      // discard this worker and its SharedArrayBuffer so a late write can never race the next call.
      resetHttpSyncHelper()
      return { status: 0, text: `request timed out after ${waitMs} ms` }
    }
    Atomics.wait(curCtl, 0, 0, remaining)
  }
  const status = curCtl[1], len = curCtl[2]
  return { status, text: new TextDecoder().decode(curData.slice(0, len)) }
}

export class SyncXMLHttpRequest {
  constructor () { this.headers = {}; this.status = 0; this.responseText = ''; this.timeout = 0 }
  open (method, url, async) {
    if (async !== false && async !== undefined && async !== 0) throw new Error('this XMLHttpRequest is synchronous only')
    this.method = method; this.url = url
  }
  setRequestHeader (k, v) { this.headers[k] = v }
  send (body) {
    const r = httpSync({ method: this.method, url: this.url, headers: this.headers, body: body == null ? null : String(body), timeout: this.timeout || 0 })
    if (r.status === 0) { const e = new Error(r.text || 'network error'); e.name = 'NetworkError'; throw e }
    this.status = r.status; this.responseText = r.text
  }
}

// ---------------------------------------------------------------------------
// OPFS over a directory
// ---------------------------------------------------------------------------

class SyncAccessHandle {
  constructor (path) { this.fd = openSync(path, 'r+') }
  read (buf, opts) {
    const at = (opts && opts.at) || 0
    const view = buf instanceof Uint8Array ? buf : new Uint8Array(buf.buffer || buf, buf.byteOffset || 0, buf.byteLength)
    let done = 0
    while (done < view.length) {
      const n = readSync(this.fd, view, done, view.length - done, at + done)
      if (n <= 0) break
      done += n
    }
    return done
  }
  write (buf, opts) {
    const at = (opts && opts.at) || 0
    const view = buf instanceof Uint8Array ? buf : new Uint8Array(buf.buffer || buf, buf.byteOffset || 0, buf.byteLength)
    let done = 0
    while (done < view.length) done += writeSync(this.fd, view, done, view.length - done, at + done)
    return done
  }
  getSize () { return fstatSync(this.fd).size }
  truncate (n) { ftruncateSync(this.fd, Number(n)) }
  flush () { fsyncSync(this.fd) }
  close () { if (this.fd != null) { closeSync(this.fd); this.fd = null } }
}

class FileHandle {
  constructor (path, name) { this.path = path; this.name = name; this.kind = 'file' }
  async createSyncAccessHandle () { return new SyncAccessHandle(this.path) }
  async getFile () { const b = readFileSync(this.path); return { size: b.length, arrayBuffer: async () => b.buffer.slice(b.byteOffset, b.byteOffset + b.length) } }
}

function notFound (name) { const e = new Error(`${name} not found`); e.name = 'NotFoundError'; return e }

class DirectoryHandle {
  constructor (path, name) { this.path = path; this.name = name; this.kind = 'directory' }
  async getDirectoryHandle (name, opts) {
    const p = join(this.path, name)
    try { if (statSync(p).isDirectory()) return new DirectoryHandle(p, name) } catch {}
    if (!(opts && opts.create)) throw notFound(name)
    mkdirSync(p, { recursive: true })
    return new DirectoryHandle(p, name)
  }
  async getFileHandle (name, opts) {
    const p = join(this.path, name)
    try { if (statSync(p).isFile()) return new FileHandle(p, name) } catch {}
    if (!(opts && opts.create)) throw notFound(name)
    closeSync(openSync(p, 'a'))
    return new FileHandle(p, name)
  }
  async removeEntry (name, opts) {
    const p = join(this.path, name)
    try { statSync(p) } catch { throw notFound(name) }
    rmSync(p, { recursive: !!(opts && opts.recursive) })
  }
  async * entries () {
    for (const n of readdirSync(this.path)) {
      const p = join(this.path, n)
      yield [n, statSync(p).isDirectory() ? new DirectoryHandle(p, n) : new FileHandle(p, n)]
    }
  }
  async * keys () { for await (const [n] of this.entries()) yield n }
  async * values () { for await (const [, h] of this.entries()) yield h }
  [Symbol.asyncIterator] () { return this.entries() }
}

// ---------------------------------------------------------------------------
// The library
// ---------------------------------------------------------------------------

let loaded = null

// Loads the library once per process, its store in `storeRoot` (a directory of this
// program's own). Answers { exists, create, open }, each wallet { run, close }. LEAVES_PKG names
// another build of the library than the page's leaves/pkg.
export async function leafLibrary (storeRoot, { pkgDir = process.env.LEAVES_PKG || join(here, '..', 'leaves', 'pkg') } = {}) {
  if (loaded) {
    if (loaded.root !== storeRoot) throw new Error(`the leaf library already runs on ${loaded.root} in this process`)
    return loaded.api
  }
  mkdirSync(storeRoot, { recursive: true })
  const root = new DirectoryHandle(storeRoot, '')
  globalThis.XMLHttpRequest = SyncXMLHttpRequest
  if (typeof globalThis.self === 'undefined') globalThis.self = globalThis
  // The library's storage checks it runs in a worker; this thread blocks like one.
  if (typeof globalThis.WorkerGlobalScope === 'undefined') globalThis.WorkerGlobalScope = Object
  const storage = { getDirectory: async () => root }
  try { Object.defineProperty(globalThis.navigator, 'storage', { value: storage, configurable: true }) }
  catch { globalThis.navigator = { storage } }
  const mod = await import(join(pkgDir, 'leaf_wallet.js'))
  await mod.default({ module_or_path: readFileSync(join(pkgDir, 'leaf_wallet_bg.wasm')) })
  await mod.installStore('.leaf-wallet')
  // The library's pauses wait on a shared buffer, which blocks this thread at no processor cost,
  // rather than on the clock (a build of the library before setPause has only the clock).
  if (typeof mod.setPause === 'function') mod.setPause((ms) => { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms) })
  const parse = (s) => JSON.parse(s)
  const call = (f) => {
    try { return f() } catch (e) {
      // A refusal is the library's own JSON, { error: { kind, message, code?, status? } }.
      // With what the command cost before it was refused (`cost`), where the library says.
      if (typeof e === 'string') { let j = null; try { j = JSON.parse(e) } catch {} ; if (j && j.error) { const x = new Error(j.error.message); Object.assign(x, j.error); if (j.cost) x.cost = j.cost; throw x } }
      throw e
    }
  }
  // The node scans one wallet at a time: a command that meets another wallet's scan is asked
  // again after a pause (the library's own words; nothing else is retried).
  const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
  const retried = (f) => {
    for (let i = 0; ; i++) {
      try { return call(f) } catch (e) {
        if (i < 10 && /Scan already in progress/.test(String(e && e.message))) { pause(300 + 300 * i); continue }
        throw e
      }
    }
  }
  const wrap = (w) => ({
    run: (command, args = {}) => retried(() => parse(w.run(String(command), JSON.stringify(args)))),
    // The command's answer alone, as the page's leaves.command answers it.
    command: (command, args = {}) => retried(() => parse(w.run(String(command), JSON.stringify(args)))).result,
    close: () => { try { w.free() } catch {} },
  })
  const api = {
    exists: (mnemonic) => call(() => mod.arcaWalletExists(mnemonic)),
    create: (mnemonic, config) => wrap(call(() => mod.ArcaWallet.create(mnemonic, JSON.stringify(config || {})))),
    open: (mnemonic, nodePassword) => wrap(call(() => mod.ArcaWallet.open(mnemonic, nodePassword || undefined))),
    // What a pass of the sync in slices would cost on the store named `name` in this storage, read
    // only (arcaSyncSize); undefined in a library without it.
    syncSize: typeof mod.arcaSyncSize === 'function' ? (name) => call(() => JSON.parse(mod.arcaSyncSize(name))) : undefined,
    // One pause as the library makes it, through this module's wait (null: a library without one).
    pause: typeof mod.pause === 'function' ? (ms) => mod.pause(ms) : null,
  }
  loaded = { root: storeRoot, api }
  return api
}

// How long a command that is not `first` (a sync slice, the upkeep's own) waits behind `first`
// ones (takers' commands) before it takes its turn ahead of them: takers go first, and the sync
// still moves through a steady stream of them, by one job every SYNC_TURN_MS at least.
export const SYNC_TURN_MS = 10_000
// A person's request is several commands one after another (a firm offer reads the room, the coins
// and the plans, then makes the offer), so between two of them the queue holds none of theirs.
// After a `first` command ends, the queue is held FOLLOW_MS for the next one, so no slice starts in
// that gap (each would cost the request a whole slice).
export const FOLLOW_MS = 250

// Which queued job the thread runs next, at `now`: a `first` job (a person's command) ahead of
// every other, in their order; else the oldest that may run. Two holds keep the rest waiting:
// `followUntil`, just after a first job, for the same person's next command (FOLLOW_MS), which
// holds every job; and `holdUntil` (hold(ms): a firm offer is about to be asked), which holds
// every job but those queued `unheld` (the sync's slices, which a person's command overtakes
// between any two of them). Turns: a job that is not first and has waited `turnMs` since it was
// queued (`queued`) runs ahead of the next first one, held or not, so neither side starves: a
// person's command waits for no slice it does not need, and the rest gets a turn at least every
// `turnMs` (a job's own `turnMs` when it names one). Turns alternate: `turnTaken` (the job before
// ran ahead of a waiting first job) gives a waiting first job the next run, so two busy loops of the
// rest, each with a job always past its turn, still let a person's command through after one of
// theirs. -> an index, or -1 to wait.
export function nextJob (queue, now, holdUntil = 0, turnMs = SYNC_TURN_MS, followUntil = 0, turnTaken = false) {
  const i = queue.findIndex((q) => q.first)
  if (turnTaken && i >= 0) return i
  const k = queue.findIndex((q) => !q.first && q.queued != null && now - q.queued >= (q.turnMs ?? turnMs))
  if (k >= 0) return k
  if (i >= 0) return i
  if (now < followUntil) return -1
  return queue.findIndex((q) => q.unheld || now >= holdUntil)
}
// When a queue that `nextJob` left waiting may move again, at `now`: the end of a hold, or sooner
// the earliest waiting job's turn.
export function nextWake (queue, now, holdUntil, turnMs = SYNC_TURN_MS, followUntil = 0) {
  let turn = Infinity
  for (const q of queue) {
    if (!q.first && q.queued != null) turn = Math.min(turn, q.queued + (q.turnMs ?? turnMs))
  }
  const hold = now < followUntil ? followUntil : holdUntil
  return Math.max(1, Math.min(now < hold ? hold : Infinity, turn) - now)
}

// The same library on a thread of its own, so a program that serves requests (the leaf maker)
// keeps answering while a long command (a sync behind the node's scan lock) runs. Commands run
// one at a time, in order of priority, then of arrival: `command(name, args, { first: true })`
// goes ahead of every queued command that is not first, but for one that has waited `turnMs`
// (SYNC_TURN_MS unless named; nextJob's turns), and after it the queue waits `followMs`
// (FOLLOW_MS) for the same person's next command; `{ turnMs }` names a command's own turn.
// `hold(ms)` keeps every command that is
// not first, nor queued `{ unheld: true }`, queued for that long, so one a person is about to ask for (a firm offer after a
// quote) finds the library free rather than behind the program's own upkeep; a command already
// running still ends first. `onSlow(name, ms, detail)` is told of each command that took over
// `slowMs` (five seconds unless named); `onTime(name, ms, waited, first)` of every command, with how long it ran, how long it
// waited in the queue before it started, and whether it was `first`. `atomic(fn)` takes one turn of
// the queue for several commands: fn is handed `command(name, args)`, and no other command, `first`
// ones included, runs until the promise it answers settles. fn must not call the wallet's own
// `command`, which would wait behind the turn for ever.
//   const lib = await leafLibraryThread(storeRoot)
//   const w = await lib.open(mnemonic, nodePassword)   // or create(mnemonic, config)
//   await w.command('sync')
export async function leafLibraryThread (storeRoot, opts = {}) {
  const { Worker: W } = await import('node:worker_threads')
  const worker = opts.worker || new W(new URL(import.meta.url), { workerData: { leafThread: storeRoot } })
  const waiting = new Map()
  let terminalError = null
  const failWaiting = (message) => {
    terminalError ??= { ok: false, error: { message } }
    for (const r of waiting.values()) r(terminalError)
    waiting.clear()
  }
  worker.on('message', (m) => { const r = waiting.get(m.id); waiting.delete(m.id); if (r) r(m) })
  worker.on('error', (e) => failWaiting(e && e.message ? e.message : String(e)))
  worker.on('exit', (code) => failWaiting(`leaf library worker exited with code ${code}`))
  const q = libraryQueue((job) => new Promise((r) => {
    if (terminalError) return r(terminalError)
    waiting.set(job.id, r)
    try {
      worker.postMessage({ id: job.id, op: job.op, args: job.args })
    } catch (e) {
      waiting.delete(job.id)
      r({ ok: false, error: { message: String(e && e.message || e) } })
    }
  }), opts)
  const wallet = {
    command: (name, args = {}, o = {}) => q.call('command', { name, args }, !!o.first, !!o.unheld, o.turnMs),
    atomic: (fn, o = {}) => q.atomic((call) => fn((name, args = {}) => call('command', { name, args })), !!o.first),
  }
  return {
    hold: q.hold,
    exists: (mnemonic) => q.call('exists', { mnemonic }),
    open: async (mnemonic, nodePassword) => { await q.call('open', { mnemonic, nodePassword }); return wallet },
    create: async (mnemonic, config) => { await q.call('create', { mnemonic, config }); return wallet },
    stop: () => { q.stop(); return worker.terminate() },
  }
}

// Serialize a worker exception without coercing non-string fields or dropping falsy metadata
// (kind, code, status, swap), so downstream refusal classifiers never treat malformed errors as
// terminal refusals.
export function serializeWorkerError (e) {
  if (!e || typeof e !== 'object' || Array.isArray(e)) {
    return { message: String(e), kind: 'error', code: null, status: null }
  }
  const hasSwap = 'swap' in e && e.swap !== undefined
  return {
    message: typeof e.message === 'string' ? e.message : '',
    kind: 'kind' in e && e.kind !== undefined ? e.kind : null,
    code: 'code' in e && e.code !== undefined ? e.code : null,
    status: 'status' in e && e.status !== undefined ? e.status : null,
    ...(hasSwap ? { swap: e.swap } : {}),
    ...('coin' in e && e.coin !== undefined ? { coin: e.coin } : (hasSwap ? { coin: null } : {})),
    ...('whose' in e && e.whose !== undefined ? { whose: e.whose } : (hasSwap ? { whose: null } : {})),
  }
}

// The queue of leafLibraryThread, apart from its thread: `run(job)` runs one job ({ id, op, args })
// and answers { ok, value } or { ok: false, error }, with `detail` for onSlow; the queue runs one
// job at a time, in nextJob's order. `atomic(fn, first)` queues a turn: fn(call) runs its jobs by
// `call(op, args)`, and the queue starts no other until fn's promise settles. Each of them is told to
// onSlow and onTime as a job of its own.
// -> { call(op, args, first, unheld, turnMs), atomic(fn, first), hold(ms) }.
export function libraryQueue (run, { onSlow = null, onTime = null, slowMs = 5000, turnMs = SYNC_TURN_MS, followMs = FOLLOW_MS } = {}) {
  const queue = []
  let next = 1, busy = false, holdUntil = 0, followUntil = 0, timer = null, timerAt = Infinity, turnTaken = false
  function clearTimer () {
    if (timer) { clearTimeout(timer); timer = null; timerAt = Infinity }
  }
  // What one job cost, told to the program.
  function told (op, args, started, waited, first, m) {
    if (onSlow && Date.now() - started > slowMs) { try { onSlow((args && args.name) || op, Date.now() - started, m.detail || null) } catch {} }
    if (onTime) { try { onTime((args && args.name) || op, Date.now() - started, waited, first) } catch {} }
  }
  const failed = (m) => Object.assign(new Error(m.error.message), m.error)
  const asked = (job) => Promise.resolve().then(() => run(job)).catch((e) => ({ ok: false, error: { message: (e && e.message) || String(e) } }))
  // The queue's turn is over: `settle` answers its caller, and the next job starts.
  function end (p, settle) {
    busy = false
    if (p.first) followUntil = Date.now() + followMs
    settle()
    pump()
  }
  function done (p, m) {
    told(p.op, p.args, p.started, p.started - p.queued, !!p.first, m)
    end(p, () => { if (m.ok) p.ok(m.value); else p.no(failed(m)) })
  }
  // An atomic turn: its jobs run one after another, past the queue.
  function turnOf (p) {
    let waited = p.started - p.queued, over = false
    const call = async (op, args) => {
      if (over) throw new Error('this turn of the library has ended')
      const started = Date.now(), before = waited
      waited = 0
      const m = await asked({ id: next++, op, args })
      told(op, args, started, before, !!p.first, m)
      if (!m.ok) throw failed(m)
      return m.value
    }
    Promise.resolve().then(() => p.turn(call)).then((v) => { over = true; end(p, () => p.ok(v)) }, (e) => { over = true; end(p, () => p.no(e)) })
  }
  function pump () {
    if (busy || !queue.length) return
    const now = Date.now()
    const i = nextJob(queue, now, holdUntil, turnMs, followUntil, turnTaken)
    if (i < 0) {
      const wait = nextWake(queue, now, holdUntil, turnMs, followUntil)
      if (Number.isFinite(wait)) {
        const at = now + wait
        if (!timer || at < timerAt) {
          clearTimer()
          timerAt = at
          timer = setTimeout(() => { timer = null; timerAt = Infinity; pump() }, wait)
        }
      }
      return
    }
    clearTimer()
    const job = queue.splice(i, 1)[0]
    // A job that is not first, run while a first one waits, took a turn: the first one runs next.
    turnTaken = !job.first && queue.some((q) => q.first)
    job.started = Date.now()
    busy = true
    if (job.turn) turnOf(job); else asked(job).then((m) => done(job, m))
  }
  const call = (op, args, first = false, unheld = false, turn = undefined) => new Promise((ok, no) => { queue.push({ id: next++, op, args, first, unheld, turnMs: turn, ok, no, queued: Date.now() }); pump() })
  const atomic = (turn, first = false) => new Promise((ok, no) => { queue.push({ turn, first, unheld: false, ok, no, queued: Date.now() }); pump() })
  return { call, atomic, hold: (ms) => { holdUntil = Math.max(holdUntil, Date.now() + ms) }, stop: clearTimer }
}

// The thread's side of leafLibraryThread.
{
  const wt = await import('node:worker_threads')
  if (!wt.isMainThread && wt.workerData && wt.workerData.leafThread) {
    const lib = await leafLibrary(wt.workerData.leafThread)
    let w = null
    wt.parentPort.on('message', ({ id, op, args }) => {
      try {
        let value
        if (op === 'exists') value = lib.exists(args.mnemonic)
        else if (op === 'open') { w = lib.open(args.mnemonic, args.nodePassword); value = true }
        else if (op === 'create') { w = lib.create(args.mnemonic, args.config); value = true }
        let detail = null
        if (op === 'command') {
          // What the command cost, and where the re-check before it spent its time: told to
          // onSlow with a slow command.
          const full = w.run(args.name, args.args)
          value = full.result
          const re = (full.start && full.start.recheck) || {}
          detail = { cost: full.cost || null, recheck: { ms: re.ms || null, read_again: re.read_again ?? null, lineages_only: !!re.lineages_only, coins_only: !!re.coins_only } }
          // A sync's own steps, each with what it cost.
          if (full.result && full.result.cost_by_step) detail.steps = full.result.cost_by_step
        }
        wt.parentPort.postMessage({ id, ok: true, value, detail })
      } catch (e) { wt.parentPort.postMessage({ id, ok: false, error: serializeWorkerError(e), detail: e && typeof e === 'object' && e.cost ? { cost: e.cost, refused: String(e.message || '').slice(0, 300) } : null }) }
    })
  }
}
