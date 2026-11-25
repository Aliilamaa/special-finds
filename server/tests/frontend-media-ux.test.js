import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import {
  MAX_MEDIA_BYTES,
  selectProductMedia,
  summarizeMediaUpload,
} from '../../src/utils/product-media.js'

const file = (name, type, size = 100) => ({ name, type, size })
const objectUrls = { createObjectURL: ({ name }) => `blob:${name}` }

test('Gate 3 client validation gives concise type, extension, size, and gallery-limit feedback', () => {
  const selected = selectProductMedia([
    file('wrong.exe', 'image/jpeg'),
    file('unknown.jpg', 'application/octet-stream'),
    file('large.webp', 'image/webp', MAX_MEDIA_BYTES + 1),
    file('first.png', 'image/png'),
    file('second.jpg', 'image/jpeg'),
  ], 1, objectUrls)

  assert.deepEqual(selected.pending.map((item) => item.file.name), ['first.png'])
  assert.deepEqual(selected.refused, [
    'wrong.exe: choose a JPEG, PNG, or WebP file.',
    'unknown.jpg: choose a JPEG, PNG, or WebP file.',
    'large.webp is larger than 3 MB.',
    '1 image not added: a product can have up to 8 active images.',
  ])
  assert.doesNotMatch(selected.refused.join(' '), /Sharp|MIME|413|415/)
})

test('Gate 3 batch summaries distinguish success, partial success, and retryable failure', () => {
  const success = { media: { id: '1' } }
  const failure = { error: new Error('failed') }
  assert.deepEqual(summarizeMediaUpload([success, success]), {
    tone: 'success',
    text: '2 images uploaded.',
  })
  assert.deepEqual(summarizeMediaUpload([success, failure]), {
    tone: 'warning',
    text: '1 image uploaded. 1 image failed and can be retried.',
  })
  assert.deepEqual(summarizeMediaUpload([failure, failure]), {
    tone: 'error',
    text: '2 images failed. Retry below.',
  })
})

test('Product Media exposes accessible selection, staged-save progress, status, tabs, and menus', async () => {
  const productEditor = await readFile(new URL('../../src/pages/admin/ProductEditorPage.jsx', import.meta.url), 'utf8')
  const adminUi = await readFile(new URL('../../src/components/admin/AdminUI.jsx', import.meta.url), 'utf8')
  const overlays = await readFile(new URL('../../src/components/common/Overlays.jsx', import.meta.url), 'utf8')

  assert.match(productEditor, /aria-label="Choose one or more product images"/)
  assert.match(productEditor, /aria-describedby="pe-media-formats pe-media-limits"/)
  assert.match(productEditor, /aria-busy=\{isUploading \|\| undefined\}/)
  assert.match(productEditor, /role="status" aria-live="polite"/)
  assert.match(productEditor, /retry Save/)
  assert.match(productEditor, /saveProgress && <p className="admin-hint" role="status" aria-live="polite">/)
  assert.match(productEditor, /role="tablist" aria-label="Product media"/)
  assert.match(productEditor, /role="tab"/)
  assert.match(productEditor, /Ready to save/)
  assert.match(productEditor, /uploadProductSaveImage\(key, image\)/)
  assert.match(productEditor, /commitProductSaveOperation\(key, payload\)/)
  assert.match(productEditor, /Upload selected images/)
  assert.match(productEditor, /onClick=\{uploadSelectedImages\}/)
  assert.doesNotMatch(productEditor, /id=\{`product-image-\$\{index\}`\}|label: 'Edit description'/)
  assert.match(productEditor, /className="admin-editor__status"/)
  assert.match(productEditor, /className=\{`pe-media-card__upload is-\$\{pendingUpload\.status\}`\}/)
  assert.doesNotMatch(productEditor, /aria-label="Selected images, not uploaded yet"|className="pe-pending__item"/)

  assert.match(adminUi, /aria-haspopup="menu"/)
  assert.match(adminUi, /role="menuitem"/)
  assert.match(adminUi, /ArrowDown.*ArrowUp.*Home.*End/)
  assert.match(overlays, /<dialog/)
  assert.match(overlays, /onCancel=\{handleCancel\}/)
})

test('Gate 3 media CSS keeps the desktop modal compact and gives phones two columns with 44px targets', async () => {
  const css = await readFile(new URL('../../src/components/admin/admin.css', import.meta.url), 'utf8')
  assert.match(css, /pe-dialog--media[\s\S]*?34rem/)
  assert.match(css, /@media \(max-width: 30rem\)[\s\S]*?\.dialog\.dialog--modal\.pe-dialog--media/)
  assert.match(css, /\.pe-media-grid \{\s*grid-template-columns: repeat\(2, minmax\(0, 1fr\)\)/)
  assert.match(css, /\.pe-media-card__upload \.is-error|\.pe-media-card__error/)
  assert.match(css, /\.pe-media-card \.admin-row-action \{[\s\S]*?width: 2\.75rem;[\s\S]*?height: 2\.75rem/)
  assert.match(css, /text-overflow: ellipsis/)
})

test('Gate 3 keeps archive semantics while Product associations persist through the Step 4D API', async () => {
  const source = await readFile(new URL('../../src/pages/admin/ProductEditorPage.jsx', import.meta.url), 'utf8')
  const start = source.indexOf('className="admin-modal pe-dialog pe-dialog--media"')
  const end = source.indexOf('className="admin-modal pe-dialog pe-dialog--wide pe-dialog--options"', start)
  const mediaModal = source.slice(start, end)
  assert.match(mediaModal, /label: 'Archive'/)
  assert.match(mediaModal, /label: 'Restore'/)
  assert.doesNotMatch(mediaModal, /Delete|crop|camera|cloud|percentage|saved permanently/i)
  assert.match(mediaModal, /Selected files save with the product/)
})

test('product editor columns stay direct grid children and the media dialog keeps its header and Done footer in view', async () => {
  const [source, css] = await Promise.all([readFile(new URL('../../src/pages/admin/ProductEditorPage.jsx', import.meta.url), 'utf8'), readFile(new URL('../../src/components/admin/admin.css', import.meta.url), 'utf8')])
  assert.match(source, /<form[^>]*className="admin-editor"[\s\S]*<div className="admin-editor__main" inert=\{saving\}>[\s\S]*<div className="admin-editor__side" inert=\{saving\}>/)
  assert.doesNotMatch(source, /pe-save-lock/)
  assert.match(css, /\.pe-dialog--media \.dialog__panel\s*\{\s*height: min\(88dvh, 54rem\)/)
  assert.match(css, /\.pe-dialog \.dialog__body\s*\{\s*min-height: 0;\s*flex: 1 1 auto;/)
  assert.match(css, /\.pe-dialog \.dialog__header,\s*\.pe-dialog \.dialog__actions\s*\{\s*flex: 0 0 auto;/)
  assert.match(source, /MAX_PRODUCT_IMAGES/)
})

test('staged upload stays available before product save, gallery cards stay compact, and notices span the editor grid', async () => {
  const [source, css] = await Promise.all([
    readFile(new URL('../../src/pages/admin/ProductEditorPage.jsx', import.meta.url), 'utf8'),
    readFile(new URL('../../src/components/admin/admin.css', import.meta.url), 'utf8'),
  ])
  assert.match(source, /onClick=\{uploadSelectedImages\}/)
  assert.doesNotMatch(source, /id=\{`product-image-\$\{index\}`\}|label: 'Edit description'/)
  assert.match(source, /className="admin-editor__status"/)
  assert.match(css, /\.admin-editor__status\s*\{\s*grid-column: 1 \/ -1;/)
})
