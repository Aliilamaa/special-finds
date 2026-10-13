import { STOCK_ON_HAND_MAX } from '../../shared/limits.js'
import { withTransaction } from '../db/pool.js'
import { needsBelowReservedAcknowledgement, stockMovement } from '../domain/product.js'
import {
  findInventory,
  findInventoryRow,
  findMovements,
  insertStockMovement,
  inventoryCounts,
  lockVariantStock,
  setVariantStock,
  setVariantThreshold,
} from '../repositories/inventoryRepository.js'
import { HttpError } from '../utils/http-error.js'

const notFound = () => new HttpError(404, 'variant_not_found', 'Variant not found.')
const counts = (row) => ({ all: row.all_rows, inStock: row.in_stock, lowStock: row.low_stock, outOfStock: row.out_of_stock })

function rowDto(row, baseUrl) {
  return {
    variantId: String(row.variant_id),
    productId: String(row.product_id),
    productName: row.product_name ?? '',
    productStatus: row.product_status,
    sku: row.sku ?? '',
    options: row.options,
    image: row.image_key ? { url: `${baseUrl}/${row.image_key}` } : null,
    onHand: row.on_hand,
    reserved: Number(row.reserved),
    available: Number(row.available),
    threshold: row.threshold,
    stockState: row.stock_state,
  }
}

function movementDto(row) {
  return {
    id: String(row.id),
    change: row.quantity_change,
    stockAfter: row.stock_after,
    reason: row.reason,
    source: row.source,
    note: row.note,
    at: row.created_at.toISOString(),
    by: row.admin_name ?? null,
    orderNumber: row.order_number ?? null,
  }
}

export function createInventoryService({ db, baseUrl = '/media' }) {
  return Object.freeze({
    async list(filters) {
      const { rows, counts: row } = await findInventory(db, filters)
      return {
        items: rows.map((item) => rowDto(item, baseUrl)),
        pagination: { page: filters.page, pageSize: filters.pageSize, total: row.total, pages: Math.max(1, Math.ceil(row.total / filters.pageSize)) },
        counts: counts(row),
      }
    },

    /** Overview: Restock needed = out-of-stock variants (SKUs), never products. */
    async summary() {
      const row = await inventoryCounts(db)
      return { ...counts(row), restockNeeded: row.out_of_stock }
    },

    async movements(variantId, page) {
      const [row, { rows, total }] = await Promise.all([findInventoryRow(db, variantId), findMovements(db, variantId, page)])
      if (!row) throw notFound()
      return { items: rows.map(movementDto), pagination: { ...page, total, pages: Math.max(1, Math.ceil(total / page.pageSize)) } }
    },

    /**
     * One transaction: lock the variant, read Reserved after the lock (new
     * order lines need that row too, so none can slip in), refuse a negative
     * or oversized On hand outright, ask for the acknowledgement only for the
     * below-Reserved case, then change the stock and write its one movement.
     */
    async adjust(variantId, { delta, reason, note, acknowledgeStockBelowReserved }, adminId) {
      await withTransaction(db, async (client) => {
        const current = await lockVariantStock(client, variantId)
        if (!current) throw notFound()
        const onHand = current.stock ?? 0
        const next = onHand + delta
        if (next < 0) {
          throw new HttpError(409, 'stock_below_zero', `On hand cannot go below 0. At most ${onHand} can be removed.`, { details: { onHand, maxRemovable: onHand } })
        }
        if (next > STOCK_ON_HAND_MAX) throw new HttpError(422, 'validation_error', 'The request contains invalid fields.', { fields: { delta: `On hand cannot exceed ${STOCK_ON_HAND_MAX}.` } })
        if (needsBelowReservedAcknowledgement(onHand, next, current.reserved) && !acknowledgeStockBelowReserved) {
          throw new HttpError(409, 'stock_below_reserved', 'On hand would be below the quantity reserved by orders.', { details: { onHand, requestedOnHand: next, reserved: current.reserved } })
        }
        const movement = stockMovement(onHand, next)
        await setVariantStock(client, variantId, next)
        await insertStockMovement(client, { variantId, change: movement.change, after: movement.after, reason, source: 'inventory', note, adminId })
      })
      return rowDto(await findInventoryRow(db, variantId), baseUrl)
    },

    async setThreshold(variantId, threshold) {
      if (!await setVariantThreshold(db, variantId, threshold)) throw notFound()
      return rowDto(await findInventoryRow(db, variantId), baseUrl)
    },
  })
}
