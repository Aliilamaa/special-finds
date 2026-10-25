import assert from 'node:assert/strict'
import { test } from 'node:test'
import express from 'express'
import { createApp } from '../app.js'
import { createLoginRateLimiter } from '../rate-limit/login.js'
import { createAuthRouter } from '../routes/auth.js'
import {
  clearSessionCookie,
  createSessionToken,
  hashSessionToken,
  sessionCookie,
  setSessionCookie,
} from '../security/session.js'

function responseHeaders() {
  const headers = new Map()
  return { headers, response: { setHeader(name, value) { headers.set(name, value) } } }
}

test('production and development cookies keep their required security attributes', () => {
  const production = sessionCookie({ nodeEnv: 'production' })
  const development = sessionCookie({ nodeEnv: 'development' })
  assert.deepEqual(production, { name: '__Host-sf_admin', secure: true })
  assert.deepEqual(development, { name: 'sf_admin', secure: false })

  const set = responseHeaders()
  setSessionCookie(set.response, production, 'token')
  assert.equal(
    set.headers.get('Set-Cookie'),
    '__Host-sf_admin=token; Path=/; HttpOnly; SameSite=Strict; Max-Age=21600; Secure', // 6 h, the session's absolute limit
  )
  assert.doesNotMatch(set.headers.get('Set-Cookie'), /Domain=/i)

  const cleared = responseHeaders()
  clearSessionCookie(cleared.response, production)
  assert.match(cleared.headers.get('Set-Cookie'), /^__Host-sf_admin=;/)
  assert.match(cleared.headers.get('Set-Cookie'), /Path=\/; HttpOnly; SameSite=Strict; Max-Age=0;/)
  assert.match(cleared.headers.get('Set-Cookie'), /; Secure$/)
})

test('session tokens use 32 random bytes and malformed tokens fail closed', () => {
  const first = createSessionToken()
  const second = createSessionToken()
  assert.match(first, /^[A-Za-z0-9_-]{43}$/)
  assert.notEqual(first, second)
  assert.equal(hashSessionToken(first).length, 32)
  for (const malformed of ['', 'short', '%'.repeat(43), 'a'.repeat(10_000), null]) {
    assert.equal(hashSessionToken(malformed), null)
  }
})

test('login limiter stays bounded under arbitrary unexpired keys', () => {
  const limiter = createLoginRateLimiter({ limit: 1, windowMs: 60_000, maxEntries: 3 })
  assert.equal(limiter.consume('one'), 0)
  assert.equal(limiter.consume('two'), 0)
  assert.equal(limiter.consume('three'), 0)
  assert.ok(limiter.consume('three') > 0)
  assert.equal(limiter.consume('four'), 0)
  assert.equal(limiter.consume('one'), 0)
  assert.throws(() => createLoginRateLimiter({ maxEntries: 0 }), /positive integer/)
})

test('login rate limiting keys accounts by normalized username', async () => {
  const keys = []
  const app = express()
  app.use(express.json())
  app.use(createAuthRouter({
    authService: { async login() { throw new Error('should not reach authentication') } },
    cookie: sessionCookie({ nodeEnv: 'test' }),
    rateLimiter: {
      consume(key) {
        keys.push(key)
        return key.startsWith('account:') ? 60 : 0
      },
      reset() {},
      reportable() { return false },
    },
  }))
  const server = await new Promise((resolve, reject) => {
    const listening = app.listen(0, '127.0.0.1', () => resolve(listening))
    listening.once('error', reject)
  })
  try {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: ' Khadija_Admin ', password: 'irrelevant' }),
    })
    assert.equal(response.status, 429)
    assert.ok(keys.some((key) => key.startsWith('ip:')))
    assert.ok(keys.includes('account:khadija_admin'))
  } finally {
    await new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())))
  }
})

test('production rejects missing/null origins and returns generic internal errors with security headers', async () => {
  const logs = []
  const app = createApp({
    db: { async query() { throw new Error('synthetic database failure with SELECT secret') } },
    config: { nodeEnv: 'production', appOrigin: 'https://admin.example.com' },
    logger: { error(entry) { logs.push(entry) } },
  })
  const server = await new Promise((resolve, reject) => {
    const listening = app.listen(0, '127.0.0.1', () => resolve(listening))
    listening.once('error', reject)
  })
  const url = `http://127.0.0.1:${server.address().port}`
  try {
    for (const origin of [undefined, 'null', 'https://evil.example']) {
      const headers = { 'Content-Type': 'application/json' }
      if (origin !== undefined) headers.Origin = origin
      const response = await fetch(`${url}/api/v1/auth/logout`, { method: 'POST', headers, body: '{}' })
      assert.equal(response.status, 403)
    }
    assert.equal((await fetch(`${url}/api/v1/auth/logout`, {
      method: 'POST',
      headers: { Origin: 'https://admin.example.com', 'Content-Type': 'application/json' },
      body: '{}',
    })).status, 200)

    const failure = await fetch(`${url}/api/v1/auth/login`, {
      method: 'POST',
      headers: { Origin: 'https://admin.example.com', 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'not a real password' }),
    })
    assert.equal(failure.status, 500)
    assert.deepEqual(await failure.json(), {
      error: { code: 'internal_error', message: 'An unexpected error occurred.' },
    })
    assert.equal(failure.headers.get('x-content-type-options'), 'nosniff')
    assert.equal(failure.headers.get('referrer-policy'), 'no-referrer')
    assert.equal(failure.headers.get('x-frame-options'), 'DENY')
    assert.match(failure.headers.get('content-security-policy'), /default-src 'none'/)
    assert.equal(failure.headers.get('x-powered-by'), null)
    assert.equal(logs.length, 1)
    // R13 slice: the error's class and machine code, never its message.
    assert.deepEqual(Object.keys(logs[0]).sort(), ['code', 'errorClass', 'errorCode', 'requestId', 'status'])
    assert.doesNotMatch(JSON.stringify(logs[0]), /not a real password|admin/)
  } finally {
    await new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())))
  }
})
