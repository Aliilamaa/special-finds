import { withTransaction } from '../db/pool.js'
import { availableQuantity, stockState, variantPrice } from '../domain/product.js'
import { findPublicProductFacts, findPublicProductRows, findPublicProductRowsBySlug } from '../repositories/storefrontProductRepository.js'
import { HttpError } from '../utils/http-error.js'

const notFound = () => new HttpError(404, 'product_not_found', 'Product not found.')
const relation = (row, kind) => row[`${kind}_id`] == null ? null : { id:String(row[`${kind}_id`]), name:row[`${kind}_name`], slug:row[`${kind}_slug`] }

function indexFacts(facts) {
  const by = (rows, key='product_id') => rows.reduce((map,row) => { const id=String(row[key]); const list=map.get(id)??[]; list.push(row); map.set(id,list); return map }, new Map())
  return { media:by(facts.media), options:by(facts.options), values:by(facts.values), variants:by(facts.variants), mappings:by(facts.mappings,'variant_id') }
}

function priceFor(row, variant, valuesById, mappings) {
  const adjustment = (mappings ?? []).reduce((sum,{ option_value_id }) => sum + (valuesById.get(String(option_value_id))?.price_adjustment_cents ?? 0), 0)
  return variantPrice(row, variant, adjustment)
}

function common(row, facts, mediaBaseUrl) {
  const productId=String(row.id)
  const media=(facts.media.get(productId)??[]).map((item) => ({ id:String(item.id), url:`${mediaBaseUrl}/${item.storage_key}`, alt:item.alt_text??'' }))
  const valuesById=new Map((facts.values.get(productId)??[]).map((value) => [String(value.id),value]))
  const variants=(facts.variants.get(productId)??[]).map((variant) => {
    const available=availableQuantity(variant.available)
    return { row:variant, price:priceFor(row,variant,valuesById,facts.mappings.get(String(variant.id))), available, state:stockState(available,variant.low_stock_threshold) }
  })
  const regular=variants.map(({price})=>price.regularCents).filter((value)=>value!=null)
  const sales=variants.map(({price})=>price.saleCents).filter((value)=>value!=null)
  const current=variants.map(({price})=>price.currentCents).filter((value)=>value!=null)
  const price={ regularCents:Math.min(...regular), saleCents:sales.length?Math.min(...sales):null, currentCents:Math.min(...current), from:new Set(current).size>1 }
  const total=variants.reduce((sum,{available})=>sum+available,0)
  const aggregateState=total===0?'out_of_stock':variants.some(({state})=>state==='low_stock')?'low_stock':'in_stock'
  return { productId,media,variants,price,total,aggregateState }
}

function cardDto(row,indexed,mediaBaseUrl) {
  const value=common(row,indexed,mediaBaseUrl)
  return { id:value.productId,slug:row.slug,name:row.name,brand:relation(row,'brand'),category:relation(row,'category'),primaryImage:value.media[0]??null,price:value.price,isBestSeller:row.is_best_seller,isKdRecommendation:row.kd_position!=null,kdRecommendationOrder:row.kd_position,stockState:value.aggregateState,availableQuantity:value.total,hasOptions:(indexed.options.get(value.productId)??[]).length>0,sellableVariantId:value.variants.length===1?String(value.variants[0].row.id):null }
}

function detailDto(row,indexed,mediaBaseUrl) {
  const value=common(row,indexed,mediaBaseUrl)
  const imageById=new Map(value.media.map((image)=>[String(image.id),image]))
  const optionValues=new Map((indexed.options.get(value.productId)??[]).map((option)=>[String(option.id),[]]))
  for (const item of indexed.values.get(value.productId)??[]) optionValues.get(String(item.option_id))?.push({ id:String(item.id),label:item.label,image:imageById.get(String(item.media_id))??null })
  const options=(indexed.options.get(value.productId)??[]).map((option)=>({ id:String(option.id),name:option.name,values:optionValues.get(String(option.id))??[] }))
  // A variant's image counts only while it is one of the product's active public photos.
  const publicMedia=new Set(value.media.map(({id})=>id))
  const variants=value.variants.map(({row:variant,price,available,state})=>({ id:String(variant.id),optionValueIds:(indexed.mappings.get(String(variant.id))??[]).map(({option_value_id})=>String(option_value_id)),price,mediaId:publicMedia.has(String(variant.media_id))?String(variant.media_id):null,availableQuantity:available,stockState:state,isAvailable:available>0 }))
  return { id:value.productId,slug:row.slug,name:row.name,description:row.description??'',brand:relation(row,'brand'),category:relation(row,'category'),media:value.media,price:value.price,options,variants,isBestSeller:row.is_best_seller,isKdRecommendation:row.kd_position!=null,kdRecommendationOrder:row.kd_position,stockState:value.aggregateState,availableQuantity:value.total,sellableVariantId:options.length===0&&variants.length===1?variants[0].id:null }
}

export function createStorefrontProductService(db,{mediaBaseUrl='/media'}={}) {
  return Object.freeze({
    async list(filters) {
      const rows=await findPublicProductRows(db,filters)
      const indexed=indexFacts(await findPublicProductFacts(db,rows.map(({id})=>String(id))))
      let products=rows.map((row)=>cardDto(row,indexed,mediaBaseUrl))
      if (filters.sort) { const direction=filters.sort==='price-asc'?1:-1; products=products.sort((a,b)=>direction*(a.price.currentCents-b.price.currentCents)||Number(a.id)-Number(b.id)) }
      return { products }
    },
    async get(slug) {
      return withTransaction(db,async(client)=>{
        await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY')
        const row=await findPublicProductRowsBySlug(client,slug)
        if(!row) throw notFound()
        const indexed=indexFacts(await findPublicProductFacts(client,[String(row.id)]))
        return detailDto(row,indexed,mediaBaseUrl)
      })
    },
  })
}
