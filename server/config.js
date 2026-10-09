import { NODE_ENVIRONMENTS } from '../shared/vocabulary.js'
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

function mediaBaseUrl(value = '/media') {
  const normalized = value.trim().replace(/\/$/, '')
  if (!/^\/[A-Za-z0-9/_-]+$/.test(normalized) || normalized.includes('//') || normalized.includes('..')) {
    throw new ConfigError('MEDIA_BASE_URL must be a safe absolute URL path such as /media.')
  }
  return normalized
}

export function loadConfig(env = process.env) {
  const nodeEnv = env.NODE_ENV?.trim() || 'development'
  if (!NODE_ENVIRONMENTS.includes(nodeEnv)) {
    throw new ConfigError(`NODE_ENV must be one of: ${NODE_ENVIRONMENTS.join(', ')}.`)
  }

  const appOriginUrl = parseUrl(required(env, 'APP_ORIGIN'), 'APP_ORIGIN', ['http:', 'https:'])
  if (appOriginUrl.pathname !== '/' || appOriginUrl.search || appOriginUrl.hash) {
    throw new ConfigError('APP_ORIGIN must contain only the origin, without a path, query, or fragment.')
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

  return Object.freeze({
    nodeEnv,
    port: parseInteger(env.PORT, 'PORT', 3000, { min: 1, max: 65535 }),
    appOrigin: appOriginUrl.origin,
    databaseUrl: (nodeEnv === 'test' ? testDatabaseUrl : developmentDatabaseUrl).href,
    developmentDatabaseUrl: developmentDatabaseUrl.href,
    testDatabaseUrl: testDatabaseUrl?.href ?? null,
    pgPoolMax: parseInteger(env.PG_POOL_MAX, 'PG_POOL_MAX', 10, { min: 1, max: 100 }),
    mediaDir: path.resolve(env.MEDIA_DIR?.trim() || 'server/uploads'),
    mediaBaseUrl: mediaBaseUrl(env.MEDIA_BASE_URL),
  })
}

let config

export function getConfig() {
  config ??= loadConfig()
  return config
}
