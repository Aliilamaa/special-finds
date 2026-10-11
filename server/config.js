import { NODE_ENVIRONMENTS } from '../shared/vocabulary.js'
import { normalizeEmailAddress } from '../shared/email.js'
import path from 'node:path'

export class ConfigError extends Error {
  constructor(message) {
    super(message)
    this.name = 'ConfigError'
  }
}

function required(env, name) {
  const value = env[name]?.trim()
  if (!value) throw new ConfigError(`${name} is required.`)
  return value
}

function parseInteger(value, name, fallback, { min, max }) {
  if (value == null || value === '') return fallback
  if (!/^\d+$/.test(value)) throw new ConfigError(`${name} must be a whole number from ${min} to ${max}.`)
  const parsed = Number(value)
  if (parsed < min || parsed > max) throw new ConfigError(`${name} must be a whole number from ${min} to ${max}.`)
  return parsed
}

function parseUrl(value, name, protocols) {
  let url
  try {
    url = new URL(value)
  } catch {
    throw new ConfigError(`${name} must be a valid URL.`)
  }
  if (!protocols.includes(url.protocol)) throw new ConfigError(`${name} must use ${protocols.join(' or ')}.`)
  return url
}

function databaseName(url) {
  return decodeURIComponent(url.pathname.replace(/^\//, ''))
}

function databaseTarget(url) {
  return `${url.protocol}//${url.hostname}:${url.port || '5432'}/${databaseName(url)}`
}

function oneOf(env, name, allowed, fallback, { requiredInProduction, nodeEnv }) {
  const value = env[name]?.trim()
  if (!value && requiredInProduction && nodeEnv === 'production') throw new ConfigError(`${name} must be set explicitly in production (${allowed.join(' or ')}).`)
  const chosen = value || fallback
  if (!allowed.includes(chosen)) throw new ConfigError(`${name} must be one of: ${allowed.join(', ')}.`)
  return chosen
}

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]'])
const VERIFIED_TLS = new Set(['require', 'verify-ca', 'verify-full'])

// Production must point at its own database, over verified TLS unless it is on this machine.
function checkProductionDatabase(url) {
  if (/_(?:test|dev)$/.test(databaseName(url))) throw new ConfigError('DATABASE_URL must not target a development or test database in production.')
  if (!LOOPBACK.has(url.hostname) && !VERIFIED_TLS.has(url.searchParams.get('sslmode'))) {
    throw new ConfigError('DATABASE_URL must use sslmode=verify-full (or require/verify-ca) for a remote database in production.')
  }
}

// Server-only secrets never leave this module as enumerable data, so they cannot be logged or serialised by accident.
function withSecret(object, name, value) {
  return Object.freeze(Object.defineProperty(object, name, { value, enumerable: false }))
}

function withSecrets(object, values) {
  for (const [name, value] of Object.entries(values)) Object.defineProperty(object, name, { value, enumerable: false })
  return Object.freeze(object)
}

function emailConfig(env, nodeEnv) {
  const delivery = oneOf(env, 'EMAIL_DELIVERY', ['disabled', 'resend'], 'disabled', { requiredInProduction: true, nodeEnv })
  if (delivery === 'disabled') return Object.freeze({ delivery })
  const apiKey = env.RESEND_API_KEY?.trim()
  if (!apiKey || !/^re_[A-Za-z0-9_]{8,200}$/.test(apiKey)) throw new ConfigError('RESEND_API_KEY must be a Resend API key (re_...) when EMAIL_DELIVERY=resend.')
  const fromEmail = normalizeEmailAddress(env.RESEND_FROM_EMAIL ?? '')
  if (!fromEmail) throw new ConfigError('RESEND_FROM_EMAIL must be a valid sender address on a Resend-verified domain.')
  const fromName = env.RESEND_FROM_NAME?.trim() || 'Special Finds'
  // Kept out of the From header's quoting rules entirely: letters, digits, spaces and . & ' - only.
  if (!/^[\p{L}\p{N} .&'-]{1,64}$/u.test(fromName)) throw new ConfigError("RESEND_FROM_NAME must be 1-64 letters, digits, spaces or . & ' -.")
  return withSecret({ delivery, fromEmail, fromName, from: `${fromName} <${fromEmail}>` }, 'resendApiKey', apiKey)
}

function mediaBaseUrl(value = '/media') {
  const normalized = value.trim().replace(/\/$/, '')
  if (!/^\/[A-Za-z0-9/_-]+$/.test(normalized) || normalized.includes('//') || normalized.includes('..')) {
    throw new ConfigError('MEDIA_BASE_URL must be a safe absolute URL path such as /media.')
  }
  return normalized
}

function r2Config(env) {
  const accountId = required(env, 'R2_ACCOUNT_ID')
  if (!/^[a-f0-9]{32}$/i.test(accountId)) throw new ConfigError('R2_ACCOUNT_ID must be a 32-character Cloudflare account ID.')
  const accessKeyId = required(env, 'R2_ACCESS_KEY_ID')
  if (!/^[A-Za-z0-9_-]{16,128}$/.test(accessKeyId)) throw new ConfigError('R2_ACCESS_KEY_ID must be a valid server-side access key ID.')
  const secretAccessKey = required(env, 'R2_SECRET_ACCESS_KEY')
  if (/\s/.test(secretAccessKey) || secretAccessKey.length < 16 || secretAccessKey.length > 256) {
    throw new ConfigError('R2_SECRET_ACCESS_KEY must be a valid server-side secret.')
  }
  const bucketName = required(env, 'R2_BUCKET_NAME')
  if (!/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(bucketName) || bucketName.includes('..')) {
    throw new ConfigError('R2_BUCKET_NAME must be a valid bucket name.')
  }
  const publicUrl = parseUrl(required(env, 'R2_PUBLIC_BASE_URL'), 'R2_PUBLIC_BASE_URL', ['https:'])
  if (publicUrl.username || publicUrl.password || publicUrl.search || publicUrl.hash) {
    throw new ConfigError('R2_PUBLIC_BASE_URL must not contain credentials, a query, or a fragment.')
  }
  const publicBaseUrl = publicUrl.href.replace(/\/$/, '')
  return withSecrets({ accountId, bucketName, publicBaseUrl }, { accessKeyId, secretAccessKey })
}

export function loadConfig(env = process.env) {
  const nodeEnv = env.NODE_ENV?.trim() || 'development'
  if (!NODE_ENVIRONMENTS.includes(nodeEnv)) {
    throw new ConfigError(`NODE_ENV must be one of: ${NODE_ENVIRONMENTS.join(', ')}.`)
  }

  const appOriginUrl = parseUrl(required(env, 'APP_ORIGIN'), 'APP_ORIGIN', ['http:', 'https:'])
  if (appOriginUrl.pathname !== '/' || appOriginUrl.search || appOriginUrl.hash || appOriginUrl.username || appOriginUrl.password) {
    throw new ConfigError('APP_ORIGIN must contain only the origin, without credentials, a path, query, or fragment.')
  }
  if (nodeEnv === 'production' && appOriginUrl.protocol !== 'https:') {
    throw new ConfigError('APP_ORIGIN must use https in production.')
  }

  const developmentDatabaseUrl = parseUrl(required(env, 'DATABASE_URL'), 'DATABASE_URL', ['postgres:', 'postgresql:'])
  const testValue = env.TEST_DATABASE_URL?.trim()
  let testDatabaseUrl = null

  if (nodeEnv === 'test') {
    testDatabaseUrl = parseUrl(required(env, 'TEST_DATABASE_URL'), 'TEST_DATABASE_URL', ['postgres:', 'postgresql:'])
    if (databaseTarget(testDatabaseUrl) === databaseTarget(developmentDatabaseUrl)) {
      throw new ConfigError('TEST_DATABASE_URL must target a different database from DATABASE_URL.')
    }
    if (!databaseName(testDatabaseUrl).endsWith('_test')) {
      throw new ConfigError('TEST_DATABASE_URL must target a database whose name ends in _test.')
    }
  } else if (testValue) {
    testDatabaseUrl = parseUrl(testValue, 'TEST_DATABASE_URL', ['postgres:', 'postgresql:'])
  }
  if (nodeEnv === 'production') checkProductionDatabase(developmentDatabaseUrl)

  const mediaStorage = oneOf(env, 'MEDIA_STORAGE', ['local', 'r2'], 'local', { requiredInProduction: true, nodeEnv })
  const mediaDir = env.MEDIA_DIR?.trim()
  if (nodeEnv === 'production' && mediaStorage === 'local' && (!mediaDir || !path.isAbsolute(mediaDir))) {
    throw new ConfigError('MEDIA_DIR must be an absolute path on persistent storage in production.')
  }
  const r2 = mediaStorage === 'r2' ? r2Config(env) : null
  // Reverse proxies in front of Node (Cloudflare, the host's load balancer) as a hop count, never "true",
  // so a client cannot choose its own rate-limit IP through X-Forwarded-For.
  if (nodeEnv === 'production' && !env.TRUST_PROXY?.trim()) {
    throw new ConfigError('TRUST_PROXY must be set explicitly in production (0 if Node faces clients directly).')
  }

  return Object.freeze({
    nodeEnv,
    port: parseInteger(env.PORT, 'PORT', 3000, { min: 1, max: 65535 }),
    appOrigin: appOriginUrl.origin,
    databaseUrl: (nodeEnv === 'test' ? testDatabaseUrl : developmentDatabaseUrl).href,
    developmentDatabaseUrl: developmentDatabaseUrl.href,
    testDatabaseUrl: testDatabaseUrl?.href ?? null,
    pgPoolMax: parseInteger(env.PG_POOL_MAX, 'PG_POOL_MAX', 10, { min: 1, max: 100 }),
    trustProxy: parseInteger(env.TRUST_PROXY?.trim(), 'TRUST_PROXY', 0, { min: 0, max: 5 }),
    mediaStorage,
    mediaDir: path.resolve(mediaDir || 'server/uploads'),
    mediaBaseUrl: mediaBaseUrl(env.MEDIA_BASE_URL),
    r2,
    email: emailConfig(env, nodeEnv),
  })
}

let config

export function getConfig() {
  config ??= loadConfig()
  return config
}
