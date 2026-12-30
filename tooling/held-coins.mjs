// The coins a wallet of the leaf library holds, as a program that counts them reads them, for the
// leaf maker (lsp/leaf-maker.mjs) and the wallet of the user-mode drill (user-mode-wallet.mjs).
//
// `held` leaves out the coins the wallet spent, exited or lost, thousands after a few days of
// trading; `brief` gives each as the store holds it, with no read of the chain for its dates, notes
// or exit fees. A library without the arguments ignores them and lists every coin in full, so what
// reads the answer passes over the ended ones itself.
export const HELD_COINS = Object.freeze({ held: true, brief: true })

const ENDED = new Set(['spent', 'exited', 'lost', 'given_up', 'swept', 'returned'])

// Live atoms per asset, and how many coins are still moving (neither live nor ended).
export function liveBalanceOf (coins) {
  const live = {}
  let moving = 0
  for (const c of coins || []) {
    if (c.state === 'live') live[c.asset] = String(BigInt(live[c.asset] || 0) + BigInt(c.value))
    else if (!ENDED.has(c.state)) moving++
  }
  return { live, moving }
}

// Whether a coin is in an offer or a payment under way.
export const hasActiveCoins = (coins) => (coins || []).some((c) => c && (c.state === 'offered' || c.state === 'sending'))
