import { Router } from 'express'
import { ROUTER_OPTIONS } from './options.js'
import { validateCategory, validateCategoryId, validateCategoryStatus } from '../validation/categories.js'

export function createCategoriesRouter({ service }) {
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
      res.status(201).json({ category: await service.create(validateCategory(req.body)) })
    } catch (error) {
      next(error)
    }
  })
  router.put('/:id', async (req, res, next) => {
    try {
      res.json({ category: await service.update(validateCategoryId(req.params.id), validateCategory(req.body, { update: true })) })
    } catch (error) {
      next(error)
    }
  })
  router.patch('/:id/status', async (req, res, next) => {
    try {
      res.json({ category: await service.setStatus(validateCategoryId(req.params.id), validateCategoryStatus(req.body)) })
    } catch (error) {
      next(error)
    }
  })
  router.delete('/:id', async (req, res, next) => {
    try {
      await service.delete(validateCategoryId(req.params.id))
      res.status(204).end()
    } catch (error) {
      next(error)
    }
  })
  return router
}
