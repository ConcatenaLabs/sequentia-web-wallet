// Payment names (`name@<domain>`): the service side of ../../lnaddr.js.
//
// A wallet registers a name with its name key; a Lightning wallet pays the name over LNURL-pay
// (LUD-06, LUD-16) and the service asks the recipient's open wallet for an invoice of the amount
// the payer chose; a Sequentia wallet asks for the name's receive code. The service holds no key
// and makes no invoice: everything it hands a payer is signed by the name's key, and it checks
// each signature before it does.
//
//   GET  /.well-known/lnurlp/<name>        the payRequest (LUD-06), no token
//   GET  /lnaddr/-/pay/<name>?amount=<msat> its callback: { pr, routes: [] }
//   GET  /lnaddr/<name>                    { pubkey, code, id, sig, fresh, reused }: a receive code
//                                          of the wallet's, signed by the name's key (`pubkey`)
//   GET  /lnaddr/-/mine?pubkey=<hex>[&ts=<s>&sig=<hex>]
//                                          { name, declined }: the name a key holds, and whether its
//                                          person removed it (the wallet then makes none by itself);
//                                          signed by that key, it is the wallet's own and has budgets
//                                          of its own, apart from the payers'
//   POST /lnaddr/-/register                { name, pubkey, ts, sig }
//   POST /lnaddr/-/release                 { name, ts, sig }: the name answers no lookup any more, stays
//                                          its key's, and the key is marked as declined until it
//                                          registers a name again
//   POST /lnaddr/-/decline                 { pubkey, ts, sig }: the same mark for a key with no name
//   POST /lnaddr/-/stock                   { name, ts, add: [{ id, code, sig }], drop: [id], sig }
//                                          -> { held: [id] }: the wallet's stock of signed codes
//   POST /lnaddr/-/wait                    { name, ts, min_sat, max_sat, sig }: held until a payer
//                                          asks something or `holdMs` passes -> { requests, held }
//   POST /lnaddr/-/answer                  { name, id, pr | code | refused, sig }
//
// A Sequentia payer's lookup (`GET /lnaddr/<name>`) is answered from the wallet's stock first, each
// code handed out once and never again while the stock lasts, a code whose single-use Sequentia
// part lapses within `serveMarginS` never; then, while the wallet is open, with a code it makes for
// the request; then with the most recent code handed out again (`reused: true`), which the payer
// pays without its single-use part. The service never makes a code nor changes one: each carries
// the name key's signature over the name, the domain and the code, which the payer checks.
//
// Lookups are limited per name and per network (an IPv4 /24, an IPv6 /48), so nobody drains a
// stock: past the name's limit a lookup gets the most recent code again rather than a new one, and
// past the network's it is refused for a minute. A lookup of a name nobody holds costs the network
// the same as one that finds a name, on both the Sequentia and the LNURL-pay routes, so walking
// the names is as slow as the network limit. New names are limited per source address per day
// (`regPerDay` over `regDayMs`, 10 per day by default) and per network (`newBurst` at once, then
// one every `newEveryMs`), with `Retry-After` on 429 refusals; idempotent re-registration of the
// same name by its own key is never blocked by new-name limits. Every signature
// the service checks is paid for before verification. Unverified key/network pairs spend a
// network budget (20 at once, then one a second) and a global budget (1000 / 200 a second).
// Unknown networks group IPv6 at /32; verified pairs use /64. Verified pairs allow 20
// requests at once, then two a second, under a separate global ceiling of 2000 / 400 a second.
// Both paths also spend a network cap (240 / 20 a second, IPv6 /48). Stock code checks
// spend that network cap and the known global ceiling after the request signature verifies.
// All signature limits are configurable. Payers' lookups touch none of them.
// Signed `/mine` for keys without names skips verification and uses only lookup budgets.
// A wallet's signed `/mine` counts against its key on its network (six at once, then one every
// ten seconds) and a separate network lookup budget. The
// client's address is taken from X-Forwarded-For only when the socket peer is a configured
// trusted proxy (`trustProxy`, loopback by default), else from the socket itself.
//
// A name is 3 to 32 of a-z 0-9 - _ (`-` alone never is one, so `/lnaddr/-/…` never names a name).
// One name per key: registering another releases the first. A name explicitly released by its key
// is kept as a tombstone and never given to another key: it stays its key's (which may take it
// back) and every lookup of it fails, so a payer holding it, or a page still showing it, never
// reaches another wallet; the open wallet's wait ends at once with 404. The names, their stocks and the keys
// that declined a name are kept in lnaddr-store.mjs (SQLite beside `storePath`, one row per name,
// written only when that name changes); who is online is kept in memory only. A name whose wallet
// has not been heard from for `idleStockS` (90 days) loses its stock first, and a stale inactive
// name whose wallet has not waited, stocked, answered or renewed for `idleNameS` (180 days) is
// released completely (on another wallet's registration, on unauthenticated lookup, and in
// background `pruneBatch` ticks after a `2 * onlineMs` startup reconnect grace window), freeing
// both the name and its `maxNames` slot; if the returning owner authenticates first via signed
// `wait`, `/mine`, `register`, `stock` or `answer` while the name is still unclaimed, `seen` is
// refreshed and the owner keeps the name. `maxNames` counts the names in use; explicitly released
// tombstones are kept outside it.
// When the store will not open, every request of this service is answered 503 and the rest of
// the LSP runs on: it never serves fewer names than it holds.
//
// `makeLnaddr(cfg).handle(req, res, url)` answers a request it owns and returns true, or returns
// false and leaves it alone; lsp-server.mjs calls it before its token check.
import crypto from 'node:crypto';
import { isIP } from 'node:net';
import { nameProblem, signedDigest, verifySig, verifyCode, codeId, requestUntil, lnurlMetadata, invoiceFitsMetadata, SKEW_S, NAME_WORDS } from '../../lnaddr.js';
import { isWordName, wordsOf } from '../../word-name.js';
import { decodeBolt11 } from '../../bolt11.js';
import { openNameStore, validSeenS } from './lnaddr-store.mjs';
import { readPayCode } from '../../pay-code.js';

export const OFFLINE = "The recipient's wallet is offline. Try again when it is open.";
export const BUSY = NAME_WORDS.busy;
export const NEW_BUSY = NAME_WORDS.newBusy;
export const NEW_DAY_BUSY = 'Too many names were registered from your address today. Try again tomorrow.';
export const MIN_ENV_IDLE_NAME_S = 86400;

// A token bucket per key: `burst` at once, then one every `everyMs`. -> take(key, cost = 1) true
// while allowed (and then `cost` is taken). Preflight `take.check` never allocates an entry, and
// refilled entries are pruned before bounded-map eviction.
export function bucket ({ burst, everyMs, now = () => Date.now(), max = 50_000 }) {
  const m = new Map();
  const fullSpanMs = Math.max(0, Number(burst) * Number(everyMs));
  function prune (t = now(), full = false) {
    for (const [k, b] of m) {
      if (!full && t - b.at < fullSpanMs) break;
      if (b.n + (t - b.at) / everyMs >= burst) m.delete(k);
    }
  }
  function level (b, t) {
    return b ? Math.min(burst, b.n + (t - b.at) / everyMs) : burst;
  }
  function take (k, cost = 1, commit = true) {
    const t = now();
    prune(t, false);
    const b = m.get(k);
    const n = level(b, t);
    if (b && n >= burst) { m.delete(k); if (!commit) return burst >= cost; }
    if (n < cost) return false;
    if (!commit) return true;
    let next = m.get(k);
    if (next) {
      m.delete(k);
      next.n = n - cost; next.at = t;
    } else {
      if (m.size >= max) { prune(t, true); if (m.size >= max) m.delete(m.keys().next().value); }
      next = { n: burst - cost, at: t };
    }
    m.set(k, next);
    return true;
  }
  take.check = (k, cost = 1) => take(k, cost, false);
  take.retryAfterS = (k, cost = 1) => {
    const t = now(), n = level(m.get(k), t);
    if (n >= cost) return 0;
    return Math.max(1, Math.ceil(((cost - n) * everyMs) / 1000));
  };
  take.prune = () => prune(now(), true);
  take.size = () => m.size;
  return take;
}
// Sliding-window registration cap per source key (`limit` registrations per `windowMs`).
// Preflight `check` never allocates state; expired entries are pruned in O(1) amortized time from
// the head of the insertion-ordered map, and total map size never exceeds `max`.
export function regLimiter ({ limit = 10, windowMs = 86_400_000, now = () => Date.now(), max = 50_000 } = {}) {
  const m = new Map();
  function pruneHead (t) {
    for (const [k, e] of m) {
      if (t - e.lastAt < windowMs) break;
      m.delete(k);
    }
  }
  function pruneAllEntries (t = now()) {
    for (const [k, e] of m) {
      if (e.times) {
        e.times = e.times.filter((ts) => t - ts < windowMs);
        if (!e.times.length) m.delete(k);
      } else if (t - e.startAt >= windowMs) {
        m.delete(k);
      }
    }
  }
  function check (k) {
    const t = now();
    pruneHead(t);
    if (!(limit > 0)) return { ok: false, retryAfterS: Math.max(1, Math.ceil(windowMs / 1000)) };
    if (!Number.isFinite(limit) || !(windowMs > 0)) return { ok: true, retryAfterS: 0 };
    const e = m.get(k);
    if (!e) return { ok: true, retryAfterS: 0 };
    if (e.times) {
      const live = e.times.filter((ts) => t - ts < windowMs);
      if (!live.length) { m.delete(k); return { ok: true, retryAfterS: 0 }; }
      if (live.length !== e.times.length) e.times = live;
      if (live.length >= limit) return { ok: false, retryAfterS: Math.max(1, Math.ceil((live[0] + windowMs - t) / 1000)) };
      return { ok: true, retryAfterS: 0 };
    }
    if (t - e.startAt >= windowMs) { m.delete(k); return { ok: true, retryAfterS: 0 }; }
    if (e.count >= limit) return { ok: false, retryAfterS: Math.max(1, Math.ceil((e.startAt + windowMs - t) / 1000)) };
    return { ok: true, retryAfterS: 0 };
  }
  function take (k) {
    const verdict = check(k);
    if (!verdict.ok || !Number.isFinite(limit) || !(windowMs > 0)) return verdict;
    const t = now();
    let e = m.get(k);
    if (e) m.delete(k);
    else if (m.size >= max) {
      pruneAllEntries(t);
      if (m.size >= max) m.delete(m.keys().next().value);
    }
    if (limit <= 64) {
      e = { times: [...(e ? e.times : []), t], lastAt: t };
    } else {
      e = e ? { count: e.count + 1, startAt: e.startAt, lastAt: t } : { count: 1, startAt: t, lastAt: t };
    }
    m.set(k, e);
    return { ok: true, retryAfterS: 0 };
  }
  return { take, check, prune: () => pruneAllEntries(now()), size: () => m.size };
}
// Synchronous preflight makes multi-bucket deductions atomic.
function takeAll (entries, cost = 1) {
  if (!entries.every(([take, key]) => take.check(key, cost))) return false;
  for (const [take, key] of entries) take(key, cost);
  return true;
}
function parseCanonicalIp (raw) {
  const ip = String(raw || '').trim().split('%')[0];
  const kind = isIP(ip);
  if (kind === 4) return { kind: 4, ip };
  if (kind !== 6) return null;
  let norm;
  try { norm = new URL(`http://[${ip}]/`).hostname.slice(1, -1); } catch { return null; }
  const [left, right = ''] = norm.split('::');
  const a = left ? left.split(':') : [], b = right ? right.split(':') : [];
  const words = norm.includes('::') ? [...a, ...Array(Math.max(0, 8 - a.length - b.length)).fill('0'), ...b] : a;
  if (words.length !== 8) return null;
  const nums = words.map((w) => parseInt(w, 16));
  if (nums.some((n) => !Number.isInteger(n) || n < 0 || n > 0xffff)) return null;
  if (nums.slice(0, 5).every((n) => n === 0) && nums[5] === 0xffff) {
    return { kind: 4, ip: `${nums[6] >> 8}.${nums[6] & 255}.${nums[7] >> 8}.${nums[7] & 255}` };
  }
  return { kind: 6, ip: nums.map((n) => n.toString(16)).join(':'), nums };
}
const isLoopbackIp = (p) => !!p && ((p.kind === 4 && p.ip.startsWith('127.')) || (p.kind === 6 && p.ip === '0:0:0:0:0:0:0:1'));
function makeTrustMatcher (trustProxy = 'loopback', log = () => {}) {
  if (trustProxy && trustProxy.__matcher) return trustProxy;
  let fn;
  if (trustProxy === false) fn = () => false;
  else if (trustProxy == null || trustProxy === true) fn = (p) => isLoopbackIp(p);
  else if (typeof trustProxy === 'function') fn = (p, req) => !!p && !!trustProxy(p.ip, req);
  else if (typeof trustProxy === 'string' && /^(0|false)$/i.test(trustProxy.trim())) fn = () => false;
  else if (typeof trustProxy === 'string' && /^(1|true|loopback)$/i.test(trustProxy.trim())) fn = (p) => isLoopbackIp(p);
  else {
    const items = Array.isArray(trustProxy) || trustProxy instanceof Set ? [...trustProxy] : String(trustProxy).split(',');
    let allowLoop = false;
    const ips = new Set();
    for (const item of items) {
      const s = String(item || '').trim();
      if (!s) continue;
      if (s.toLowerCase() === 'loopback') { allowLoop = true; continue; }
      const p = parseCanonicalIp(s);
      if (p) ips.add(p.ip);
      else log(`[lnaddr] WARNING: ignoring invalid trustProxy entry ${JSON.stringify(s)}`);
    }
    if (!allowLoop && !ips.size) fn = () => false;
    else fn = (p) => !!p && ((allowLoop && isLoopbackIp(p)) || ips.has(p.ip));
  }
  fn.__matcher = true;
  return fn;
}

// Parse and validate `LNADDR_*` environment overrides with trimming, positive bounds, and a 1-day
// floor on non-zero `LNADDR_IDLE_NAME_S` so a days-vs-seconds typo cannot wipe active names.
export function parseLnaddrEnv (env = process.env, { log = () => {} } = {}) {
  const out = {};
  const trim = (k) => (env && env[k] != null ? String(env[k]).trim() : '');
  const posNum = (k) => {
    const s = trim(k);
    if (!s) return undefined;
    const n = Number(s);
    if (!Number.isFinite(n) || n <= 0) { log(`[lnaddr] WARNING: ignoring invalid ${k}=${JSON.stringify(env[k])} (must be > 0)`); return undefined; }
    return n;
  };
  const nonNegInt = (k) => {
    const s = trim(k);
    if (!s) return undefined;
    const n = Number(s);
    if (!Number.isInteger(n) || n < 0) { log(`[lnaddr] WARNING: ignoring invalid ${k}=${JSON.stringify(env[k])} (must be an integer >= 0)`); return undefined; }
    return n;
  };
  const minSat = posNum('LNADDR_MIN_SAT');
  if (minSat !== undefined) out.minSat = minSat;
  const maxSat = posNum('LNADDR_MAX_SAT');
  if (maxSat !== undefined) out.maxSat = maxSat;
  const maxNames = nonNegInt('LNADDR_MAX_NAMES');
  if (maxNames !== undefined) out.maxNames = maxNames;
  const regPerDay = nonNegInt('LNADDR_REG_PER_DAY');
  if (regPerDay !== undefined) out.regPerDay = regPerDay;
  const regDayRaw = trim('LNADDR_REG_DAY_MS');
  if (regDayRaw) {
    const n = Number(regDayRaw);
    if (!Number.isFinite(n) || Math.floor(n) < 1) {
      log(`[lnaddr] WARNING: ignoring invalid LNADDR_REG_DAY_MS=${JSON.stringify(env.LNADDR_REG_DAY_MS)} (must be >= 1)`);
    } else {
      out.regDayMs = Math.floor(n);
    }
  }
  const idleRaw = trim('LNADDR_IDLE_NAME_S');
  if (idleRaw) {
    const n = Number(idleRaw);
    if (!Number.isFinite(n) || n < 0) {
      log(`[lnaddr] WARNING: ignoring invalid LNADDR_IDLE_NAME_S=${JSON.stringify(env.LNADDR_IDLE_NAME_S)} (must be 0 or >= ${MIN_ENV_IDLE_NAME_S})`);
    } else if (n === 0) {
      out.idleNameS = 0;
    } else if (n < MIN_ENV_IDLE_NAME_S) {
      log(`[lnaddr] WARNING: ignoring LNADDR_IDLE_NAME_S=${idleRaw} below safe floor ${MIN_ENV_IDLE_NAME_S}s; using default`);
    } else {
      out.idleNameS = Math.floor(n);
    }
  }
  const tpRaw = trim('LNADDR_TRUST_PROXY');
  if (tpRaw) {
    const low = tpRaw.toLowerCase();
    if (low === '0' || low === 'false') out.trustProxy = false;
    else if (low === '1' || low === 'true' || low === 'loopback') out.trustProxy = 'loopback';
    else {
      const valid = [];
      for (const part of tpRaw.split(',')) {
        const item = part.trim();
        if (!item) continue;
        if (item.toLowerCase() === 'loopback') { valid.push('loopback'); continue; }
        const p = parseCanonicalIp(item);
        if (p) valid.push(p.ip);
        else log(`[lnaddr] WARNING: ignoring invalid LNADDR_TRUST_PROXY entry ${JSON.stringify(item)}`);
      }
      if (valid.length) out.trustProxy = valid;
      else {
        log(`[lnaddr] WARNING: LNADDR_TRUST_PROXY=${JSON.stringify(env.LNADDR_TRUST_PROXY)} has no valid entries; disabling forwarded header trust`);
        out.trustProxy = false;
      }
    }
  }
  return out;
}
function resolveClientParsed (req, trustProxy = 'loopback') {
  const matcher = makeTrustMatcher(trustProxy);
  const remoteRaw = String((req && req.socket && req.socket.remoteAddress) || '');
  let current = parseCanonicalIp(remoteRaw);
  const rawXff = req && req.headers && req.headers['x-forwarded-for'];
  if (current && matcher(current, req) && rawXff) {
    const xff = Array.isArray(rawXff) ? rawXff.join(',') : String(rawXff);
    const parts = xff.split(',').map((x) => x.trim()).filter(Boolean);
    for (let i = parts.length - 1; i >= 0; i--) {
      const cand = parseCanonicalIp(parts[i]);
      if (!cand) break;
      current = cand;
      if (!matcher(cand, req)) break;
    }
  }
  return { parsed: current, fallback: remoteRaw.trim() || 'unknown' };
}
// Canonical client IP respecting `trustProxy` (loopback only by default).
export function clientIp (req, trustProxy = 'loopback') {
  const { parsed, fallback } = resolveClientParsed(req, trustProxy);
  return parsed ? parsed.ip : fallback;
}
// Source bucket for per-source registration rate limits: exact canonical IPv4 or IPv6 /64.
export function clientSource (req, trustProxy = 'loopback') {
  const { parsed, fallback } = resolveClientParsed(req, trustProxy);
  if (!parsed) return fallback;
  if (parsed.kind === 4) return parsed.ip;
  return `${parsed.nums.slice(0, 4).map((n) => n.toString(16)).join(':')}::/64`;
}
// IPv4 /24; IPv6 /48 for lookups, /32 for unknown budgets, /64 for pairs.
export function clientNet (req, v6Bits = 48, trustProxy = 'loopback') {
  const { parsed, fallback } = resolveClientParsed(req, trustProxy);
  if (!parsed) return fallback;
  if (parsed.kind === 4) {
    const parts = parsed.ip.split('.');
    return `${parts[0]}.${parts[1]}.${parts[2]}.0/24`;
  }
  const groups = Math.max(1, Math.min(8, Math.floor(v6Bits / 16)));
  const prefix = parsed.nums.slice(0, groups).map((n) => n.toString(16)).join(':');
  return groups >= 8 ? `${prefix}/128` : `${prefix}::/${v6Bits}`;
}

export function makeLnaddr ({ domain, base, storePath, now = () => Date.now(), waitMs = 10_000, holdMs = 25_000,
  onlineMs = 60_000, minSat = 1, maxSat = null, maxNames = 100_000, maxPending = 20, log = () => {},
  stockMax = 20, serveMarginS = 2 * 3600, nameBurst = 5, nameEveryMs = 30_000, netBurst = 20, netEveryMs = 6_000,
  newBurst = 10, newEveryMs = 10 * 60_000, regPerDay = 10, regDayMs = 86_400_000, regMaxSources = 50_000,
  trustProxy = 'loopback', idleStockS = 90 * 86400, idleNameS = 180 * 86400, seenEveryS = undefined,
  startupPruneDelayMs = undefined, pruneEveryMs = 6 * 3600_000, pruneBatch = 100, pruneGapMs = 50,
  mineBurst = 6, mineEveryMs = 10_000, mineNetBurst = 120, mineNetEveryMs = 500, sigBurst = 240,
  sigEveryMs = 50, sigGlobalBurst = 1000, sigGlobalEveryMs = 5, sigKeyBurst = 20, sigKeyEveryMs = 500,
  sigKnownBurst = 2000, sigKnownEveryMs = 2.5,
  sigUnknownNetBurst = 20, sigUnknownNetEveryMs = 1000, verifiedPairMax = 50_000, verifiedPairMs = 10 * 60_000 } = {}) {
  if (!domain || !base) throw new Error('lnaddr needs a domain and a base URL');
  const trust = makeTrustMatcher(trustProxy, log);
  const netOf = (req, v6Bits = 48) => clientNet(req, v6Bits, trust);
  const srcOf = (req) => clientSource(req, trust);
  const rawTouchS = seenEveryS !== undefined ? seenEveryS : 86400;
  const touchEveryS = idleNameS > 0
    ? (idleNameS < 7 * 86400 && seenEveryS === undefined ? 0 : Math.min(rawTouchS, Math.floor(idleNameS / 4)))
    : rawTouchS;
  const initialNamePruneDelayMs = Math.max(0, Number(startupPruneDelayMs !== undefined ? startupPruneDelayMs : 2 * onlineMs) || 0);
  const namePruneReadyAt = now() + initialNamePruneDelayMs;
  // name -> { pubkey, at, seen, stock?: [{ id, code, sig, until }], last?, served?: [id] }; `seen`: when
  // the wallet itself last spoke (to the day, so an open wallet's link does not write every wait).
  // A store that will not open (its names unreadable, or in SQLite this Node cannot load) is never
  // replaced by fewer names: the service answers every request of its own 503 instead, and the
  // rest of the LSP runs on (lnaddr-store.mjs).
  let store = null, broken = null;
  try { store = openNameStore({ storePath, log, now, nameOk: (n) => !nameProblem(n) }); }
  catch (e) { broken = e && e.message || String(e); log('[lnaddr] REFUSING to serve payment names:', broken); }
  const online = new Map();         // name -> { seen, min_sat, max_sat }
  const waiters = new Map();        // name -> Set of (requests) => void
  const pending = new Map();        // name -> Map id -> { id, kind, msat?, at, done }

  const nameTake = bucket({ burst: nameBurst, everyMs: nameEveryMs, now });
  const netTake = bucket({ burst: netBurst, everyMs: netEveryMs, now });
  // New names per source address per day and per network burst: every wallet registers one by
  // itself, so one source or network making wallets by the thousand cannot squat names or fill
  // `maxNames` for everyone else.
  const newTake = bucket({ burst: newBurst, everyMs: newEveryMs, now, max: regMaxSources });
  const regTake = regLimiter({ limit: regPerDay, windowMs: regDayMs, now, max: regMaxSources });
  // A wallet asking for its own name (`/mine` signed by its key, which every open page does every
  // 30 s): a budget per key, and one per network apart from the payers', so wallets open on one
  // network never hide their names nor use up their payers' lookups.
  // Its key's budget is kept per network too, so a signed URL replayed from elsewhere spends only
  // the budget of the network it comes from, never the wallet's own.
  const mineTake = bucket({ burst: mineBurst, everyMs: mineEveryMs, now });
  const mineNetTake = bucket({ burst: mineNetBurst, everyMs: mineNetEveryMs, now });
  // Every signature checked (about 1 ms each) is paid for first, whether it verifies
  // or not: nobody makes the service verify without limit. Payers' lookups check none and never
  // touch it. Exhausted budgets answer 429 before verification.
  const sigNetTake = bucket({ burst: sigBurst, everyMs: sigEveryMs, now });
  const sigGlobalTake = bucket({ burst: sigGlobalBurst, everyMs: sigGlobalEveryMs, now });
  const sigKnownGlobalTake = bucket({ burst: sigKnownBurst, everyMs: sigKnownEveryMs, now });
  const sigUnknownNetTake = bucket({ burst: sigUnknownNetBurst, everyMs: sigUnknownNetEveryMs, now });
  const nowS = () => Math.floor(now() / 1000);
  const isOnline = (n) => { const o = online.get(n); return !!o && (now() - o.seen <= onlineMs || (waiters.get(n)?.size || 0) > 0); };
  // The open wallet behind `n` hears at once when its name is released, expired or moved: its wait ends.
  const wake = (n) => { for (const w of waiters.get(n) || []) w(); };
  function isExpired (n, rec) {
    if (!rec || rec.released || !(idleNameS > 0)) return false;
    if (isOnline(n)) return false;
    const lastSeen = validSeenS(rec.seen, nowS());
    return nowS() - lastSeen >= idleNameS;
  }
  function reapName (n) {
    store.del(n); online.delete(n); wake(n);
  }
  function reapNameSafe (n) {
    try { store.del(n); } catch (e) { log('[lnaddr] reap:', e && e.message); return false; }
    online.delete(n); wake(n);
    return true;
  }
  function reapNames (list) {
    for (const n of list) { online.delete(n); wake(n); }
    return list.length;
  }
  // Stored non-released record without reaping: authenticated wallet-signed routes verify the
  // owner's signature before deciding whether an unclaimed expired name is renewed.
  const storedLive = (n) => {
    if (nameProblem(n)) return null;
    const r = store.get(n);
    return r && !r.released ? r : null;
  };
  const storedNameOf = (pk) => {
    const n = store.nameOf(pk);
    if (!n) return null;
    const r = store.get(n);
    return r && !r.released ? n : null;
  };
  const activeHeldNameOf = (pk) => {
    const n = storedNameOf(pk);
    if (!n) return null;
    const r = store.get(n);
    return r && !r.released && !isExpired(n, r) ? n : null;
  };
  // Public unauthenticated lookup view: expired names answer as absent and reap safely without
  // turning a transient store write lock into HTTP 500.
  const publicLive = (n) => {
    const r = storedLive(n);
    if (!r) return null;
    if (isExpired(n, r)) { reapNameSafe(n); return null; }
    return r;
  };
  const publicNameOf = (pk) => {
    const n = storedNameOf(pk);
    if (!n) return null;
    const r = store.get(n);
    if (!r || r.released) return null;
    if (isExpired(n, r)) { reapNameSafe(n); return null; }
    return n;
  };
  // Only successful verification for a registered key admits a key/network pair. The bounded map also holds its
  // bucket, so expiry or eviction drops both trust and budget state together.
  const verifiedPairs = new Map();
  const pairId = (req, pk) => `${pk} ${netOf(req, 64)}`;
  function knownPair (req, pk) {
    const id = pairId(req, pk), p = verifiedPairs.get(id);
    if (p && p.until > now() && activeHeldNameOf(pk)) return p;
    verifiedPairs.delete(id);
    return null;
  }
  function rememberPair (req, pk) {
    if (!storedNameOf(pk)) return;
    const id = pairId(req, pk), prev = verifiedPairs.get(id);
    const p = prev && prev.until > now() ? prev : { n: sigKeyBurst, at: now() };
    p.until = now() + verifiedPairMs;
    verifiedPairs.delete(id);
    if (verifiedPairs.size >= verifiedPairMax) verifiedPairs.delete(verifiedPairs.keys().next().value);
    verifiedPairs.set(id, p);
  }
  function verifiedSig (req, pk, digest, sig) {
    if (!verifySig(pk, digest, sig)) return false;
    rememberPair(req, pk);
    return true;
  }
  const sigTake = (req, pk, n = 1) => {
    const p = knownPair(req, pk);
    if (p) {
      const t = now();
      p.n = Math.min(sigKeyBurst, p.n + (t - p.at) / sigKeyEveryMs); p.at = t;
      if (p.n < n) return false;
      if (!takeAll([[sigNetTake, netOf(req)], [sigKnownGlobalTake, 'known']], n)) return false;
      p.n -= n;
      return true;
    }
    const net = netOf(req, 32);
    return takeAll([[sigUnknownNetTake, net], [sigNetTake, netOf(req)], [sigGlobalTake, 'unknown']], n);
  };
  const sigRetryAfterS = (req, pk, n = 1) => {
    const p = knownPair(req, pk);
    if (p) {
      const pairWait = p.n < n ? Math.ceil(((n - p.n) * sigKeyEveryMs) / 1000) : 0;
      return Math.max(1, pairWait, sigNetTake.retryAfterS(netOf(req), n), sigKnownGlobalTake.retryAfterS('known', n));
    }
    return Math.max(1, sigUnknownNetTake.retryAfterS(netOf(req, 32), n), sigNetTake.retryAfterS(netOf(req), n), sigGlobalTake.retryAfterS('unknown', n));
  };
  const rateHeaders = (s) => ({ 'retry-after': String(Math.max(1, Math.ceil(Number(s) || 1))) });
  const rateBusy = (res, error, retryAfterS = 1) => {
    const s = Math.max(1, Math.ceil(Number(retryAfterS) || 1));
    return fail(res, 429, error, { code: 'busy', retry_after: s }, { headers: rateHeaders(s) });
  };
  const sigBusy = (req, res, pk, n = 1) => rateBusy(res, BUSY, sigRetryAfterS(req, pk, n));
  function tombstone (n, rec) {
    const t = { pubkey: rec.pubkey, at: rec.at, seen: validSeenS(rec.seen, nowS()), released: nowS() };
    store.put(n, t); online.delete(n); wake(n);
  }
  // The wallet spoke: `seen` moves, coalesced by `touchEveryS` (once a day in production so an open
  // wallet's link does not write every wait, and exact to the second for short configured TTLs).
  const touch = (rec) => {
    const prev = validSeenS(rec.seen, validSeenS(rec.at, 0)), cur = nowS();
    if (touchEveryS > 0 ? cur - prev < touchEveryS : cur <= prev) return false;
    rec.seen = cur;
    return true;
  };
  // Stale inactive names (`idleNameS`) and the stock of names idle for `idleStockS`, pruned
  // `pruneBatch` names at a time, one batch a tick (`pruneGapMs` apart), so the service answers
  // between batches. Idle-name deletion waits `initialNamePruneDelayMs` (`2 * onlineMs` by default)
  // after startup so connected wallets re-entering `/wait` mark themselves online first.
  let pruning = null, startupPruner = null, pruneQueued = false, prunedStock = 0, prunedNames = 0;
  function pruneBatchNow ({ allowNames = idleNameS > 0 && now() >= namePruneReadyAt } = {}) {
    let names = 0, stock = 0;
    try {
      if (allowNames && store.dropIdleNames) names = reapNames(store.dropIdleNames(nowS() - idleNameS, pruneBatch, isOnline));
      if (idleStockS > 0) stock = store.dropIdleStock(nowS() - idleStockS, pruneBatch);
    } catch (e) { log('[lnaddr] prune:', e && e.message); }
    return { names, stock };
  }
  function pruneIdle () {
    if (!store) return;
    if (pruning) { pruneQueued = true; return; }
    const step = () => {
      const allowNames = idleNameS > 0 && now() >= namePruneReadyAt;
      const { names, stock } = pruneBatchNow({ allowNames });
      prunedNames += names; prunedStock += stock;
      if (names >= pruneBatch || stock >= pruneBatch) { pruning = setTimeout(step, pruneGapMs); pruning.unref?.(); return; }
      if (prunedNames) log(`[lnaddr] released ${prunedNames} inactive names idle for ${Math.round(idleNameS / 86400)} days`);
      if (prunedStock) log(`[lnaddr] dropped the stock of ${prunedStock} names idle for ${Math.round(idleStockS / 86400)} days`);
      pruning = null; prunedNames = 0; prunedStock = 0;
      if (pruneQueued) { pruneQueued = false; pruneIdle(); }
    };
    pruning = setTimeout(step, 0); pruning.unref?.();
  }
  // Every batch at once (tests).
  function pruneAll () {
    let b, all = 0;
    do { b = pruneBatchNow({ allowNames: idleNameS > 0 }); all += b.names + b.stock; } while (b.names >= pruneBatch || b.stock >= pruneBatch);
    return all;
  }
  pruneIdle();
  if (store && idleNameS > 0 && initialNamePruneDelayMs > 0) {
    startupPruner = setTimeout(() => { startupPruner = null; pruneIdle(); }, initialNamePruneDelayMs);
    startupPruner.unref?.();
  }
  const pruner = pruneEveryMs && store ? setInterval(pruneIdle, pruneEveryMs) : null;
  pruner?.unref?.();
  const freshTs = (ts) => Number.isSafeInteger(Number(ts)) && Math.abs(Number(ts) - now() / 1000) <= SKEW_S;
  const satBounds = (n) => {
    const o = online.get(n) || {};
    let lo = BigInt(Math.max(1, Number(minSat) || 1)), hi = maxSat != null ? BigInt(maxSat) : null;
    try { if (o.min_sat != null && BigInt(o.min_sat) > lo) lo = BigInt(o.min_sat); } catch {}
    try { if (o.max_sat != null && (hi == null || BigInt(o.max_sat) < hi)) hi = BigInt(o.max_sat); } catch {}
    return { lo, hi: hi == null ? lo : hi };
  };

  // Ask the open wallet behind `n` something; resolves with its answer or null after `waitMs`.
  function ask (n, req) {
    const q = pending.get(n) || new Map(); pending.set(n, q);
    if (q.size >= maxPending) return Promise.resolve({ busy: true });
    const id = crypto.randomBytes(16).toString('hex');
    return new Promise((resolve) => {
      const entry = { id, ...req, at: now(), resolve };
      q.set(id, entry);
      entry.timer = setTimeout(() => { q.delete(id); resolve(null); }, waitMs);
      for (const w of waiters.get(n) || []) w();
    });
  }
  // The requests not handed to the wallet yet, each handed once: a wallet that asks again while it
  // makes an invoice is held, not answered the same request at once.
  const undelivered = (n) => [...(pending.get(n)?.values() || [])].filter((e) => !e.delivered);
  const deliver = (list) => list.map((e) => { e.delivered = true; return e.kind === 'invoice' ? { id: e.id, kind: e.kind, msat: String(e.msat), metadata: e.metadata } : { id: e.id, kind: e.kind }; });

  function send (res, code, obj, { cors = false, headers = null } = {}) {
    const body = JSON.stringify(obj);
    const h = { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body), 'cache-control': 'no-store', ...headers };
    if (cors) h['access-control-allow-origin'] = '*';
    res.writeHead(code, h); res.end(body);
  }
  const lnErr = (res, code, reason, headers = null) => send(res, code, { status: 'ERROR', reason }, { cors: true, headers });
  const fail = (res, code, error, extra = {}, opts = {}) => send(res, code, { ok: false, error, ...extra }, opts);
  function readBody (req) {
    return new Promise((resolve) => {
      let b = '';
      req.on('data', (c) => { b += c; if (b.length > 16 << 10) { req.destroy(); resolve(null); } });
      req.on('end', () => { try { resolve(b ? JSON.parse(b) : {}); } catch { resolve(null); } });
      req.on('error', () => resolve(null));
    });
  }
  // The codes of a name's stock that may still be handed out: a code whose Sequentia part lapses
  // within the margin is dropped.
  function liveStock (rec) {
    const t = now() / 1000;
    const before = (rec.stock || []).length;
    rec.stock = (rec.stock || []).filter((c) => c.until == null || c.until - t >= serveMarginS);
    return rec.stock.length !== before;
  }
  const codeOut = (n, rec, c, extra) => ({
    ok: true,
    name: n,
    address: `${n}@${domain}`,
    pubkey: rec.pubkey,
    code: c.code,
    id: c.id,
    sig: c.sig,
    ...(Number.isSafeInteger(rec.at) && rec.at > 0 ? { registered_at: rec.at } : {}),
    ...extra,
  });
  function remember (rec, c) {
    rec.last = { id: c.id, code: c.code, sig: c.sig, until: c.until ?? null, at: Math.floor(now() / 1000) };
    rec.served = [...(rec.served || []).filter((x) => x !== c.id), c.id].slice(-200);
  }

  // The LNURL-pay metadata of a name (LUD-06): the one string the payRequest serves, the invoice
  // request hands the wallet, and the wallet's invoice commits to (its `h`, sha256 of these bytes).
  const metadataOf = (n) => lnurlMetadata(n, domain);

  const routes = {
    async payRequest (req, res, n) {
      const net = netOf(req);
      if (!netTake(net)) return lnErr(res, 429, BUSY, rateHeaders(netTake.retryAfterS(net)));
      if (!publicLive(n)) return lnErr(res, 404, 'No wallet goes by that name here.');
      if (!isOnline(n)) return lnErr(res, 200, OFFLINE);
      const { lo, hi } = satBounds(n);
      if (hi < lo) return lnErr(res, 200, "The recipient's wallet can't take a payment over Lightning right now.");
      return send(res, 200, { tag: 'payRequest', callback: `${base}/lnaddr/-/pay/${n}`,
        minSendable: Number(lo * 1000n), maxSendable: Number(hi * 1000n), metadata: metadataOf(n) }, { cors: true });
    },
    async callback (req, res, n, url) {
      const net = netOf(req);
      if (!netTake(net)) return lnErr(res, 429, BUSY, rateHeaders(netTake.retryAfterS(net)));
      if (!publicLive(n)) return lnErr(res, 404, 'No wallet goes by that name here.');
      const a = url.searchParams.get('amount');
      if (!/^[1-9][0-9]{0,17}$/.test(a || '')) return lnErr(res, 400, 'The amount is missing or not a number of millisatoshis.');
      const msat = BigInt(a);
      if (!isOnline(n)) return lnErr(res, 200, OFFLINE);
      if (msat % 1000n !== 0n) return lnErr(res, 200, 'This wallet takes whole satoshis only.');
      const { lo, hi } = satBounds(n);
      if (msat < lo * 1000n || msat > hi * 1000n) return lnErr(res, 200, `This wallet takes between ${lo} and ${hi} sats.`);
      const ans = await ask(n, { kind: 'invoice', msat, metadata: metadataOf(n) });
      if (!ans) return lnErr(res, 200, OFFLINE);
      if (ans.busy) return lnErr(res, 200, "The recipient's wallet is busy. Try again in a minute.");
      if (ans.refused) return lnErr(res, 200, "The recipient's wallet can't take this payment right now.");
      return send(res, 200, { pr: ans.pr, routes: [] }, { cors: true });
    },
    async code (req, res, n) {
      const net = netOf(req);
      if (!netTake(net)) return send(res, 429, { status: 'ERROR', reason: BUSY }, { cors: true, headers: rateHeaders(netTake.retryAfterS(net)) });
      const rec = publicLive(n);
      if (!rec) return send(res, 404, { status: 'ERROR', reason: 'No wallet goes by that name.' }, { cors: true });
      const again = () => { if (!rec.last) return false; send(res, 200, codeOut(n, rec, rec.last, { fresh: false, reused: true }), { cors: true }); return true; };
      // Past the name's limit: the most recent code again, never a new one.
      if (!nameTake(n)) return again() || send(res, 429, { status: 'ERROR', reason: BUSY }, { cors: true, headers: rateHeaders(nameTake.retryAfterS(n)) });
      const lapsed = liveStock(rec);
      if (rec.stock.length) {
        // Prefer the profile that most recently replenished the name.
        const c = rec.stock.pop();
        remember(rec, c); store.put(n, rec);
        for (const w of waiters.get(n) || []) w();      // the open wallet hears its stock went down
        return send(res, 200, codeOut(n, rec, c, { fresh: true, reused: false }), { cors: true });
      }
      if (lapsed) store.put(n, rec);
      if (isOnline(n)) {
        const ans = await ask(n, { kind: 'code' });
        // Read again: the record may have changed while the wallet answered.
        const now2 = ans && ans.code ? publicLive(n) : null;
        if (now2 && now2.pubkey === rec.pubkey) {
          const c = { id: ans.id, code: ans.code, sig: ans.sig, until: requestUntil(ans.code) };
          remember(now2, c); store.put(n, now2);
          return send(res, 200, codeOut(n, now2, c, { fresh: true, reused: false }), { cors: true });
        }
      }
      return again() || send(res, 200, { status: 'ERROR', reason: OFFLINE }, { cors: true });
    },
    async stock (req, res, b) {
      const n = b && b.name, rec = storedLive(n);
      if (!rec) return fail(res, 404, 'No wallet goes by that name.');
      if (!freshTs(b.ts)) return fail(res, 400, "The wallet's clock is off; set it right and try again.", { code: 'clock' });
      const add = Array.isArray(b.add) ? b.add : null, drop = Array.isArray(b.drop) ? b.drop.map(String) : null;
      if (!add || !drop || add.length > stockMax || drop.length > 200) return fail(res, 400, 'add and drop are lists');
      for (const c of add) if (!c || typeof c.id !== 'string' || typeof c.code !== 'string' || typeof c.sig !== 'string') return fail(res, 400, 'each code is { id, code, sig }');
      if (!sigTake(req, rec.pubkey)) return sigBusy(req, res, rec.pubkey);
      if (!verifiedSig(req, rec.pubkey, signedDigest('stock', domain, n, b.ts, add.map((c) => c.id).join(','), drop.join(',')), b.sig)) return fail(res, 403, 'The signature does not verify.', { code: 'signature' });
      // Each code: the name key's signature over it, its own id, a code the payer can read, and not one
      // handed out before (a replayed message must not put a code back). The request already
      // spent its per-pair token; batch verification additionally spends the global ceiling.
      const net = netOf(req);
      if (add.length && !takeAll([[sigNetTake, net], [sigKnownGlobalTake, 'known']], add.length)) {
        return rateBusy(res, BUSY, Math.max(sigNetTake.retryAfterS(net, add.length), sigKnownGlobalTake.retryAfterS('known', add.length)));
      }
      for (const c of add) {
        if (c.id !== codeId(c.code)) return fail(res, 400, 'a code\'s id is not its hash');
        if (!verifyCode(rec.pubkey, domain, n, c)) return fail(res, 403, 'The signature does not verify.', { code: 'signature' });
        let pc = null; try { pc = readPayCode(c.code); } catch {}
        if (!pc || !pc.address) return fail(res, 400, 'not a receive code');
      }
      const gone = new Set([...drop, ...(rec.served || [])]);
      const stock = (rec.stock || []).filter((c) => !gone.has(c.id));
      const have = new Set(stock.map((c) => c.id));
      for (const c of add) {
        if (gone.has(c.id) || have.has(c.id)) continue;
        stock.push({ id: c.id, code: c.code, sig: c.sig, until: requestUntil(c.code) }); have.add(c.id);
      }
      const before = JSON.stringify(rec.stock || []);
      rec.stock = stock; liveStock(rec);
      // Prune before capping: expired additions must not evict usable codes.
      // A full stock from a closed profile must leave room for fresh additions.
      rec.stock = rec.stock.slice(-stockMax);
      // An empty message (each top-up starts with one) changes nothing and writes nothing unless
      // `seen` needs renewal.
      const expired = isExpired(n, rec);
      if (expired || touch(rec) || JSON.stringify(rec.stock) !== before) {
        if (expired) rec.seen = nowS();
        store.put(n, rec);
      }
      return send(res, 200, { ok: true, held: rec.stock.map((c) => c.id) });
    },
    async mine (req, res, url) {
      const pk = String(url.searchParams.get('pubkey') || '').toLowerCase();
      if (!/^[0-9a-f]{64}$/.test(pk)) return fail(res, 400, 'pubkey is 32 bytes of hex');
      // Signed by the key it asks about (`ts`, `sig`): the wallet's own, on its own budgets.
      // Unsigned: anyone's, limited per network with the payers' lookups.
      const ts = url.searchParams.get('ts'), sig = url.searchParams.get('sig');
      const net = netOf(req);
      if (sig != null) {
        if (!freshTs(ts)) return fail(res, 400, "The wallet's clock is off; set it right and try again.", { code: 'clock' });
        const held = storedNameOf(pk);
        // A key with no held name cannot have an active wait link; this public answer needs no signature CPU.
        if (held) {
          if (!sigTake(req, pk)) return sigBusy(req, res, pk);
          if (!verifiedSig(req, pk, signedDigest('mine', domain, '-', pk, ts), sig)) return fail(res, 403, 'The signature does not verify.', { code: 'signature' });
        }
        const pairKey = `${pk} ${net}`;
        if (!takeAll([[mineNetTake, net], [mineTake, pairKey]])) {
          return rateBusy(res, BUSY, Math.max(mineNetTake.retryAfterS(net), mineTake.retryAfterS(pairKey)));
        }
        if (held) {
          const rec = store.get(held);
          if (rec && !rec.released && (isExpired(held, rec) || touch(rec))) {
            rec.seen = nowS();
            store.put(held, rec);
          }
        }
        return send(res, 200, { ok: true, name: held, declined: store.declined(pk) });
      }
      if (!netTake(net)) return rateBusy(res, BUSY, netTake.retryAfterS(net));
      return send(res, 200, { ok: true, name: publicNameOf(pk), declined: store.declined(pk) });
    },
    async register (req, res, b) {
      const n = b && b.name, pk = String((b && b.pubkey) || '').toLowerCase();
      const p = nameProblem(n); if (p) return fail(res, 400, p, { code: 'invalid' });
      if (!/^[0-9a-f]{64}$/.test(pk)) return fail(res, 400, 'pubkey is 32 bytes of hex');
      if (!freshTs(b.ts)) return fail(res, 400, "The wallet's clock is off; set it right and try again.", { code: 'clock' });
      if (!sigTake(req, pk)) return sigBusy(req, res, pk);
      if (!verifySig(pk, signedDigest('register', domain, n, pk, b.ts), b.sig)) return fail(res, 403, 'The signature does not verify.', { code: 'signature' });
      // A name explicitly released by another key stays taken; an inactive live name held by
      // ANOTHER key past `idleNameS` is released here so `pk` may register it, whereas the same
      // key re-registering its own unclaimed expired name renews it without spending daily quota.
      let had = store.get(n);
      if (had && had.pubkey !== pk && !had.released && isExpired(n, had)) { reapName(n); had = null; }
      if (had && had.pubkey !== pk) return fail(res, 409, 'That name is taken. Choose another.', { code: 'taken' });
      // Defense-in-depth friction for pre-tombstone word names: only accept an unrecorded two- or
      // three-word name from a key whose derived candidates include it. A 2-word name still has
      // ~19 bits of search space (so a determined attacker can grind a matching key, and honest
      // wallets collide at ~1/690k), so this raises claim cost rather than providing a hard guarantee.
      if (!had && isWordName(n) && !wordsOf(n, pk)) return fail(res, 409, 'That word name is reserved for another wallet. Choose another.', { code: 'reserved' });
      if ((!had || had.released) && store.count() >= maxNames) {
        if (idleNameS > 0 && store.dropIdleNames) reapNames(store.dropIdleNames(nowS() - idleNameS, Math.max(1, pruneBatch), isOnline));
        if (store.count() >= maxNames) return fail(res, 503, 'No more names can be registered here now.', { code: 'full' });
      }
      const retireOtherOf = (pubkey, keep) => {
        const old = storedNameOf(pubkey);
        if (!old || old === keep) return;
        const oldRec = store.get(old);
        if (!oldRec) return;
        if (isExpired(old, oldRec)) reapName(old); else tombstone(old, oldRec);
      };
      if (!had) {
        const src = srcOf(req), net = netOf(req);
        const day = regTake.check(src);
        if (!day.ok) return rateBusy(res, NEW_DAY_BUSY, day.retryAfterS);
        if (!newTake.check(net)) return rateBusy(res, NEW_BUSY, newTake.retryAfterS(net));
        retireOtherOf(pk, n);
        store.put(n, { pubkey: pk, at: nowS(), seen: nowS() });
        regTake.take(src);
        newTake(net);
      } else {
        // Its own name again (a released one taken back, or an idempotent renewal of one held already).
        retireOtherOf(pk, n);
        if (had.released) { delete had.released; had.seen = nowS(); store.put(n, had); }
        else if (isExpired(n, had) || touch(had)) { had.seen = nowS(); store.put(n, had); }
      }
      // A name taken by the key's own wallet: the person wants one again.
      store.undecline(pk);
      rememberPair(req, pk);
      return send(res, 200, { ok: true, name: n, address: `${n}@${domain}` });
    },
    async release (req, res, b) {
      const n = b && b.name, rec = storedLive(n);
      if (!rec) return fail(res, 404, 'No wallet goes by that name.');
      if (!freshTs(b.ts)) return fail(res, 400, "The wallet's clock is off; set it right and try again.", { code: 'clock' });
      if (!sigTake(req, rec.pubkey)) return sigBusy(req, res, rec.pubkey);
      if (!verifiedSig(req, rec.pubkey, signedDigest('release', domain, n, b.ts), b.sig)) return fail(res, 403, 'The signature does not verify.', { code: 'signature' });
      tombstone(n, rec);
      // Removed by its person: no wallet of this key makes one again by itself, on any device.
      store.decline(rec.pubkey, nowS());
      return send(res, 200, { ok: true });
    },
    // A key with no name whose person does not want one (a removal this service never saw).
    async decline (req, res, b) {
      const pk = String((b && b.pubkey) || '').toLowerCase();
      if (!/^[0-9a-f]{64}$/.test(pk)) return fail(res, 400, 'pubkey is 32 bytes of hex');
      if (!freshTs(b.ts)) return fail(res, 400, "The wallet's clock is off; set it right and try again.", { code: 'clock' });
      if (!sigTake(req, pk)) return sigBusy(req, res, pk);
      if (!verifiedSig(req, pk, signedDigest('decline', domain, '-', pk, b.ts), b.sig)) return fail(res, 403, 'The signature does not verify.', { code: 'signature' });
      if (!store.declined(pk)) {
        // Each mark is a row: limited per network as new names are.
        const net = netOf(req);
        if (!newTake(net)) return rateBusy(res, NEW_BUSY, newTake.retryAfterS(net));
        const held = storedNameOf(pk);
        if (held) {
          const r = store.get(held);
          if (r && isExpired(held, r)) reapName(held);
          else if (r) tombstone(held, r);
        }
        store.decline(pk, nowS());
      }
      return send(res, 200, { ok: true });
    },
    async wait (req, res, b) {
      const n = b && b.name, rec = storedLive(n);
      if (!rec) return fail(res, 404, 'No wallet goes by that name.');
      if (!freshTs(b.ts)) return fail(res, 400, "The wallet's clock is off; set it right and try again.", { code: 'clock' });
      if (!/^[0-9]{1,16}$/.test(String(b.min_sat)) || !/^[0-9]{1,16}$/.test(String(b.max_sat))) return fail(res, 400, 'min_sat and max_sat are whole numbers');
      if (!sigTake(req, rec.pubkey)) return sigBusy(req, res, rec.pubkey);
      if (!verifiedSig(req, rec.pubkey, signedDigest('wait', domain, n, b.ts, b.min_sat, b.max_sat), b.sig)) return fail(res, 403, 'The signature does not verify.', { code: 'signature' });
      const wasExpired = isExpired(n, rec);
      online.set(n, { seen: now(), min_sat: String(b.min_sat), max_sat: String(b.max_sat) });
      if (wasExpired || touch(rec)) {
        if (wasExpired) rec.seen = nowS();
        store.put(n, rec);
      }
      // Read when answered: payers may have taken codes meanwhile.
      const held = () => { const r = storedLive(n); if (!r || r.pubkey !== rec.pubkey) return []; if (liveStock(r)) store.put(n, r); return r.stock.map((c) => c.id); };
      if (undelivered(n).length) return send(res, 200, { ok: true, requests: deliver(undelivered(n)), held: held() });
      const set = waiters.get(n) || new Set(); waiters.set(n, set);
      await new Promise((resolve) => {
        let done = false;
        const finish = () => { if (done) return; done = true; clearTimeout(t); set.delete(finish); resolve(); };
        const t = setTimeout(finish, holdMs);
        set.add(finish);
        // The response's close, not the request's: Node closes a request once its body is read.
        res.on('close', finish);
      });
      if (res.writableEnded || res.destroyed) return;
      // Released or moved while it waited: the wallet is told now, not at its next wait.
      const still = storedLive(n);
      if (!still || still.pubkey !== rec.pubkey) return fail(res, 404, 'No wallet goes by that name.');
      online.set(n, { ...(online.get(n) || {}), seen: now() });
      if (touch(still)) store.put(n, still);
      return send(res, 200, { ok: true, requests: deliver(undelivered(n)), held: held() });
    },
    async answer (req, res, b) {
      const n = b && b.name, rec = storedLive(n);
      if (!rec) return fail(res, 404, 'No wallet goes by that name.');
      const q = pending.get(n), entry = q && q.get(String(b.id || ''));
      if (!entry) return fail(res, 410, 'That request has ended.');
      if (!sigTake(req, rec.pubkey)) return sigBusy(req, res, rec.pubkey);
      let out;
      if (b.refused) {
        if (!verifiedSig(req, rec.pubkey, signedDigest('refuse', domain, n, entry.id), b.sig)) return fail(res, 403, 'The signature does not verify.');
        out = { refused: true };
      } else if (entry.kind === 'invoice') {
        const pr = String(b.pr || '');
        if (!verifiedSig(req, rec.pubkey, signedDigest('invoice', domain, n, entry.id, pr), b.sig)) return fail(res, 403, 'The signature does not verify.');
        // The wallet's own answer, but not one a payer can pay as asked: the payer is told at once.
        const d = decodeBolt11(pr);
        const why = !d.ok || d.chain !== 'btc' ? 'not a Bitcoin invoice'
          : d.amountMsat == null || BigInt(d.amountMsat) !== entry.msat ? 'the invoice is not for the amount asked'
          : !invoiceFitsMetadata(d, entry.metadata, { requireHash: true }) ? 'the invoice commits to another description than the metadata served' : null;
        if (why) { clearTimeout(entry.timer); q.delete(entry.id); entry.resolve({ refused: true }); return fail(res, 400, why); }
        out = { pr };
      } else {
        const code = String(b.code || '');
        if (!verifiedSig(req, rec.pubkey, signedDigest('code', domain, n, entry.id, code), b.sig)) return fail(res, 403, 'The signature does not verify.');
        let pc = null; try { pc = readPayCode(code); } catch {}
        if (!pc || !pc.address) return fail(res, 400, 'not a receive code');
        out = { code, id: entry.id, sig: String(b.sig) };
      }
      const expired = isExpired(n, rec);
      if (expired || touch(rec)) {
        if (expired) rec.seen = nowS();
        store.put(n, rec);
      }
      clearTimeout(entry.timer); q.delete(entry.id); entry.resolve(out);
      return send(res, 200, { ok: true });
    },
  };

  // A name as a scanner may send it: some keep `lightning:` or BIP353's `₿` in front, or upper case.
  function bareName (raw) {
    let v = String(raw); try { v = decodeURIComponent(v); } catch {}
    return v.trim().replace(/^(lightning:|\u20bf)/i, '').toLowerCase();
  }

  async function handle (req, res, url) {
    const p = url.pathname;
    let m;
    if (broken && (p.startsWith('/.well-known/lnurlp/') || p.startsWith('/lnaddr/'))) {
      send(res, 503, { ok: false, status: 'ERROR', reason: 'Payment names are not available here now.', error: 'Payment names are not available here now.' }, { cors: true });
      return true;
    }
    if (req.method === 'OPTIONS' && (p.startsWith('/.well-known/lnurlp/') || p.startsWith('/lnaddr/'))) {
      res.writeHead(204, { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'GET', 'access-control-allow-headers': 'accept' });
      res.end(); return true;
    }
    if (req.method === 'GET' && (m = /^\/\.well-known\/lnurlp\/([^/]+)$/.exec(p))) { await routes.payRequest(req, res, bareName(m[1])); return true; }
    if (req.method === 'GET' && (m = /^\/lnaddr\/-\/pay\/([^/]+)$/.exec(p))) { await routes.callback(req, res, decodeURIComponent(m[1]).toLowerCase(), url); return true; }
    if (req.method === 'GET' && p === '/lnaddr/-/mine') { await routes.mine(req, res, url); return true; }
    if (req.method === 'POST' && (m = /^\/lnaddr\/-\/(register|release|decline|stock|wait|answer)$/.exec(p))) {
      const b = await readBody(req);
      if (!b) { fail(res, 400, 'the body is not JSON'); return true; }
      await routes[m[1]](req, res, b);
      return true;
    }
    if (req.method === 'GET' && (m = /^\/lnaddr\/([^/]+)$/.exec(p)) && m[1] !== '-') { await routes.code(req, res, decodeURIComponent(m[1]).toLowerCase()); return true; }
    return false;
  }

  function close () { pruneQueued = false; if (pruner) clearInterval(pruner); if (startupPruner) clearTimeout(startupPruner); if (pruning) clearTimeout(pruning); if (store) store.close(); }
  return { handle, store, broken: () => broken, isOnline, close, __test__: { pending, pruneIdle, pruneAll, sigTake, knownPair, regTake, newTake } };
}
