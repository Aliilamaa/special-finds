// Admin realtime: a same-origin WebSocket whose only job is to say "notifications changed".
// The HttpOnly session cookie travels with the upgrade; nothing auth-related is read here.
// Events may repeat or be missed, so every event, (re)connect and close triggers an HTTP refetch.
export const ADMIN_REALTIME_PATH = '/api/v1/admin/realtime'
const MAX_DELAY_MS = 30_000
const SESSION_CLOSED = 4401

export const adminRealtimeUrl = ({ protocol, host }) => `${protocol === 'https:' ? 'wss:' : 'ws:'}//${host}${ADMIN_REALTIME_PATH}`

const isNewOrder = (data) => {
  // Text frames only: a binary frame is never parsed, whatever its bytes.
  if (typeof data !== 'string') return false
  try {
    const event = JSON.parse(data)
    return event?.type === 'notification.new_order' && event.version === 1
  } catch {
    return false
  }
}

export function createAdminRealtime({
  url,
  onInvalidate,
  WebSocketImpl = globalThis.WebSocket,
  network = globalThis,
  page = globalThis.document,
  random = Math.random,
}) {
  let socket = null
  let timer = null
  let failures = 0
  let stopped = true
  let refreshing = null
  let refreshAgain = false
  // A hidden tab holds no socket: the server re-checks each open socket's session every 30 s, which
  // would keep the database awake (Neon Free compute hours) for a bell nobody is looking at.
  const hidden = () => page?.visibilityState === 'hidden'

  // At most one refresh in flight; any number of invalidations meanwhile become one more refresh.
  function refresh() {
    if (stopped) return
    if (refreshing) { refreshAgain = true; return }
    refreshing = Promise.resolve().then(onInvalidate).catch(() => {}).finally(() => {
      refreshing = null
      if (refreshAgain) { refreshAgain = false; refresh() }
    })
  }

  function schedule(delay) {
    clearTimeout(timer)
    timer = setTimeout(connect, delay)
  }

  function reconnectLater(code) {
    // A session the server no longer accepts: back off fully. The refetch's 401 lets the
    // existing auth flow sign out, which unmounts the shell and stops this client.
    const base = code === SESSION_CLOSED ? MAX_DELAY_MS : Math.min(MAX_DELAY_MS, 1_000 * 2 ** failures)
    failures += 1
    // Offline: wait for the browser's online event instead of retrying blind.
    if (network.navigator?.onLine === false) return
    schedule(base / 2 + random() * (base / 2))
  }

  function disconnect() {
    const current = socket
    socket = null
    if (current) {
      current.onopen = current.onmessage = current.onclose = null
      current.close(1000)
    }
  }

  function connect() {
    timer = null
    if (stopped || socket || hidden()) return
    let next
    try {
      next = new WebSocketImpl(url)
    } catch {
      reconnectLater()
      return
    }
    socket = next
    next.onopen = () => { failures = 0; refresh() }
    next.onmessage = ({ data }) => { if (isNewOrder(data)) refresh() }
    next.onclose = ({ code }) => {
      if (socket !== next) return
      socket = null
      refresh()
      reconnectLater(code)
    }
  }

  function online() {
    if (stopped || socket) return
    failures = 0
    schedule(0)
  }

  // Hidden: close and stay closed. Visible again: reconnect, and the open refetches what was missed.
  function visibility() {
    if (stopped) return
    if (hidden()) {
      clearTimeout(timer)
      timer = null
      disconnect()
    } else if (!socket) online()
  }

  return Object.freeze({
    start() {
      // No WebSocket in this runtime: the bell simply stays HTTP-only.
      if (!stopped || typeof WebSocketImpl !== 'function') return
      stopped = false
      network.addEventListener?.('online', online)
      page?.addEventListener?.('visibilitychange', visibility)
      // Deferred, so StrictMode's mount/unmount/mount never opens (and aborts) a first socket.
      schedule(0)
    },
    stop() {
      stopped = true
      clearTimeout(timer)
      timer = null
      network.removeEventListener?.('online', online)
      page?.removeEventListener?.('visibilitychange', visibility)
      disconnect()
    },
  })
}
