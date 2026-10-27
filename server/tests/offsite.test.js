import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { GetObjectCommand, HeadObjectCommand, ListObjectsV2Command, PutObjectCommand } from '@aws-sdk/client-s3'
import { spawnSync } from 'node:child_process'
import { copyMedia, describeR2Error, offsitePrefix, offsiteSetting, uploadBackup, verifyLatest } from '../recovery/offsite.js'

// D28 off-site copies: an in-memory R2 that enforces what the code relies on (If-None-Match, the SHA-256 check,
// read-back, paginated listing). `corrupt` makes the next stored copy differ; `failGet` simulates an unreadable key.
const sha = (bytes, encoding = 'hex') => createHash('sha256').update(bytes).digest(encoding)
const fail = (status, name) => Object.assign(new Error(name), { name, $metadata: { httpStatusCode: status } })
function fakeR2({ pageSize = 1000 } = {}) {
  const objects = new Map()
  const state = { corrupt: false, failGet: new Set(), puts: [], lists: 0 }
  return {
    objects, state,
    async send(command) {
      const input = command.input
      if (command instanceof HeadObjectCommand) {
        if (!objects.has(input.Key)) throw fail(404, 'NotFound')
        return { ContentLength: objects.get(input.Key).length }
      }
      if (command instanceof GetObjectCommand) {
        if (!objects.has(input.Key) || state.failGet.has(input.Key)) throw fail(404, 'NoSuchKey')
        const body = objects.get(input.Key)
        return { Body: { transformToByteArray: async () => new Uint8Array(body) } }
      }
      if (command instanceof PutObjectCommand) {
        if (input.IfNoneMatch === '*' && objects.has(input.Key)) throw fail(412, 'PreconditionFailed')
        const body = Buffer.from(input.Body)
        if (input.ChecksumSHA256 && input.ChecksumSHA256 !== sha(body, 'base64')) throw fail(400, 'BadDigest')
        objects.set(input.Key, state.corrupt ? Buffer.concat([body, Buffer.from('x')]) : body)
        state.corrupt = false
        state.puts.push(input.Key)
        return {}
      }
      if (command instanceof ListObjectsV2Command) {
        state.lists += 1
        const keys = [...objects.keys()].sort().filter((key) => key.startsWith(input.Prefix ?? '') && (!input.StartAfter || key > input.StartAfter))
        const start = input.ContinuationToken ? Number(input.ContinuationToken) : 0
        const page = keys.slice(start, start + pageSize)
        const more = start + pageSize < keys.length
        return { Contents: page.map((Key) => ({ Key, Size: objects.get(Key).length })), IsTruncated: more, NextContinuationToken: more ? String(start + pageSize) : undefined }
      }
      throw new Error(`unexpected ${command.constructor.name}`)
    },
  }
}

async function localBackup(dir, { environment = 'production', createdAt = '2026-10-26T23:15:04.123Z', media = [] } = {}) {
  const name = `special-finds-${createdAt.replace(/[:.]/g, '-')}`
  const archive = Buffer.from(`age-encryption.org/v1 ${name}`)
  await writeFile(path.join(dir, `${name}.dump.age`), archive)
  const manifest = { format: 1, createdAt, environment, media, archive: { file: `${name}.dump.age`, sha256: sha(archive), bytes: archive.length } }
  const manifestFile = path.join(dir, `${name}.manifest.json`)
  await writeFile(manifestFile, JSON.stringify(manifest))
  return { name, manifestFile, archive }
}

async function withDir(callback) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'sf-offsite-'))
  try { return await callback(dir) } finally { await rm(dir, { recursive: true, force: true }) }
}

test('upload: archive then manifest under db/ (staging under staging/), read back, never replacing an object', async () => withDir(async (dir) => {
  const r2 = fakeR2()
  const { name, manifestFile, archive } = await localBackup(dir)
  const result = await uploadBackup({ client: r2, bucket: 'b', environment: 'production', manifestFile })
  assert.deepEqual(r2.state.puts, [`db/${name}.dump.age`, `db/${name}.manifest.json`], 'manifest last: its presence means a complete backup')
  assert.equal(sha(r2.objects.get(result.archiveKey)), sha(archive))
  await assert.rejects(uploadBackup({ client: r2, bucket: 'b', environment: 'production', manifestFile }), /already exists; nothing was replaced|already exists in b; nothing was replaced/)
  assert.equal(r2.state.puts.length, 2, 'the second upload wrote nothing')

  const staging = await localBackup(dir, { environment: 'staging', createdAt: '2026-10-26T23:16:00.000Z' })
  assert.equal((await uploadBackup({ client: r2, bucket: 'b', environment: 'staging', manifestFile: staging.manifestFile })).archiveKey, `staging/db/${staging.name}.dump.age`)
  assert.equal(offsitePrefix('production'), '')
  assert.throws(() => offsitePrefix('prod'), /production or staging/)
}))

test('upload refuses a mismatched environment, a tampered archive and a stored copy that differs', async () => withDir(async (dir) => {
  const r2 = fakeR2()
  const staging = await localBackup(dir, { environment: 'staging' })
  await assert.rejects(uploadBackup({ client: r2, bucket: 'b', environment: 'production', manifestFile: staging.manifestFile }), /marked staging, not production/)
  const tampered = await localBackup(dir, { createdAt: '2026-10-25T01:00:00.000Z' })
  await writeFile(path.join(dir, `${tampered.name}.dump.age`), 'not the archive')
  await assert.rejects(uploadBackup({ client: r2, bucket: 'b', environment: 'production', manifestFile: tampered.manifestFile }), /does not match its manifest/)
  assert.equal(r2.state.puts.length, 0)
  const good = await localBackup(dir, { createdAt: '2026-10-24T01:00:00.000Z' })
  r2.state.corrupt = true
  await assert.rejects(uploadBackup({ client: r2, bucket: 'b', environment: 'production', manifestFile: good.manifestFile }), /stored copy does not match/)
  assert.ok(!r2.state.puts.includes(`db/${good.name}.manifest.json`), 'no manifest after a bad archive copy')
}))

test('media: copies what is missing, skips what is there, and reports unreadable or wrong-size objects', async () => {
  const source = fakeR2()
  const offsiteR2 = fakeR2()
  source.objects.set('products/a.webp', Buffer.from('aaaa'))
  source.objects.set('products/b.webp', Buffer.from('bbbb'))
  source.objects.set('products/short.webp', Buffer.from('s'))
  offsiteR2.objects.set('media/products/b.webp', Buffer.from('bbbb'))
  const media = [{ key: 'products/a.webp', bytes: 4, type: 'image/webp' }, { key: 'products/b.webp', bytes: 4 }, { key: 'products/short.webp', bytes: 9 }, { key: 'products/gone.webp', bytes: 1 }]
  const report = await copyMedia({ source, sourceBucket: 'media', client: offsiteR2, bucket: 'b', environment: 'production', media })
  assert.deepEqual(report, { copied: 1, present: 1, unavailable: ['products/short.webp', 'products/gone.webp'] })
  assert.equal(offsiteR2.objects.get('media/products/a.webp').toString(), 'aaaa')
  assert.deepEqual(await copyMedia({ source, sourceBucket: 'media', client: offsiteR2, bucket: 'b', environment: 'production', media: [] }), { copied: 0, present: 0, unavailable: [] })
})

test('verify: the newest backup must be fresh and intact; staging is separate; the bucket must stay under the alert size', async () => withDir(async (dir) => {
  const r2 = fakeR2({ pageSize: 2 })
  const now = new Date('2026-10-27T10:00:00.000Z')
  assert.match((await verifyLatest({ client: r2, bucket: 'b', environment: 'production', now })).problems.join(), /No production backup in the last 7 days/)

  for (const createdAt of ['2026-10-25T23:15:00.000Z', '2026-10-26T23:15:00.000Z']) {
    const backup = await localBackup(dir, { createdAt })
    await uploadBackup({ client: r2, bucket: 'b', environment: 'production', manifestFile: backup.manifestFile })
  }
  r2.objects.set('db/special-finds-2026-10-01T00-00-00-000Z.manifest.json', Buffer.from('{}')) // older than 7 days: never read
  const fresh = await verifyLatest({ client: r2, bucket: 'b', environment: 'production', now })
  assert.deepEqual(fresh.problems, [])
  assert.equal(fresh.latest.createdAt, '2026-10-26T23:15:00.000Z')
  assert.equal(fresh.latest.ageHours, 10.8)
  assert.equal(fresh.usage.objects, 5)

  assert.match((await verifyLatest({ client: r2, bucket: 'b', environment: 'production', now: new Date('2026-10-28T02:00:00.000Z') })).problems.join(), /26\.8 h old \(limit 26 h\)/)
  assert.match((await verifyLatest({ client: r2, bucket: 'b', environment: 'staging', now })).problems.join(), /No staging backup/)
  assert.match((await verifyLatest({ client: r2, bucket: 'b', environment: 'production', now, storageAlertBytes: 10 })).problems.join(), /past 80% of R2's free 10 GB/)

  r2.objects.set('db/special-finds-2026-10-26T23-15-00-000Z.dump.age', Buffer.from('tampered'))
  assert.match((await verifyLatest({ client: r2, bucket: 'b', environment: 'production', now })).problems.join(), /does not match its manifest/)
  r2.state.failGet.add('db/special-finds-2026-10-26T23-15-00-000Z.dump.age')
  assert.match((await verifyLatest({ client: r2, bucket: 'b', environment: 'production', now })).problems.join(), /is missing/)
}))

test('settings are checked before any request; a bad one is named with its problem, never echoed', () => {
  const key = '0123456789abcdef0123456789abcdef'
  const secret = `${key}${key}`
  assert.equal(offsiteSetting({ K: ` ${key}\n` }, 'K', 'keyId'), key, 'surrounding whitespace is trimmed')
  assert.equal(offsiteSetting({ B: 'special-finds-backups' }, 'B', 'bucket'), 'special-finds-backups')
  for (const [value, shape, message] of [
    [`OFFSITE_R2_ACCESS_KEY_ID=${key}`, 'keyId', /must be a 32-character lowercase hex R2 access key ID\. Set only the value, without "NAME="\./],
    [`"${secret}"`, 'secret', /64-character lowercase hex R2 secret access key\. Remove the surrounding quotes\./],
    [`${key} extra`, 'keyId', /It contains spaces\./],
    [secret, 'keyId', /32-character lowercase hex R2 access key ID\.$/],
    ['PRODUCTION_OFFSITE_R2_BUCKET=special-finds-backups', 'bucket', /must be an R2 bucket name\. Set only the value/],
    ['C9D5ADC4B36897DE692B3CDC3192A540', 'account', /32-character lowercase hex Cloudflare account ID/],
  ]) {
    assert.throws(() => offsiteSetting({ X: value }, 'X', shape), (error) => message.test(error.message) && !error.message.includes(key) && !error.message.includes('special-finds-backups'), value.slice(0, 12))
  }
  assert.throws(() => offsiteSetting({}, 'X', 'keyId'), /X is required/)
})

test('an R2 failure names the request, the status or network code and the likely cause', async () => withDir(async (dir) => {
  const status = (code) => Object.assign(new Error('UnknownError'), { name: 'Unknown', $metadata: { httpStatusCode: code } })
  assert.match(describeR2Error(status(403), 'HEAD b/k').message, /^R2 refused HEAD b\/k: HTTP 403 \(the key ID, secret or bucket is wrong/)
  assert.match(describeR2Error(status(400), 'HEAD b/k').message, /HTTP 400 \(the access key ID is malformed/)
  assert.match(describeR2Error(Object.assign(new Error('x'), { name: 'NoSuchBucket', $metadata: { httpStatusCode: 404 } }), 'PUT b/k').message, /HTTP 404 NoSuchBucket \(the bucket or object does not exist\)/)
  assert.match(describeR2Error(Object.assign(new Error('x'), { code: 'EPROTO' }), 'HEAD b/k').message, /could not be reached for HEAD b\/k \(EPROTO\): check R2_ACCOUNT_ID/)
  const plain = new TypeError('bug')
  assert.equal(describeR2Error(plain, 'x'), plain, 'anything else passes through unchanged')

  const refused = { async send() { throw status(403) } }
  const { manifestFile } = await localBackup(dir)
  await assert.rejects(uploadBackup({ client: refused, bucket: 'special-finds-backups', environment: 'production', manifestFile }), /R2 refused HEAD special-finds-backups\/db\/special-finds-.*manifest\.json: HTTP 403/)
}))

test('the CLI reports a pasted NAME= prefix before contacting R2, without printing the value', async () => withDir(async (dir) => {
  const { manifestFile } = await localBackup(dir)
  const key = 'fedcba9876543210fedcba9876543210'
  const run = spawnSync(process.execPath, ['server/scripts/recovery.js', 'offsite-upload', '--manifest', manifestFile], {
    encoding: 'utf8',
    env: { PATH: process.env.PATH, SYSTEMROOT: process.env.SYSTEMROOT, OFFSITE_ENVIRONMENT: 'production', R2_ACCOUNT_ID: 'c9d5adc4b36897de692b3cdc3192a540', OFFSITE_R2_BUCKET: 'special-finds-backups', OFFSITE_R2_ACCESS_KEY_ID: `OFFSITE_R2_ACCESS_KEY_ID=${key}`, OFFSITE_R2_SECRET_ACCESS_KEY: `${key}${key}` },
  })
  assert.equal(run.status, 1)
  assert.match(run.stderr, /OFFSITE_R2_ACCESS_KEY_ID must be a 32-character lowercase hex R2 access key ID\. Set only the value, without "NAME="\./)
  assert.doesNotMatch(`${run.stdout}${run.stderr}`, new RegExp(key))
}))
