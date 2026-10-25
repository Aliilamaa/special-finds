export const ACTIVE_IMAGES_PER_PRODUCT = 8
export const MAX_UPLOAD_BYTES = 3 * 1024 * 1024
export const ACTIVE_OPTIONS_PER_PRODUCT = 3
export const ACTIVE_VALUES_PER_OPTION = 100
export const LIVE_VARIANTS_PER_PRODUCT = 200
// Checkout abuse controls (security sweep B5.1, owner decision D01, 2026-10-22).
export const ORDER_LINES_MAX = 20
export const ORDER_LINE_QUANTITY_MAX = 5
export const CHECKOUT_WINDOW_MINUTES = 10
/** Attempts per client (one IPv4 address or IPv6 /64) and in total per window; 409/422 attempts count too. */
export const CHECKOUT_ATTEMPTS_PER_CLIENT = 10
export const CHECKOUT_ATTEMPTS_GLOBAL = 60
/** Orders per customer email and, separately, per phone in 24 hours. */
export const ORDERS_PER_CONTACT_PER_DAY = 3
/** Customer emails (acknowledgment, cancellation) queued per 24 hours before new ones are held. */
export const CUSTOMER_EMAILS_PER_DAY = 200
/** Password-reset emails per Admin account per hour (owner decision 2026-10-25: the reset form is public without Access). */
export const ADMIN_RESET_EMAILS_PER_HOUR = 3
export const LOW_STOCK_THRESHOLD_MAX = 999
export const ADMIN_PAGE_SIZE = 10
/** Largest On hand a variant can hold, so no adjustment can overflow the stock column. */
export const STOCK_ON_HAND_MAX = 1_000_000
/** Storefront search uses at most this many distinct words (security sweep R15): each adds a LIKE over the catalogue. */
export const SEARCH_TERMS_MAX = 5
