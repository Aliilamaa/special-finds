import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { afterEach, beforeEach, mock, test } from 'node:test'
import { createNotificationSync } from '../../src/api/orders.js'
import { ADMIN_REALTIME_PATH, adminRealtimeUrl, createAdminRealtime } from '../../src/api/realtime.js'

const source = (path) => readFile(new URL(`../../${path}`, import.meta.url), 'utf8')
const flush = async () => { for (let i = 0; i < 10; i += 1) await Promise.resolve() }
const NEW_ORDER = JSON.stringify({ type: 'notification.new_order', version: 1 })

let sockets
class FakeSocket {
  constructor(url) { this.url = url; this.closedWith = null; sockets.push(this) }
  close(code) { this.closedWith = code }
  open() { this.onopen?.() }
  message(data) { this.onmessage?.({ data }) }
  drop(code) { this.onclose?.({ code }) }
}
const live = () => sockets.filter((socket) => socket.closedWith === null && !socket.dropped)

function network(onLine = true) {
  const listeners = new Map()
  return {
    navigator: { onLine },
    addEventListener: (type, fn) => listeners.set(type, fn),
    removeEventListener: (type, fn) => { if (listeners.get(type) === fn) listeners.delete(type) },
    fire: (type) => listeners.get(type)?.(),
    listeners,
  }
}

function client({ onInvalidate = async () => {}, net = network(), random = () => 1, WebSocketImpl = FakeSocket } = {}) {
  const calls = { refresh: 0 }
  const realtime = createAdminRealtime({
    url: 'ws://admin.test/api/v1/admin/realtime',
    onInvalidate: () => { calls.refresh += 1; return onInvalidate() },
    WebSocketImpl, network: net, random,
  })
  return { realtime, calls, net }
}

beforeEach(() => { sockets = []; mock.timers.enable({ apis: ['setTimeout'] }) })
afterEach(() => mock.timers.reset())

test('the socket URL follows the page origin and scheme, with nothing but the path', () => {
  assert.equal(ADMIN_REALTIME_PATH, '/api/v1/admin/realtime')
  assert.equal(adminRealtimeUrl({ protocol: 'http:', host: 'localhost:5173' }), 'ws://localhost:5173/api/v1/admin/realtime')
  assert.equal(adminRealtimeUrl({ protocol: 'https:', host: 'shop.example' }), 'wss://shop.example/api/v1/admin/realtime')
})

test('StrictMode mount, unmount, mount leaves exactly one socket and no extra timers', async () => {
  const { realtime, net } = client()
  realtime.start(); realtime.stop(); realtime.start()
  assert.equal(sockets.length, 0, 'connection is deferred, so the discarded mount never opens one')
  mock.timers.tick(0)
  assert.equal(sockets.length, 1)
  realtime.start()
  mock.timers.tick(60_000)
  assert.equal(sockets.length, 1, 'a repeated start adds nothing')
  assert.equal(net.listeners.size, 1)
  realtime.stop()
  assert.equal(sockets[0].closedWith, 1000)
  assert.equal(net.listeners.size, 0)
})

test('open and each new-order event refetch; bursts coalesce into one follow-up request', async () => {
  let release
  const { realtime, calls } = client({ onInvalidate: () => new Promise((resolve) => { release = resolve }) })
  realtime.start(); mock.timers.tick(0)
  sockets[0].open()
  await flush()
  assert.equal(calls.refresh, 1, 'connecting refetches, since events may have been missed')
  for (let i = 0; i < 50; i += 1) sockets[0].message(NEW_ORDER)
  await flush()
  assert.equal(calls.refresh, 1, 'still one request in flight')
  release(); await flush()
  assert.equal(calls.refresh, 2, 'fifty invalidations become one more refetch')
  release(); await flush()
  assert.equal(calls.refresh, 2)
  sockets[0].message(NEW_ORDER); await flush()
  assert.equal(calls.refresh, 3)
  release(); realtime.stop()
})

test('malformed, unknown and wrong-version messages are ignored without throwing', async () => {
  const { realtime, calls } = client()
  realtime.start(); mock.timers.tick(0); sockets[0].open(); await flush()
  for (const data of ['{bad json', '', 'null', '42', JSON.stringify({ type: 'notification.new_order', version: 2 }), JSON.stringify({ type: 'stock.changed', version: 1 }),
    JSON.stringify({ type: 'notification.new_order' }), JSON.stringify([NEW_ORDER]), new ArrayBuffer(4)]) {
    assert.doesNotThrow(() => sockets[0].message(data))
  }
  await flush()
  assert.equal(calls.refresh, 1, 'only the open refetch')
  realtime.stop()
})

test('a failed refetch is swallowed and does not block later refreshes', async () => {
  let fail = true
  const { realtime, calls } = client({ onInvalidate: async () => { if (fail) throw new Error('500') } })
  realtime.start(); mock.timers.tick(0); sockets[0].open(); await flush()
  sockets[0].message(NEW_ORDER); await flush()
  fail = false
  sockets[0].message(NEW_ORDER); await flush()
  assert.equal(calls.refresh, 3)
  realtime.stop()
})

test('abnormal closes reconnect with capped exponential backoff and jitter, then refetch', async () => {
  const { realtime, calls } = client({ random: () => 1 })
  realtime.start(); mock.timers.tick(0)
  const expected = [1_000, 2_000, 4_000, 8_000, 16_000, 30_000, 30_000]
  for (const delay of expected) {
    sockets.at(-1).dropped = true
    sockets.at(-1).drop(1006)
    const before = sockets.length
    mock.timers.tick(delay - 1)
    assert.equal(sockets.length, before, `not before ${delay}ms`)
    mock.timers.tick(1)
    assert.equal(sockets.length, before + 1, `reconnects at ${delay}ms`)
  }
  await flush()
  const refreshes = calls.refresh
  sockets.at(-1).open(); await flush()
  assert.equal(calls.refresh, refreshes + 1, 'a successful reconnect refetches')
  sockets.at(-1).dropped = true
  sockets.at(-1).drop(1011)
  mock.timers.tick(1_000)
  assert.equal(live().length, 1, 'backoff resets after a successful open')
  realtime.stop()

  sockets = []
  const jittered = client({ random: () => 0 })
  jittered.realtime.start(); mock.timers.tick(0)
  sockets[0].drop(1006)
  mock.timers.tick(499)
  assert.equal(sockets.length, 1)
  mock.timers.tick(1)
  assert.equal(sockets.length, 2, 'jitter spreads the delay between half and the full base')
  jittered.realtime.stop()
})

test('a 4401 session close refetches over HTTP (letting the auth flow act) and backs off fully', async () => {
  const { realtime, calls } = client({ random: () => 0 })
  realtime.start(); mock.timers.tick(0); sockets[0].open(); await flush()
  sockets[0].drop(4401); await flush()
  assert.equal(calls.refresh, 2, 'the refetch surfaces a 401 to the existing auth handler')
  mock.timers.tick(14_999)
  assert.equal(sockets.length, 1, 'no fast reconnect loop')
  mock.timers.tick(1)
  assert.equal(sockets.length, 2)
  realtime.stop()
})

test('a 1001 server shutdown reconnects on the normal backoff', async () => {
  const { realtime } = client({ random: () => 1 })
  realtime.start(); mock.timers.tick(0); sockets[0].open(); await flush()
  sockets[0].drop(1001)
  mock.timers.tick(1_000)
  assert.equal(sockets.length, 2)
  realtime.stop()
})

test('stop (logout or unmount) closes the socket, cancels timers and never reconnects', async () => {
  const { realtime, calls } = client()
  realtime.start(); mock.timers.tick(0); sockets[0].open(); await flush()
  const socket = sockets[0]
  realtime.stop()
  assert.equal(socket.closedWith, 1000)
  assert.equal(socket.onclose, null)
  assert.equal(socket.onmessage, null)
  socket.drop?.(1006)
  mock.timers.tick(120_000)
  assert.equal(sockets.length, 1)
  assert.equal(calls.refresh, 1)

  sockets = []
  const pending = client()
  pending.realtime.start(); mock.timers.tick(0)
  sockets[0].drop(1006)
  pending.realtime.stop()
  mock.timers.tick(120_000)
  assert.equal(sockets.length, 1, 'a scheduled reconnect is cancelled')
})

test('a throwing WebSocket constructor retries later instead of breaking the shell', async () => {
  let attempts = 0
  class Broken { constructor() { attempts += 1; throw new Error('blocked') } }
  const { realtime } = client({ WebSocketImpl: Broken, random: () => 1 })
  assert.doesNotThrow(() => { realtime.start(); mock.timers.tick(0) })
  assert.equal(attempts, 1)
  mock.timers.tick(1_000)
  assert.equal(attempts, 2)
  realtime.stop()
  mock.timers.tick(60_000)
  assert.equal(attempts, 2)
})

test('offline waits for the online event, which reconnects at once', async () => {
  const net = network(true)
  const { realtime } = client({ net })
  realtime.start(); mock.timers.tick(0)
  net.navigator.onLine = false
  sockets[0].drop(1006)
  mock.timers.tick(120_000)
  assert.equal(sockets.length, 1, 'no retries while offline')
  net.navigator.onLine = true
  net.fire('online')
  mock.timers.tick(0)
  assert.equal(sockets.length, 2)
  realtime.stop()
})

test('Admin shell wiring: one owner effect, HTTP stays the truth, Vite proxies the upgrade', async () => {
  const [layout, vite, app] = await Promise.all([source('src/layouts/AdminLayout.jsx'), source('vite.config.js'), source('src/AdminApp.jsx')])
  assert.match(vite, /'\/api': \{ target: apiTarget, ws: true \}/)
  assert.match(layout, /createAdminRealtime\(\{ url: adminRealtimeUrl\(window\.location\), onInvalidate: sync\.refresh \}\)\s*realtime\.start\(\)\s*return \(\) => realtime\.stop\(\)\s*\}, \[sync\]\)/)
  assert.match(layout, /const \[sync\] = useState\(\(\) => createNotificationSync\(\{ apply: setNotifications \}\)\)/)
  assert.match(layout, /sync\.change\([^\n]*\(\) => setNotificationRead\(id, read\)\)/)
  assert.match(layout, /sync\.change\([^\n]*\(\) => deleteNotification\(id\)\)/)
  assert.match(layout, /sync\.change\([^\n]*markAllNotificationsRead\)/)
  assert.doesNotMatch(layout, /\.catch\(loadNotifications\)/)
  assert.match(layout, /const unread = \(notifications \?\? \[\]\)\.filter\(\(notification\) => notification\.unread\)\.length/)
  assert.match(layout, /useEffect\(\(\) => \{ sync\.refresh\(\) \}, \[sync\]\)/)
  assert.doesNotMatch(layout, /sync\.refresh\(\) \}, \[location\.key/)
  assert.doesNotMatch(layout, /unread\w*\s*\+\s*1|\+\+unread|setUnread/i)
  assert.doesNotMatch(layout, /localStorage|sessionStorage|BroadcastChannel|document\.cookie|token=|\?session/)
  // AdminLayout only renders inside RequireAdmin; no public or login surface imports the client.
  assert.match(app, /<Route element=\{<RequireAdmin \/>\}>\s*<Route element=\{<AdminLayout \/>\}>/)
  const { readdir } = await import('node:fs/promises')
  const files = (await readdir(new URL('../../src/', import.meta.url), { recursive: true })).filter((file) => /\.(jsx?|mjs)$/.test(file))
  const users = []
  for (const file of files) if (/api\/realtime\.js|createAdminRealtime/.test(await source(`src/${file}`)) && !file.endsWith('realtime.js')) users.push(file.replaceAll('\\', '/'))
  assert.deepEqual(users, ['layouts/AdminLayout.jsx'])
})

// --- Step 7 Gate 3: notification sync races and client reliability ---

function deferred() {
  let resolve, reject
  const promise = new Promise((ok, fail) => { resolve = ok; reject = fail })
  return { promise, resolve, reject }
}
function syncHarness() {
  const reads = []
  let state = []
  const sync = createNotificationSync({
    apply: (next) => { state = typeof next === 'function' ? next(state) : next },
    load: () => { const read = deferred(); reads.push(read); return read.promise },
  })
  return { sync, reads, state: () => state }
}
const unread = (items) => items.filter((item) => item.unread).length
const note = (id, unreadFlag = true) => ({ id, unread: unreadFlag })

test('an older notification response never overwrites a newer one', async () => {
  const { sync, reads, state } = syncHarness()
  sync.refresh(); sync.refresh()
  reads[1].resolve([note('1'), note('2')]); await flush()
  reads[0].resolve([note('1')]); await flush()
  assert.deepEqual(state().map(({ id }) => id), ['1', '2'], 'the late, older read is dropped')
})

for (const [name, update, finalServer] of [
  ['mark read', (items) => items.map((item) => item.id === '1' ? { ...item, unread: false } : item), [note('1', false), note('9')]],
  ['mark all read', (items) => items.map((item) => ({ ...item, unread: false })), [note('1', false), note('9')]],
  ['delete', (items) => items.filter((item) => item.id !== '1'), [note('9')]],
]) {
  test(`${name} racing a realtime refetch never flashes pre-change data and ends at the server state`, async () => {
    const { sync, reads, state } = syncHarness()
    sync.refresh(); reads[0].resolve([note('1')]); await flush()
    const request = deferred()
    const seen = []
    const change = sync.change(update, () => request.promise)
    seen.push(unread(state()))
    sync.refresh()                       // realtime invalidation while the change is in flight
    reads[1].resolve([note('1'), note('9')]); await flush()   // pre-change server data + a new Order
    seen.push(unread(state()))
    request.resolve(); await flush()
    reads[2].resolve(finalServer); await change; await flush()
    seen.push(unread(state()))
    assert.deepEqual(state(), finalServer)
    assert.ok(seen.slice(0, 2).every((count) => count === unread(update([note('1')]))), `no flash back: ${seen}`)
  })
}

test('a failed change still re-reads the server, and overlapping changes settle on the last read', async () => {
  const { sync, reads, state } = syncHarness()
  sync.refresh(); reads[0].resolve([note('1'), note('2')]); await flush()
  const first = deferred(); const second = deferred()
  const a = sync.change((items) => items.filter(({ id }) => id !== '1'), () => first.promise)
  const b = sync.change((items) => items.filter(({ id }) => id !== '2'), () => second.promise)
  first.reject(new Error('500')); await flush()
  reads[1].resolve([note('1'), note('2')]); await flush()
  assert.deepEqual(state(), [], 'a read during the second pending change is dropped')
  second.resolve(); await flush()
  reads[2].resolve([note('1')]); await Promise.all([a, b]); await flush()
  assert.deepEqual(state(), [note('1')], 'the server says the failed delete never happened')
})

test('100 invalidations during one in-flight refetch become exactly one follow-up', async () => {
  let release
  const { realtime, calls } = client({ onInvalidate: () => new Promise((resolve) => { release = resolve }) })
  realtime.start(); mock.timers.tick(0); sockets[0].open(); await flush()
  for (let i = 0; i < 100; i += 1) sockets[0].message(NEW_ORDER)
  release(); await flush(); release(); await flush()
  assert.equal(calls.refresh, 2)
  realtime.stop()
})

test('only one reconnect timer can exist: repeated online events and closes never stack sockets', async () => {
  const net = network()
  const { realtime } = client({ net, random: () => 1 })
  realtime.start(); mock.timers.tick(0)
  sockets[0].drop(1006)
  for (let i = 0; i < 5; i += 1) net.fire('online')
  mock.timers.tick(0)
  assert.equal(sockets.length, 2, 'five online events, one reconnect')
  net.fire('online'); sockets[0].drop(1006)
  mock.timers.tick(60_000)
  assert.equal(sockets.length, 2, 'a live socket ignores online events and stale closes')
  realtime.stop()
})

test('stop during an in-flight refetch prevents any follow-up refetch', async () => {
  let release
  const { realtime, calls } = client({ onInvalidate: () => new Promise((resolve) => { release = resolve }) })
  realtime.start(); mock.timers.tick(0); sockets[0].open(); await flush()
  sockets[0].message(NEW_ORDER)
  realtime.stop()
  release(); await flush()
  assert.equal(calls.refresh, 1)
})

test('without a WebSocket implementation the client is inert and the bell stays HTTP-only', () => {
  const net = network()
  const { realtime } = client({ net, WebSocketImpl: null })
  assert.doesNotThrow(() => { realtime.start(); mock.timers.tick(120_000) })
  assert.equal(net.listeners.size, 0, 'no online listener or timers')
  realtime.stop()
  assert.equal(net.listeners.size, 0)
})

test('a 401 on the notification refetch reaches the existing auth handler and leaves state untouched', async () => {
  const { setUnauthorizedHandler } = await import('../../src/api/client.js')
  let signedOut = 0
  setUnauthorizedHandler(() => { signedOut += 1 })
  const originalFetch = globalThis.fetch
  globalThis.fetch = async () => new Response(JSON.stringify({ error: { code: 'unauthorized', message: 'x' } }), { status: 401, headers: { 'content-type': 'application/json' } })
  try {
    let applied = 0
    const sync = createNotificationSync({ apply: () => { applied += 1 } })
    await sync.refresh()
    assert.equal(signedOut, 1)
    assert.equal(applied, 0)
  } finally {
    globalThis.fetch = originalFetch
    setUnauthorizedHandler(null)
  }
})

// --- Step 7 Gate 4: adversarial frontend checks ---

test('only the exact envelope invalidates: every near miss is ignored', async () => {
  const { realtime, calls } = client()
  realtime.start(); mock.timers.tick(0); sockets[0].open(); await flush()
  const misses = [
    { type: 'notification.new_order', version: 0 }, { type: 'notification.new_order', version: 2 }, { type: 'notification.new_order', version: '1' },
    { type: 'notification.new_order' }, { type: 'NOTIFICATION.NEW_ORDER', version: 1 }, { version: 1 }, null, [], ['notification.new_order', 1], 'notification.new_order', 1, true,
  ]
  for (const miss of misses) sockets[0].message(JSON.stringify(miss))
  for (const raw of ['', '{', 'undefined', '{"type":"notification.new_order","version":1', Buffer.from(NEW_ORDER), new Uint8Array([123, 125])]) sockets[0].message(raw)
  await flush()
  assert.equal(calls.refresh, 1, 'only the open refetch')
  sockets[0].message(JSON.stringify({ type: 'notification.new_order', version: 1, extra: 'ignored' }))
  await flush()
  assert.equal(calls.refresh, 2, 'extra fields do not matter; the payload is never read for data')
  realtime.stop()
})

test('randomised completion order: notification state always ends equal to the server', async () => {
  let seed = 7
  const rand = () => { seed = (seed * 1103515245 + 12345) % 2 ** 31; return seed / 2 ** 31 }
  for (let round = 0; round < 200; round += 1) {
    // Server truth evolves as requests arrive; responses complete in random order.
    let server = [note('1'), note('2')]
    const pending = []
    let state = []
    const sync = createNotificationSync({
      apply: (next) => { state = typeof next === 'function' ? next(state) : next },
      // The server answers with its state when the request arrives; the response may land much later.
      load: () => { const snapshot = server.map((item) => ({ ...item })); return new Promise((resolve) => pending.push(() => resolve(snapshot))) },
    })
    const changes = []
    // A mutation whose server effect happens when its (randomly ordered) response completes.
    const mutate = (local, onServer, fail = false) => changes.push(sync.change(local, () => new Promise((resolve, reject) => {
      pending.push(() => { if (fail) reject(new Error('500')); else { server = onServer(server); resolve() } })
    })))
    const actions = [
      () => sync.refresh(),
      () => { server = [...server, note(String(10 + round))]; sync.refresh() }, // new Order + its invalidation
      () => mutate((items) => items.map((item) => ({ ...item, unread: false })), (items) => items.map((item) => ({ ...item, unread: false }))),
      () => mutate((items) => items.filter(({ id }) => id !== '1'), (items) => items.filter(({ id }) => id !== '1')),
      () => mutate((items) => items, (items) => items, true),
    ]
    for (let step = 0; step < 6; step += 1) actions[Math.floor(rand() * actions.length)]()
    // Complete responses in random order until every change has settled (its follow-up read included).
    let settled = false
    Promise.all(changes).then(() => { settled = true })
    for (let guard = 0; guard < 1_000 && (!settled || pending.length); guard += 1) {
      if (pending.length) pending.splice(Math.floor(rand() * pending.length), 1)[0]()
      await flush()
    }
    assert.ok(settled && pending.length === 0, `round ${round} drained`)
    assert.deepEqual(state, server, `round ${round}`)
  }
})

test('timer races: close + online, stop + expiring timer, constructor failure + online never double-connect', async () => {
  const net = network()
  const { realtime } = client({ net, random: () => 1 })
  realtime.start(); mock.timers.tick(0)
  sockets[0].drop(1006); sockets[0].drop(1006); net.fire('online'); sockets[0].drop(1006)
  mock.timers.tick(60_000)
  assert.equal(sockets.length, 2, 'repeated closes and an online event yield one reconnect')
  sockets[1].drop(1006)
  mock.timers.tick(999)
  realtime.stop()
  mock.timers.tick(1)
  assert.equal(sockets.length, 2, 'stop beats a timer that was about to fire')

  sockets = []
  let attempts = 0
  class Flaky { constructor(url) { attempts += 1; if (attempts < 3) throw new Error('blocked'); return new FakeSocket(url) } }
  const flakyNet = network()
  const flaky = client({ net: flakyNet, WebSocketImpl: Flaky, random: () => 1 })
  flaky.realtime.start(); mock.timers.tick(0)
  flakyNet.fire('online'); flakyNet.fire('online')
  mock.timers.tick(0)
  assert.equal(attempts, 2, 'online events collapse onto one pending attempt')
  mock.timers.tick(60_000)
  assert.equal(attempts, 3)
  assert.equal(sockets.length, 1)
  flaky.realtime.stop()
})

test('the client never sends: no send call exists in the frontend realtime code', async () => {
  const code = await source('src/api/realtime.js')
  assert.doesNotMatch(code, /\.send\(/)
  let sent = 0
  class Watched extends FakeSocket { send() { sent += 1 } }
  const { realtime } = client({ WebSocketImpl: Watched })
  realtime.start(); mock.timers.tick(0); sockets[0].open(); sockets[0].message(NEW_ORDER); sockets[0].drop(1006)
  mock.timers.tick(60_000); sockets.at(-1).open(); await flush()
  assert.equal(sent, 0)
  realtime.stop()
})

test('the realtime scope is one event and one Admin owner; no storefront or extra domains', async () => {
  const { readdir } = await import('node:fs/promises')
  const roots = ['src/', 'server/']
  const hits = []
  for (const root of roots) {
    for (const file of await readdir(new URL(`../../${root}`, import.meta.url), { recursive: true })) {
      // Tests and drills are verification clients, not product realtime.
      if (!/\.(jsx?|mjs)$/.test(file) || /(?:tests|drills)[\\/]/.test(file)) continue
      const text = await source(`${root}${file}`)
      if (/new WebSocket|WebSocketServer|notification\.new_order|publishNewOrderNotification/.test(text)) hits.push(`${root}${file}`.replaceAll('\\', '/'))
      assert.doesNotMatch(text, /'(?:stock|order|revenue|email|payment|product|transaction)\.(?:updated|changed|sent|failed)'/, file)
    }
  }
  assert.deepEqual(hits.sort(), ['server/app.js', 'server/realtime/adminRealtime.js', 'src/api/realtime.js'])
})

test('a hidden tab holds no socket (no server session checks), and showing it reconnects and refetches', async () => {
  const page = { ...network(), visibilityState: 'visible' }
  const calls = { refresh: 0 }
  const realtime = createAdminRealtime({
    url: 'ws://admin.test/api/v1/admin/realtime', onInvalidate: async () => { calls.refresh += 1 },
    WebSocketImpl: FakeSocket, network: network(), page, random: () => 1,
  })
  realtime.start(); mock.timers.tick(0)
  sockets[0].open(); await flush()
  assert.equal(calls.refresh, 1)
  page.visibilityState = 'hidden'; page.fire('visibilitychange')
  assert.equal(sockets[0].closedWith, 1000, 'hiding closes the socket')
  mock.timers.tick(120_000)
  assert.equal(sockets.length, 1, 'nothing reconnects while hidden')
  page.visibilityState = 'visible'; page.fire('visibilitychange')
  mock.timers.tick(0)
  assert.equal(live().length, 1, 'showing the tab opens one new socket')
  sockets[1].open(); await flush()
  assert.equal(calls.refresh, 2, 'the reconnect refetches what was missed while hidden')
  realtime.stop()
  assert.equal(page.listeners.size, 0)
})
