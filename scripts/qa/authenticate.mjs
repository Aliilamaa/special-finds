import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { chromium } from 'playwright'

const baseUrl = process.env.SF_QA_BASE_URL ?? 'http://localhost:5173'
const target = new URL(baseUrl)
if (!['localhost', '127.0.0.1', '[::1]'].includes(target.hostname)) throw new Error('Authentication QA is restricted to localhost or loopback URLs.')
const profile = join(tmpdir(), 'special-finds-qa-chromium')
const sessionState = async (page) => page.evaluate(async () => {
  try {
    const response = await fetch('/api/v1/auth/me', { credentials: 'same-origin', headers: { Accept: 'application/json' } })
    const body = response.status === 200 ? await response.json() : null
    return { status: response.status, authenticatedAdmin: Boolean(body?.admin?.id) }
  } catch { return { status: 0, authenticatedAdmin: false } }
})
async function waitForAdminSession(page) {
  const deadline = Date.now() + 15 * 60 * 1000
  while (Date.now() < deadline) {
    const path = new URL(page.url()).pathname
    const adminRoute = path === '/admin' || (path.startsWith('/admin/') && !path.startsWith('/admin/login'))
    if (adminRoute) {
      const first = await sessionState(page)
      if (first.authenticatedAdmin) {
        await page.waitForTimeout(300)
        const confirmed = await sessionState(page)
        if (confirmed.authenticatedAdmin) return confirmed
      }
    }
    await page.waitForTimeout(250)
  }
  throw new Error('Timed out waiting for a confirmed Admin session on /admin or /admin/*.')
}
await mkdir(profile, { recursive: true })

const context = await chromium.launchPersistentContext(profile, {
  headless: false,
  viewport: { width: 1440, height: 1000 },
})
try {
  const page = context.pages()[0] ?? await context.newPage()
  await page.goto(`${baseUrl}/admin`, { waitUntil: 'domcontentloaded' })
  let session = await sessionState(page)
  if (!session.authenticatedAdmin) {
    await page.goto(`${baseUrl}/admin/login`, { waitUntil: 'domcontentloaded' })
    console.log('Sign in manually in this isolated Chromium window. Credentials are not read or saved by the harness.')
    session = await waitForAdminSession(page)
  }
  if (!session.authenticatedAdmin) throw new Error(`The local app did not confirm an authenticated Admin session (${session.status}).`)
  console.log('Authenticated local Admin session verified through /api/v1/auth/me. Isolated profile retained outside the repository.')
} finally {
  await context.close()
}
