import { Router } from 'express'
import { ROUTER_OPTIONS } from './options.js'
import { validateProduct, validateProductCreationKey, validateProductId, validateProductList, validateProductStatus } from '../validation/products.js'

export function createProductsRouter({ service }) {
  const router = Router(ROUTER_OPTIONS)
  router.get('/', async (req, res, next) => { try { res.json(await service.list(validateProductList(req.query))) } catch (error) { next(error) } })
  router.get('/creation/:key', async (req, res, next) => { try { res.json({ product: await service.getByCreationKey(validateProductCreationKey(req.params.key)) }) } catch (error) { next(error) } })
  router.get('/:id', async (req, res, next) => { try { res.json({ product: await service.get(validateProductId(req.params.id)) }) } catch (error) { next(error) } })
  router.post('/', async (req, res, next) => { try { res.status(201).json({ product: await service.create(validateProduct(req.body), req.admin.id, validateProductCreationKey(req.get('Idempotency-Key'))) }) } catch (error) { next(error) } })
  router.put('/:id', async (req, res, next) => { try { res.json({ product: await service.update(validateProductId(req.params.id), validateProduct(req.body), req.admin?.id) }) } catch (error) { next(error) } })
  router.patch('/:id/status', async (req, res, next) => { try { res.json({ product: await service.setStatus(validateProductId(req.params.id), validateProductStatus(req.body)) }) } catch (error) { next(error) } })
  router.delete('/:id', async (req, res, next) => { try { await service.delete(validateProductId(req.params.id)); res.status(204).end() } catch (error) { next(error) } })
  return router
}
