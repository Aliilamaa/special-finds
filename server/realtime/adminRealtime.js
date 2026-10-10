import { WebSocketServer } from 'ws'
import { API_PREFIX } from '../../shared/vocabulary.js'
import { isAllowedOrigin } from '../middleware/origin.js'
import { hashSessionToken, readSessionToken, sessionCookie } from '../security/session.js'

export const ADMIN_REALTIME_PATH = `${API_PREFIX}/admin/realtime`

// The only event: an invalidation telling the Admin UI to refetch /admin/notifications.
// Best-effort and server-push only: it may repeat or be missed and is never replayed, so a
// client refetches on every event and on every (re)connect. PostgreSQL + HTTP stay authoritative.
export const NEW_ORDER_EVENT = Object.freeze({ type: 'notification.new_order', version: 1 })
const NEW_ORDER_MESSAGE = JSON.stringify(NEW_ORDER_EVENT)
const CLOSE = Object.freeze({ shutdown: 1001, policy: 1008, unavailable: 1011, slow: 1013, unauthorized: 4401 })
const STATUS = Object.freeze({ 401: 'Unauthorized', 403: 'Forbidden', 404: 'Not Found', 503: 'Service Unavailable' })

function reject(socket, status) {
  if (!socket.writable) return socket.destroy()
  socket.once('finish', () => socket.destroy())
  socket.end(`HTTP/1.1 ${status} ${STATUS[status]}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`)
}

export function createAdminRealtime({
  authService,
  config,
  logger = console,
  heartbeatMs = 30_000,
  maxBufferedBytes = 64 * 1024,
}) {
  if (typeof authService?.findSessionAdmin !== 'function' || !config) throw new TypeError('Admin realtime requires the auth service and configuration.')
  const cookie = sessionCookie(config)
  const wss = new WebSocketServer({ noServer: true, maxPayload: 1024, perMessageDeflate: false, clientTracking: false })
  // socket -> server-owned identity; nothing here comes from client messages.
  const connections = new Map()
  const work = new Set()
  let server = null
  let heartbeat = null
  let closing = false

  function track(promise) {
    const settled = promise.then(() => {}, () => {})
    work.add(settled)
    settled.then(() => work.delete(settled))
    return settled
  }

  function drop(socket, code) {
    if (!connections.delete(socket)) return
    if (code === CLOSE.slow) socket.terminate()
    else socket.close(code)
  }

  // Fail closed: an invalid session or an unanswerable check both end the connection.
  async function stillAuthorized(socket, connection) {
    let admin = null
    try {
      admin = await authService.findSessionAdmin(connection.tokenHash)
    } catch {
      drop(socket, CLOSE.unavailable)
      return false
    }
    if (admin?.id !== connection.adminId) {
      drop(socket, CLOSE.unauthorized)
      return false
    }
    return connections.has(socket)
  }

  // One chain per socket keeps sends in order; an invalidation already waiting absorbs the next one.
  function deliver(socket, connection) {
    if (connection.queued) return
    connection.queued = true
    connection.queue = track(connection.queue.then(async () => {
      connection.queued = false
      if (!connections.has(socket) || !await stillAuthorized(socket, connection)) return
      if (socket.bufferedAmount > maxBufferedBytes) return drop(socket, CLOSE.slow)
      try { socket.send(NEW_ORDER_MESSAGE, () => {}) } catch { drop(socket, CLOSE.unavailable) }
    }))
  }

  function register(socket, identity) {
    const connection = { ...identity, alive: true, queued: false, queue: Promise.resolve() }
    connections.set(socket, connection)
    socket.on('pong', () => { connection.alive = true })
    // Server-push only: any client data frame is a policy violation.
    socket.on('message', () => drop(socket, CLOSE.policy))
    socket.on('error', () => connections.delete(socket))
    socket.on('close', () => connections.delete(socket))
  }

  async function upgrade(req, socket, head) {
    socket.on('error', () => socket.destroy())
    // Raw, exact path (a query string is ignored): no dot-segment, encoding or "//host" normalisation,
    // so this endpoint is matched exactly as a proxy or Express would see it.
    if (req.url.split('?', 1)[0] !== ADMIN_REALTIME_PATH) return reject(socket, 404)
    if (closing) return reject(socket, 503)
    if (!isAllowedOrigin(config, req.headers.origin)) return reject(socket, 403)
    const tokenHash = hashSessionToken(readSessionToken(req, cookie))
    if (!tokenHash) return reject(socket, 401)
    let admin
    try {
      admin = await authService.findSessionAdmin(tokenHash)
    } catch {
      logger.error?.('Admin realtime upgrade could not verify the session.', { event: 'realtime_upgrade_unavailable' })
      return reject(socket, 503)
    }
    if (!admin) return reject(socket, 401)
    if (closing || socket.destroyed) return reject(socket, 503)
    wss.handleUpgrade(req, socket, head, (ws) => register(ws, { adminId: admin.id, tokenHash }))
  }

  const onUpgrade = (req, socket, head) => { track(upgrade(req, socket, head).catch(() => socket.destroy())) }

  function tick() {
    for (const [socket, connection] of connections) {
      if (!connection.alive) {
        connections.delete(socket)
        socket.terminate()
        continue
      }
      connection.alive = false
      try { socket.ping() } catch { drop(socket, CLOSE.unavailable); continue }
      track(stillAuthorized(socket, connection))
    }
  }

  return Object.freeze({
    attach(httpServer) {
      if (server) throw new Error('Admin realtime is already attached.')
      server = httpServer
      server.on('upgrade', onUpgrade)
      heartbeat = setInterval(tick, heartbeatMs)
      heartbeat.unref()
    },

    publishNewOrderNotification() {
      if (closing) return
      for (const [socket, connection] of connections) deliver(socket, connection)
    },

    connections() {
      return [...connections].map(([socket, { adminId }]) => ({ adminId, socket }))
    },

    async close() {
      closing = true
      clearInterval(heartbeat)
      await Promise.all([...work])
      await Promise.all([...connections.keys()].map((socket) => new Promise((resolve) => {
        socket.once('close', resolve)
        socket.close(CLOSE.shutdown)
        setTimeout(() => socket.terminate(), 1_000).unref()
      })))
      connections.clear()
      server?.off('upgrade', onUpgrade)
    },
  })
}
