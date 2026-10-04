// TEMPORARY development mock catalogue (Phase 2A/2B). NOT the client's real
// products, categories, brands or prices. Every export here is replaced by the
// backend/API later: catalogue data from the product API, the category tree
// from Admin → Categories, the promotion from Store Details. The shapes below are what the UI reads, so the API
// only has to supply the same fields.
//
// One catalogue feeds every surface: header categories, Home (New arrivals,
// brands, categories) and Shop. Do not add per-page product lists.
//
// Money is integer cents (USD): 4800 = $48. Never use floats for money.

// Temporary mock photography (development only; replaced by the product and
// category images the API returns). Imported so Vite fingerprints them.
import bagsCategoryImage from '../assets/mock/categories/bags.png'
import shoesCategoryImage from '../assets/mock/categories/shoes.png'
import bag01 from '../assets/mock/products/bag-01.png'
import bag02 from '../assets/mock/products/bag-02.png'
import bag03 from '../assets/mock/products/bag-03.png'
import bag04 from '../assets/mock/products/bag-04.png'
import bag05 from '../assets/mock/products/bag-05.png'
import bag06 from '../assets/mock/products/bag-06.png'
import bag07 from '../assets/mock/products/bag-07.png'
import bag08 from '../assets/mock/products/bag-08.png'
import shoe01 from '../assets/mock/products/shoe-01.png'
import shoe02 from '../assets/mock/products/shoe-02.png'
import shoe03 from '../assets/mock/products/shoe-03.png'
import shoe04 from '../assets/mock/products/shoe-04.png'
import shoe05 from '../assets/mock/products/shoe-05.png'
import shoe06 from '../assets/mock/products/shoe-06.png'
import shoe07 from '../assets/mock/products/shoe-07.png'
import shoe08 from '../assets/mock/products/shoe-08.png'

// Deliberately generic names so they can never be mistaken for real
// suppliers. Slugs are stable: Home links to /shop?brand=<slug>. No logo
// artwork exists, so the tiles render the name as text.
export const MOCK_BRANDS = [
  { slug: 'brand-one', name: 'Brand One', logo: null },
  { slug: 'brand-two', name: 'Brand Two', logo: null },
  { slug: 'brand-three', name: 'Brand Three', logo: null },
  { slug: 'brand-four', name: 'Brand Four', logo: null },
  { slug: 'brand-five', name: 'Brand Five', logo: null },
  { slug: 'brand-six', name: 'Brand Six', logo: null },
]

// Recursive tree of any depth: { slug, name, image?, children? }. Nothing in
// the UI knows about Bags or Shoes specifically. `image` ({ src, alt }) is the
// Home category card photo; null or missing shows the neutral placeholder.
export const MOCK_CATEGORIES = [
  {
    slug: 'bags',
    name: 'Bags',
    image: { src: bagsCategoryImage, alt: 'Bags' },
    children: [
      { slug: 'shoulder-bags', name: 'Shoulder Bags' },
      { slug: 'tote-bags', name: 'Tote Bags' },
      { slug: 'handbags', name: 'Handbags' },
      { slug: 'mini-bags', name: 'Mini Bags' },
      { slug: 'crossbody-bags', name: 'Crossbody Bags' },
    ],
  },
  {
    slug: 'shoes',
    name: 'Shoes',
    image: { src: shoesCategoryImage, alt: 'Shoes' },
    children: [
      { slug: 'sneakers', name: 'Sneakers' },
      { slug: 'heels', name: 'Heels' },
      { slug: 'sandals', name: 'Sandals' },
      { slug: 'flats', name: 'Flats' },
    ],
  },
]

// Development helper for the mock option/variant data (the API will send the
// same optionGroups + variants shape). Every combination of the groups' values
// becomes a variant with a stable id ('Rose' or 'Rose/38'). `stock` is the
// default count per variant; `stockOverrides` sets a value or combination
// (0 = out of stock); `priceByValue` gives a value its own regular price (the
// "From" products). product.priceCents stays the lowest variant price.
const SIZES = { id: 'size', name: 'Size', values: ['36', '37', '38', '39', '40'] }
const colors = (...values) => ({ id: 'color', name: 'Color', values })

function mockVariants({
  groups,
  priceCents,
  salePriceCents,
  stock,
  stockOverrides = {},
  priceByValue = {},
  lowStockThreshold,
}) {
  const combinations = groups.reduce(
    (combos, group) => combos.flatMap((combo) => group.values.map((value) => [...combo, value])),
    [[]],
  )
  return {
    optionGroups: groups,
    variants: combinations.map((values) => {
      const id = values.join('/')
      return {
        id,
        options: Object.fromEntries(groups.map((group, i) => [group.id, values[i]])),
        priceCents: values.reduce((price, value) => priceByValue[value] ?? price, priceCents),
        ...(salePriceCents != null && { salePriceCents }),
        stock: stockOverrides[id] ?? stock,
        ...(lowStockThreshold != null && { lowStockThreshold }),
      }
    }),
  }
}

// Product fields:
//   slug            stable URL id (/product/<slug>), derived from the id
//   category        slug of the product's own (leaf) category
//   brand/brandSlug display name + stable slug, as an API would denormalise
//   priceCents      regular price; for hasPriceRange it is the lowest variant
//   salePriceCents  optional, only counts when below priceCents
//   hasPriceRange   variants at different prices, shown as "From $X"
//   images          [{ src, alt }]; the card shows the first, and an empty
//                   or missing list falls back to the neutral placeholder
//   optionGroups    [{ id, name, values }]; every group must be chosen
//   variants        [{ id, options: { groupId: value }, priceCents,
//                   salePriceCents?, stock, lowStockThreshold? }]; stock 0 =
//                   out of stock. A variant is low on stock only once Admin
//                   has saved its threshold (Inventory → Threshold); there is
//                   no default. isLowStock stays the product-level "Only a
//                   few left" flag: some variant in stock at or below its own.
//   description     optional plain text from Admin → Products, shown under
//                   the name on the product page (line breaks kept). None
//                   exist yet and none are invented (PRODUCT.md), so no
//                   mock product has one and the page shows nothing there.
//   isKdRecommendation     Admin → Products "KD Recommendation" toggle
//                   (absent = off). Home shows every one, the cart the first
//                   three not already in it, and only while the product is
//                   in stock: kdRecommendations() in utils/catalog.js.
//   kdRecommendationOrder  kd's order for them, set beside the toggle
//                   (ascending, unique). Not the catalogue order.
//
// Coverage: 8 new arrivals + 8 not; sale, "From", low stock and normal prices
// in both Bags and Shoes; brands spread so category → brand options differ
// (Brand Three, Five, Six only in Shoes; Brand One, Four only in Bags).
// Order matters for Home: it shows the first four new arrivals, chosen to
// cover normal, sale, "From" and low-stock cards.
export const MOCK_PRODUCTS = [
  {
    id: 'mock-luna-shoulder-bag',
    slug: 'luna-shoulder-bag',
    name: 'Luna Shoulder Bag',
    brand: 'Brand One',
    brandSlug: 'brand-one',
    category: 'shoulder-bags',
    images: [
      { src: bag01, alt: 'Dusty rose leather shoulder bag with a curved top handle' },
    ],
    priceCents: 6800,
    isNewArrival: true,
    ...mockVariants({
      groups: [colors('Rose', 'Ivory', 'Black')],
      priceCents: 6800,
      stock: 5,
      stockOverrides: { Black: 0 },
    }),
  },
  {
    id: 'mock-strappy-heels',
    slug: 'strappy-heels',
    name: 'Strappy Heels',
    brand: 'Brand Six',
    brandSlug: 'brand-six',
    category: 'heels',
    images: [
      { src: shoe06, alt: 'Rose strappy block-heel sandal' },
    ],
    priceCents: 6900,
    salePriceCents: 5500,
    isNewArrival: true,
    ...mockVariants({
      groups: [colors('Rose', 'Ivory'), SIZES],
      priceCents: 6900,
      salePriceCents: 5500,
      stock: 3,
      stockOverrides: { 'Ivory/37': 0, 'Ivory/38': 0 },
    }),
  },
  {
    id: 'mock-platform-sneakers',
    slug: 'platform-sneakers',
    name: 'Platform Sneakers',
    brand: 'Brand Five',
    brandSlug: 'brand-five',
    category: 'sneakers',
    images: [
      { src: shoe03, alt: 'Ivory flat loafer with a gold bar' },
    ],
    priceCents: 7800,
    hasPriceRange: true,
    isNewArrival: true,
    ...mockVariants({
      groups: [colors('Ivory', 'Blush'), SIZES],
      priceCents: 7800,
      stock: 5,
      stockOverrides: { 'Blush/36': 0 },
      priceByValue: { Blush: 8400 },
    }),
  },
  {
    id: 'mock-structured-handbag',
    slug: 'structured-handbag',
    name: 'Structured Handbag',
    brand: 'Brand Four',
    brandSlug: 'brand-four',
    category: 'handbags',
    images: [
      { src: bag04, alt: 'Structured rose top-handle bag with a gold lock' },
    ],
    priceCents: 8900,
    isLowStock: true,
    isNewArrival: true,
    ...mockVariants({
      groups: [colors('Rose', 'Black')],
      priceCents: 8900,
      stock: 2,
      lowStockThreshold: 2,
      stockOverrides: { Black: 1 },
    }),
  },
  {
    id: 'mock-classic-tote-bag',
    slug: 'classic-tote-bag',
    name: 'Classic Tote Bag',
    brand: 'Brand Two',
    brandSlug: 'brand-two',
    category: 'tote-bags',
    images: [
      { src: bag02, alt: 'Rose leather tote bag with a hanging tag' },
    ],
    priceCents: 5900,
    isNewArrival: true,
    ...mockVariants({
      groups: [colors('Rose', 'Taupe')],
      priceCents: 5900,
      stock: 6,
    }),
  },
  {
    id: 'mock-mini-evening-bag',
    slug: 'mini-evening-bag',
    name: 'Mini Evening Bag',
    brand: 'Brand Two',
    brandSlug: 'brand-two',
    category: 'mini-bags',
    images: [
      { src: bag08, alt: 'Soft gathered ivory evening bag' },
    ],
    priceCents: 4500,
    salePriceCents: 3600,
    isNewArrival: true,
    ...mockVariants({
      groups: [colors('Ivory', 'Black')],
      priceCents: 4500,
      salePriceCents: 3600,
      stock: 3,
    }),
  },
  {
    id: 'mock-everyday-sneakers',
    slug: 'everyday-sneakers',
    name: 'Everyday Sneakers',
    brand: 'Brand Three',
    brandSlug: 'brand-three',
    category: 'sneakers',
    images: [
      { src: shoe04, alt: 'Ivory and blush low-top leather sneaker' },
    ],
    priceCents: 7500,
    isNewArrival: true,
    ...mockVariants({
      groups: [colors('Ivory', 'Blush'), SIZES],
      priceCents: 7500,
      stock: 6,
      stockOverrides: { 'Blush/40': 0 },
    }),
  },
  {
    id: 'mock-pointed-flats',
    slug: 'pointed-flats',
    name: 'Pointed Flats',
    brand: 'Brand Six',
    brandSlug: 'brand-six',
    category: 'flats',
    images: [
      { src: shoe05, alt: 'Ivory pointed slingback flat' },
    ],
    priceCents: 5600,
    isNewArrival: true,
    isKdRecommendation: true,
    kdRecommendationOrder: 4,
    ...mockVariants({
      groups: [colors('Ivory', 'Rose'), SIZES],
      priceCents: 5600,
      stock: 4,
      stockOverrides: { 'Rose/39': 0 },
    }),
  },
  {
    id: 'mock-everyday-shoulder-bag',
    slug: 'everyday-shoulder-bag',
    name: 'Everyday Shoulder Bag',
    brand: 'Brand Four',
    brandSlug: 'brand-four',
    category: 'shoulder-bags',
    images: [
      { src: bag05, alt: 'Ivory quilted shoulder bag with a gold clasp' },
    ],
    priceCents: 5400,
    salePriceCents: 4200,
    isNewArrival: false,
    isKdRecommendation: true,
    kdRecommendationOrder: 1,
    ...mockVariants({
      groups: [colors('Ivory', 'Blush')],
      priceCents: 5400,
      salePriceCents: 4200,
      stock: 3,
    }),
  },
  {
    id: 'mock-soft-everyday-tote',
    slug: 'soft-everyday-tote',
    name: 'Soft Everyday Tote',
    brand: 'Brand One',
    brandSlug: 'brand-one',
    category: 'tote-bags',
    images: [
      { src: bag06, alt: 'Blush leather bucket bag with a drawstring tie' },
    ],
    priceCents: 4800,
    hasPriceRange: true,
    isNewArrival: false,
    ...mockVariants({
      groups: [colors('Blush', 'Taupe')],
      priceCents: 4800,
      stock: 4,
      priceByValue: { Taupe: 5600 },
    }),
  },
  {
    id: 'mock-mini-crossbody-bag',
    slug: 'mini-crossbody-bag',
    name: 'Mini Crossbody Bag',
    brand: 'Brand One',
    brandSlug: 'brand-one',
    category: 'crossbody-bags',
    images: [
      { src: bag03, alt: 'Small ivory crossbody bag with a flap and gold clasp' },
    ],
    priceCents: 3900,
    isNewArrival: false,
    isKdRecommendation: true,
    kdRecommendationOrder: 5,
    ...mockVariants({
      groups: [colors('Ivory', 'Rose', 'Black')],
      priceCents: 3900,
      stock: 4,
      stockOverrides: { Rose: 0 },
    }),
  },
  {
    id: 'mock-woven-crossbody-bag',
    slug: 'woven-crossbody-bag',
    name: 'Woven Crossbody Bag',
    brand: 'Brand Four',
    brandSlug: 'brand-four',
    category: 'crossbody-bags',
    images: [
      { src: bag07, alt: 'Rose crossbody bag with a gold turn-lock' },
    ],
    priceCents: 5200,
    isLowStock: true,
    isNewArrival: false,
    isKdRecommendation: true,
    kdRecommendationOrder: 3,
    ...mockVariants({
      groups: [colors('Rose')],
      priceCents: 5200,
      stock: 1,
      lowStockThreshold: 2,
    }),
  },
  {
    id: 'mock-block-heel-sandals',
    slug: 'block-heel-sandals',
    name: 'Block Heel Sandals',
    brand: 'Brand Three',
    brandSlug: 'brand-three',
    category: 'sandals',
    images: [
      { src: shoe01, alt: 'Rose ankle-strap block-heel sandal' },
    ],
    priceCents: 6200,
    isNewArrival: false,
    isKdRecommendation: true,
    kdRecommendationOrder: 2,
    ...mockVariants({
      groups: [colors('Rose', 'Ivory'), SIZES],
      priceCents: 6200,
      stock: 4,
      stockOverrides: { 'Ivory/36': 0, 'Ivory/40': 0 },
    }),
  },
  {
    id: 'mock-minimal-sandals',
    slug: 'minimal-sandals',
    name: 'Minimal Sandals',
    brand: 'Brand Two',
    brandSlug: 'brand-two',
    category: 'sandals',
    images: [
      { src: shoe07, alt: 'Ivory block-heel mule with a gold bar' },
    ],
    priceCents: 3800,
    isLowStock: true,
    isNewArrival: false,
    ...mockVariants({
      groups: [colors('Ivory'), SIZES],
      priceCents: 3800,
      stock: 1,
      lowStockThreshold: 2,
      stockOverrides: { 'Ivory/40': 0 },
    }),
  },
  {
    id: 'mock-classic-flats',
    slug: 'classic-flats',
    name: 'Classic Flats',
    brand: 'Brand Five',
    brandSlug: 'brand-five',
    category: 'flats',
    images: [
      { src: shoe08, alt: 'Blush pointed flat with an ankle strap' },
    ],
    priceCents: 4900,
    isNewArrival: false,
    ...mockVariants({
      groups: [colors('Blush', 'Black'), SIZES],
      priceCents: 4900,
      stock: 5,
      stockOverrides: { 'Black/36': 0 },
    }),
  },
  {
    id: 'mock-slingback-heels',
    slug: 'slingback-heels',
    name: 'Slingback Heels',
    brand: 'Brand Three',
    brandSlug: 'brand-three',
    category: 'heels',
    images: [
      { src: shoe02, alt: 'Rose suede pointed stiletto pump' },
    ],
    priceCents: 7400,
    salePriceCents: 6100,
    isNewArrival: false,
    isKdRecommendation: true,
    kdRecommendationOrder: 6,
    ...mockVariants({
      groups: [colors('Rose', 'Black'), SIZES],
      priceCents: 7400,
      salePriceCents: 6100,
      stock: 3,
      stockOverrides: { 'Rose/40': 0 },
    }),
  },
]

// Automatic promotion state, read by the storefront announcement bar and by
// checkout (free delivery wins over any fee; orders keep the fee they were
// shown). Scheduling (dates, first of the month) belongs to Store Details /
// business logic later; both only read the flag.
export const MOCK_PROMOTION = {
  freeDelivery: true,
}

// Store Details (Admin): the delivery fee in cents for each zone, inside and
// outside Beirut, used when free delivery is off. Not set yet and never
// invented, so checkout would show it as "To be confirmed" and no numeric
// total; a number here makes the fee and total appear on new orders.
export const MOCK_STORE = {
  deliveryFeeInsideCents: null,
  deliveryFeeOutsideCents: null,
}
