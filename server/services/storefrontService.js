import { findLatestContent } from '../repositories/contentRepository.js'
import { findBrands } from '../repositories/brandRepository.js'
import { findCategories } from '../repositories/categoryRepository.js'
import { findStoreSettings } from '../repositories/storeSettingsRepository.js'
import { findHomepagePictures } from '../repositories/homepagePicturesRepository.js'
import { storeDetailsDto } from './storeDetailsService.js'
import { publicBrandList } from './brandService.js'
import { publicCategoryTree } from './categoryService.js'
import { publicContentDto } from './websiteContentService.js'

export function createStorefrontService(db, { mediaBaseUrl = '/media' } = {}) {
  return Object.freeze({
    // Four independent reads at once (one database round trip, not seven): every storefront
    // page load waits on this. A save landing between them is picked up on the next load.
    async get() {
      const [settingsRow, contentRows, categoryRows, brandRows, pictureRows] = await Promise.all([
        findStoreSettings(db), findLatestContent(db), findCategories(db), findBrands(db), findHomepagePictures(db),
      ])
      const content = publicContentDto(contentRows)
      content.homepagePictures = pictureRows.map((item) => ({ url: `${mediaBaseUrl}/${item.storage_key}`, alt: item.alt_text, position: item.position }))
      return {
        settings: storeDetailsDto(settingsRow, { publicOnly: true }),
        content,
        categories: publicCategoryTree(categoryRows, mediaBaseUrl),
        brands: publicBrandList(brandRows, mediaBaseUrl),
      }
    },
  })
}
