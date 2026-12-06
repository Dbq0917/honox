import { Hono } from 'hono'
import type { Context, MiddlewareHandler } from 'hono'
import { createMiddleware } from 'hono/factory'
import type { MaintenanceStore } from './store.js'
import { WRITE_METHODS } from './types.js'
import type { MaintenanceMode, MaintenanceState } from './types.js'

export const DEFAULT_MAINTENANCE_MESSAGE = '站点正在维护，写操作暂时关闭，刷新页面后请稍后再试。'

export interface MaintenanceGuardOptions {
  store: MaintenanceStore
  /** Methods considered writes. Defaults to POST/PUT/PATCH/DELETE. */
  methods?: readonly string[]
  /** Retry-After seconds advertised on rejection. Defaults to 300. */
  retryAfterSeconds?: number
  /** Message shown to users in the rejection body/page. */
  message?: string
  /**
   * Optional predicate run after the mode check; return false to let the
   * request through even while maintenance is on (e.g. the control plane).
   */
  skip?: (c: Context) => boolean | Promise<boolean>
  /** Called whenever a write is rejected, for metrics/logging. */
  onBlocked?: (c: Context, state: MaintenanceState) => void | Promise<void>
}

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}

export function renderMaintenancePage(state: MaintenanceState, message: string): string {
  const detail = state.reason ? `<p class="maintenance-detail">${escapeHtml(state.reason)}</p>` : ''
  return `<!DOCTYPE html>
<html lang="zh-CN">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta name="robots" content="noindex" />
    <title>维护中 · Maintenance</title>
    <style>
      body { margin: 0; font-family: system-ui, -apple-system, 'Segoe UI', sans-serif; background: #0f172a; color: #e2e8f0; display: grid; place-items: center; min-height: 100vh; }
      .card { max-width: 32rem; margin: 1.5rem; padding: 2rem; border: 1px solid #f59e0b; border-radius: 12px; background: #1e293b; }
      .badge { display: inline-block; padding: 0.25rem 0.75rem; border-radius: 999px; background: #f59e0b; color: #1c1917; font-weight: 700; font-size: 0.875rem; }
      h1 { font-size: 1.5rem; margin: 1rem 0 0.5rem; }
      p { line-height: 1.6; color: #cbd5e1; }
      .meta { font-size: 0.8rem; color: #94a3b8; }
    </style>
  </head>
  <body>
    <main class="card" data-maintenance-rejection="true" data-mode="${escapeHtml(state.mode)}" data-revision="${state.revision}">
      <span class="badge">MAINTENANCE</span>
      <h1>站点维护中，写入已暂时关闭</h1>
      <p>${escapeHtml(message)}</p>
      ${detail}
      <p class="meta">mode=${escapeHtml(state.mode)} · revision=${state.revision} · 请稍后重试</p>
    </main>
  </body>
</html>`
}

/**
 * Hono middleware that rejects mutating requests while the shared switch is
 * on. Reads (GET/HEAD/OPTIONS) always pass so pages and the header banner
 * keep rendering. The store read is wrapped so a storage fault can never
 * turn into a site-wide 500.
 */
export function maintenanceGuard(options: MaintenanceGuardOptions): MiddlewareHandler {
  const methods = new Set((options.methods ?? WRITE_METHODS).map((m) => m.toUpperCase()))
  const retryAfter = options.retryAfterSeconds ?? 300
  const message = options.message ?? DEFAULT_MAINTENANCE_MESSAGE

  return createMiddleware(async (c, next) => {
    let state: MaintenanceState
    try {
      state = options.store.getState()
    } catch {
      return next()
    }
    if (!state.enabled) {
      return next()
    }
    if (!methods.has(c.req.method.toUpperCase())) {
      return next()
    }
    if (options.skip && (await options.skip(c))) {
      return next()
    }

    await options.onBlocked?.(c, state)

    const headers: Record<string, string> = {
      'Retry-After': String(retryAfter),
      'Cache-Control': 'no-store',
      'X-Maintenance-Mode': 'true',
      'X-Maintenance-Revision': String(state.revision),
    }
    const accept = c.req.header('accept') ?? ''
    const wantsHtml = accept.includes('text/html') && !accept.includes('application/json')
    if (wantsHtml) {
      return c.html(renderMaintenancePage(state, message), 503, headers)
    }
    return c.json(
      {
        ok: false,
        error: 'maintenance_mode',
        mode: 'maintenance' as const,
        enabled: true as const,
        message,
        revision: state.revision,
        retryAfter,
      },
      503,
      headers
    )
  })
}

export interface MaintenanceRouterOptions {
  /** Required token for POST /toggle when set (header or body). */
  adminToken?: string
  /** Where browser form toggles are redirected after a successful change. */
  redirectAfter?: string
  message?: string
}

function tokenMatches(c: Context, provided: unknown, expected: string): boolean {
  const candidate =
    typeof provided === 'string' && provided.length > 0
      ? provided
      : (c.req.header('x-maintenance-token') ??
        (() => {
          const authorization = c.req.header('authorization') ?? ''
          return authorization.startsWith('Bearer ') ? authorization.slice(7) : ''
        })())
  if (typeof candidate !== 'string' || candidate.length === 0) return false
  if (candidate.length !== expected.length) return false
  let mismatch = 0
  for (let i = 0; i < expected.length; i += 1) {
    mismatch |= candidate.charCodeAt(i) ^ expected.charCodeAt(i)
  }
  return mismatch === 0
}

/**
 * Handler for `POST /toggle`: parses JSON or form payloads, applies the
 * transition to the shared store, and answers with JSON or a 303 redirect for
 * browser form posts. Reused by `createMaintenanceRouter` and HonoX file
 * routes.
 */
export function createMaintenanceToggleHandler(
  store: MaintenanceStore,
  options: MaintenanceRouterOptions = {}
): MiddlewareHandler {
  const redirectAfter = options.redirectAfter ?? '/maintenance'
  return createMiddleware(async (c): Promise<Response> => {
    if (options.adminToken && !tokenMatches(c, null, options.adminToken)) {
      return c.json({ ok: false, error: 'unauthorized' }, 401)
    }

    const contentType = c.req.header('content-type') ?? ''
    const isForm =
      contentType.includes('application/x-www-form-urlencoded') ||
      contentType.includes('multipart/form-data')
    let enabled: boolean | undefined
    let mode: MaintenanceMode | undefined
    let reason: string | undefined
    let actor: string | undefined

    try {
      if (contentType.includes('application/json')) {
        const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>
        if (typeof body.enabled === 'boolean') enabled = body.enabled
        if (body.mode === 'normal' || body.mode === 'maintenance') mode = body.mode
        if (typeof body.reason === 'string') reason = body.reason
        if (typeof body.actor === 'string') actor = body.actor
        if (
          options.adminToken &&
          !tokenMatches(c, body.token ?? body.adminToken, options.adminToken)
        ) {
          return c.json({ ok: false, error: 'unauthorized' }, 401)
        }
      } else if (isForm) {
        const body = await c.req.parseBody()
        const rawEnabled = typeof body.enabled === 'string' ? body.enabled : undefined
        if (rawEnabled === 'true' || rawEnabled === '1' || rawEnabled === 'on') enabled = true
        if (rawEnabled === 'false' || rawEnabled === '0' || rawEnabled === 'off') enabled = false
        if (
          typeof body.mode === 'string' &&
          (body.mode === 'normal' || body.mode === 'maintenance')
        ) {
          mode = body.mode
        }
        if (typeof body.reason === 'string') reason = body.reason
        if (typeof body.actor === 'string') actor = body.actor
      }
    } catch {
      return c.json({ ok: false, error: 'invalid_request_body' }, 400)
    }

    const nextMode: MaintenanceMode =
      mode ??
      (enabled === undefined
        ? store.getState().mode === 'maintenance'
          ? 'normal'
          : 'maintenance'
        : enabled
          ? 'maintenance'
          : 'normal')
    const state = store.setMode(nextMode, { reason, actor })

    const wantsHtml = (c.req.header('accept') ?? '').includes('text/html')
    if (isForm || wantsHtml) {
      return c.redirect(`${redirectAfter}?mode=${state.mode}&revision=${state.revision}`, 303)
    }
    return c.json({ ok: true, state })
  })
}

/**
 * Control plane for the switch: `GET /state` exposes the exact same state
 * the header and guard read, and `POST /toggle` changes it. This router is
 * intentionally not guarded by `maintenanceGuard`, otherwise the switch could
 * never be turned back off during maintenance.
 */
export function createMaintenanceRouter(
  store: MaintenanceStore,
  options: MaintenanceRouterOptions = {}
): Hono {
  const router = new Hono()

  router.get('/state', (c) => {
    c.header('Cache-Control', 'no-store')
    return c.json(store.getState())
  })

  router.post('/toggle', createMaintenanceToggleHandler(store, options))

  return router
}
