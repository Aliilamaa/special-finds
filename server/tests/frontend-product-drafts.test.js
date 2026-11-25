import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readProductDraft, removeProductDraft, restorePendingFiles, writeProductDraft } from '../../src/utils/product-save-drafts.js'

test('restored staged files retain their stable server key and regenerate only the local preview URL', () => {
  const file = new Blob(['draft-image'], { type: 'image/png' })
  const [image] = restorePendingFiles([{ clientImageKey: 'f61b6795-1e72-47cc-b48f-b2f5e2c89017', file }])
  assert.equal(image.clientImageKey, 'f61b6795-1e72-47cc-b48f-b2f5e2c89017')
  assert.equal(image.stagedImageKey, image.clientImageKey)
  assert.equal(image.id, image.clientImageKey)
  assert.equal(image.file, file)
  assert.match(image.src, /^blob:/)
  assert.equal(image.status, 'pending')
  URL.revokeObjectURL(image.src)
})

test('IndexedDB draft writes preserve form, staged blobs, and idempotency data until explicit removal', async () => {
  const original = globalThis.indexedDB
  const values = new Map()
  let stores = false
  const database = {
    createObjectStore() { stores = true },
    close() {},
    transaction() {
      const transaction = {
        objectStore() {
          const requestFor = (run) => {
            const request = {}
            setTimeout(() => { request.result = run(); request.onsuccess?.(); transaction.oncomplete?.() }, 0)
            return request
          }
          return {
            get: (key) => requestFor(() => structuredClone(values.get(key))),
            put: (record) => requestFor(() => { values.set(record.scope, structuredClone(record)); return record.scope }),
            delete: (key) => requestFor(() => { values.delete(key); return undefined }),
          }
        },
      }
      return transaction
    },
  }
  globalThis.indexedDB = {
    open() {
      const request = { result: database }
      setTimeout(() => { if (!stores) request.onupgradeneeded?.(); request.onsuccess?.() }, 0)
      return request
    },
  }
  try {
    const file = new Blob(['local-image'], { type: 'image/png' })
    const draft = { scope: 'new', operationKey: 'operation-key', expectedRevision: null, form: { name: 'Draft' }, pending: [{ clientImageKey: 'image-key', file }], commitStarted: true, commitPayload: { name: 'Draft' } }
    await writeProductDraft(draft)
    const restored = await readProductDraft('new')
    assert.equal(restored.operationKey, 'operation-key')
    assert.equal(restored.commitStarted, true)
    assert.equal(restored.pending[0].file.type, 'image/png')
    assert.equal(await removeProductDraft('new'), undefined)
    assert.equal(await readProductDraft('new'), undefined)
  } finally { globalThis.indexedDB = original }
})
