import { Router } from 'express'
import { ROUTER_OPTIONS } from './options.js'
import { validateBrand, validateBrandId, validateBrandStatus } from '../validation/brands.js'

export function createBrandsRouter({ service }) {
  const router = Router(ROUTER_OPTIONS)
  router.get('/', async (_req, res, next) => {
    try {
      res.json(await service.getAll())
    } catch (error) {
      next(error)
    }
  })
  router.post('/', async (req, res, next) => {
    try {
      res.status(201).json({ brand: await service.create(validateBrand(req.body)) })
    } catch (error) {
      next(error)
    }
  })
  router.put('/:id', async (req, res, next) => {
    try {
      res.json({ brand: await service.update(validateBrandId(req.params.id), validateBrand(req.body)) })
    } catch (error) {
      next(error)
    }
  })
  router.patch('/:id/status', async (req, res, next) => {
    try {
      res.json({ brand: await service.setStatus(validateBrandId(req.params.id), validateBrandStatus(req.body)) })
    } catch (error) {
      next(error)
    }
  })
  router.delete('/:id', async (req, res, next) => {
    try {
      await service.delete(validateBrandId(req.params.id))
      res.status(204).end()
    } catch (error) {
      next(error)
    }
  })
  return router
}
