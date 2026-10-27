import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { GetObjectCommand, HeadObjectCommand, ListObjectsV2Command, PutObjectCommand, S3Client } from '@aws-sdk/client-s3'
import { RecoveryError } from './recovery.js'

/**
 * Off-site copies in the locked R2 backup bucket (D28). Nothing here replaces or deletes an object: every write is
 * conditional (If-None-Match: *), carries a SHA-256 that R2 checks, and is read back; the bucket's retain-35-days
 * lock is the backstop. Production copies sit at the bucket root (db/, media/), staging copies under staging/.
 */
export const OFFSITE_PREFIXES = Object.freeze({ production: '', staging: 'staging/' })
// R2's free tier is 10 GB-month of storage; the daily check fails at 80% so there is time to act before any charge.
export const FREE_STORAGE_ALERT_BYTES = 8 * 1024 ** 3

const sha256 = (bytes, encoding = 'hex') => createHash('sha256').update(bytes).digest(encoding)
const statusOf = (error) => error?.$metadata?.httpStatusCode

export function createOffsiteClient({ accountId, accessKeyId, secretAccessKey }) {
  return new S3Client({ region: 'auto', endpoint: `https://${accountId}.r2.cloudflarestorage.com`, credentials: { accessKeyId, secretAccessKey } })
}

// What is wrong with a pasted setting, without echoing any of it.
function shapeHint(value) {
  if (/^[A-Z][A-Z0-9_]*=/.test(value)) return ' Set only the value, without "NAME=".'
  if (/^["']|["']$/.test(value)) return ' Remove the surrounding quotes.'
  if (/\s/.test(value)) return ' It contains spaces.'
  return ''
}

const SETTING_SHAPES = {
  account: [/^[0-9a-f]{32}$/, 'a 32-character lowercase hex Cloudflare account ID'],
  keyId: [/^[0-9a-f]{32}$/, 'a 32-character lowercase hex R2 access key ID'],
  secret: [/^[0-9a-f]{64}$/, 'a 64-character lowercase hex R2 secret access key'],
  bucket: [/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/, 'an R2 bucket name'],
}

/** Reads and checks one setting before any request; the error names the setting and the problem, never the value. */
export function offsiteSetting(env, name, shape) {
  const value = env[name]?.trim()
  if (!value) throw new RecoveryError(`${name} is required.`)
  const [pattern, description] = SETTING_SHAPES[shape]
  if (!pattern.test(value)) throw new RecoveryError(`${name} must be ${description}.${shapeHint(value)}`)
  return value
}

/** An R2 or network failure as one line: what was asked, the HTTP status or network code, and the likely cause. */
export function describeR2Error(error, action) {
  const status = statusOf(error)
  if (status) {
    const cause = status === 400 ? 'the access key ID is malformed or the request is invalid'
      : status === 403 ? 'the key ID, secret or bucket is wrong, or the token does not cover this bucket'
        : status === 404 ? 'the bucket or object does not exist'
          : status === 409 ? 'the object is locked or already exists'
            : 'see the HTTP status'
    return new RecoveryError(`R2 refused ${action}: HTTP ${status}${error.name && error.name !== 'Unknown' ? ` ${error.name}` : ''} (${cause}).`)
  }
  if (error?.code) return new RecoveryError(`R2 could not be reached for ${action} (${error.code}): check R2_ACCOUNT_ID.`)
  return error
}

export function offsitePrefix(environment) {
  if (!Object.hasOwn(OFFSITE_PREFIXES, environment)) throw new RecoveryError('The off-site environment must be production or staging.')
  return OFFSITE_PREFIXES[environment]
}

async function exists(client, bucket, key) {
  try {
    await client.send(new HeadObjectCommand({ Bucket: bucket, Key: key }))
    return true
  } catch (error) {
    if (statusOf(error) === 404) return false
    throw describeR2Error(error, `HEAD ${bucket}/${key}`)
  }
}

async function read(client, bucket, key) {
  try {
    const object = await client.send(new GetObjectCommand({ Bucket: bucket, Key: key }))
    return Buffer.from(await object.Body.transformToByteArray())
  } catch (error) {
    throw describeR2Error(error, `GET ${bucket}/${key}`)
  }
}

/** One new object, read back and compared; an existing key is refused, never replaced. */
async function putNew(client, bucket, key, bytes, contentType) {
  if (await exists(client, bucket, key)) throw new RecoveryError(`${key} already exists in ${bucket}; nothing was replaced.`)
  await client.send(new PutObjectCommand({ Bucket: bucket, Key: key, Body: bytes, IfNoneMatch: '*', ChecksumSHA256: sha256(bytes, 'base64'), ContentType: contentType }))
    .catch((error) => { throw describeR2Error(error, `PUT ${bucket}/${key}`) })
  const copy = await read(client, bucket, key)
  if (copy.length !== bytes.length || sha256(copy) !== sha256(bytes)) throw new RecoveryError(`${key}: the stored copy does not match the local file.`)
}

/**
 * Uploads one backup: the archive first, then its manifest, so a manifest off-site always means a complete backup.
 * The manifest's environment marker must match the target, so staging and production copies cannot mix.
 */
export async function uploadBackup({ client, bucket, environment, manifestFile }) {
  const prefix = offsitePrefix(environment)
  const manifestBytes = await readFile(manifestFile)
  const manifest = JSON.parse(manifestBytes)
  if (manifest.environment !== environment) throw new RecoveryError(`The backup is marked ${manifest.environment}, not ${environment}; nothing was uploaded.`)
  const archive = await readFile(path.join(path.dirname(manifestFile), manifest.archive.file))
  if (archive.length !== manifest.archive.bytes || sha256(archive) !== manifest.archive.sha256) throw new RecoveryError('The archive does not match its manifest; nothing was uploaded.')
  const archiveKey = `${prefix}db/${manifest.archive.file}`
  const manifestKey = `${prefix}db/${path.basename(manifestFile)}`
  if (await exists(client, bucket, manifestKey)) throw new RecoveryError(`${manifestKey} already exists in ${bucket}; nothing was replaced.`)
  await putNew(client, bucket, archiveKey, archive, 'application/octet-stream')
  await putNew(client, bucket, manifestKey, manifestBytes, 'application/json')
  return { archiveKey, manifestKey, bytes: archive.length + manifestBytes.length }
}

/** Copies each manifest media object missing off-site (same key under media/); never deletes or overwrites. */
export async function copyMedia({ source, sourceBucket, client, bucket, environment, media }) {
  const prefix = offsitePrefix(environment)
  const report = { copied: 0, present: 0, unavailable: [] }
  for (const { key, bytes, type } of media) {
    const target = `${prefix}media/${key}`
    try {
      if (await exists(client, bucket, target)) {
        report.present += 1
        continue
      }
      const body = await read(source, sourceBucket, key)
      if (body.length !== bytes) throw new Error('size')
      await putNew(client, bucket, target, body, type ?? 'application/octet-stream')
      report.copied += 1
    } catch {
      report.unavailable.push(key)
    }
  }
  return report
}

async function listAll(client, bucket, { prefix, startAfter } = {}) {
  const objects = []
  let token
  do {
    const page = await client.send(new ListObjectsV2Command({ Bucket: bucket, Prefix: prefix, StartAfter: token ? undefined : startAfter, ContinuationToken: token }))
      .catch((error) => { throw describeR2Error(error, `LIST ${bucket}/${prefix ?? ''}`) })
    objects.push(...(page.Contents ?? []))
    token = page.IsTruncated ? page.NextContinuationToken : undefined
  } while (token)
  return objects
}

const stamp = (date) => date.toISOString().replace(/[:.]/g, '-')

/**
 * The daily freshness check: the newest backup of the last 7 days must be at most `maxAgeHours` old and its archive
 * must match its manifest; the whole bucket must stay under 80% of R2's free storage. Returns the problems found.
 */
export async function verifyLatest({ client, bucket, environment, now = new Date(), maxAgeHours = 26, storageAlertBytes = FREE_STORAGE_ALERT_BYTES }) {
  const prefix = offsitePrefix(environment)
  const problems = []
  const recent = await listAll(client, bucket, { prefix: `${prefix}db/`, startAfter: `${prefix}db/special-finds-${stamp(new Date(now - 7 * 864e5))}` })
  const manifests = recent.map((object) => object.Key).filter((key) => key.endsWith('.manifest.json')).sort()
  let latest = null
  if (!manifests.length) problems.push(`No ${environment} backup in the last 7 days.`)
  else {
    const manifestKey = manifests.at(-1)
    const manifest = JSON.parse(await read(client, bucket, manifestKey))
    const ageHours = (now - new Date(manifest.createdAt)) / 36e5
    const archive = await read(client, bucket, `${prefix}db/${manifest.archive.file}`).catch(() => null)
    latest = { manifestKey, createdAt: manifest.createdAt, ageHours: Number(ageHours.toFixed(1)), archiveBytes: archive?.length ?? null }
    if (ageHours > maxAgeHours) problems.push(`The newest ${environment} backup is ${latest.ageHours} h old (limit ${maxAgeHours} h).`)
    if (manifest.environment !== environment) problems.push(`${manifestKey} is marked ${manifest.environment}.`)
    if (!archive) problems.push(`${manifest.archive.file} is missing.`)
    else if (archive.length !== manifest.archive.bytes || sha256(archive) !== manifest.archive.sha256) problems.push(`${manifest.archive.file} does not match its manifest.`)
  }
  const everything = await listAll(client, bucket)
  const usage = { objects: everything.length, bytes: everything.reduce((sum, object) => sum + (object.Size ?? 0), 0) }
  if (usage.bytes > storageAlertBytes) problems.push(`The backup bucket holds ${(usage.bytes / 1024 ** 3).toFixed(2)} GB, past 80% of R2's free 10 GB.`)
  return { latest, usage, problems }
}
