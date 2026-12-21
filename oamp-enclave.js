import { scriptPubKeyOf } from './faucet-wallet.js'
import { schnorr, sha256 } from './btc.js'
const OAMP_NUMS_XONLY = '50929b74c1a04954b78b4b6035e97a5e078a5a0f28ec96d547bfee9ace803ac0';
const bytesToHex = b => Array.from(b, x => x.toString(16).padStart(2, '0')).join('');
function hexToBytes(h) { if(typeof h !== 'string' || !/^(?:[0-9a-fA-F]{2})*$/.test(h)) throw new Error('invalid enclave hex'); return Uint8Array.from(h.match(/../g) || [], x => parseInt(x,16)); }
function oampTaggedHash(tag, ...chunks){
  const th = sha256(new TextEncoder().encode(tag));
  let len = th.length * 2; for(const c of chunks) len += c.length;
  const buf = new Uint8Array(len);
  buf.set(th, 0); buf.set(th, th.length);
  let off = th.length * 2;
  for(const c of chunks){ buf.set(c, off); off += c.length; }
  return sha256(buf);
}
function oampBigBE(b){
  let n = 0n; for(const x of b) n = (n << 8n) | BigInt(x); return n;
}
// Derive and authenticate an OpenAMP enclave output script locally from its transfer leaf,
// control block, and expected holder x-only pubkey (NUMS internal key, leaf version 0xc4,
// CheckSigPair(userX, policyX), optional 32-byte clawback sibling hash).
export function oampDeriveEnclave(leafHex, controlHex, expectedXonly){
  const leaf = hexToBytes(String(leafHex || ''));
  const cb = hexToBytes(String(controlHex || ''));
  if(leaf.length!==68 || leaf[0]!==0x20 || leaf[33]!==0xad || leaf[34]!==0x20 || leaf[67]!==0xac)
    throw new Error('enclave transfer leaf has an unexpected script layout');
  const userX = bytesToHex(leaf.slice(1, 33));
  if(userX!==String(expectedXonly || '').toLowerCase())
    throw new Error('enclave transfer leaf does not commit to your enclave pubkey');
  const policyX = bytesToHex(leaf.slice(35, 67));
  if(cb.length!==33 && cb.length!==65) throw new Error('enclave control block has an unexpected length');
  if((cb[0] & 0xfe)!==0xc4) throw new Error('enclave control block has an invalid leaf version');
  const parity = cb[0] & 1;
  const internal = cb.slice(1, 33);
  if(bytesToHex(internal)!==OAMP_NUMS_XONLY) throw new Error('enclave control block does not use the NUMS internal key');
  let root = oampTaggedHash('TapLeaf/elements', Uint8Array.of(0xc4, leaf.length), leaf);
  let clawSibling = '';
  if(cb.length===65){
    const sib = cb.slice(33, 65);
    clawSibling = bytesToHex(sib);
    let cmp = 0; for(let i=0; i<32; i++){ if(root[i]!==sib[i]){ cmp = root[i] - sib[i]; break; } }
    root = cmp<=0 ? oampTaggedHash('TapBranch/elements', root, sib) : oampTaggedHash('TapBranch/elements', sib, root);
  }
  const P = schnorr.utils.lift_x(oampBigBE(internal));
  const tw = oampBigBE(oampTaggedHash('TapTweak/elements', internal, root));
  if(tw<=0n || tw>=schnorr.Point.Fn.ORDER) throw new Error('enclave taproot tweak out of range');
  const { x, y } = P.add(schnorr.Point.BASE.multiply(tw)).toAffine();
  if(Number(y & 1n)!==parity) throw new Error('enclave control block parity disagrees with derived output key');
  return { script: '5120' + x.toString(16).padStart(64, '0'), policyX, clawSibling };
}
// Derive a holder's enclave scriptPubKey locally from their x-only pubkey and the asset's
// authenticated policy key and optional clawback sibling hash.
export function oampBuildEnclaveScript(userXonly, policyX, clawSibling){
  const u = String(userXonly || '').toLowerCase();
  const p = String(policyX || '').toLowerCase();
  if(!/^[0-9a-f]{64}$/.test(u) || !/^[0-9a-f]{64}$/.test(p)) throw new Error('invalid enclave pubkey');
  const leaf = hexToBytes('20' + u + 'ad20' + p + 'ac');
  const internal = hexToBytes(OAMP_NUMS_XONLY);
  let root = oampTaggedHash('TapLeaf/elements', Uint8Array.of(0xc4, leaf.length), leaf);
  if(clawSibling){
    const sib = hexToBytes(clawSibling);
    if(sib.length!==32) throw new Error('invalid clawback sibling hash');
    let cmp = 0; for(let i=0; i<32; i++){ if(root[i]!==sib[i]){ cmp = root[i] - sib[i]; break; } }
    root = cmp<=0 ? oampTaggedHash('TapBranch/elements', root, sib) : oampTaggedHash('TapBranch/elements', sib, root);
  }
  const P = schnorr.utils.lift_x(oampBigBE(internal));
  const tw = oampBigBE(oampTaggedHash('TapTweak/elements', internal, root));
  if(tw<=0n || tw>=schnorr.Point.Fn.ORDER) throw new Error('enclave taproot tweak out of range');
  const { x } = P.add(schnorr.Point.BASE.multiply(tw)).toAffine();
  return '5120' + x.toString(16).padStart(64, '0');
}

// Elements fast-merkle nodes use one SHA-256 compression, without padding.
// The bundled pure-JS SHA-256 exposes its compression state after update(64).
export function issuanceMidstate(left, right) {
  if (left.length !== 32 || right.length !== 32) throw new Error('invalid issuance hash');
  const h = sha256.create();
  h.update(Uint8Array.from([...left, ...right]));
  const out = new Uint8Array(32), view = new DataView(out.buffer);
  h.get().forEach((word, i) => view.setUint32(i * 4, word, false));
  h.destroy();
  return out;
}
const displayHash = bytes => bytesToHex(Uint8Array.from(bytes).reverse());
const hashHex = value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);

// Explicit key sorting also handles numeric-looking JSON keys lexicographically.
function canonicalContract(value) {
  if (Array.isArray(value)) return '[' + value.map(canonicalContract).join(',') + ']';
  if (value && typeof value === 'object') return '{' + Object.keys(value).sort().map(k => JSON.stringify(k) + ':' + canonicalContract(value[k])).join(',') + '}';
  return JSON.stringify(value);
}
function contractCandidates(contract) {
  if (typeof contract === 'string') return [contract]; // exact bytes, never normalize a raw contract
  const raw = canonicalContract(contract);
  // Go json.Marshal escapes HTML and JS line separators. Older externally issued
  // contracts can use the unescaped canonical form. Only a matching digest wins.
  const go = raw.replace(/[<>&\u2028\u2029]/g, c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
  return [go, raw];
}
export function isDampAsset(asset) {
  return asset?.enforcement === 'damp' || asset?.kind === 'damp' || asset?.type === 'damp' || asset?.standard === 'opendamp' || asset?.contract?.openamp?.enforcement === 'damp';
}

const verifiedContracts = new WeakSet();

// Trust only the wallet's explorer for issuance inputs. Amount commitments do not
// alter CalculateAsset (only the reissuance-token calculation depends on blinding).
export async function verifyAssetContract(assetId, asset, esplora) {
  if (isDampAsset(asset)) throw new Error('OpenDAMP covenant assets are not supported by this OpenAMP enclave flow');
  if (!hashHex(assetId) || !asset?.contract || !hashHex(asset.contract_hash) || !hashHex(asset.issue_txid))
    throw new Error('missing or invalid enclave contract/issuance data');
  if ((asset.id != null && asset.id !== assetId) || (asset.asset_id != null && asset.asset_id !== assetId))
    throw new Error('enclave asset ID does not match request');
  const bytes = contractCandidates(asset.contract).find(raw => displayHash(sha256(new TextEncoder().encode(raw))) === asset.contract_hash);
  if (bytes === undefined) throw new Error('enclave contract hash mismatch');
  const contract = JSON.parse(bytes), oa = contract.openamp;
  if (!oa || oa.type !== 'restricted' || oa.version !== 1 || !hashHex(oa.policy_pubkey) || !hashHex(contract.issuer_pubkey))
    throw new Error('invalid enclave committed contract');
  if (oa.enforcement === 'damp') throw new Error('OpenDAMP covenant assets are not supported by this OpenAMP enclave flow');
  const clawback = oa.clawback === undefined ? true : oa.clawback;
  if (typeof clawback !== 'boolean') throw new Error('invalid committed clawback flag');
  for (const [key, expected] of [['policy_pub', oa.policy_pubkey], ['policy_pubkey', oa.policy_pubkey], ['issuer_pub', contract.issuer_pubkey], ['issuer_pubkey', contract.issuer_pubkey], ['clawback', clawback]]) {
    if (asset[key] !== undefined && asset[key] !== expected) throw new Error('enclave metadata contradicts committed ' + key);
  }
  const tx = await esplora('/tx/' + asset.issue_txid);
  if (!tx || tx.txid !== asset.issue_txid || !Array.isArray(tx.vin)) throw new Error('enclave issuance transaction unavailable');
  const digest = sha256(new TextEncoder().encode(bytes));
  const matches = tx.vin.filter((vin, i) => {
    const iss = vin.issuance;
    if (!iss || iss.is_reissuance !== false || iss.asset_id !== assetId || iss.contract_hash !== asset.contract_hash) return false;
    if (asset.issue_vin !== undefined && asset.issue_vin !== i) return false;
    if (!hashHex(vin.txid) || !Number.isInteger(vin.vout) || vin.vout < 0 || vin.vout > 0xffffffff) return false;
    const prevout = new Uint8Array(36);
    prevout.set(hexToBytes(vin.txid).reverse());
    new DataView(prevout.buffer).setUint32(32, vin.vout, true);
    let entropy = issuanceMidstate(sha256(sha256(prevout)), digest);
    // A supervised issuance adds the descriptor hash as a third merkle leaf.
    const declarations = (tx.vout || []).map(o => /^065345515355507520([0-9a-f]{64})7543([0-9a-f]{134})756a$/.exec(o.scriptpubkey || '')).filter(m => m && displayHash(hexToBytes(m[1])) === assetId);
    if (declarations.length > 1) return false;
    if (declarations.length) entropy = issuanceMidstate(entropy, sha256(sha256(hexToBytes(declarations[0][2]))));
    if (iss.asset_entropy !== undefined && iss.asset_entropy !== displayHash(entropy)) return false;
    return displayHash(issuanceMidstate(entropy, new Uint8Array(32))) === assetId;
  });
  if (matches.length !== 1) throw new Error('enclave contract issuance commitment does not derive asset ID');
  // Keep mutable API fields for display, but expose only committed security fields.
  const verified = Object.freeze({ ...asset, contract: bytes, policy_pub: oa.policy_pubkey, issuer_pub: contract.issuer_pubkey, clawback });
  verifiedContracts.add(verified);
  return verified;
}

// Memoize successful verification per policy URL and asset, including in-flight
// requests. Failures are evicted so temporary explorer outages remain retryable.
export function makeVerifiedAssetCache(fetchAsset, esplora) {
  const cache = new Map();
  return (assetId, policyUrl) => {
    const key = JSON.stringify([policyUrl, assetId]);
    if (!cache.has(key)) cache.set(key, Promise.resolve().then(() => fetchAsset(assetId, policyUrl))
      .then(asset => verifyAssetContract(assetId, asset, esplora))
      .catch(e => { cache.delete(key); throw e; }));
    return cache.get(key);
  };
}

// Callers supply metadata returned by verifyAssetContract, never a policy response.
// Metadata uses policy_pub/issuer_pub in the API and *_pubkey in contracts.
export function verifyEnclave(response, walletKey, asset) {
  if (!verifiedContracts.has(asset)) throw new Error('enclave contract has not been verified against issuance');
  if (isDampAsset(asset)) throw new Error('OpenDAMP covenant assets are not supported by this OpenAMP enclave flow');
  const e = oampDeriveEnclave(response.transfer_leaf, response.transfer_control, walletKey);
  const policy = asset?.policy_pub ?? asset?.policy_pubkey ?? asset?.openamp?.policy_pubkey;
  if (!policy || e.policyX !== String(policy).toLowerCase()) throw new Error('enclave policy key does not match asset');
  const clawback = asset?.clawback ?? asset?.openamp?.clawback;
  if (typeof clawback !== 'boolean') throw new Error('missing enclave clawback metadata');
  let sibling = '';
  if (clawback) {
    const issuer = String(asset.issuer_pub ?? asset.issuer_pubkey ?? '').toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(issuer)) throw new Error('invalid enclave issuer key');
    sibling = bytesToHex(oampTaggedHash('TapLeaf/elements', Uint8Array.of(0xc4, 68), hexToBytes('20' + issuer + 'ad20' + e.policyX + 'ac')));
  }
  if (e.clawSibling !== sibling) throw new Error('enclave clawback leaf does not match asset');
  if (String(response.script_pubkey || '').toLowerCase() !== e.script) throw new Error('enclave script_pubkey does not match locally derived enclave script');
  return e;
}

// Unblinded Bitcoin/Elements P2TR encodings share the witness program format.
// Confidential encodings are decoded by the wallet library, including its checksum
// and blinding-public-key validation.
export function verifyEnclaveAddress(address, script, confidentialScriptOf) {
  if (typeof address !== 'string' || !address) throw new Error('missing enclave address');
  let decoded;
  if (/^(tb|bc|tex|ex|ert)1/i.test(address)) {
    const bytes = scriptPubKeyOf(address);
    decoded = bytes && bytesToHex(bytes);
  } else {
    decoded = String(confidentialScriptOf(address)).toLowerCase();
  }
  if (decoded !== script) throw new Error('enclave address does not match locally derived script');
  return address;
}
