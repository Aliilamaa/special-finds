import { Container, getContainer } from '@cloudflare/containers'
import { STAGED_MEDIA_CLEANUP_MARKER, STAGED_MEDIA_CLEANUP_PATH } from '../shared/internal-jobs.js'
import { containerEnvironment, routeDeployment } from './router.js'

// Set by the Worker on every request it passes to the Container object; never forwarded to the Container.
const CONFIGURATION_HEADER = 'x-container-configuration'

async function fingerprint(values) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(values)))
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('')
}

export class BackendContainer extends Container {
  defaultPort = 3000
  requiredPorts = [3000]
  pingEndpoint = 'localhost/api/v1/health/live'
  enableInternet = true

  constructor(ctx, env) {
    super(ctx, env)
    this.envVars = containerEnvironment(env)
    // Production keeps its one instance up for the email dispatcher. Staging sleeps after 15 idle minutes (an open
    // Admin socket counts as activity) and starts again on the next request.
    this.keepAlive = env.DEPLOY_ENV !== 'staging'
    this.sleepAfter = this.keepAlive ? '24h' : '15m'
    // A running Container keeps the configuration it started with: Worker deploys and secret changes (credentials,
    // MAINTENANCE_MODE) don't reach it. When this object starts on a new Worker version, stop an instance started from
    // other values, so the next request starts one with the current configuration. Only a hash is stored.
    ctx.blockConcurrencyWhile(async () => {
      this.configuration = await fingerprint(this.envVars)
      if (ctx.container.running && await ctx.storage.get('configuration') !== this.configuration) await this.stop()
    })
    this.resetWhileRunning = ctx.container.running
    console.log('container object started', JSON.stringify({ running: ctx.container.running }))
  }

  // The lifecycle in the logs, at most once per alarm (every 3 minutes or less): whether the instance runs, the requests
  // and sockets still open, and the seconds left before an idle staging instance is stopped.
  async alarm(alarmProps) {
    // Staging only: Cloudflare resets this object now and then without a deploy ("Durable Object reset because its code
    // was updated", seen 2026-10-24), and the library's constructor restarts the idle timer each time, so an idle
    // instance could run indefinitely. Keep the deadline across a reset (saved here, at most one alarm stale).
    if (!this.keepAlive) {
      const saved = await this.ctx.storage.get('idleStopAt')
      if (this.resetWhileRunning && saved < this.sleepAfterMs && this.inflightRequests === 0) this.sleepAfterMs = saved
      this.resetWhileRunning = false
      await this.ctx.storage.put('idleStopAt', this.sleepAfterMs)
    }
    console.log('container alarm', JSON.stringify({ running: this.ctx.container.running, open: this.inflightRequests, idleStopInS: Math.round((this.sleepAfterMs - Date.now()) / 1000) }))
    return super.alarm(alarmProps)
  }

  // A variable or secret change gives the Worker new values at once, but a running object keeps its own (rehearsed on
  // Cloudflare 2026-10-23: over 4 minutes). Reset a stale object; this request fails and the next one starts the
  // object, and so the Container, on the current version.
  // ponytail: assumes one deployed version at a time; a percentage split between versions with different values would
  // reset the object on alternating requests. Deploy at 100% (the `wrangler deploy` default).
  fetch(request) {
    const current = request.headers.get(CONFIGURATION_HEADER)
    if (current && current !== this.configuration) this.ctx.abort('Container configuration changed')
    const headers = new Headers(request.headers)
    headers.delete(CONFIGURATION_HEADER)
    return super.fetch(new Request(request, { headers }))
  }

  onStart() {
    return this.ctx.storage.put('configuration', this.configuration)
  }

  onActivityExpired() {
    return this.keepAlive ? this.renewActivityTimeout() : super.onActivityExpired()
  }
}

export default {
  fetch(request, env) {
    const container = getContainer(env.BACKEND_CONTAINER, 'primary')
    return routeDeployment(request, env, {
      assets: env.ASSETS,
      backend: {
        async fetch(backendRequest) {
          const headers = new Headers(backendRequest.headers)
          headers.set(CONFIGURATION_HEADER, await fingerprint(containerEnvironment(env)))
          return container.fetch(new Request(backendRequest, { headers }))
        },
      },
    })
  },
  // Production hourly trigger; staging has no scheduled cleanup.
  scheduled(_event, env, ctx) {
    ctx.waitUntil((async () => {
      const container = getContainer(env.BACKEND_CONTAINER, 'primary')
      const headers = new Headers({
        [CONFIGURATION_HEADER]: await fingerprint(containerEnvironment(env)),
        'x-sf-internal-job': STAGED_MEDIA_CLEANUP_MARKER,
        Origin: env.APP_ORIGIN,
      })
      const response = await container.fetch(new Request(`http://container${STAGED_MEDIA_CLEANUP_PATH}`, { method: 'POST', headers }))
      if (!response.ok) {
        throw Object.assign(new Error(`Staged media cleanup returned HTTP ${response.status}.`), { status: response.status })
      }
      const result = await response.json().catch(() => null)
      console.log('staged media cleanup dispatch completed', JSON.stringify(result?.cleanup ?? {}))
    })().catch((error) => {
      console.error('staged media cleanup dispatch failed', JSON.stringify({ errorClass: error?.constructor?.name ?? 'Error', status: error?.status }))
      throw error
    }))
  },
}
