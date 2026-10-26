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
    throw error
  }
}

async function read(client, bucket, key) {
  const object = await client.send(new GetObjectCommand({ Bucket: bucket, Key: key }))
  return Buffer.from(await object.Body.transformToByteArray())
}

/** One new object, read back and compared; an existing key is refused, never replaced. */
async function putNew(client, bucket, key, bytes, contentType) {
  if (await exists(client, bucket, key)) throw new RecoveryError(`${key} already exists in ${bucket}; nothing was replaced.`)
  await client.send(new PutObjectCommand({ Bucket: bucket, Key: key, Body: bytes, IfNoneMatch: '*', ChecksumSHA256: sha256(bytes, 'base64'), ContentType: contentType }))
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
