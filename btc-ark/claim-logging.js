// Restored wallets can race another device to collect a receive.
export function installClaimLogging (logger) {
  const error = logger.error.bind(logger)
  logger.error = (...args) => {
    const message = args.map((a) => a instanceof Error ? a.message : String(a)).join(' ')
    if (/Failed to claim lightning receive for/i.test(message) &&
        /no pending lightning receive found|already claimed(?: on another device)?/i.test(message)) {
      logger.debug(...args)
    } else error(...args)
  }
}
