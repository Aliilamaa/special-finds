import express, { Router } from 'express'
import { ROUTER_OPTIONS } from './options.js'
import { pipeline } from 'node:stream/promises'
import { MAX_UPLOAD_BYTES } from '../../shared/limits.js'
import { HttpError } from '../utils/http-error.js'

export function createMediaUploadRouter({ service }) {
  const router = Router(ROUTER_OPTIONS)
  router.post('/', express.raw({ type: () => true, limit: MAX_UPLOAD_BYTES }), async (req, res, next) => {
    try {
      if (!req.get('content-type')) {
        throw new HttpError(422, 'validation_error', 'The request contains invalid file metadata.', {
          fields: { contentType: 'Send the image Content-Type.' },
        })
      }
      const media = await service.upload({ bytes: req.body, fileName: req.get('x-file-name') })
      res.status(201).json({ media })
    } catch (error) {
      next(error)
    }
  })
  return router
}

export function createPublicMediaRouter({ service, storage }) {
  const router = Router(ROUTER_OPTIONS)
  router.get('/:key', async (req, res, next) => {
    try {
      const media = await service.find(req.params.key)
      if (!media) throw new HttpError(404, 'media_not_found', 'Media not found.')
      let object
      try {
        object = await storage.open(media.storageKey)
      } catch (error) {
        throw new HttpError(404, 'media_not_found', 'Media not found.', { cause: error })
      }
      if (object.byteSize !== media.byteSize) {
        object.stream.destroy()
        throw new Error('Stored media size does not match its database record.')
      }
      res.setHeader('Content-Type', media.contentType)
      res.setHeader('Content-Length', String(object.byteSize))
      res.setHeader('Cache-Control', 'public, max-age=31536000, immutable')
      await pipeline(object.stream, res)
    } catch (error) {
      next(error)
    }
  })
  return router
}
