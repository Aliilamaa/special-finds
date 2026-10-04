// Storefront shell navigation data (Phase 1C).
// Everything here is shell scaffolding, not business data:
//   - INSTAGRAM_URL is replaced from Store Details (Phase 4+).
//   - Categories live with the mock catalogue in mock-storefront.js.
// Components render these generically and must not hardcode any of it.

export const PRIMARY_LINKS = [
  { label: 'Home', to: '/', end: true },
  { label: 'Shop', to: '/shop' },
  { label: 'Categories', categories: true },
  { label: 'Track Order', to: '/track-order' },
]

// TEMPORARY placeholder — this is Instagram's homepage, NOT a Special Finds
// account. The real handle is unknown; do not present this as the business
// account. Replaced from Store Details later.
export const INSTAGRAM_URL = 'https://www.instagram.com/'
