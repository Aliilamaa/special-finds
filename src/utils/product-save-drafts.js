const DATABASE = 'special-finds-product-drafts'
const VERSION = 1
const STORE = 'drafts'

function openDrafts() {
  if (!globalThis.indexedDB) return Promise.reject(new Error('Local draft storage is unavailable in this browser.'))
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE, VERSION)
    request.onupgradeneeded = () => request.result.createObjectStore(STORE, { keyPath: 'scope' })
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error ?? new Error('Could not open local draft storage.'))
    request.onblocked = () => reject(new Error('Local draft storage is busy in another tab.'))
  })
}

async function withDraftStore(mode, action) {
  const database = await openDrafts()
  try {
    return await new Promise((resolve, reject) => {
      const transaction = database.transaction(STORE, mode)
      const request = action(transaction.objectStore(STORE))
      let result
      request.onsuccess = () => { result = request.result }
      request.onerror = () => reject(request.error ?? new Error('Local draft storage failed.'))
      transaction.oncomplete = () => resolve(result)
      transaction.onerror = () => reject(transaction.error ?? new Error('Local draft storage failed.'))
      transaction.onabort = () => reject(transaction.error ?? new Error('Local draft storage was interrupted.'))
    })
  } finally { database.close() }
}

export const readProductDraft = (scope) => withDraftStore('readonly', (store) => store.get(scope))
export const writeProductDraft = (draft) => withDraftStore('readwrite', (store) => store.put(draft))
export const removeProductDraft = (scope) => withDraftStore('readwrite', (store) => store.delete(scope))

export function restorePendingFiles(records) {
  return records.map(({ clientImageKey, file }) => ({
    clientImageKey,
    stagedImageKey: clientImageKey,
    id: clientImageKey,
    file,
    src: URL.createObjectURL(file),
    status: 'pending',
    error: '',
  }))
}
