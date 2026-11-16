import assert from 'node:assert/strict'
import { after, before, beforeEach, test } from 'node:test'
import { createApp } from '../app.js'
import { loadConfig } from '../config.js'
import { createPool } from '../db/pool.js'
import { assertTestDatabase } from '../db/safety.js'
import { createStorefrontProductService } from '../services/storefrontProductService.js'
import { resetTestDatabase } from './database.js'

const silent={error(){}}
let pool,server,baseUrl,config
const get=(path,options)=>fetch(`${baseUrl}${path}`,options)

async function category(name,slug,parentId=null,active=true,position=1){ return (await pool.query('INSERT INTO categories(parent_id,name,slug,position,is_active) VALUES($1,$2,$3,$4,$5) RETURNING id',[parentId,name,slug,position,active])).rows[0].id }
async function brand(name,slug,active=true,position=1){ return (await pool.query('INSERT INTO brands(name,slug,position,is_active) VALUES($1,$2,$3,$4) RETURNING id',[name,slug,position,active])).rows[0].id }
async function media(key){ return (await pool.query("INSERT INTO media_files(storage_key,original_filename,content_type,byte_size) VALUES($1,$2,'image/png',10) RETURNING id",[key,`${key}.png`])).rows[0].id }
async function product({name,slug,status='active',brandId=null,categoryId=null,price=1000,sale=null,best=false,kd=null,stock=5,threshold=null}){
  const row=(await pool.query('INSERT INTO products(status,name,slug,sku,description,brand_id,category_id,base_price_cents,base_sale_price_cents,is_best_seller,kd_position) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id',[status,name,slug,`${slug.toUpperCase()}-P`,'Description',brandId,categoryId,price,sale,best,kd])).rows[0]
  const variant=(await pool.query("INSERT INTO product_variants(product_id,combination_key,stock,low_stock_threshold,is_active) VALUES($1,'',$2,$3,true) RETURNING id",[row.id,stock,threshold])).rows[0]
  return {id:row.id,variantId:variant.id}
}
async function photo(productId,key,position=1,archived=false){ const fileId=await media(key); return (await pool.query('INSERT INTO product_media(product_id,media_file_id,alt_text,position,archived_at) VALUES($1,$2,$3,$4,CASE WHEN $5 THEN now() END) RETURNING id',[productId,fileId,`Alt ${key}`,position,archived])).rows[0].id }
async function addOrder(productId,variantId,quantity){ const order=(await pool.query("INSERT INTO orders(tracking_id,checkout_key,status,customer_name,customer_email,customer_phone,delivery_zone,delivery_area,delivery_address,subtotal_cents,delivery_fee_cents,total_cents,placed_at) VALUES('SF-PUBLCA','10000000-0000-4000-8000-000000000001','pending_confirmation','A','a@example.com','+96171234567','inside_beirut','Beirut','Street',1000,0,1000,now()) RETURNING id")).rows[0]; await pool.query("INSERT INTO order_items(order_id,line_number,product_id,variant_id,product_name,sku,quantity,unit_price_cents) VALUES($1,1,$2,$3,'Snapshot','SNAP',$4,1000)",[order.id,productId,variantId,quantity]) }

before(async()=>{ config=loadConfig(process.env); pool=createPool(config,silent); await assertTestDatabase(pool); const app=createApp({db:pool,config,logger:silent}); server=await new Promise((resolve,reject)=>{const listening=app.listen(0,'127.0.0.1',()=>resolve(listening));listening.once('error',reject)}); baseUrl=`http://127.0.0.1:${server.address().port}` })
beforeEach(async()=>resetTestDatabase(pool))
after(async()=>{await new Promise((resolve,reject)=>server.close((error)=>error?reject(error):resolve()));await pool.end()})

test('public Product routes need no authentication and expose no write route',async()=>{
  const item=await product({name:'Public',slug:'public'})
  assert.equal((await get('/api/v1/storefront/products')).status,200)
  assert.equal((await get('/api/v1/storefront/products/public')).status,200)
  for(const method of ['POST','PUT','PATCH','DELETE']) assert.equal((await get(`/api/v1/storefront/products${method==='POST'?'':`/${item.id}`}`,{method,headers:{'Content-Type':'application/json'},body:method==='DELETE'?undefined:'{}'})).status,404)
})

test('only Active Products are public and private lifecycle is indistinguishable',async()=>{
  await product({name:'Active',slug:'active'})
  await product({name:'Draft',slug:'draft',status:'draft'})
  await product({name:'Archived',slug:'archived',status:'archived'})
  const list=await get('/api/v1/storefront/products').then((response)=>response.json())
  assert.deepEqual(list.products.map(({slug})=>slug),['active'])
  for(const slug of ['draft','archived','missing']){ const response=await get(`/api/v1/storefront/products/${slug}`); assert.equal(response.status,404); assert.deepEqual(await response.json(),{error:{code:'product_not_found',message:'Product not found.'}}) }
})

test('simple Product DTO uses available stock, stable sellable identity, exact Sale, active Media, and strict privacy',async()=>{
  const item=await product({name:'Simple',slug:'simple',price:5000,sale:4200,stock:5,threshold:3,best:true,kd:1})
  const primary=await photo(item.id,'second',2); await photo(item.id,'first',1); await photo(item.id,'hidden',3,true)
  await addOrder(item.id,item.variantId,2)
  const detail=(await get('/api/v1/storefront/products/simple').then((response)=>response.json())).product
  assert.equal(detail.sellableVariantId,String(item.variantId)); assert.deepEqual(detail.options,[])
  assert.deepEqual(detail.price,{regularCents:5000,saleCents:4200,currentCents:4200,from:false})
  assert.equal(detail.availableQuantity,3); assert.equal(detail.stockState,'low_stock')
  assert.deepEqual(detail.media.map(({alt})=>alt),['Alt first','Alt second']); assert.notEqual(detail.media[0].id,String(primary))
  const allowed=['availableQuantity','brand','category','description','id','isBestSeller','isKdRecommendation','kdRecommendationOrder','media','name','options','price','sellableVariantId','slug','stockState','variants']
  assert.deepEqual(Object.keys(detail).sort(),allowed.sort())
  assert.deepEqual(Object.keys(detail.variants[0]).sort(),['availableQuantity','id','isAvailable','mediaId','optionValueIds','price','stockState'].sort())
  assert.doesNotMatch(JSON.stringify(detail),/onHand|reserved|threshold|sku|storage_key|storageKey|MEDIA_DIR|archived/i)
  const card=(await get('/api/v1/storefront/products').then((response)=>response.json())).products[0]
  assert.deepEqual(Object.keys(card).sort(),['availableQuantity','brand','category','hasOptions','id','isBestSeller','isKdRecommendation','kdRecommendationOrder','name','price','primaryImage','sellableVariantId','slug','stockState'].sort())
  assert.doesNotMatch(JSON.stringify(card),/onHand|reserved|threshold|sku|storage_key|storageKey|description/i)
})

test('option PDP returns ordered active Options, Values, four combinations, pricing, media references, and hides history',async()=>{
  const item=await product({name:'Options',slug:'options',price:5000,stock:0})
  await pool.query('UPDATE product_variants SET is_active=false WHERE id=$1',[item.variantId])
  const mediaId=await photo(item.id,'options')
  const color=(await pool.query("INSERT INTO product_options(product_id,name,position,is_active) VALUES($1,'Color',1,true) RETURNING id",[item.id])).rows[0].id
  const size=(await pool.query("INSERT INTO product_options(product_id,name,position,is_active) VALUES($1,'Size',2,true) RETURNING id",[item.id])).rows[0].id
  const values=[]
  for(const [optionId,label,position,adjustment] of [[color,'Black',1,500],[color,'White',2,0],[size,'S',1,0],[size,'M',2,100]]) values.push((await pool.query('INSERT INTO product_option_values(option_id,label,position,price_adjustment_cents,is_active) VALUES($1,$2,$3,$4,true) RETURNING id',[optionId,label,position,adjustment])).rows[0])
  for(const [index,pair] of [[0,[values[0],values[2]]],[1,[values[0],values[3]]],[2,[values[1],values[2]]],[3,[values[1],values[3]]]]){
    const variant=(await pool.query('INSERT INTO product_variants(product_id,combination_key,sku,price_cents,sale_price_cents,stock,media_id,is_active) VALUES($1,$2,$3,$4,$5,$6,$7,true) RETURNING id',[item.id,pair.map(({id})=>id).join('/'),`OPT-${index}`,index===0?6000:null,index===0?5500:null,index,mediaId])).rows[0]
    await pool.query('INSERT INTO variant_option_values(product_id,variant_id,option_id,option_value_id) VALUES($1,$2,$3,$4),($1,$2,$5,$6)',[item.id,variant.id,color,pair[0].id,size,pair[1].id])
  }
  const hiddenOption=(await pool.query("INSERT INTO product_options(product_id,name,position,is_active) VALUES($1,'Old',3,false) RETURNING id",[item.id])).rows[0].id
  await pool.query("INSERT INTO product_option_values(option_id,label,position,is_active) VALUES($1,'History',1,false)",[hiddenOption])
  const detail=(await get('/api/v1/storefront/products/options').then((response)=>response.json())).product
  assert.deepEqual(detail.options.map(({name})=>name),['Color','Size']); assert.deepEqual(detail.options[0].values.map(({label})=>label),['Black','White'])
  assert.equal(detail.variants.length,4); assert.ok(detail.variants.every(({optionValueIds})=>optionValueIds.length===2))
  assert.deepEqual(detail.variants[0].price,{regularCents:6000,saleCents:5500,currentCents:5500})
  assert.ok(detail.variants.every((variant)=>variant.mediaId===String(mediaId))); assert.equal(detail.price.from,true)
  assert.doesNotMatch(JSON.stringify(detail),/Old|History|OPT-/)
})

test('category descendant, Brand, every-word search, and price sorting preserve storefront semantics',async()=>{
  const parent=await category('Bags','bags'); const child=await category('Totes','totes',parent); const hidden=await category('Hidden','hidden',parent,false)
  const goodBrand=await brand('Brand One','brand-one'); const hiddenBrand=await brand('Hidden Brand','hidden-brand',false,2)
  await product({name:'Alpha Tote',slug:'alpha',categoryId:child,brandId:goodBrand,price:3000})
  await product({name:'Beta',slug:'beta',categoryId:parent,brandId:goodBrand,price:1000})
  await product({name:'Hidden Relations',slug:'hidden-relations',categoryId:hidden,brandId:hiddenBrand,price:2000})
  assert.deepEqual((await get('/api/v1/storefront/products?category=bags').then((r)=>r.json())).products.map(({slug})=>slug),['alpha','beta'])
  assert.deepEqual((await get('/api/v1/storefront/products?brand=brand-one').then((r)=>r.json())).products.map(({slug})=>slug),['alpha','beta'])
  assert.deepEqual((await get('/api/v1/storefront/products?search=alpha%20brand%20bags').then((r)=>r.json())).products.map(({slug})=>slug),['alpha'])
  assert.deepEqual((await get('/api/v1/storefront/products?sort=price-asc').then((r)=>r.json())).products.map(({slug})=>slug),['beta','hidden-relations','alpha'])
  assert.deepEqual((await get('/api/v1/storefront/products?sort=price-desc').then((r)=>r.json())).products.map(({slug})=>slug),['alpha','hidden-relations','beta'])
  const hiddenDto=(await get('/api/v1/storefront/products/hidden-relations').then((r)=>r.json())).product
  assert.equal(hiddenDto.category,null); assert.equal(hiddenDto.brand,null)
})

test('public search matches partial Product and Brand names case-insensitively',async()=>{
  const marc=await brand('Marc Jacobs','marc-jacobs')
  await product({name:'The Monogram in Metallic',slug:'marc-monogram',brandId:marc})
  await product({name:'Private Monogram',slug:'private-monogram',brandId:marc,status:'draft'})
  const slugs=async(search)=>(await get(`/api/v1/storefront/products?search=${encodeURIComponent(search)}`).then((response)=>response.json())).products.map(({slug})=>slug)
  assert.deepEqual(await slugs('Marc'),['marc-monogram'])
  assert.deepEqual(await slugs('mArC'),['marc-monogram'])
  assert.deepEqual(await slugs('Monogram'),['marc-monogram'])
  assert.deepEqual(await slugs('marc monogram'),['marc-monogram'])
})

test('public option values expose their own active product image, independent of variant stock', async () => {
  const item = await product({ name: 'Image Option', slug: 'image-option', stock: 0 })
  const imageId = await photo(item.id, 'option-color')
  const option = (await pool.query("INSERT INTO product_options(product_id,name,position,is_active) VALUES($1,'Finish',1,true) RETURNING id", [item.id])).rows[0].id
  await pool.query("INSERT INTO product_option_values(option_id,label,position,is_active,media_id) VALUES($1,'Rose',1,true,$2)", [option, imageId])
  const detail = (await get('/api/v1/storefront/products/image-option').then((response) => response.json())).product
  assert.equal(detail.options[0].values[0].image.id, String(imageId))
  assert.equal(detail.variants[0].availableQuantity, 0)
})

test('Best Seller includes sold-out Active Products while KD eligibility is derivable and ordered',async()=>{
  await product({name:'Sold Best',slug:'sold-best',best:true,kd:2,stock:0})
  await product({name:'KD One',slug:'kd-one',kd:1,stock:1})
  await product({name:'Plain',slug:'plain',stock:2})
  const products=(await get('/api/v1/storefront/products').then((r)=>r.json())).products
  assert.deepEqual(products.filter(({isBestSeller})=>isBestSeller).map(({slug})=>slug),['sold-best'])
  assert.deepEqual(products.filter((item)=>item.isKdRecommendation&&item.availableQuantity>0).sort((a,b)=>a.kdRecommendationOrder-b.kdRecommendationOrder).map(({slug})=>slug),['kd-one'])
  assert.equal(products.find(({slug})=>slug==='sold-best').stockState,'out_of_stock')
})

test('query validation is strict and hostile search remains data',async()=>{
  await product({name:'Safe',slug:'safe'})
  for(const query of ['sort=random','unknown=x','category=..%2Fsecret','brand=UPPER']) assert.equal((await get(`/api/v1/storefront/products?${query}`)).status,422)
  const response=await get(`/api/v1/storefront/products?search=${encodeURIComponent("%' OR 1=1 --")}`)
  assert.equal(response.status,200); assert.deepEqual((await response.json()).products,[])
  assert.equal((await get('/api/v1/storefront/products?limit=13')).status,422)
  const limited=await get('/api/v1/storefront/products?search=safe&limit=1').then((r)=>r.json())
  assert.equal(limited.products.length,1)
  assert.equal((await pool.query("SELECT to_regclass('public.products') AS name")).rows[0].name,'products')
})

test('public Product database failures use only the safe error envelope',async()=>{
  const failing=createApp({db:{async query(){throw new Error('postgres SELECT secret FROM C:\\private\\catalog')}},config,logger:silent})
  const listener=await new Promise((resolve,reject)=>{const running=failing.listen(0,'127.0.0.1',()=>resolve(running));running.once('error',reject)})
  try{
    const response=await fetch(`http://127.0.0.1:${listener.address().port}/api/v1/storefront/products`)
    assert.equal(response.status,500)
    assert.deepEqual(await response.json(),{error:{code:'internal_error',message:'An unexpected error occurred.'}})
  }finally{await new Promise((resolve,reject)=>listener.close((error)=>error?reject(error):resolve()))}
})

test('PDP aggregate remains one repeatable snapshot during a concurrent aggregate change',async()=>{
  const item=await product({name:'Snapshot',slug:'snapshot',price:1000})
  const option=(await pool.query("INSERT INTO product_options(product_id,name,position,is_active) VALUES($1,'Before',1,true) RETURNING id",[item.id])).rows[0].id
  const value=(await pool.query("INSERT INTO product_option_values(option_id,label,position,is_active) VALUES($1,'Value',1,true) RETURNING id",[option])).rows[0].id
  await pool.query("UPDATE product_variants SET combination_key=$2,sku='SNAP-V' WHERE id=$1",[item.variantId,String(value)])
  await pool.query('INSERT INTO variant_option_values(product_id,variant_id,option_id,option_value_id) VALUES($1,$2,$3,$4)',[item.id,item.variantId,option,value])
  const actual=await pool.connect(); let changed=false
  const client={
    async query(sql,params){
      const result=await actual.query(sql,params)
      if(!changed&&sql.includes('FROM product_options')){
        changed=true
        await pool.query("UPDATE product_options SET name='After' WHERE id=$1",[option])
        await pool.query('UPDATE product_variants SET price_cents=2000 WHERE id=$1',[item.variantId])
      }
      return result
    },
    release(){actual.release()},
  }
  const detail=await createStorefrontProductService({async connect(){return client}}).get('snapshot')
  assert.equal(detail.options[0].name,'Before'); assert.equal(detail.variants[0].price.regularCents,1000)
  assert.equal((await pool.query('SELECT name FROM product_options WHERE id=$1',[option])).rows[0].name,'After')
  assert.equal((await pool.query('SELECT price_cents FROM product_variants WHERE id=$1',[item.variantId])).rows[0].price_cents,2000)
})
