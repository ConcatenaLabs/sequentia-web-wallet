import { readFileSync } from 'node:fs';
export const issuanceVectors = JSON.parse(readFileSync(new URL('./oamp-issuance-vectors.json', import.meta.url)));
export const issuance = issuanceVectors[1].tx;
// Pinned OpenAMP two-leaf vector, shared by host and Receive regressions.
const MY_XONLY = '1b84c5567b126440995d3ed5aaba0565d71e1834604819ff9c17f5e9d5dd078f'
const POLICY_X = '4d4b6cd1361032ca9bd2aeb9d900aa4d45d9ead80ac9423374c451a7254d0766'
const ISSUER_X = '531fe6068134503d2723133227c867ac8fa6c83c537e9a44c3c5bdbdcb1fe337'
const MY_LEAF = '20' + MY_XONLY + 'ad20' + POLICY_X + 'ac'
const MY_CONTROL = 'c450929b74c1a04954b78b4b6035e97a5e078a5a0f28ec96d547bfee9ace803ac07c6f03515d27cc7b1d13740c343648ce451ed4de790b9b677b7e1691fb44348d'
const MY_SCRIPT = '51208349d6e1cca7a163a8f68d896cea8e67bcb48cd01d1e3fd43a84b333e8b05313'

export const walletKey = MY_XONLY;
export const asset = issuanceVectors[1].asset;
export const response = { transfer_leaf: MY_LEAF, transfer_control: MY_CONTROL, script_pubkey: MY_SCRIPT };
