// Who may act on a hosted node: the service side of ../../lsp-auth.js.
//
// A hosted node is pinned to one device: its signer sessions come only from the device transport
// key it was provisioned for, and that key stands in its registry record. The service's bearer
// token is in every copy of the wallet, so it says nothing about who is asking. A request that
// names a node therefore carries a signature of that node's device key over the request itself
// (method, path and query, body hash, time, nonce; lsp-auth.js has the format), and the gate here
// lets a request through only when every node it names is pinned to a key that signed it. A
// device can then neither command nor read another device's node, whatever keys it has learned.
//
//   - A request to a node's own endpoints (`/node/…`) names the node it is for, or it is refused.
//   - Any other request that names a node (`/swap`, `/channel/…`, `/status?nodes=`,
//     `/nodes/list`) is held to the same rule for each node it names.
//   - A request that names no node needs no device: it reaches no device's node (lsp-server.mjs
//     resolves a pinned node only by its key).
//
// A signature is taken once: its time within `skewS` of this clock, its nonce not seen from that
// key before. The nonces are kept until their time has passed, a bounded number of them per key
// and in all; past either bound a request is refused rather than an older nonce forgotten.
//
// `legacy` (LSP_ALLOW_LEGACY_BEARER=1) is for the time between this service's release and the
// wallets': a request the gate would refuse is let through on the bearer token alone, as before,
// and logged. It is off unless asked for.
import crypto from 'node:crypto';
import {
  AUTH_HEADERS, SKEW_S, MAX_SIGNERS, authPayload, isDevicePubkey, isNonce, isSignature, isTimestamp,
  requestNodeKeys, deviceOfNodeKey, isNodePath,
} from '../../lsp-auth.js';

// The order of secp256k1's group, and half of it: a signature's s is at most the half (low-S).
const CURVE_N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
const CURVE_HALF_N = CURVE_N >> 1n;

// Public keys as node:crypto takes them, kept by their hex: the same devices ask again and again.
const KEY_OBJECTS = new Map();
const KEY_OBJECTS_MAX = 4096;
function keyObject (pubHex) {
  const hit = KEY_OBJECTS.get(pubHex);
  if (hit) return hit;
  // Throws for a point that is not on the curve.
  const xy = crypto.ECDH.convertKey(pubHex, 'secp256k1', 'hex', 'hex', 'uncompressed');
  const b64 = (h) => Buffer.from(h, 'hex').toString('base64url');
  const key = crypto.createPublicKey({ format: 'jwk', key: { kty: 'EC', crv: 'secp256k1', x: b64(xy.slice(2, 66)), y: b64(xy.slice(66)) } });
  if (KEY_OBJECTS.size >= KEY_OBJECTS_MAX) KEY_OBJECTS.delete(KEY_OBJECTS.keys().next().value);
  KEY_OBJECTS.set(pubHex, key);
  return key;
}

// Whether `sigHex` (r || s, low-S) is `pubHex`'s signature over the SHA-256 of `payload`.
export function verifyDeviceSignature (pubHex, payload, sigHex) {
  try {
    if (!isDevicePubkey(pubHex) || !isSignature(sigHex)) return false;
    const r = BigInt('0x' + sigHex.slice(0, 64)), s = BigInt('0x' + sigHex.slice(64));
    if (r === 0n || r >= CURVE_N || s === 0n || s > CURVE_HALF_N) return false;
    return crypto.verify('sha256', Buffer.from(payload, 'utf8'), { key: keyObject(pubHex), dsaEncoding: 'ieee-p1363' }, Buffer.from(sigHex, 'hex'));
  } catch { return false; }
}

// The nonces taken, by key: `fresh(key, nonce)` while that key has not used that nonce,
// `room(keys)` while they can still be kept ('key' or 'all' names the bound reached), and
// `take(key, nonce, until)` keeps one until `until` (Unix seconds). Nothing is dropped before
// its time: a nonce forgotten early could be used again.
export function makeNonceStore ({ now = () => Date.now() / 1000, maxEntries = 200_000, maxPerKey = 2_000, sweepEveryS = 15 } = {}) {
  const until = new Map();     // `${key}:${nonce}` -> the second after which its timestamp is refused anyway
  const perKey = new Map();    // key -> how many of its nonces are kept
  let sweptAt = now();
  function sweep (force) {
    const t = now();
    if (!force && t - sweptAt < sweepEveryS) return;
    sweptAt = t;
    for (const [id, end] of until) {
      if (end >= t) continue;
      until.delete(id);
      const key = id.slice(0, 66), n = (perKey.get(key) || 1) - 1;
      if (n > 0) perKey.set(key, n); else perKey.delete(key);
    }
  }
  return {
    fresh (key, nonce) { sweep(false); return !until.has(`${key}:${nonce}`); },
    room (keys) {
      if (keys.some((k) => (perKey.get(k) || 0) >= maxPerKey) || until.size + keys.length > maxEntries) sweep(true);
      if (keys.some((k) => (perKey.get(k) || 0) >= maxPerKey)) return 'key';
      if (until.size + keys.length > maxEntries) return 'all';
      return null;
    },
    take (key, nonce, end) {
      const id = `${key}:${nonce}`;
      if (until.has(id)) return;
      until.set(id, end);
      perKey.set(key, (perKey.get(key) || 0) + 1);
    },
    get size () { return until.size; },
    sweep: () => sweep(true),
  };
}

const header = (headers, name) => {
  const v = headers && headers[name];
  return typeof v === 'string' ? v.trim() : '';
};
const list = (v) => v.split(',').map((x) => x.trim());

// The device a node is pinned to: the key its registry record holds. A registry key that names a
// device (`btc:<pubkey>`, `seq:<asset id>:<pubkey>`) must agree with its record, and stands for
// that device while no record exists yet (a node not provisioned: the request then finds none).
// `deviceOfRecord(nodeKey)` gives the record's device key, or null when there is no record.
export function nodeDevice (nodeKey, deviceOfRecord) {
  const named = deviceOfNodeKey(nodeKey);
  const kept = deviceOfRecord ? deviceOfRecord(nodeKey) : null;
  const pinned = kept ? String(kept).toLowerCase() : null;
  if (named) return pinned && pinned !== named ? null : named;
  return pinned && isDevicePubkey(pinned) ? pinned : null;
}

// The gate. `deviceOfRecord(nodeKey)`: the device key of that node's registry record, or null.
// -> { check(request), authenticate(request), nonces }.
export function makeDeviceAuth ({ deviceOfRecord = () => null, legacy = false, skewS = SKEW_S, now = () => Date.now() / 1000,
  log = () => {}, nonces = null, warnEveryMs = 60_000 } = {}) {
  const store = nonces || makeNonceStore({ now });
  const refuse = (status, reason, error, extra = {}) => ({ ok: false, status, reason, error, body: { ok: false, error, auth: { reason, ...extra } } });

  // The device keys that signed this request: { ok: true, devices: Set } once every signature
  // checks and its nonce is taken, else a refusal. `rawBody` is the body's bytes.
  function authenticate ({ method, target, headers, rawBody }) {
    const k = header(headers, AUTH_HEADERS.key), t = header(headers, AUTH_HEADERS.timestamp),
      n = header(headers, AUTH_HEADERS.nonce), s = header(headers, AUTH_HEADERS.signature);
    if (!k && !t && !n && !s) return refuse(401, 'unsigned', 'this request must be signed with the device key of the node it names');
    if (!k || !t || !n || !s) return refuse(401, 'malformed', 'a signed request carries a device key, a timestamp, a nonce and a signature');
    const keys = list(k), sigs = list(s);
    if (keys.length > MAX_SIGNERS) return refuse(401, 'malformed', `a request is signed with at most ${MAX_SIGNERS} device keys`);
    if (!keys.every(isDevicePubkey) || new Set(keys).size !== keys.length) return refuse(401, 'malformed', 'each device key is a compressed public key in lowercase hex, named once');
    if (sigs.length !== keys.length || !sigs.every(isSignature)) return refuse(401, 'malformed', 'one signature for each device key, 64 bytes in lowercase hex');
    if (!isTimestamp(t) || !isNonce(n)) return refuse(401, 'malformed', 'the timestamp is Unix seconds and the nonce 16 bytes in lowercase hex');
    const at = now(), ts = Number(t);
    // The service's time goes back with the refusal, for a device whose clock is off.
    if (!(Math.abs(at - ts) <= skewS)) return refuse(401, 'timestamp', `the request's time is more than ${skewS} seconds from this service's`, { server_time: Math.floor(at) });
    if (!keys.every((key) => store.fresh(key, n))) return refuse(401, 'replay', 'this signed request was already taken');
    const bodySha256 = crypto.createHash('sha256').update(rawBody || Buffer.alloc(0)).digest('hex');
    for (let i = 0; i < keys.length; i++) {
      let payload;
      try { payload = authPayload({ method, target, bodySha256, timestamp: t, nonce: n, key: keys[i] }); }
      catch { return refuse(401, 'malformed', 'this request cannot be signed for as it stands'); }
      if (!verifyDeviceSignature(keys[i], payload, sigs[i])) return refuse(401, 'signature', 'the signature does not match this request');
    }
    const full = store.room(keys);
    if (full === 'key') return refuse(429, 'busy', 'too many requests from this device; try again in a moment');
    if (full) return refuse(503, 'busy', 'the service is busy; try again in a moment');
    for (const key of keys) store.take(key, n, ts + skewS);
    return { ok: true, devices: new Set(keys) };
  }

  // What the gate asks of a request: nothing (it names no node), or a signature of each device
  // whose node it names.
  function demand ({ target, body }) {
    const named = requestNodeKeys(target, body);
    return { ...named, nodePath: isNodePath(named.path), needed: isNodePath(named.path) || named.nodeKeys.length > 0 || named.devices.length > 0 };
  }

  function strict (request, named) {
    const auth = authenticate(request);
    if (!auth.ok) return auth;
    if (named.nodePath && !named.nodeKeys.length && !named.devices.length) return refuse(400, 'no-node', 'this endpoint needs the key of the node it is for');
    // One answer whether the node is another device's or does not exist: nothing is learned
    // about a node from being refused it.
    const notYours = () => refuse(403, 'forbidden', 'a node answers only to its own device, and this request is not signed with it');
    for (const d of named.devices) if (!auth.devices.has(d)) return notYours();
    for (const key of named.nodeKeys) {
      const device = nodeDevice(key, deviceOfRecord);
      if (!device || !auth.devices.has(device)) return notYours();
    }
    return { ok: true, devices: auth.devices, nodeKeys: named.nodeKeys };
  }

  const warned = new Map();   // `${path} ${reason}` -> { at, held }
  function warnLegacy (path, reason) {
    const id = `${path} ${reason}`, t = Date.now(), w = warned.get(id) || { at: 0, held: 0 };
    w.held += 1;
    if (t - w.at >= warnEveryMs) {
      log(`[lsp-auth] WARNING legacy bearer: let ${w.held} request(s) to ${path} through without its device's signature (${reason}); LSP_ALLOW_LEGACY_BEARER is on`);
      w.at = t; w.held = 0;
    }
    if (warned.size > 500) warned.delete(warned.keys().next().value);
    warned.set(id, w);
  }

  // The gate's answer for one request: { ok: true, devices, nodeKeys } to go on, or
  // { ok: false, status, body } to answer with. `request`: { method, target, headers, rawBody,
  // body } with `target` the path and query as received and `body` the parsed JSON (or null).
  function check (request) {
    let named;
    try { named = demand(request); }
    catch (e) { return refuse(400, 'malformed', String((e && e.message) || e)); }
    if (!named.needed) return { ok: true, devices: new Set(), nodeKeys: [] };
    const verdict = strict(request, named);
    if (verdict.ok || !legacy) return verdict;
    warnLegacy(named.path, verdict.reason);
    return { ok: true, devices: new Set(), nodeKeys: named.nodeKeys, legacy: true };
  }

  return { check, authenticate, nonces: store, legacy };
}

// The operator's own token, for the endpoints no wallet may call (the list of every node). It is
// a secret of the box: never the wallets' token, and long enough not to be guessed. -> { enabled,
// problem, allows(headers) }; without a usable token nothing is allowed.
export const ADMIN_TOKEN_MIN = 24;
export function makeAdminAuth ({ adminToken = '', publicToken = '' } = {}) {
  const token = String(adminToken || '');
  let problem = null;
  if (!token) problem = 'unset';
  else if (token === String(publicToken || '')) problem = 'it is the wallets\' token';
  else if (token.length < ADMIN_TOKEN_MIN) problem = `it is shorter than ${ADMIN_TOKEN_MIN} characters`;
  const want = problem ? null : crypto.createHash('sha256').update(`Bearer ${token}`).digest();
  return {
    enabled: !problem,
    problem,
    allows (headers) {
      if (!want) return false;
      const got = crypto.createHash('sha256').update(String((headers && headers.authorization) || '')).digest();
      return crypto.timingSafeEqual(got, want);
    },
  };
}
