import { DEFAULT_MAINTENANCE_MESSAGE } from './middleware.js'
import type { MaintenanceStore } from './store.js'
import type { MaintenanceState } from './types.js'

export interface MaintenanceBannerProps {
  /** Explicit snapshot; prefer passing the store for the shared source. */
  state?: MaintenanceState
  /** Store whose current state the header reads (same source as the API/guard). */
  store?: MaintenanceStore
  /** Override the default banner message. */
  message?: string
  /** Render the banner even when normal (used by live clients as a hook). */
  alwaysRenderRoot?: boolean
}

/**
 * Server-rendered maintenance header. It reads the exact same store/snapshot
 * as `/maintenance/state` and the write guard, so the page header and the API
 * can never disagree about the mode. The stable `data-maintenance-*` hooks
 * are reused by the live client controller for already-open tabs.
 */
export function MaintenanceBanner({
  state,
  store,
  message = DEFAULT_MAINTENANCE_MESSAGE,
  alwaysRenderRoot = false,
}: MaintenanceBannerProps) {
  const snapshot = state ?? store?.getState()
  const enabled = snapshot?.enabled ?? false
  const revision = snapshot?.revision ?? 0
  const mode = snapshot?.mode ?? 'normal'
  const text = snapshot?.reason || message

  return (
    <div
      data-maintenance-root=''
      data-enabled={enabled ? 'true' : 'false'}
      data-mode={mode}
      data-revision={revision}
    >
      {enabled && (
        <header
          class='honox-maintenance-banner'
          data-maintenance-banner=''
          role='status'
          aria-live='polite'
        >
          <span class='honox-maintenance-banner__badge' data-maintenance-badge=''>
            维护中
          </span>
          <span class='honox-maintenance-banner__message' data-maintenance-message=''>
            {text}
          </span>
        </header>
      )}
      {alwaysRenderRoot && !enabled && <span data-maintenance-placeholder='' hidden />}
    </div>
  )
}

/**
 * Standalone header that reads a store on every render. Convenient for the
 * global `_renderer.tsx` layout where no route props are available.
 */
export function MaintenanceHeader({
  store,
  message,
}: {
  store: MaintenanceStore
  message?: string
}) {
  return <MaintenanceBanner store={store} message={message} />
}
