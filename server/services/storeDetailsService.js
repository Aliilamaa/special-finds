import { withTransaction } from '../db/pool.js'
import { deleteOtherSessionsForAdmin } from '../repositories/adminSessionRepository.js'
import { deletePasswordResetsForAdmin } from '../repositories/passwordResetRepository.js'
import { findStoreSettings, lockStoreSettings, updateStoreSettings } from '../repositories/storeSettingsRepository.js'
import { insertSecurityEvent, SECURITY_EVENTS } from '../security/events.js'
import { HttpError } from '../utils/http-error.js'

export function storeDetailsDto(row, { publicOnly = false } = {}) {
  const dto = {
    supportEmail: row.support_email,
    businessPhone: row.business_phone,
    instagramUrl: row.instagram_url,
    freeDelivery: row.free_delivery,
    deliveryFeeInsideCents: row.delivery_fee_inside_cents,
    deliveryFeeOutsideCents: row.delivery_fee_outside_cents,
    // The kill switch (B5.1): the storefront says so before anyone fills in checkout. Changed via /admin/checkout.
    checkoutPaused: row.checkout_paused,
  }
  if (!publicOnly) {
    dto.orderNotificationEmail = row.order_notification_email
    dto.updatedAt = row.updated_at.toISOString()
  }
  return dto
}

export function createStoreDetailsService(db, { authService } = {}) {
  return Object.freeze({
    async get() {
      return storeDetailsDto(await findStoreSettings(db))
    },

    /**
     * Saves Store Details (audited). Changing the new-order email, where every order announcement goes, needs the
     * current password, signs out the Admin's other sessions, cancels unused reset links and notifies the old
     * address (security sweep R05, T-A15).
     */
    async update({ currentPassword, ...values }, { adminId, sessionTokenHash, req } = {}) {
      const before = (await findStoreSettings(db)).order_notification_email
      const changesEmail = (values.orderNotificationEmail ?? null) !== (before ?? null)
      if (changesEmail) await authService.verifyStepUp(adminId, currentPassword, req)
      const row = await withTransaction(db, async (client) => {
        // The step-up covered the change from `before`; anything saved meanwhile needs a fresh look.
        if ((await lockStoreSettings(client)).order_notification_email !== before) {
          throw new HttpError(409, 'store_details_changed', 'Store Details changed in another session. Reload and try again.')
        }
        const saved = await updateStoreSettings(client, values)
        await insertSecurityEvent(client, { event: SECURITY_EVENTS.storeDetailsChanged, outcome: 'success', adminId, req })
        if (changesEmail) {
          await deleteOtherSessionsForAdmin(client, adminId, sessionTokenHash)
          await deletePasswordResetsForAdmin(client, adminId)
          await insertSecurityEvent(client, { event: SECURITY_EVENTS.notificationEmailChanged, outcome: 'success', adminId, req })
        }
        return saved
      })
      if (changesEmail) await authService.notify(before ?? req?.admin?.email, 'notification_email_changed', req)
      return storeDetailsDto(row)
    },
  })
}
