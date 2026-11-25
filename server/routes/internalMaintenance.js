import { Router } from 'express'
import { STAGED_MEDIA_CLEANUP_MARKER } from '../../shared/internal-jobs.js'
import { ROUTER_OPTIONS } from './options.js'
import { HttpError } from '../utils/http-error.js'

export function createInternalMaintenanceRouter({ config, productSaveService, logger = console }) {
  const router = Router(ROUTER_OPTIONS)
  router.post('/staged-media-cleanup', async (req, res, next) => {
    try {
      if (!['staging', 'production'].includes(config.deployEnv) || req.get('x-sf-internal-job') !== STAGED_MEDIA_CLEANUP_MARKER) {
        throw new HttpError(404, 'not_found', 'No route exists for this request.')
      }
      const result = await productSaveService.cleanup()
      logger.info({ event: 'staged_media_cleanup_dispatched', ...result })
      res.status(200).json({ cleanup: result })
    } catch (error) { next(error) }
  })
  return router
}
