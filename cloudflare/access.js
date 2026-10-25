import { createRemoteJWKSet, errors, jwtVerify } from 'jose'

export const ACCESS_HEADERS = ['cf-access-jwt-assertion', 'cf-access-client-id', 'cf-access-client-secret']
const TEAM_DOMAIN = /^[a-z0-9-]+\.cloudflareaccess\.com$/
// Faults in the token itself are a 403; anything else (the team keys unreachable or invalid) is a 503.
const TOKEN_ERRORS = [
  errors.JWSInvalid, errors.JWTInvalid, errors.JWSSignatureVerificationFailed, errors.JWTExpired,
  errors.JWTClaimValidationFailed, errors.JOSEAlgNotAllowed, errors.JWKSNoMatchingKey, errors.JWKSMultipleMatchingKeys,
]
const REFUSALS = { 403: 'Forbidden', 404: 'Not found', 503: 'Service unavailable' }

export const refuse = (status) => new Response(REFUSALS[status], {
  status,
  headers: { 'Cache-Control': 'no-store', 'Content-Type': 'text/plain; charset=utf-8', 'X-Content-Type-Options': 'nosniff' },
})

/**
 * Who may pass, from verified Access claims: an allowlisted human (non-empty sub, listed email, no common_name),
 * or a service token (empty sub, the configured client ID as common_name, no email), which only staging accepts.
 */
export function accessIdentityAllowed(claims, { allowedEmails, serviceClientId, deployEnv }) {
  if (typeof claims.sub === 'string' && claims.sub && claims.common_name === undefined) {
    return typeof claims.email === 'string' && allowedEmails.includes(claims.email.toLowerCase())
  }
  return deployEnv === 'staging' && claims.sub === '' && claims.email === undefined && claims.common_name === serviceClientId
}

// One key set per team per isolate; jose caches the fetched keys and rate-limits refetches.
const teamKeys = new Map()
function keysFor(team) {
  if (!teamKeys.has(team)) teamKeys.set(team, createRemoteJWKSet(new URL(`https://${team}/cdn-cgi/access/certs`)))
  return teamKeys.get(team)
}

/**
 * The Cloudflare Access check, run before any routing: on staging for the whole host (assets, API, media and
 * WebSocket upgrades alike), on production for the Admin and auth surface. Returns the request to route, with the
 * Access headers removed, or the refusal to send. Missing configuration fails closed; only staging needs (and
 * accepts) a service token. No identity header is added: Admin APIs still need the app session.
 */
export async function accessGate(request, env, { keys } = {}) {
  const team = env.ACCESS_TEAM_DOMAIN?.trim()
  const audience = env.ACCESS_AUD?.trim()
  const allowedEmails = (env.ACCESS_ALLOWED_EMAILS ?? '').split(',').map((email) => email.trim().toLowerCase()).filter(Boolean)
  const serviceClientId = env.DEPLOY_ENV === 'staging' ? env.ACCESS_SERVICE_CLIENT_ID?.trim() : null
  const host = URL.canParse(env.APP_ORIGIN) ? new URL(env.APP_ORIGIN).host : null
  if (!team || !TEAM_DOMAIN.test(team) || !audience || !allowedEmails.length || (env.DEPLOY_ENV === 'staging' && !serviceClientId) || !host) return refuse(503)
  if (new URL(request.url).host !== host) return refuse(404)

  const token = request.headers.get('cf-access-jwt-assertion')
  if (!token) return refuse(403)
  let claims
  try {
    ({ payload: claims } = await jwtVerify(token, keys ?? keysFor(team), {
      algorithms: ['RS256'],
      issuer: `https://${team}`,
      audience,
      requiredClaims: ['exp'], // nbf is checked whenever present
      clockTolerance: 30,
    }))
  } catch (error) {
    return refuse(TOKEN_ERRORS.some((type) => error instanceof type) ? 403 : 503)
  }
  if (!accessIdentityAllowed(claims, { allowedEmails, serviceClientId, deployEnv: env.DEPLOY_ENV })) return refuse(403)

  const headers = new Headers(request.headers)
  for (const name of ACCESS_HEADERS) headers.delete(name)
  return new Request(request, { headers })
}
