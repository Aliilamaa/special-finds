import { Router } from 'express'
import { ROUTER_OPTIONS } from './options.js'
import { validateAdjustment, validateInventoryList, validateMovementList, validateThreshold, validateVariantId } from '../validation/inventory.js'

export function createInventoryRouter({ service }) {
  const router = Router(ROUTER_OPTIONS)
  const handle = (work) => async (req, res, next) => { try { await work(req, res) } catch (error) { next(error) } }
  router.get('/', handle(async (req, res) => res.json(await service.list(validateInventoryList(req.query)))))
  router.get('/summary', handle(async (_req, res) => res.json({ summary: await service.summary() })))
  router.get('/:variantId/movements', handle(async (req, res) => res.json(await service.movements(validateVariantId(req.params.variantId), validateMovementList(req.query)))))
  router.post('/:variantId/adjustments', handle(async (req, res) => {
    const variantId = validateVariantId(req.params.variantId)
    res.status(201).json({ item: await service.adjust(variantId, validateAdjustment(req.body), req.admin?.id ?? null) })
  }))
  router.patch('/:variantId/threshold', handle(async (req, res) => res.json({ item: await service.setThreshold(validateVariantId(req.params.variantId), validateThreshold(req.body)) })))
  return router
}
