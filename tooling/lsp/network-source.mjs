import { isIP } from 'node:net'

// Trust the nearest forwarded peer only behind a local reverse proxy.
export function requestSource (req) {
  let address = String(req.socket?.remoteAddress || '')
  if (/^(127\.|::1$|::ffff:127\.)/i.test(address)) {
    const parts = String(req.headers?.['x-forwarded-for'] || '').split(',').map((part) => part.trim()).filter(Boolean)
    if (parts.length) address = parts[parts.length - 1]
  }
  return networkSource(address)
}

// Group addresses into the network budget shared by nearby clients.
export function networkSource (address = '') {
  const ip = address.split('%')[0]
  if (isIP(ip) === 4) return ip.split('.').slice(0, 3).join('.') + '.0/24'
  if (isIP(ip) !== 6) return 'unknown'
  const normalized = new URL(`http://[${ip}]/`).hostname.slice(1, -1)
  const [left, right = ''] = normalized.split('::')
  const a = left ? left.split(':') : [], b = right ? right.split(':') : []
  const words = normalized.includes('::') ? [...a, ...Array(8 - a.length - b.length).fill('0'), ...b] : a
  const nums = words.map((w) => parseInt(w, 16))
  if (nums.slice(0, 5).every((n) => n === 0) && nums[5] === 65535) {
    return networkSource(`${nums[6] >> 8}.${nums[6] & 255}.${nums[7] >> 8}.${nums[7] & 255}`)
  }
  return nums.slice(0, 3).map((n) => n.toString(16)).join(':') + '::/48'
}
