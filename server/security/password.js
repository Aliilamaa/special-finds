import { randomBytes, scrypt as nodeScrypt, scryptSync, timingSafeEqual } from 'node:crypto'
import { promisify } from 'node:util'

const scrypt = promisify(nodeScrypt)
const PARAMETERS = Object.freeze({ N: 2 ** 17, r: 8, p: 1, keylen: 64, maxmem: 256 * 1024 * 1024 })
const PREFIX = `scrypt$N=${PARAMETERS.N},r=${PARAMETERS.r},p=${PARAMETERS.p},keylen=${PARAMETERS.keylen}`

function encode(salt, hash) {
  return `${PREFIX}$${salt.toString('base64url')}$${hash.toString('base64url')}`
}

function parse(storedHash) {
  if (typeof storedHash !== 'string') return null
  const parts = storedHash.split('$')
  if (parts.length !== 4 || `${parts[0]}$${parts[1]}` !== PREFIX) return null
  if (!/^[A-Za-z0-9_-]{22}$/.test(parts[2]) || !/^[A-Za-z0-9_-]{86}$/.test(parts[3])) return null
  const salt = Buffer.from(parts[2], 'base64url')
  const hash = Buffer.from(parts[3], 'base64url')
  return salt.length === 16 && hash.length === PARAMETERS.keylen ? { salt, hash } : null
}

export async function hashPassword(password) {
  const salt = randomBytes(16)
  const hash = await scrypt(password, salt, PARAMETERS.keylen, PARAMETERS)
  return encode(salt, hash)
}

export async function verifyPassword(password, storedHash) {
  const parsed = parse(storedHash)
  if (!parsed || typeof password !== 'string') return false
  const candidate = await scrypt(password, parsed.salt, PARAMETERS.keylen, PARAMETERS)
  return timingSafeEqual(candidate, parsed.hash)
}

const dummySalt = Buffer.alloc(16, 0xa5)
export const DUMMY_PASSWORD_HASH = encode(
  dummySalt,
  scryptSync('not-a-real-admin-password', dummySalt, PARAMETERS.keylen, PARAMETERS),
)
