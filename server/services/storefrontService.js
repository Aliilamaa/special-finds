import { findLatestContent } from '../repositories/contentRepository.js'
import { findStoreSettings } from '../repositories/storeSettingsRepository.js'
import { withTransaction } from '../db/pool.js'
import { storeDetailsDto } from './storeDetailsService.js'
import { publicContentDto } from './websiteContentService.js'

export function createStorefrontService(db) {
  return Object.freeze({
    async get() {
      return withTransaction(db, async (client) => {
        await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY')
        const settingsRow = await findStoreSettings(client)
        const contentRows = await findLatestContent(client)
        return {
          settings: storeDetailsDto(settingsRow, { publicOnly: true }),
          content: publicContentDto(contentRows, settingsRow.free_delivery),
        }
      })
    },
  })
}
