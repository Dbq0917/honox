// @vitest-environment node
import { Hono } from 'hono'
import { jsxRenderer } from 'hono/jsx-renderer'
import { afterEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { MaintenanceBanner } from './header.js'
import { createMaintenanceRouter, maintenanceGuard } from './middleware.js'
import { MaintenanceStore } from './store.js'

const tempDirs: string[] = []

function makeDataDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'honox-mode-group-'))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

/** A site app: the shared control router plus a guarded business write route. */
function createSiteApp(store: MaintenanceStore) {
  const app = new Hono()
  app.route('/maintenance', createMaintenanceRouter(store))
  app.post('/write', maintenanceGuard({ store }), (c) =>
    c.json({ ok: true, message: 'written' }, 201)
  )
  app.get('/form', (c) => c.html('<form><input name="content" /></form>'))
  return app
}

/** A page app whose header banner and JSON API both read the same store. */
function createHeaderApp(store: MaintenanceStore) {
  const app = new Hono()
  app.use(
    '*',
    jsxRenderer(({ children }) => (
      <html>
        <head>
          <title>mode</title>
        </head>
        <body>{children}</body>
      </html>
    ))
  )
  app.get('/header', (c) => c.render(<MaintenanceBanner store={store} />))
  app.route('/api/mode', createMaintenanceRouter(store))
  return app
}

describe('mode', () => {
  describe('write rejection', () => {
    it('accepts writes while normal and rejects mutating requests with 503 when on', async () => {
      const store = new MaintenanceStore({ dataDir: makeDataDir() })
      const app = createSiteApp(store)

      const before = await app.request('/write', { method: 'POST', body: 'hello' })
      expect(before.status).toBe(201)
      expect(await before.json()).toEqual({ ok: true, message: 'written' })

      const toggled = await app.request('/maintenance/toggle', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ enabled: true, reason: 'pre-release freeze' }),
      })
      expect(toggled.status).toBe(200)
      const toggledBody = await toggled.json()
      expect(toggledBody.state).toMatchObject({ enabled: true, mode: 'maintenance', revision: 1 })

      const blocked = await app.request('/write', { method: 'POST', body: 'hello' })
      expect(blocked.status).toBe(503)
      expect(blocked.headers.get('retry-after')).toBe('300')
      expect(blocked.headers.get('x-maintenance-mode')).toBe('true')
      const blockedBody = await blocked.json()
      expect(blockedBody).toMatchObject({
        ok: false,
        error: 'maintenance_mode',
        enabled: true,
        revision: 1,
      })

      const htmlBlocked = await app.request('/write', {
        method: 'POST',
        headers: { accept: 'text/html' },
        body: 'hello',
      })
      expect(htmlBlocked.status).toBe(503)
      const html = await htmlBlocked.text()
      expect(html).toContain('data-maintenance-rejection')
      expect(html).toContain('维护')

      // Reads and pages keep serving so the header/banner stays visible.
      const state = await app.request('/maintenance/state')
      expect(state.status).toBe(200)
      expect((await state.json()).enabled).toBe(true)
      const formPage = await app.request('/form')
      expect(formPage.status).toBe(200)

      // The control plane stays reachable while maintenance is active.
      const resume = await app.request('/maintenance/toggle', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ enabled: false }),
      })
      expect(resume.status).toBe(200)
      const after = await app.request('/write', { method: 'POST' })
      expect(after.status).toBe(201)
    })

    it('makes every instance reject writes together via the shared state file', async () => {
      const dataDir = makeDataDir()
      const instanceA = new MaintenanceStore({ dataDir, instanceId: 'A' })
      const instanceB = new MaintenanceStore({ dataDir, instanceId: 'B' })
      const appA = createSiteApp(instanceA)
      const appB = createSiteApp(instanceB)

      expect((await appA.request('/write', { method: 'POST' })).status).toBe(201)
      expect((await appB.request('/write', { method: 'POST' })).status).toBe(201)

      // Flip on through instance A's control endpoint.
      const flip = await appA.request('/maintenance/toggle', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ mode: 'maintenance' }),
      })
      expect(flip.status).toBe(200)

      // Instance A rejects...
      expect((await appA.request('/write', { method: 'POST' })).status).toBe(503)
      // ...and instance B picks up the same file on its next request.
      const bBlocked = await appB.request('/write', { method: 'POST' })
      expect(bBlocked.status).toBe(503)
      expect((await bBlocked.json()).revision).toBe(1)

      // Turn off through B; A converges back to accepting writes.
      await appB.request('/maintenance/toggle', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ enabled: false }),
      })
      expect((await appB.request('/write', { method: 'POST' })).status).toBe(201)
      expect((await appA.request('/write', { method: 'POST' })).status).toBe(201)
    })
  })

  describe('page header', () => {
    it('renders the same state and revision as the JSON API', async () => {
      const store = new MaintenanceStore({ dataDir: makeDataDir() })
      const app = createHeaderApp(store)

      const normalHeader = await app.request('/header')
      expect(normalHeader.status).toBe(200)
      const normalHtml = await normalHeader.text()
      expect(normalHtml).toContain('data-maintenance-root')
      expect(normalHtml).toContain('data-enabled="false"')
      expect(normalHtml).not.toContain('data-maintenance-banner')

      store.enable({ reason: '页头与接口必须同一份' })

      const maintenanceHeader = await app.request('/header')
      const headerHtml = await maintenanceHeader.text()
      expect(headerHtml).toContain('data-enabled="true"')
      expect(headerHtml).toContain('data-mode="maintenance"')
      expect(headerHtml).toContain('data-revision="1"')
      expect(headerHtml).toContain('data-maintenance-banner')
      expect(headerHtml).toContain('页头与接口必须同一份')

      const api = await app.request('/api/mode/state')
      expect(api.status).toBe(200)
      const apiState = await api.json()
      expect(apiState).toMatchObject({ enabled: true, mode: 'maintenance', revision: 1 })

      // The header's machine-readable hooks agree with the API exactly.
      expect(headerHtml).toContain(`data-revision="${apiState.revision}"`)
      expect(headerHtml).toContain(`data-mode="${apiState.mode}"`)
    })
  })

  describe('restart persistence', () => {
    it('keeps the switch on and keeps rejecting after a process restart', async () => {
      const dataDir = makeDataDir()
      const beforeRestart = new MaintenanceStore({ dataDir, instanceId: 'process-1' })
      const appBefore = createSiteApp(beforeRestart)

      const enabled = await appBefore.request('/maintenance/toggle', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ enabled: true, reason: 'survive restart' }),
      })
      expect(enabled.status).toBe(200)
      expect((await appBefore.request('/write', { method: 'POST' })).status).toBe(503)

      // New process: fresh store instance against the same state directory.
      const afterRestartStore = new MaintenanceStore({ dataDir, instanceId: 'process-2' })
      const appAfter = createSiteApp(afterRestartStore)

      const stateRes = await appAfter.request('/maintenance/state')
      const state = await stateRes.json()
      expect(state).toMatchObject({
        enabled: true,
        mode: 'maintenance',
        revision: 1,
        reason: 'survive restart',
      })

      const writeAfterRestart = await appAfter.request('/write', { method: 'POST' })
      expect(writeAfterRestart.status).toBe(503)

      // The audit trail also survives.
      expect(afterRestartStore.readLog().some((entry) => entry.kind === 'switch')).toBe(true)
    })
  })
})
