import { withTransaction } from '../db/pool.js'
import {
  findLatestContent,
  findLatestVersion,
  insertContentVersion,
  lockContentSection,
} from '../repositories/contentRepository.js'

const BAR_SECTIONS = new Set(['announcement_bar', 'text_bar'])

function contentDto(section, row) {
  const base = {
    section,
    version: row?.version ?? null,
    publishedAt: row?.published_at?.toISOString() ?? null,
  }
  return BAR_SECTIONS.has(section)
    ? { ...base, isEnabled: row?.is_enabled ?? false, text: row?.body ?? '' }
    : { ...base, title: row?.title ?? '', body: row?.body ?? '' }
}

export function currentContentDto(rows) {
  const latest = new Map(rows.map((row) => [row.section, row]))
  return {
    announcementBar: contentDto('announcement_bar', latest.get('announcement_bar')),
    textBar: contentDto('text_bar', latest.get('text_bar')),
    policies: {
      delivery: contentDto('delivery_policy', latest.get('delivery_policy')),
      cancellationRefund: contentDto('cancellation_refund_policy', latest.get('cancellation_refund_policy')),
      privacy: contentDto('privacy_policy', latest.get('privacy_policy')),
      termsAndConditions: contentDto('terms_and_conditions', latest.get('terms_and_conditions')),
    },
  }
}

export function publicContentDto(rows, freeDelivery) {
  const current = currentContentDto(rows)
  const publicBar = ({ isEnabled, text, publishedAt }) => ({ enabled: isEnabled, text, publishedAt })
  const publicPolicy = ({ title, body, publishedAt }) => ({ title, body, publishedAt })
  const announcementBar = publicBar(current.announcementBar)
  announcementBar.visible = announcementBar.enabled && freeDelivery
  return {
    announcementBar,
    textBar: publicBar(current.textBar),
    policies: Object.fromEntries(
      Object.entries(current.policies).map(([key, value]) => [key, publicPolicy(value)]),
    ),
  }
}

export function createWebsiteContentService(db) {
  return Object.freeze({
    async getCurrent() {
      return currentContentDto(await findLatestContent(db))
    },
    async publish(section, values, adminId) {
      const row = await withTransaction(db, async (client) => {
        await lockContentSection(client, section)
        const version = Number(await findLatestVersion(client, section)) + 1
        return insertContentVersion(client, { section, version, ...values, adminId })
      })
      return contentDto(section, row)
    },
  })
}
