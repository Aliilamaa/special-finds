import { SEARCH_TERMS_MAX } from '../../shared/limits.js'
import { HttpError } from '../utils/http-error.js'

const invalid = (fields) => new HttpError(422, 'validation_error', 'The request contains invalid fields.', { fields })
const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

export function validatePublicProductQuery(query) {
  const fields = {}
  for (const key of Object.keys(query)) if (!['category', 'brand', 'sort', 'search'].includes(key)) fields[key] = 'This filter is not supported.'
  const read = (key, max = 100) => {
    if (query[key] == null || query[key] === '') return ''
    if (typeof query[key] !== 'string' || query[key].length > max) { fields[key] = 'Enter a valid filter.'; return '' }
    return query[key].trim()
  }
  const category = read('category', 60)
  const brand = read('brand', 60)
  const sort = read('sort', 20)
  const search = read('search')
  if (category && !SLUG.test(category)) fields.category = 'Choose a valid Category.'
  if (brand && !SLUG.test(brand)) fields.brand = 'Choose a valid Brand.'
  if (sort && !['price-asc', 'price-desc'].includes(sort)) fields.sort = 'Choose a supported sort.'
  if (Object.keys(fields).length) throw invalid(fields)
  // Extra words are ignored, not refused: the first distinct ones still find what the shopper typed first.
  const terms = [...new Set(search.toLowerCase().split(/\s+/).filter(Boolean))].slice(0, SEARCH_TERMS_MAX)
  return { category, brand, sort, search: terms.join(' ') }
}

export function validatePublicProductSlug(value) {
  if (typeof value !== 'string' || !SLUG.test(value) || value.length > 100) throw invalid({ slug: 'Choose a valid Product.' })
  return value
}
