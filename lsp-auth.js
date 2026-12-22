// Device authentication of requests to the hosted-Lightning service (tooling/lsp/lsp-server.mjs).
//
// Every hosted node is pinned to one device: the node takes signer sessions only from the device
// transport key it was provisioned for (seqln-keys.js), and its registry key names that key
// (`btc:<pubkey>`, `seq:<asset id>:<pubkey>`). A request that names a node is therefore signed
// with that node's device transport key, and the service acts on a node only for its own device.
// A request that names several nodes (a swap across two of the wallet's nodes, a status read of
// all of them) carries one signature per device key.
//
// The headers of a signed request:
//
//   X-Seqln-Device-Key   the signing keys: 33-byte compressed secp256k1 public keys in lowercase
//                        hex, comma-separated, at most MAX_SIGNERS
//   X-Seqln-Timestamp    Unix time in seconds, decimal; the service takes it within SKEW_S of
//                        its own clock
//   X-Seqln-Nonce        16 random bytes in lowercase hex; a key uses a nonce once
//   X-Seqln-Signature    one signature per key, in the same order, comma-separated: ECDSA over
//                        secp256k1, compact (r || s, 64 bytes) in lowercase hex, low-S
//
// Each signature is over the SHA-256 of the payload below, its lines joined by "\n" with no
// trailing newline, in UTF-8:
//
//   seqln-lsp-auth/1
//   <method>      in upper case
//   <target>      the path and query the service receives, byte for byte: what follows the
//                 service's base URL ("/node/pay", "/node/getinfo?node=btc%3A02ab…")
//   <body hash>   SHA-256 of the request body's bytes in lowercase hex (of no bytes when the
//                 request has no body)
//   <timestamp>   as in X-Seqln-Timestamp
//   <nonce>       as in X-Seqln-Nonce
//   <key>         the signing key, as it stands in X-Seqln-Device-Key
//
// The first line keeps a signature made for this from meaning anything elsewhere; the last one
// binds each signature to its key.
//
// No DOM: the wallet (seqln.js) signs with it, and the service checks with it under Node
// (tooling/lsp/device-auth.mjs).
import { secp256k1, sha256 } from './btc.js';

export const AUTH_DOMAIN = 'seqln-lsp-auth/1';
export const AUTH_HEADERS = Object.freeze({
  key: 'x-seqln-device-key',
  timestamp: 'x-seqln-timestamp',
  nonce: 'x-seqln-nonce',
  signature: 'x-seqln-signature',
});
// What a signed request's time may differ from the service's clock by, in seconds.
export const SKEW_S = 120;
// The most device keys one request is signed with.
export const MAX_SIGNERS = 32;

const PUBKEY_RE = /^0[23][0-9a-f]{64}$/;
const NONCE_RE = /^[0-9a-f]{32}$/;
const SIG_RE = /^[0-9a-f]{128}$/;
const TIMESTAMP_RE = /^[1-9][0-9]{0,11}$/;
const HASH_RE = /^[0-9a-f]{64}$/;
export const isDevicePubkey = (s) => typeof s === 'string' && PUBKEY_RE.test(s);
export const isNonce = (s) => typeof s === 'string' && NONCE_RE.test(s);
export const isSignature = (s) => typeof s === 'string' && SIG_RE.test(s);
export const isTimestamp = (s) => typeof s === 'string' && TIMESTAMP_RE.test(s);

const enc = (s) => new TextEncoder().encode(s);
const hex = (b) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
const unhex = (h) => Uint8Array.from(String(h).match(/../g) || [], (x) => parseInt(x, 16));

// SHA-256 of a request body (a string, bytes, or nothing) in lowercase hex.
export function bodyHash (body) {
  if (body == null || body === '') return hex(sha256(new Uint8Array(0)));
  return hex(sha256(typeof body === 'string' ? enc(body) : body));
}

// The text a signature is over. Every field is checked, so no field can carry a line of another.
export function authPayload ({ method, target, bodySha256, timestamp, nonce, key }) {
  const m = String(method || '').toUpperCase();
  if (!/^[A-Z]{1,16}$/.test(m)) throw new Error('auth: not a method');
  if (typeof target !== 'string' || !/^\/[\x21-\x7e]*$/.test(target)) throw new Error('auth: not a request target');
  if (!HASH_RE.test(String(bodySha256))) throw new Error('auth: not a body hash');
  if (!isTimestamp(String(timestamp))) throw new Error('auth: not a timestamp');
  if (!isNonce(nonce)) throw new Error('auth: not a nonce');
  if (!isDevicePubkey(key)) throw new Error('auth: not a device key');
  return [AUTH_DOMAIN, m, target, bodySha256, String(timestamp), nonce, key].join('\n');
}

// The device transport public key of a transport private key (64 hex), as the service pins it.
export function devicePubkeyOf (privHex) {
  if (typeof privHex !== 'string' || !/^[0-9a-fA-F]{64}$/.test(privHex)) throw new Error('auth: a device key is 32 bytes of hex');
  return hex(secp256k1.getPublicKey(unhex(privHex), true));
}

function randomNonce () {
  const b = new Uint8Array(16);
  globalThis.crypto.getRandomValues(b);
  return hex(b);
}

// The headers that sign one request with `keys` (device transport private keys, 64 hex each):
// { 'x-seqln-device-key', 'x-seqln-timestamp', 'x-seqln-nonce', 'x-seqln-signature' }, or {}
// for no key. `now` is Unix seconds; `nonce` only a test gives.
export function signRequest ({ method, target, body, keys, now, nonce }) {
  const privs = [...new Set((keys || []).map((k) => String(k).toLowerCase()))];
  if (!privs.length) return {};
  if (privs.length > MAX_SIGNERS) throw new Error(`a request is signed with at most ${MAX_SIGNERS} device keys`);
  const timestamp = String(Math.floor(now != null ? now : Date.now() / 1000));
  const n = nonce || randomNonce();
  const bodySha256 = bodyHash(body);
  const pubs = [], sigs = [];
  for (const priv of privs) {
    const key = devicePubkeyOf(priv);
    const digest = sha256(enc(authPayload({ method, target, bodySha256, timestamp, nonce: n, key })));
    // prehash: false, the digest is signed as it is; the bundle's sign() gives r || s, low-S.
    sigs.push(hex(secp256k1.sign(digest, unhex(priv), { prehash: false })));
    pubs.push(key);
  }
  return {
    [AUTH_HEADERS.key]: pubs.join(','),
    [AUTH_HEADERS.timestamp]: timestamp,
    [AUTH_HEADERS.nonce]: n,
    [AUTH_HEADERS.signature]: sigs.join(','),
  };
}

// ---- which nodes a request names ----
//
// The service and the wallet read a request's node keys with the same rule, so what the wallet
// signs for is what the service asks a signature for. A node key stands under one of these names,
// in the query or at the top of a JSON body, and nowhere else:
export const NODE_KEY_FIELDS = Object.freeze(['node', 'node_key', 'counter_node_key', 'btc_node_key']);
// and a list of them under one of these: comma-separated in a query, an array in a body.
export const NODE_KEY_LISTS = Object.freeze(['nodes', 'keys']);
// A node is provisioned for the device its request names, which signs it.
export const PROVISION_PATH = '/node/provision';

const KEYED = /^(?:btc|seq:[0-9a-f]{64}):(0[23][0-9a-f]{64})$/;
// The device key a registry key names (`btc:<pubkey>`, `seq:<asset id>:<pubkey>`), or null for a
// key that names none (a node registered under its asset id alone).
export function deviceOfNodeKey (nodeKey) {
  const m = KEYED.exec(String(nodeKey || '').toLowerCase());
  return m ? m[1] : null;
}

// The node keys and device keys a request names: { path, nodeKeys: [...], devices: [...] }, in
// lower case, each once. `target` is the path and query, read the way the service reads it;
// `body` the parsed JSON body (or null). A name that holds something other than a key's text is
// refused (it throws): the service reads those names as text, so nothing else may stand there.
export function requestNodeKeys (target, body) {
  const url = new URL(String(target || '/'), 'http://x');
  const path = url.pathname, params = url.searchParams;
  const nodeKeys = new Set(), devices = new Set();
  const add = (v, what) => {
    if (v == null || v === '') return;
    if (typeof v !== 'string') throw new Error(`${what} must be a node key`);
    const k = v.trim().toLowerCase();
    if (k) nodeKeys.add(k);
  };
  const addList = (v, what) => {
    if (v == null || v === '') return;
    if (typeof v === 'string') { for (const k of v.split(',')) add(k, what); return; }
    if (!Array.isArray(v)) throw new Error(`${what} must be a list of node keys`);
    for (const k of v) add(k, what);
  };
  for (const f of NODE_KEY_FIELDS) for (const v of params.getAll(f)) add(v, f);
  for (const f of NODE_KEY_LISTS) for (const v of params.getAll(f)) addList(v, f);
  if (body && typeof body === 'object' && !Array.isArray(body)) {
    for (const f of NODE_KEY_FIELDS) add(body[f], f);
    for (const f of NODE_KEY_LISTS) addList(body[f], f);
    if (path === PROVISION_PATH && body.device_transport_pubkey != null) {
      const d = body.device_transport_pubkey;
      if (typeof d !== 'string' || !isDevicePubkey(d.toLowerCase())) throw new Error('device_transport_pubkey must be a 33-byte compressed public key in hex');
      devices.add(d.toLowerCase());
    }
  }
  return { path, nodeKeys: [...nodeKeys], devices: [...devices] };
}

// Whether a path is one of a node's own endpoints: each of them names the node it is for.
export function isNodePath (path) {
  const p = String(path || '');
  return p === '/node' || p.startsWith('/node/');
}
