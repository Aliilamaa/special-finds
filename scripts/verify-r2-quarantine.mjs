import {
  DeleteObjectCommand,
  GetObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3'
import { randomUUID } from 'node:crypto'

const accountId = process.env.R2_ACCOUNT_ID
const bucket = process.env.R2_STAGING_BUCKET_NAME
const accessKeyId = process.env.R2_STAGING_ACCESS_KEY_ID
const secretAccessKey = process.env.R2_STAGING_SECRET_ACCESS_KEY
if (![accountId, bucket, accessKeyId, secretAccessKey].every((value) => value?.trim())) {
  console.error('Missing one or more quarantine R2 environment variables.')
  process.exit(2)
}

const client = new S3Client({
  region: 'auto',
  endpoint: `https://${accountId}.r2.cloudflarestorage.com`,
  credentials: { accessKeyId, secretAccessKey },
})
const key = `quarantine-check-${randomUUID()}.txt`
const body = Buffer.from('Special Finds private quarantine connectivity check.')
let created = false

try {
  await client.send(new PutObjectCommand({ Bucket: bucket, Key: key, Body: body, ContentType: 'text/plain' }))
  created = true
  const result = await client.send(new GetObjectCommand({ Bucket: bucket, Key: key }))
  const downloaded = Buffer.from(await result.Body.transformToByteArray())
  if (!downloaded.equals(body)) throw new Error('Quarantine object read-back did not match the written bytes.')
  console.log('Quarantine bucket authenticated write/read: passed.')

  for (const unrelatedBucket of ['special-finds-media-production', 'special-finds-backups']) {
    try {
      await client.send(new ListObjectsV2Command({ Bucket: unrelatedBucket, MaxKeys: 1 }))
      throw new Error(`Quarantine token unexpectedly listed ${unrelatedBucket}.`)
    } catch (error) {
      if (error.message?.startsWith('Quarantine token unexpectedly')) throw error
      if (error.$metadata?.httpStatusCode !== 403 && error.name !== 'AccessDenied') throw error
      console.log(`Quarantine token denied access to ${unrelatedBucket}: passed.`)
    }
  }
} catch (error) {
  console.error(`Quarantine R2 verification failed (${error?.name ?? 'Error'}).`)
  process.exitCode = 1
} finally {
  if (created) {
    try {
      await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: key }))
      console.log('Temporary quarantine object removed: passed.')
    } catch (error) {
      console.error(`Temporary quarantine object cleanup failed (${error?.name ?? 'Error'}); remove key ${key} from the quarantine bucket.`)
      process.exitCode = 1
    }
  }
  client.destroy()
}
