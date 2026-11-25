import express, { Router } from 'express'
import { pipeline } from 'node:stream/promises'
import { MAX_UPLOAD_BYTES } from '../../shared/limits.js'
import { ROUTER_OPTIONS } from './options.js'
import { validateProduct, validateProductId } from '../validation/products.js'
import { HttpError } from '../utils/http-error.js'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const invalid = (field) => { throw new HttpError(422, 'validation_error', 'The request contains invalid fields.', { fields: { [field]: 'Send a valid UUID.' } }) }

function uuid(value, field) {
  if (typeof value !== 'string' || !UUID.test(value)) invalid(field)
  return value.toLowerCase()
}

function openBody(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new HttpError(422, 'validation_error', 'Send a JSON object.', { fields: { request: 'Send a JSON object.' } })
  const allowed = new Set(['productId', 'expectedRevision'])
  const extras = Object.keys(body).filter((key) => !allowed.has(key))
  if (extras.length) throw new HttpError(422, 'validation_error', 'The request contains invalid fields.', { fields: Object.fromEntries(extras.map((key) => [key, 'Unknown field.'])) })
  if (body.productId == null) {
    if (body.expectedRevision != null) throw new HttpError(422, 'validation_error', 'The request contains invalid fields.', { fields: { expectedRevision: 'A new Product has no existing revision.' } })
    return { productId: null, expectedRevision: null }
  }
  if (typeof body.expectedRevision !== 'string' || !body.expectedRevision || body.expectedRevision.length > 80) {
    throw new HttpError(422, 'validation_error', 'The request contains invalid fields.', { fields: { expectedRevision: 'Send the Product revision loaded by the editor.' } })
  }
  return { productId: validateProductId(body.productId), expectedRevision: body.expectedRevision }
}

function revisionBody(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).some((key) => key !== 'expectedRevision')) {
    throw new HttpError(422, 'validation_error', 'The request contains invalid fields.', { fields: { request: 'Send only the reviewed Product revision.' } })
  }
  if (typeof body.expectedRevision !== 'string' || !body.expectedRevision || body.expectedRevision.length > 80) {
    throw new HttpError(422, 'validation_error', 'The request contains invalid fields.', { fields: { expectedRevision: 'Send the current Product revision.' } })
  }
  return body.expectedRevision
}

export function createProductSaveOperationsRouter({ service }) {
  const router = Router(ROUTER_OPTIONS)
  router.put('/:operationKey', async (req, res, next) => {
    try {
      res.json(await service.open({ operationKey: uuid(req.params.operationKey, 'operationKey'), adminId: req.admin.id, ...openBody(req.body) }))
    } catch (error) { next(error) }
  })
  router.get('/:operationKey', async (req, res, next) => {
    try { res.json(await service.status({ operationKey: uuid(req.params.operationKey, 'operationKey'), adminId: req.admin.id })) } catch (error) { next(error) }
  })
  router.patch('/:operationKey/rebase', async (req, res, next) => {
    try {
      res.json(await service.rebase({ operationKey: uuid(req.params.operationKey, 'operationKey'), adminId: req.admin.id, expectedRevision: revisionBody(req.body) }))
    } catch (error) { next(error) }
  })
  router.get('/:operationKey/media/:clientImageKey/preview', async (req, res, next) => {
    try {
      const result = await service.preview({ operationKey: uuid(req.params.operationKey, 'operationKey'), clientImageKey: uuid(req.params.clientImageKey, 'clientImageKey'), adminId: req.admin.id })
      res.set({ 'Content-Type': result.contentType, 'Content-Length': String(result.byteSize), 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' })
      await pipeline(result.object.stream, res)
    } catch (error) { next(error) }
  })
  router.put('/:operationKey/media/:clientImageKey', express.raw({ type: () => true, limit: MAX_UPLOAD_BYTES }), async (req, res, next) => {
    try {
      if (!req.get('content-type')) throw new HttpError(422, 'validation_error', 'The request contains invalid file metadata.', { fields: { contentType: 'Send the image Content-Type.' } })
      res.json(await service.stageImage({ operationKey: uuid(req.params.operationKey, 'operationKey'), clientImageKey: uuid(req.params.clientImageKey, 'clientImageKey'), adminId: req.admin.id, bytes: req.body, fileName: req.get('x-file-name') }))
    } catch (error) { next(error) }
  })
  router.delete('/:operationKey/media/:clientImageKey', async (req, res, next) => {
    try {
      res.json(await service.discardImage({ operationKey: uuid(req.params.operationKey, 'operationKey'), clientImageKey: uuid(req.params.clientImageKey, 'clientImageKey'), adminId: req.admin.id }))
    } catch (error) { next(error) }
  })
  router.post('/:operationKey/commit', async (req, res, next) => {
    try {
      if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body) || Object.keys(req.body).some((key) => key !== 'product')) {
        throw new HttpError(422, 'validation_error', 'The request contains invalid fields.', { fields: { request: 'Send one Product payload.' } })
      }
      res.json(await service.commit({ operationKey: uuid(req.params.operationKey, 'operationKey'), adminId: req.admin.id, product: validateProduct(req.body.product, { allowStagedMedia: true }) }))
    } catch (error) { next(error) }
  })
  return router
}
