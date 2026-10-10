// Deliberately practical, not a full RFC 5322 parser: one ordinary mailbox
// with an ASCII local part and a DNS-style, dot-separated Internet domain.
const LOCAL = /^[A-Za-z0-9!#$%&'*+/=?^_`{|}~.-]+$/
const LABEL = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/

export function normalizeEmailDomain(value) {
  if (typeof value !== 'string' || !value || value.length > 253 || CONTROL.test(value)) return null
  const domain = value.toLowerCase()
  const labels = domain.split('.')
  if (labels.length < 2 || labels.some((label) => !LABEL.test(label))) return null
  const suffix = labels.at(-1)
  if (suffix.length < 2 || !/^[a-z]+$/.test(suffix)) return null
  return domain
}

export function normalizeEmailAddress(value) {
  if (typeof value !== 'string') return null
  if (CONTROL.test(value)) return null
  const email = value.trim()
  if (!email || email.length > 254) return null
  const parts = email.split('@')
  if (parts.length !== 2) return null
  const [local, domain] = parts
  if (!local || local.length > 64 || !LOCAL.test(local) || local.startsWith('.') || local.endsWith('.') || local.includes('..')) return null
  const normalizedDomain = normalizeEmailDomain(domain)
  if (!normalizedDomain) return null
  return `${local.toLowerCase()}@${normalizedDomain}`
}
