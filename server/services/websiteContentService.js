import { withTransaction } from '../db/pool.js'
import {
  findLatestContent,
  findLatestVersion,
  insertContentVersion,
  lockContentSection,
} from '../repositories/contentRepository.js'
import { findHomepagePictures, saveHomepagePictures as persistHomepagePictures } from '../repositories/homepagePicturesRepository.js'
import { HttpError } from '../utils/http-error.js'

const BAR_SECTIONS = new Set(['announcement_bar'])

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
    policies: {
      delivery: contentDto('delivery_policy', latest.get('delivery_policy')),
      cancellationRefund: contentDto('cancellation_refund_policy', latest.get('cancellation_refund_policy')),
      privacy: contentDto('privacy_policy', latest.get('privacy_policy')),
      termsAndConditions: contentDto('terms_and_conditions', latest.get('terms_and_conditions')),
    },
  }
}

export function publicContentDto(rows) {
  const current = currentContentDto(rows)
  const publicBar = ({ isEnabled, text, publishedAt }) => ({ enabled: isEnabled, text, publishedAt })
  const publicPolicy = ({ title, body, publishedAt }) => ({ title, body, publishedAt })
  const announcementBar = publicBar(current.announcementBar)
  announcementBar.visible = announcementBar.enabled
  return {
    announcementBar,
    policies: Object.fromEntries(
      Object.entries(current.policies).map(([key, value]) => [key, publicPolicy(value)]),
    ),
  }
}

export function createWebsiteContentService(db, { mediaBaseUrl = '/media' } = {}) {
  return Object.freeze({
    async getCurrent() {
      const [rows, pictures] = await Promise.all([findLatestContent(db), findHomepagePictures(db)])
      return { ...currentContentDto(rows), homepagePictures: pictures.map((item) => ({ mediaId: String(item.media_file_id), url: `${mediaBaseUrl}/${item.storage_key}`, alt: item.alt_text, position: item.position })) }
    },
    async saveHomepagePictures(pictures) {
      return withTransaction(db, async (client) => {
        if (!await persistHomepagePictures(client, pictures)) throw new HttpError(422, 'validation_error', 'Choose valid uploaded images.', { fields: { pictures: 'One or more images are invalid. Upload them again.' } })
        const saved = await findHomepagePictures(client)
        return saved.map((item) => ({ mediaId: String(item.media_file_id), url: `${mediaBaseUrl}/${item.storage_key}`, alt: item.alt_text, position: item.position }))
      })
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
