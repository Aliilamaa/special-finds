import { Router } from 'express'
import { validatePublicProductQuery, validatePublicProductSlug } from '../validation/storefrontProducts.js'

export function createStorefrontProductsRouter({service}) {
  const router=Router()
  router.get('/',async(req,res,next)=>{ try { res.json(await service.list(validatePublicProductQuery(req.query))) } catch(error) { next(error) } })
  router.get('/:slug',async(req,res,next)=>{ try { res.json({product:await service.get(validatePublicProductSlug(req.params.slug))}) } catch(error) { next(error) } })
  return router
}
