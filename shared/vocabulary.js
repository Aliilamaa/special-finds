export const API_PREFIX = '/api/v1'

export const NODE_ENVIRONMENTS = ['development', 'test', 'production']

// DEPLOY_ENV: which deployment this process belongs to, independent of NODE_ENV.
export const DEPLOY_ENVIRONMENTS = ['production', 'staging', 'development', 'test']

// Production resources that no other environment may point at (site, media and sender hosts; the bucket).
export const PRODUCTION_HOSTS = ['specialfindslb.com', 'www.specialfindslb.com', 'media.specialfindslb.com']
// Production media, and the retained pre-launch bucket (old QA uploads): no other environment may use either.
export const PRODUCTION_BUCKETS = ['special-finds-media-production', 'special-finds-media']

// Security sweep B1.3 (R29): the only API path shape the app serves: /api/v1 plus lowercase segments, no trailing
// slash, no empty, dot or percent-encoded segment. The Worker and Express both refuse anything else under /api with
// a 404 before routing, so a path-based edge rule cannot be bypassed with a case, slash or encoding variant.
export const CANONICAL_API_PATH = /^\/api\/v1(\/[a-z0-9][a-z0-9_-]*)+$/
export const isApiPath = (pathname) => /^\/api(\/|$)/i.test(pathname)
