// The bytes of an unwitnessed Elements transaction with the outputs given in the explorer's /tx
// shape, for tests: { scriptpubkey, value?, asset? }. An absent value or asset is written blinded.
const le32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b.toString('hex') }
const size = (n) => { if (n >= 0xfd) throw new Error('too long for this builder'); return n.toString(16).padStart(2, '0') }
const reversed = (h) => Buffer.from(h, 'hex').reverse().toString('hex')

export function elementsTxHex (vout) {
  const input = '11'.repeat(32) + le32(0) + '00' + le32(0xfffffffd)
  const outputs = vout.map((o) => {
    const asset = o.asset ? '01' + reversed(o.asset) : '0a' + 'cd'.repeat(32)
    const value = o.value != null ? '01' + BigInt(o.value).toString(16).padStart(16, '0') : '08' + 'ab'.repeat(32)
    const nonce = o.value != null ? '00' : '02' + 'ef'.repeat(32)
    return asset + value + nonce + size(o.scriptpubkey.length / 2) + o.scriptpubkey
  })
  return le32(2) + '00' + size(1) + input + size(outputs.length) + outputs.join('') + le32(0)
}
