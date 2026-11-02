export const draftProduct = (changes = {}) => ({
  name: null, description: null, productSku: null, categoryId: null, brandId: null,
  basePriceCents: null, salePriceCents: null, isBestSeller: false,
  isKdRecommendation: false, kdRecommendationOrder: null, media: [], options: [],
  variants: [{ id: null, key: 'default', valueKeys: [], sku: null, priceOverrideCents: null, salePriceOverrideCents: null, onHand: null, threshold: null, mediaKey: null, isActive: true }],
  acknowledgeStockBelowReserved: false,
  ...changes,
})

export async function productReferences(db) {
  const brandId = String((await db.query("INSERT INTO brands(name,slug,position) VALUES('Fixture Brand','fixture-brand',1) RETURNING id")).rows[0].id)
  const categoryId = String((await db.query("INSERT INTO categories(name,slug,position) VALUES('Fixture Category','fixture-category',1) RETURNING id")).rows[0].id)
  return { brandId, categoryId }
}
