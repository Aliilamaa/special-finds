import { findLatestContent } from '../repositories/contentRepository.js'
import { findBrands } from '../repositories/brandRepository.js'
import { findCategories } from '../repositories/categoryRepository.js'
import { findStoreSettings } from '../repositories/storeSettingsRepository.js'
import { withTransaction } from '../db/pool.js'
import { storeDetailsDto } from './storeDetailsService.js'
import { publicBrandList } from './brandService.js'
import { publicCategoryTree } from './categoryService.js'
import { publicContentDto } from './websiteContentService.js'

export function createStorefrontService(db, { mediaBaseUrl = '/media' } = {}) {
  return Object.freeze({
    async get() {
      return withTransaction(db, async (client) => {
        await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY')
        const settingsRow = await findStoreSettings(client)
        const contentRows = await findLatestContent(client)
        const categoryRows = await findCategories(client)
        const brandRows = await findBrands(client)
        return {
          settings: storeDetailsDto(settingsRow, { publicOnly: true }),
          content: publicContentDto(contentRows, settingsRow.free_delivery),
          categories: publicCategoryTree(categoryRows, mediaBaseUrl),
          brands: publicBrandList(brandRows, mediaBaseUrl),
        }
      })
    },
  })
}
