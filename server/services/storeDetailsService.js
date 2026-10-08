import { findStoreSettings, updateStoreSettings } from '../repositories/storeSettingsRepository.js'

export function storeDetailsDto(row, { publicOnly = false } = {}) {
  const dto = {
    supportEmail: row.support_email,
    businessPhone: row.business_phone,
    instagramUrl: row.instagram_url,
    freeDelivery: row.free_delivery,
    deliveryFeeInsideCents: row.delivery_fee_inside_cents,
    deliveryFeeOutsideCents: row.delivery_fee_outside_cents,
  }
  if (!publicOnly) {
    dto.orderNotificationEmail = row.order_notification_email
    dto.updatedAt = row.updated_at.toISOString()
  }
  return dto
}

export function createStoreDetailsService(db) {
  return Object.freeze({
    async get() {
      return storeDetailsDto(await findStoreSettings(db))
    },
    async update(values) {
      return storeDetailsDto(await updateStoreSettings(db, values))
    },
  })
}
