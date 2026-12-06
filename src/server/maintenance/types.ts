export const MAINTENANCE_FORMAT_VERSION = 1 as const

export type MaintenanceMode = 'normal' | 'maintenance'

export const MAINTENANCE_MODES = ['normal', 'maintenance'] as const

export const WRITE_METHODS = ['POST', 'PUT', 'PATCH', 'DELETE'] as const

/**
 * The single on-disk state shape shared by every instance.
 * `enabled` is the boolean view of `mode`; both are kept in sync so that
 * older readers and the current header/API can agree on one value.
 */
export interface MaintenanceState {
  formatVersion: typeof MAINTENANCE_FORMAT_VERSION
  mode: MaintenanceMode
  enabled: boolean
  /** Monotonic revision, incremented on every persisted switch change. */
  revision: number
  /** ISO timestamp of the last switch change, or null when never changed. */
  updatedAt: string | null
  /** Who/what changed the switch (instance id, operator, ...). */
  updatedBy?: string
  /** Human readable reason shown in the header banner. */
  reason?: string
}

export type MaintenanceLogKind = 'switch' | 'migrate' | 'corrupt' | 'startup'

export interface MaintenanceLogEntry {
  ts: string
  kind: MaintenanceLogKind
  source: string
  revision?: number
  from?: MaintenanceMode
  to?: MaintenanceMode
  reason?: string
  detail?: string
}

export interface MaintenanceStoreOptions {
  /** Directory that holds the state, log and legacy marker files. */
  dataDir?: string
  /** Override the new-format state file path. */
  stateFile?: string
  /** Override the append-only audit log path (JSON Lines). */
  logFile?: string
  /**
   * Path of the legacy boolean marker left by the previous version.
   * A bare `true`/`false`/`1`/`0`/`on`/`off`/`yes`/`no` content is read;
   * an empty marker file is treated as `true` (presence means maintenance).
   */
  legacyFile?: string
  /** Identity of this process/instance, recorded in the audit log. */
  instanceId?: string
  /** Mode used when no state exists yet. Defaults to `normal`. */
  defaultMode?: MaintenanceMode
  /**
   * Mode used when the state file is corrupt and is quarantined.
   * Defaults to `normal` so a damaged file can never take the site down;
   * set to `maintenance` to fail closed while releasing writes.
   */
  fallbackMode?: MaintenanceMode
  /** Clock injected for deterministic tests. */
  now?: () => Date
}

export interface MaintenanceToggleOptions {
  reason?: string
  actor?: string
}

export interface MaintenanceRejectionBody {
  ok: false
  error: 'maintenance_mode'
  mode: 'maintenance'
  enabled: true
  message: string
  revision: number
  retryAfter: number
}
