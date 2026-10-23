import { Container, getContainer } from '@cloudflare/containers'
import { containerEnvironment, routeDeployment } from './router.js'

export class BackendContainer extends Container {
  defaultPort = 3000
  requiredPorts = [3000]
  pingEndpoint = 'localhost/api/v1/health/live'
  sleepAfter = '24h'
  enableInternet = true

  constructor(ctx, env) {
    super(ctx, env)
    this.envVars = containerEnvironment(env)
  }

  // The email outbox dispatcher needs one process to remain alive between requests.
  onActivityExpired() {
    this.renewActivityTimeout()
  }
}

export default {
  fetch(request, env) {
    return routeDeployment(request, env, {
      assets: env.ASSETS,
      backend: getContainer(env.BACKEND_CONTAINER, 'primary'),
    })
  },
}
