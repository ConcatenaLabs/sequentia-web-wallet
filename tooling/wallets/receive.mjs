// A payment can show under the ticker a round before it enters the counted figure.
// Compare the combined amount with its low since Send: an earlier payment moving
// from arriving to counted adds nothing, and a delayed debit lowers the baseline.
export class Receive {
  constructor (before, rise) {
    this.low = before.counted + before.arriving
    this.prevCounted = before.counted
    this.rise = rise
    this.arriving = this.counted = this.figure = null
  }

  observe ({ counted, arriving }, at = Date.now()) {
    if (this.counted != null) return
    const total = counted + arriving
    if (this.arriving == null) {
      this.low = Math.min(this.low, total)
    } else if (counted < this.prevCounted) {
      this.low -= this.prevCounted - counted
    }
    this.prevCounted = counted
    if (this.arriving == null && total - this.low < this.rise) return
    this.arriving ??= at
    if (counted - this.low >= this.rise) {
      this.counted = at
      this.figure = counted
    }
  }

  // The payer can still be waiting for "Sent" when the receiver shows the payment.
  // The mix lane learns the click time only once the payer answers.
  async duringSend (sending, read, clickedAt) {
    const samples = []
    let reading = false
    const timer = setInterval(async () => {
      if (reading) return
      reading = true
      try { samples.push({ balance: await read(), at: Date.now() }) } catch {}
      reading = false
    }, 1000)
    try {
      const result = await sending
      const start = clickedAt ?? result.clickedAt
      for (const { balance, at } of samples) {
        if (at < start) {
          this.low = balance.counted + balance.arriving
          this.prevCounted = balance.counted
        } else if (start != null) this.observe(balance, at)
      }
      return result
    } finally { clearInterval(timer) }
  }

  get outcome () { return this.counted != null ? 'settled' : this.arriving != null ? 'pending' : 'failed' }

  timing (start, bound) {
    const seconds = (at) => at == null ? null : (at - start) / 1000
    const iso = (at) => at == null ? null : new Date(at).toISOString()
    return {
      arriving_at: iso(this.arriving), arriving_seconds: seconds(this.arriving),
      counted_at: iso(this.counted), counted_seconds: seconds(this.counted),
      seconds: seconds(this.arriving ?? Date.now()), bound,
      within: this.arriving == null ? false : bound == null ? null : seconds(this.arriving) <= bound
    }
  }
}
