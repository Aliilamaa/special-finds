// Security sweep B2.3 (R29): every router matches paths exactly. Express 5 routers default to case-insensitive matching
// with an optional trailing slash, so /api/v1/AUTH/login or /api/v1/auth/login/ would reach the same handler as the
// canonical path that edge rules name. The app's own settings do not reach child routers.
export const ROUTER_OPTIONS = Object.freeze({ caseSensitive: true, strict: true })
