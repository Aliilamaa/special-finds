import { withTransaction } from '../db/pool.js'
import {
  brandProductCount,
  brandActiveProductCount,
  deleteBrand,
  findBrandById,
  findBrandByName,
  findBrandMediaById,
  findBrands,
  findBrandSlugs,
  insertBrand,
  lockBrandSlug,
  updateBrand,
  updateBrandStatus,
} from '../repositories/brandRepository.js'
import { HttpError } from '../utils/http-error.js'

const IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp'])

const notFound = () => new HttpError(404, 'brand_not_found', 'Brand not found.')
const invalid = (fields) => new HttpError(422, 'validation_error', 'The request contains invalid fields.', { fields })

function brandConflict(error) {
  if (error instanceof HttpError) return error
  if (error?.code === '23505') {
    return new HttpError(409, 'brand_conflict', 'A brand with this name already exists.', {
      fields: { name: 'Use a different brand name.' },
    })
  }
  if (error?.code === '23503') {
    return new HttpError(409, 'brand_in_use', 'Brand dependencies changed. Refresh and try again.')
  }
  return error
}

function slugBase(name) {
  return name
    .normalize('NFKD')
    .replace(/\p{Mark}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '') || 'brand'
}

function availableSlug(base, slugs) {
  const taken = new Set(slugs)
  if (!taken.has(base)) return base
  for (let suffix = 2; ; suffix += 1) {
    const ending = `-${suffix}`
    const candidate = `${base.slice(0, 60 - ending.length)}${ending}`
    if (!taken.has(candidate)) return candidate
  }
}

function logoDto(row, baseUrl) {
  if (!row.logo_file_id || !row.logo_storage_key) return null
  return {
    id: String(row.logo_file_id),
    url: `${baseUrl}/${row.logo_storage_key}`,
    fileName: row.logo_filename,
    contentType: row.logo_content_type,
    byteSize: Number(row.logo_byte_size),
  }
}

function adminBrandDto(row, baseUrl) {
  return {
    id: String(row.id),
    name: row.name,
    slug: row.slug,
    position: row.position,
    isActive: row.is_active,
    logo: logoDto(row, baseUrl),
    productCount: row.product_count,
    activeProductCount: row.active_product_count,
  }
}

export function publicBrandList(rows, baseUrl) {
  return rows.filter((row) => row.is_active).map((row) => ({
    id: String(row.id),
    name: row.name,
    slug: row.slug,
    logo: row.logo_file_id && row.logo_storage_key
      ? { url: `${baseUrl}/${row.logo_storage_key}`, alt: row.name }
      : null,
  }))
}

async function closeStream(stream) {
  if (stream.closed) return
  await new Promise((resolve) => {
    stream.once('close', resolve)
    stream.destroy()
  })
}

async function verifyLogo(db, storage, id) {
  if (id == null) return
  const media = await findBrandMediaById(db, id)
  if (!media || !IMAGE_TYPES.has(media.content_type)) {
    throw invalid({ logoMediaId: 'Choose an uploaded JPEG, PNG, or WebP image.' })
  }
  try {
    const object = await storage.open(media.storage_key)
    const valid = object.byteSize === Number(media.byte_size)
    await closeStream(object.stream)
    if (!valid) throw new Error('Stored size mismatch.')
  } catch {
    throw invalid({ logoMediaId: 'Choose an available uploaded image.' })
  }
}

async function verifyName(db, name, brandId = null) {
  if (await findBrandByName(db, name, brandId)) {
    throw new HttpError(409, 'brand_conflict', 'A brand with this name already exists.', {
      fields: { name: 'Use a different brand name.' },
    })
  }
}

export function createBrandService({ db, storage, baseUrl }) {
  const getAll = async () => {
    const rows = await findBrands(db)
    return {
      brands: rows.map((row) => adminBrandDto(row, baseUrl)),
      counts: {
        all: rows.length,
        active: rows.filter((row) => row.is_active).length,
        archived: rows.filter((row) => !row.is_active).length,
      },
    }
  }
  const getOne = async (id) => {
    const brand = (await getAll()).brands.find((item) => item.id === id)
    if (!brand) throw notFound()
    return brand
  }

  return Object.freeze({
    getAll,
    async create(values) {
      let id
      try {
        id = await withTransaction(db, async (client) => {
          const base = slugBase(values.name).slice(0, 60)
          await lockBrandSlug(client)
          await verifyName(client, values.name)
          await verifyLogo(client, storage, values.logoMediaId)
          const slug = availableSlug(base, await findBrandSlugs(client, base))
          return String((await insertBrand(client, { ...values, slug })).id)
        })
      } catch (error) {
        throw brandConflict(error)
      }
      return getOne(id)
    },
    async update(id, values) {
      try {
        await withTransaction(db, async (client) => {
          if (!await findBrandById(client, id, { lock: true })) throw notFound()
          await verifyName(client, values.name, id)
          await verifyLogo(client, storage, values.logoMediaId)
          await updateBrand(client, id, values)
        })
      } catch (error) {
        throw brandConflict(error)
      }
      return getOne(id)
    },
    async setStatus(id, isActive) {
      try {
        await withTransaction(db, async (client) => {
          await client.query("SELECT pg_advisory_xact_lock(hashtext('special-finds-catalog-status'))")
          const brand = await findBrandById(client, id, { lock: true })
          if (!brand) throw notFound()
          if (brand.is_active === isActive) {
            throw new HttpError(
              409,
              'brand_status_unchanged',
              `Brand is already ${isActive ? 'active' : 'archived'}.`,
            )
          }
          if (!isActive && await brandActiveProductCount(client, id)) {
            throw new HttpError(409, 'brand_has_active_products', 'This brand canâ€™t be archived while active products use it.')
          }
          await updateBrandStatus(client, id, isActive)
        })
      } catch (error) {
        throw brandConflict(error)
      }
      return getOne(id)
    },
    async delete(id) {
      try {
        await withTransaction(db, async (client) => {
          const brand = await findBrandById(client, id, { lock: true })
          if (!brand) throw notFound()
          if (brand.is_active) throw new HttpError(409, 'brand_active', 'Archive the brand before deleting it.')
          if (await brandProductCount(client, id)) {
            throw new HttpError(409, 'brand_has_products', 'Brand cannot be deleted while products use it.')
          }
          await deleteBrand(client, id)
        })
      } catch (error) {
        throw brandConflict(error)
      }
    },
  })
}
