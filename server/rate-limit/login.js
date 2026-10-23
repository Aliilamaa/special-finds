export function createLoginRateLimiter({ limit = 10, windowMs = 15 * 60 * 1000, maxEntries = 10_000 } = {}) {
  if (!Number.isInteger(maxEntries) || maxEntries < 1) throw new TypeError('maxEntries must be a positive integer.')
  const entries = new Map()

  return Object.freeze({
    consume(key) {
      const now = Date.now()
      let entry = entries.get(key)
      if (!entry || entry.resetAt <= now) {
        entries.delete(key)
        for (const [storedKey, stored] of entries) if (stored.resetAt <= now) entries.delete(storedKey)
        while (entries.size >= maxEntries) entries.delete(entries.keys().next().value)
        entry = { count: 0, resetAt: now + windowMs }
      }
      if (entry.count >= limit) return Math.max(1, Math.ceil((entry.resetAt - now) / 1000))
      entry.count += 1
      entries.set(key, entry)
      return 0
    },
    // True once per window, at the first refusal: a hammered limit records one event, not one per request.
    reportable(key) {
      const entry = entries.get(key)
      if (!entry || entry.count < limit || entry.reported || entry.resetAt <= Date.now()) return false
      entry.reported = true
      return true
    },
    reset(key) {
      entries.delete(key)
    },
    resetAll() {
      entries.clear()
    },
  })
}
