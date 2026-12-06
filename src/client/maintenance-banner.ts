export interface MaintenanceStateLike {
  enabled: boolean
  mode?: string
  revision?: number
  message?: string | null
  reason?: string | null
}

export interface MaintenanceControllerOptions {
  /** JSON endpoint returning the shared MaintenanceState. */
  endpoint: string
  /** Container rendered by the server with `[data-maintenance-root]`. */
  root?: HTMLElement | null
  /** Poll interval in ms. `0` disables polling (events still work). */
  intervalMs?: number
  /** Injectable fetch (tests). */
  fetchImpl?: typeof fetch
  /** Injectable storage (tests / private mode). */
  storage?: Storage | null
  /** Injectable document (tests). */
  doc?: Document
  /** Injectable window for events/timers (tests). */
  win?: Window
  /** Intercept non-control form submissions while maintenance is on. */
  lockForms?: boolean
  /** localStorage key used for instant cross-tab sync. */
  storageKey?: string
  /** Default message when the state carries no reason/message. */
  message?: string
  onState?: (state: MaintenanceStateLike) => void
}

export interface MaintenanceController {
  start: () => void
  stop: () => void
  refresh: () => Promise<void>
  getState: () => MaintenanceStateLike
  /** Apply a state snapshot (used by storage events / tests). */
  apply: (state: MaintenanceStateLike) => void
}

export const DEFAULT_MAINTENANCE_CLIENT_MESSAGE = '站点正在维护，写操作暂时关闭，请稍后再试。'
export const MAINTENANCE_STORAGE_KEY = 'honox:maintenance:state'

const ROOT_SELECTOR = '[data-maintenance-root]'
const BANNER_SELECTOR = '[data-maintenance-banner]'
const NOTICE_SELECTOR = '[data-maintenance-form-notice]'

function asState(value: unknown): MaintenanceStateLike | null {
  if (typeof value !== 'object' || value === null) return null
  const record = value as Record<string, unknown>
  if (typeof record.enabled !== 'boolean') return null
  return {
    enabled: record.enabled,
    mode: typeof record.mode === 'string' ? record.mode : undefined,
    revision: typeof record.revision === 'number' ? record.revision : undefined,
    message: typeof record.message === 'string' ? record.message : null,
    reason: typeof record.reason === 'string' ? record.reason : null,
  }
}

function bannerMessage(state: MaintenanceStateLike, fallback: string): string {
  return state.reason || state.message || fallback
}

/**
 * Block form submissions while maintenance is active. Forms carrying
 * `data-maintenance-control` (the switch control plane) are exempt, matching
 * the server-side exemption of the toggle endpoint.
 */
export function installMaintenanceFormGuard(
  doc: Document,
  getState: () => MaintenanceStateLike,
  message: string = DEFAULT_MAINTENANCE_CLIENT_MESSAGE
): () => void {
  const onSubmit = (event: Event) => {
    const form = event.target instanceof HTMLFormElement ? event.target : null
    if (!form) return
    if (form.hasAttribute('data-maintenance-control')) return
    if (form.closest('[data-maintenance-control]')) return
    if (!getState().enabled) return
    event.preventDefault()
    event.stopPropagation()

    form.querySelectorAll(NOTICE_SELECTOR).forEach((node) => node.remove())
    const notice = doc.createElement('div')
    notice.setAttribute('data-maintenance-form-notice', '')
    notice.setAttribute('role', 'alert')
    notice.className = 'honox-maintenance-form-notice'
    notice.textContent = bannerMessage(getState(), message)
    if (form.parentElement) {
      form.parentElement.insertBefore(notice, form)
    } else {
      form.prepend(notice)
    }
    form.dispatchEvent(new CustomEvent('honox:maintenance-blocked', { bubbles: true }))
  }
  doc.addEventListener('submit', onSubmit, true)
  return () => doc.removeEventListener('submit', onSubmit, true)
}

/**
 * Keeps already-open tabs in sync with the server-side switch: polls the
 * shared state endpoint, syncs via `storage` events across tabs, updates the
 * server-rendered header in place, and blocks form writes as a client-side
 * first line of defense. The server guard remains the authoritative gate.
 */
export function createMaintenanceController(
  options: MaintenanceControllerOptions
): MaintenanceController {
  const doc = options.doc ?? (typeof document !== 'undefined' ? document : null)
  const win = options.win ?? (typeof window !== 'undefined' ? window : null)
  const storage = options.storage === undefined ? (win?.localStorage ?? null) : options.storage
  const storageKey = options.storageKey ?? MAINTENANCE_STORAGE_KEY
  const intervalMs = options.intervalMs ?? 2000
  const lockForms = options.lockForms ?? true
  const fallbackMessage = options.message ?? DEFAULT_MAINTENANCE_CLIENT_MESSAGE

  const root: HTMLElement | null =
    options.root !== undefined
      ? options.root
      : (doc?.querySelector<HTMLElement>(ROOT_SELECTOR) ?? null)

  const initialState: MaintenanceStateLike = {
    enabled: root?.dataset.enabled === 'true',
    mode: root?.dataset.mode ?? 'normal',
    revision: root?.dataset.revision ? Number(root.dataset.revision) : 0,
  }
  let state: MaintenanceStateLike = initialState
  let timer: ReturnType<typeof setInterval> | null = null
  let removeFormGuard: (() => void) | null = null
  let started = false

  const render = (next: MaintenanceStateLike) => {
    if (root) {
      root.dataset.enabled = next.enabled ? 'true' : 'false'
      if (next.mode) root.dataset.mode = next.mode
      if (typeof next.revision === 'number') root.dataset.revision = String(next.revision)
      const existing = root.querySelector<HTMLElement>(BANNER_SELECTOR)
      if (existing) existing.remove()
      if (next.enabled) {
        const banner = doc?.createElement('header') ?? null
        if (banner && doc) {
          banner.setAttribute('data-maintenance-banner', '')
          banner.setAttribute('role', 'status')
          banner.setAttribute('aria-live', 'polite')
          banner.className = 'honox-maintenance-banner'
          const badge = doc.createElement('span')
          badge.setAttribute('data-maintenance-badge', '')
          badge.className = 'honox-maintenance-banner__badge'
          badge.textContent = '维护中'
          const messageNode = doc.createElement('span')
          messageNode.setAttribute('data-maintenance-message', '')
          messageNode.className = 'honox-maintenance-banner__message'
          messageNode.textContent = bannerMessage(next, fallbackMessage)
          banner.append(badge, messageNode)
          root.append(banner)
        }
      }
    }
    options.onState?.(next)
  }

  const mirrorToStorage = (next: MaintenanceStateLike) => {
    if (!storage) return
    try {
      storage.setItem(storageKey, JSON.stringify(next))
    } catch {
      // Storage may be unavailable (private mode); polling still converges.
    }
  }

  const apply = (next: MaintenanceStateLike) => {
    state = next
    render(next)
    mirrorToStorage(next)
  }

  const refresh = async (): Promise<void> => {
    const fetchImpl = options.fetchImpl ?? win?.fetch ?? fetch
    try {
      const response = await fetchImpl(options.endpoint, {
        headers: { accept: 'application/json' },
        cache: 'no-store',
      })
      if (!response.ok) throw new Error(`maintenance state request failed: ${response.status}`)
      const parsed = asState(await response.json())
      if (!parsed) throw new Error('maintenance state response has an invalid shape')
      apply(parsed)
    } catch {
      // Keep the last known mode; a transient poll failure must not unlock
      // writes or hide an active maintenance banner.
      if (root) root.dataset.connection = 'error'
    }
  }

  const onStorage = (event: StorageEvent) => {
    if (event.key !== storageKey || !event.newValue) return
    const parsed = asState(JSON.parse(event.newValue))
    if (parsed) {
      state = parsed
      render(parsed)
    }
  }

  const onVisibility = () => {
    if (doc?.visibilityState === 'visible') void refresh()
  }

  const onFocus = () => {
    void refresh()
  }

  const start = () => {
    if (started || !doc) return
    started = true
    if (lockForms) {
      removeFormGuard = installMaintenanceFormGuard(doc, () => state, fallbackMessage)
    }
    win?.addEventListener('storage', onStorage)
    doc.addEventListener('visibilitychange', onVisibility)
    win?.addEventListener('focus', onFocus)
    if (intervalMs > 0) {
      timer = setInterval(() => void refresh(), intervalMs)
    }
    void refresh()
  }

  const stop = () => {
    if (!started) return
    started = false
    if (timer !== null) {
      clearInterval(timer)
      timer = null
    }
    removeFormGuard?.()
    removeFormGuard = null
    win?.removeEventListener('storage', onStorage)
    doc?.removeEventListener('visibilitychange', onVisibility)
    win?.removeEventListener('focus', onFocus)
  }

  return {
    start,
    stop,
    refresh,
    getState: () => state,
    apply,
  }
}
