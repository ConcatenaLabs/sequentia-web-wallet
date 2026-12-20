// The ark quotes both figures in satoshis; an unavailable quote never implies a zero fee.
export function receiveFeeText (quote, format = String) {
  try {
    if (quote?.fee == null || quote?.net == null) throw new Error('missing quote')
    const fee = BigInt(quote.fee), net = BigInt(quote.net)
    if (fee < 0n || net < 0n) throw new Error('invalid quote')
    return `Expected net: ${format(net)} BTC. Ark Lightning receive fee: ${format(fee)} BTC (deducted).`
  } catch {
    return 'Ark Lightning receive fee unavailable. The fee is deducted from the amount sent.'
  }
}
