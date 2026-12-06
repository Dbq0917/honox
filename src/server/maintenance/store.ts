import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { hostname } from 'node:os'
import { dirname, join } from 'node:path'
import { MAINTENANCE_FORMAT_VERSION } from './types.js'
import type {
  MaintenanceLogEntry,
  MaintenanceMode,
  MaintenanceState,
  MaintenanceStoreOptions,
  MaintenanceToggleOptions,
} from './types.js'

const STATE_FILENAME = 'maintenance-state.json'
const LOG_FILENAME = 'maintenance-audit.log.jsonl'
const LEGACY_FILENAME = 'maintenance.flag'

const BOOLEAN_TRUE = new Set(['true', '1', 'yes', 'on', 'y', 't'])
const BOOLEAN_FALSE = new Set(['false', '0', 'no', 'off', 'n', 'f'])

type Listener = (state: MaintenanceState) => void

const isMaintenanceMode = (value: unknown): value is MaintenanceMode =>
  value === 'normal' || value === 'maintenance'

/**
 * Parse the legacy boolean marker written by the previous single-boolean
 * version. Accepts a bare token (`true`, `1`, `on`, ...) with optional
 * whitespace/BOM, `key=value` style content, or an empty marker whose mere
 * existence means "maintenance on".
 */
export function parseLegacyBoolean(content: string): boolean | null {
  const trimmed = content.replace(/^\uFEFF/, '').trim()
  if (trimmed === '') {
    return true
  }
  const equalityMatch =
    /(?:^|\n)\s*(?:enabled|maintenance|mode|readonly|read_only)\s*[:=]\s*([^\s\r\n]+)/i.exec(
      trimmed
    )
  const token = (equalityMatch?.[1] ?? trimmed.split(/\s+/)[0] ?? '').toLowerCase()
  if (BOOLEAN_TRUE.has(token)) return true
  if (BOOLEAN_FALSE.has(token)) return false
  const bare = trimmed.toLowerCase()
  if (BOOLEAN_TRUE.has(bare)) return true
  if (BOOLEAN_FALSE.has(bare)) return false
  return null
}

function normalizeState(raw: unknown): MaintenanceState | null {
  if (typeof raw !== 'object' || raw === null) return null
  const record = raw as Record<string, unknown>
  let mode: MaintenanceMode | null = null
  if (isMaintenanceMode(record.mode)) {
    mode = record.mode
  } else if (typeof record.enabled === 'boolean') {
    mode = record.enabled ? 'maintenance' : 'normal'
  }
  if (!mode) return null
  const revision =
    typeof record.revision === 'number' && Number.isFinite(record.revision) && record.revision >= 0
      ? Math.floor(record.revision)
      : 0
  const updatedAt = typeof record.updatedAt === 'string' ? record.updatedAt : null
  const state: MaintenanceState = {
    formatVersion: MAINTENANCE_FORMAT_VERSION,
    mode,
    enabled: mode === 'maintenance',
    revision,
    updatedAt,
  }
  if (typeof record.updatedBy === 'string') state.updatedBy = record.updatedBy
  if (typeof record.reason === 'string') state.reason = record.reason
  return state
}

const initialState = (mode: MaintenanceMode): MaintenanceState => ({
  formatVersion: MAINTENANCE_FORMAT_VERSION,
  mode,
  enabled: mode === 'maintenance',
  revision: 0,
  updatedAt: null,
})

/**
 * File-backed maintenance switch shared by every instance/process.
 *
 * - Writes are atomic (temp file + rename), so readers never observe a
 *   half-written state file.
 * - `getState()` re-reads the file whenever its signature changes, which lets
 *   several instances on the same data directory converge without an in-memory
 *   broadcast.
 * - The legacy boolean marker is migrated into the JSON format on first read.
 * - Unreadable/corrupt state is quarantined and never thrown into requests.
 * - Every transition is appended to a JSON Lines audit log.
 */
export class MaintenanceStore {
  readonly stateFile: string
  readonly logFile: string
  readonly legacyFile: string
  readonly instanceId: string

  private readonly defaultMode: MaintenanceMode
  private readonly fallbackMode: MaintenanceMode
  private readonly now: () => Date
  private readonly listeners = new Set<Listener>()

  private state: MaintenanceState
  private fileSignature: string | null = null
  private loaded = false

  constructor(options: MaintenanceStoreOptions = {}) {
    const dataDir = options.dataDir ?? join(process.cwd(), '.honox-maintenance')
    mkdirSync(dataDir, { recursive: true })
    this.stateFile = options.stateFile ?? join(dataDir, STATE_FILENAME)
    this.logFile = options.logFile ?? join(dataDir, LOG_FILENAME)
    this.legacyFile = options.legacyFile ?? join(dataDir, LEGACY_FILENAME)
    this.instanceId =
      options.instanceId ?? `${hostname()}-${process.pid}-${Math.random().toString(36).slice(2, 8)}`
    this.defaultMode = options.defaultMode ?? 'normal'
    this.fallbackMode = options.fallbackMode ?? 'normal'
    this.now = options.now ?? (() => new Date())
    this.state = initialState(this.defaultMode)
  }

  /** Subscribe to in-process switch changes. */
  subscribe(listener: Listener): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  /** Return a snapshot of the current state, refreshing from disk first. */
  getState(): MaintenanceState {
    this.refresh()
    return { ...this.state }
  }

  isMaintenance(): boolean {
    return this.getState().enabled
  }

  enable(options: MaintenanceToggleOptions = {}): MaintenanceState {
    return this.setMode('maintenance', options)
  }

  disable(options: MaintenanceToggleOptions = {}): MaintenanceState {
    return this.setMode('normal', options)
  }

  toggle(options: MaintenanceToggleOptions = {}): MaintenanceState {
    return this.setMode(this.getState().enabled ? 'normal' : 'maintenance', options)
  }

  /**
   * Persist a mode transition. Re-reading first makes concurrent instances
   * and repeated calls idempotent: switching to the current mode is a no-op
   * (no revision bump, no duplicate log entry).
   */
  setMode(mode: MaintenanceMode, options: MaintenanceToggleOptions = {}): MaintenanceState {
    this.refresh()
    if (this.state.mode === mode) {
      return { ...this.state }
    }
    const from = this.state.mode
    const timestamp = this.now().toISOString()
    const next: MaintenanceState = {
      ...this.state,
      formatVersion: MAINTENANCE_FORMAT_VERSION,
      mode,
      enabled: mode === 'maintenance',
      revision: this.state.revision + 1,
      updatedAt: timestamp,
      updatedBy: options.actor ?? this.instanceId,
      reason: options.reason ?? this.state.reason,
    }
    this.persistAtomic(next)
    this.state = next
    this.fileSignature = this.currentFileSignature()
    this.appendLog({
      ts: timestamp,
      kind: 'switch',
      source: this.instanceId,
      revision: next.revision,
      from,
      to: mode,
      reason: options.reason,
    })
    for (const listener of this.listeners) {
      try {
        listener({ ...next })
      } catch {
        // Listener failures must not break the switch operation.
      }
    }
    return { ...next }
  }

  /** Read the audit log (newest last). Unparsable lines are skipped. */
  readLog(limit?: number): MaintenanceLogEntry[] {
    let content: string
    try {
      content = readFileSync(this.logFile, 'utf8')
    } catch {
      return []
    }
    const entries: MaintenanceLogEntry[] = []
    for (const line of content.split('\n')) {
      const trimmed = line.trim()
      if (!trimmed) continue
      try {
        entries.push(JSON.parse(trimmed) as MaintenanceLogEntry)
      } catch {
        // A torn log line must not break log reading.
      }
    }
    return typeof limit === 'number' ? entries.slice(-limit) : entries
  }

  /**
   * Reload the state when the file signature changed. Safe to call on every
   * request: a single stat when the file is unchanged.
   */
  refresh(): MaintenanceState {
    const signature = this.currentFileSignature()
    if (this.loaded && signature === this.fileSignature) {
      return { ...this.state }
    }
    this.loadFromDisk()
    this.loaded = true
    this.fileSignature = this.currentFileSignature()
    return { ...this.state }
  }

  private currentFileSignature(): string | null {
    try {
      const stats = statSync(this.stateFile)
      return `${stats.ino}:${stats.mtimeMs}:${stats.size}`
    } catch {
      return null
    }
  }

  private loadFromDisk(): void {
    if (existsSync(this.stateFile)) {
      let raw: string
      try {
        raw = readFileSync(this.stateFile, 'utf8')
      } catch (error) {
        this.quarantineAndFallback(`state file unreadable: ${String(error)}`)
        return
      }
      let parsed: unknown
      try {
        parsed = JSON.parse(raw)
      } catch {
        this.quarantineAndFallback('state file is not valid JSON (possibly half-written)')
        return
      }
      const normalized = normalizeState(parsed)
      if (!normalized) {
        this.quarantineAndFallback('state file has an unsupported or missing mode')
        return
      }
      this.state = normalized
      return
    }

    const legacy = this.readLegacyMarker()
    if (legacy !== null) {
      this.migrateLegacy(legacy)
      return
    }

    this.state = initialState(this.defaultMode)
  }

  private readLegacyMarker(): MaintenanceMode | null {
    if (!existsSync(this.legacyFile)) return null
    let content: string
    try {
      content = readFileSync(this.legacyFile, 'utf8')
    } catch {
      return null
    }
    const boolean = parseLegacyBoolean(content)
    if (boolean === null) {
      this.appendLog({
        ts: this.now().toISOString(),
        kind: 'corrupt',
        source: this.instanceId,
        detail: `legacy marker ${this.legacyFile} does not contain a readable boolean`,
      })
      return null
    }
    return boolean ? 'maintenance' : 'normal'
  }

  private migrateLegacy(mode: MaintenanceMode): void {
    const timestamp = this.now().toISOString()
    const next: MaintenanceState = {
      ...initialState(mode),
      revision: 1,
      updatedAt: timestamp,
      reason: 'migrated from legacy boolean marker',
    }
    this.state = next
    try {
      this.persistAtomic(next)
    } catch (error) {
      // Keep serving the migrated value in memory even if the new file cannot
      // be written; the switch must not take the site down.
      this.appendLog({
        ts: this.now().toISOString(),
        kind: 'corrupt',
        source: this.instanceId,
        detail: `legacy migration persist failed: ${String(error)}`,
      })
      return
    }
    this.appendLog({
      ts: timestamp,
      kind: 'migrate',
      source: this.instanceId,
      revision: next.revision,
      to: mode,
      detail: `legacy boolean marker ${this.legacyFile} migrated to ${this.stateFile}`,
    })
  }

  private quarantineAndFallback(detail: string): void {
    const timestamp = this.now().toISOString().replace(/[:.]/g, '-')
    const quarantinePath = `${this.stateFile}.corrupt-${timestamp}`
    try {
      renameSync(this.stateFile, quarantinePath)
    } catch {
      // If renaming fails we still fall back to a safe in-memory state.
    }
    this.state = initialState(this.fallbackMode)
    this.appendLog({
      ts: this.now().toISOString(),
      kind: 'corrupt',
      source: this.instanceId,
      to: this.fallbackMode,
      detail: `${detail}; quarantined to ${quarantinePath}`,
    })
  }

  private persistAtomic(state: MaintenanceState): void {
    mkdirSync(dirname(this.stateFile), { recursive: true })
    const tempFile = `${this.stateFile}.tmp-${process.pid}-${Math.random().toString(36).slice(2, 10)}`
    try {
      writeFileSync(tempFile, `${JSON.stringify(state, null, 2)}\n`, 'utf8')
      renameSync(tempFile, this.stateFile)
    } catch (error) {
      try {
        if (existsSync(tempFile)) {
          renameSync(tempFile, `${tempFile}.failed`)
        }
      } catch {
        // Best-effort cleanup.
      }
      throw error
    }
  }

  private appendLog(entry: MaintenanceLogEntry): void {
    try {
      mkdirSync(dirname(this.logFile), { recursive: true })
      appendFileSync(this.logFile, `${JSON.stringify(entry)}\n`, 'utf8')
    } catch {
      // Logging must never break the switch path.
    }
  }
}

export const createMaintenanceStore = (options?: MaintenanceStoreOptions): MaintenanceStore =>
  new MaintenanceStore(options)
