import { withTransaction } from '../db/pool.js'
import {
  categoryDeleteBlockers,
  categoryActiveProductCount,
  deleteCategory,
  findCategories,
  findCategoryById,
  findCategoryDescendantIds,
  findCategorySlugs,
  findMediaById,
  findSiblingByName,
  insertCategory,
  lockCategorySlug,
  updateCategory,
  updateCategoryStatus,
} from '../repositories/categoryRepository.js'
import { HttpError } from '../utils/http-error.js'

const IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp'])

function notFound() {
  return new HttpError(404, 'category_not_found', 'Category not found.')
}

function invalid(fields) {
  return new HttpError(422, 'validation_error', 'The request contains invalid fields.', { fields })
}

function categoryConflict(error) {
  if (error instanceof HttpError) return error
  if (error?.code === '23505') {
    return new HttpError(409, 'category_conflict', 'A category with this name already exists under that parent.', {
      fields: { name: 'Use a different category name here.' },
    })
  }
  if (error?.code === '23514') {
    return invalid({ parentId: 'A category cannot be placed inside itself or one of its descendants.' })
  }
  if (error?.code === '23503') {
    return new HttpError(409, 'category_in_use', 'Category dependencies changed. Refresh and try again.')
  }
  return error
}

function slugBase(name) {
  return name
    .normalize('NFKD')
    .replace(/\p{Mark}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '') || 'category'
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

function imageDto(row, baseUrl) {
  if (!row.image_file_id || !row.image_storage_key) return null
  const image = { url: `${baseUrl}/${row.image_storage_key}` }
  return {
    id: String(row.image_file_id),
    ...image,
    fileName: row.image_filename,
    contentType: row.image_content_type,
    byteSize: Number(row.image_byte_size),
  }
}

function ordered(nodes) {
  return nodes.sort((a, b) => a.position - b.position || (BigInt(a.id) < BigInt(b.id) ? -1 : 1))
}

export function adminCategoryTree(rows, baseUrl) {
  const nodes = new Map(rows.map((row) => [String(row.id), {
    id: String(row.id),
    name: row.name,
    slug: row.slug,
    parentId: row.parent_id == null ? null : String(row.parent_id),
    position: row.position,
    isActive: row.is_active,
    image: imageDto(row, baseUrl),
    directProductCount: row.direct_product_count,
    directActiveProductCount: row.direct_active_product_count,
    childCount: row.child_count,
    children: [],
  }]))
  const roots = []
  for (const node of nodes.values()) {
    const parent = node.parentId && nodes.get(node.parentId)
    ;(parent ? parent.children : roots).push(node)
  }
  function total(node) {
    ordered(node.children)
    node.productCount = node.directProductCount + node.children.reduce((sum, child) => sum + total(child), 0)
    node.activeProductCount = node.directActiveProductCount + node.children.reduce((sum, child) => sum + child.activeProductCount, 0)
    return node.productCount
  }
  ordered(roots).forEach(total)
  return roots
}

export function publicCategoryTree(rows, baseUrl) {
  const tree = adminCategoryTree(rows, baseUrl)
  const visible = (nodes, ancestorsActive = true) => nodes.flatMap((node) => {
    const active = ancestorsActive && node.isActive
    if (!active) return []
    return [{
      id: node.id,
      name: node.name,
      slug: node.slug,
      image: node.image ? { url: node.image.url, alt: node.name } : null,
      children: visible(node.children, active),
    }]
  })
  return visible(tree)
}

async function closeStream(stream) {
  if (stream.closed) return
  await new Promise((resolve) => {
    stream.once('close', resolve)
    stream.destroy()
  })
}

async function verifyMedia(db, storage, id) {
  if (id == null) return
  const media = await findMediaById(db, id)
  if (!media || !IMAGE_TYPES.has(media.content_type)) {
    throw invalid({ imageMediaId: 'Choose an uploaded JPEG, PNG, or WebP image.' })
  }
  try {
    const object = await storage.open(media.storage_key)
    const valid = object.byteSize === Number(media.byte_size)
    await closeStream(object.stream)
    if (!valid) throw new Error('Stored size mismatch.')
  } catch {
    throw invalid({ imageMediaId: 'Choose an available uploaded image.' })
  }
}

async function verifyParent(db, parentId, categoryId = null) {
  if (parentId == null) return
  if (parentId === categoryId) {
    throw invalid({ parentId: 'A category cannot be its own parent.' })
  }
  if (!await findCategoryById(db, parentId)) {
    throw invalid({ parentId: 'Choose an existing parent category.' })
  }
  if (categoryId && (await findCategoryDescendantIds(db, categoryId)).includes(parentId)) {
    throw invalid({ parentId: 'A category cannot be placed inside one of its descendants.' })
  }
}

async function verifySiblingName(db, parentId, name, categoryId = null) {
  if (await findSiblingByName(db, parentId, name, categoryId)) {
    throw new HttpError(409, 'category_conflict', 'A category with this name already exists under that parent.', {
      fields: { name: 'Use a different category name here.' },
    })
  }
}

export function createCategoryService({ db, storage, baseUrl }) {
  const getAll = async () => {
    const rows = await findCategories(db)
    return {
      categories: adminCategoryTree(rows, baseUrl),
      counts: {
        active: rows.filter((row) => row.is_active).length,
        archived: rows.filter((row) => !row.is_active).length,
        total: rows.length,
      },
    }
  }
  const getOne = async (id) => {
    const { categories } = await getAll()
    const stack = [...categories]
    while (stack.length) {
      const category = stack.shift()
      if (category.id === id) return category
      stack.push(...category.children)
    }
    throw notFound()
  }

  return Object.freeze({
    getAll,
    async create(values) {
      let id
      try {
        id = await withTransaction(db, async (client) => {
          const base = slugBase(values.name).slice(0, 60)
          await lockCategorySlug(client)
          await verifyParent(client, values.parentId)
          await verifySiblingName(client, values.parentId, values.name)
          await verifyMedia(client, storage, values.imageMediaId)
          const slug = availableSlug(base, await findCategorySlugs(client, base))
          return String((await insertCategory(client, { ...values, slug })).id)
        })
      } catch (error) {
        throw categoryConflict(error)
      }
      return getOne(id)
    },
    async update(id, values) {
      try {
        await withTransaction(db, async (client) => {
          if (!await findCategoryById(client, id, { lock: true })) throw notFound()
          await verifyParent(client, values.parentId, id)
          await verifySiblingName(client, values.parentId, values.name, id)
          await verifyMedia(client, storage, values.imageMediaId)
          await updateCategory(client, id, values)
        })
      } catch (error) {
        throw categoryConflict(error)
      }
      return getOne(id)
    },
    async setStatus(id, isActive) {
      try {
        await withTransaction(db, async (client) => {
          await client.query("SELECT pg_advisory_xact_lock(hashtext('special-finds-catalog-status'))")
          if (!await findCategoryById(client, id, { lock: true })) throw notFound()
          if (!isActive && await categoryActiveProductCount(client, id)) {
            throw new HttpError(409, 'category_has_active_products', 'This category canâ€™t be archived while active products use it.')
          }
          await updateCategoryStatus(client, id, isActive)
        })
      } catch (error) {
        throw categoryConflict(error)
      }
      return getOne(id)
    },
    async delete(id) {
      try {
        await withTransaction(db, async (client) => {
          const category = await findCategoryById(client, id, { lock: true })
          if (!category) throw notFound()
          if (category.is_active) {
            throw new HttpError(409, 'category_active', 'Archive the category before deleting it.')
          }
          const blockers = await categoryDeleteBlockers(client, id)
          if (blockers.child_count) {
            throw new HttpError(409, 'category_has_children', 'Category cannot be deleted while it contains subcategories.')
          }
          if (blockers.product_count) {
            throw new HttpError(409, 'category_has_products', 'Category cannot be deleted while products use it.')
          }
          await deleteCategory(client, id)
        })
      } catch (error) {
        throw categoryConflict(error)
      }
    },
  })
}
