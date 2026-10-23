import { isIPv4, isIPv6 } from 'node:net'

// IPv6 address -> its eight 16-bit groups (expanding ::), or null.
function groups(address) {
  if (!isIPv6(address)) return null
  const [head, tail = ''] = address.toLowerCase().split('::')
  const split = (part) => (part ? part.split(':') : [])
  const left = split(head), right = split(tail)
  if (right.at(-1)?.includes('.') || left.at(-1)?.includes('.')) return null // embedded IPv4 is handled by the caller
  return [...left, ...Array(8 - left.length - right.length).fill('0'), ...right].map((group) => Number.parseInt(group, 16))
}

const unmapped = (address) => (typeof address === 'string' && address.startsWith('::ffff:') && isIPv4(address.slice(7)) ? address.slice(7) : address)

/**
 * The rate-limit identity of a client address: the IPv4 address itself, or the IPv6 /64 (one subscriber's
 * network, so rotating addresses inside it does not reset a limit). Unknown input maps to one shared key.
 */
export function limitKey(address) {
  const ip = unmapped(address)
  if (isIPv4(ip)) return ip
  const parts = groups(ip)
  return parts ? `${parts.slice(0, 4).map((group) => group.toString(16)).join(':')}::/64` : 'unknown'
}

/** A coarse prefix for the security event log: IPv4 /24 or IPv6 /48; never the full address. */
export function coarsePrefix(address) {
  const ip = unmapped(address)
  if (isIPv4(ip)) return `${ip.split('.').slice(0, 3).join('.')}.0/24`
  const parts = groups(ip)
  return parts ? `${parts.slice(0, 3).map((group) => group.toString(16)).join(':')}::/48` : null
}
