/**
 * Versioned, path + release scoped state box.
 *
 * Every write is stamped with a monotonic sequence number. Readers only
 * accept envelopes whose sequence is newer than the one they already hold;
 * anything older, malformed or bound to another path/release is discarded.
 * Envelopes carry a format version so data left behind by an older release
 * can never be decoded as the current shape.
 */

export const STATE_BOX_FORMAT = 'honox.state-box' as const
export const STATE_BOX_VERSION = 1 as const
export const DEFAULT_STATE_NAMESPACE = 'honox:state'

export interface StateEnvelope<T = unknown> {
  format: typeof STATE_BOX_FORMAT
  version: number
  /** Route path (地址) the state belongs to. */
  path: string
  /** Release/build number (发布号) the state was written by. */
  release: string
  /** Monotonic write order inside this path + release box. */
  seq: number
  /** Unique id of the writer instance (tab/window). */
  writer: string
  /** Epoch milliseconds of the write. */
  at: number
  data: T
}

export type StateDecodeReason =
  | 'empty'
  | 'invalid-json'
  | 'not-envelope'
  | 'unsupported-version'
  | 'path-mismatch'
  | 'release-mismatch'
  | 'bad-seq'

export type StateDecodeResult<T = unknown> =
  | { ok: true; envelope: StateEnvelope<T> }
  | { ok: false; reason: StateDecodeReason; raw: string | null }

export interface StateScope {
  path: string
  release: string
}

export function stateBoxStorageKey(
  path: string,
  release: string,
  namespace: string = DEFAULT_STATE_NAMESPACE
): string {
  return `${namespace}:${encodeURIComponent(path)}:${encodeURIComponent(release)}`
}

export function createWriterId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}

const isPlainRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/**
 * Decode and validate a raw storage value for the expected scope.
 * Mismatched or unreadable payloads are reported instead of thrown so the
 * caller can drop them and keep serving defaults.
 */
export function decodeStateEnvelope<T = unknown>(
  raw: string | null | undefined,
  scope: StateScope
): StateDecodeResult<T> {
  if (raw == null || raw === '') {
    return { ok: false, reason: 'empty', raw: raw ?? null }
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return { ok: false, reason: 'invalid-json', raw }
  }

  if (!isPlainRecord(parsed) || parsed.format !== STATE_BOX_FORMAT) {
    return { ok: false, reason: 'not-envelope', raw }
  }
  if (parsed.version !== STATE_BOX_VERSION) {
    return { ok: false, reason: 'unsupported-version', raw }
  }
  if (parsed.path !== scope.path) {
    return { ok: false, reason: 'path-mismatch', raw }
  }
  if (parsed.release !== scope.release) {
    return { ok: false, reason: 'release-mismatch', raw }
  }
  if (!Number.isSafeInteger(parsed.seq) || (parsed.seq as number) < 0) {
    return { ok: false, reason: 'bad-seq', raw }
  }
  if (!('data' in parsed)) {
    return { ok: false, reason: 'not-envelope', raw }
  }

  return {
    ok: true,
    envelope: parsed as unknown as StateEnvelope<T>,
  }
}

export type StateListener<T> = (data: T | undefined, envelope: StateEnvelope<T> | null) => void

export interface StateBoxOptions extends StateScope {
  namespace?: string
  /**
   * Storage backend. When omitted the box uses `globalThis.localStorage`
   * when available; pass `null` for an in-memory-only box (SSR/tests).
   */
  storage?: Storage | null
  now?: () => number
  writerId?: string
  /** Listen to cross-window `storage` events. Defaults to true. */
  sync?: boolean
  /** Called when a stored payload for this box cannot be accepted. */
  onDiscard?: (info: { key: string; reason: StateDecodeReason }) => void
  /** Called when persisting fails (e.g. quota or private mode). */
  onStorageError?: (error: unknown) => void
}

function resolveStorage(storage: Storage | null | undefined): Storage | null {
  if (storage !== undefined) {
    return storage
  }
  try {
    const candidate = globalThis.localStorage
    return candidate ?? null
  } catch {
    return null
  }
}

function resolveWindow(): Window | null {
  try {
    return typeof window !== 'undefined' ? window : null
  } catch {
    return null
  }
}

/**
 * A single state box for one `(path, release)` pair.
 *
 * The box keeps a high-water sequence. Local writes always advance it;
 * remote envelopes from other windows are applied only when they carry a
 * larger sequence. Stale or invalid writes are ignored.
 */
export class StateBox<T = unknown> {
  readonly path: string
  readonly release: string
  readonly namespace: string
  readonly key: string
  readonly writerId: string

  private readonly storageBackend: Storage | null
  private readonly now: () => number
  private readonly onDiscard?: StateBoxOptions['onDiscard']
  private readonly onStorageError?: StateBoxOptions['onStorageError']
  private readonly listeners = new Set<StateListener<T>>()
  private envelope: StateEnvelope<T> | null = null
  private highSeq = 0
  private storageEventHandler: ((event: StorageEvent) => void) | null = null
  private destroyed = false

  constructor(options: StateBoxOptions) {
    this.path = options.path
    this.release = options.release
    this.namespace = options.namespace ?? DEFAULT_STATE_NAMESPACE
    this.key = stateBoxStorageKey(this.path, this.release, this.namespace)
    this.writerId = options.writerId ?? createWriterId()
    this.now = options.now ?? (() => Date.now())
    this.onDiscard = options.onDiscard
    this.onStorageError = options.onStorageError
    this.storageBackend = resolveStorage(options.storage)

    const loaded = this.readStored()
    if (loaded) {
      this.envelope = loaded
      this.highSeq = loaded.seq
    }

    const shouldSync = options.sync ?? true
    if (shouldSync && this.storageBackend) {
      const win = resolveWindow()
      if (win && typeof win.addEventListener === 'function') {
        this.storageEventHandler = (event) => this.handleStorageEvent(event)
        win.addEventListener('storage', this.storageEventHandler)
      }
    } else {
      this.storageEventHandler = null
    }
  }

  /** Current accepted data, or `undefined` when the box is empty. */
  get(): T | undefined {
    return this.envelope?.data
  }

  /** Current accepted envelope (with sequence metadata). */
  getEnvelope(): StateEnvelope<T> | null {
    return this.envelope
  }

  /** Highest sequence accepted by this box. */
  get sequence(): number {
    return this.highSeq
  }

  /**
   * Write a new state snapshot. The sequence is advanced from the newest
   * envelope observable in storage so concurrent writers keep an order.
   */
  set(data: T): StateEnvelope<T> {
    if (this.destroyed) {
      throw new Error(`StateBox ${this.key} has been destroyed`)
    }

    const latest = this.readStored()
    if (latest && latest.seq > this.highSeq) {
      this.envelope = latest
      this.highSeq = latest.seq
    }

    const envelope: StateEnvelope<T> = {
      format: STATE_BOX_FORMAT,
      version: STATE_BOX_VERSION,
      path: this.path,
      release: this.release,
      seq: this.highSeq + 1,
      writer: this.writerId,
      at: this.now(),
      data,
    }
    this.highSeq = envelope.seq
    this.envelope = envelope
    this.persist(envelope)
    this.emit()
    return envelope
  }

  /** Update the current snapshot with a producer function. */
  update(producer: (previous: T | undefined) => T): StateEnvelope<T> {
    return this.set(producer(this.get()))
  }

  /** Subscribe to accepted local and cross-window changes. */
  subscribe(listener: StateListener<T>): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  /** Drop the persisted box and reset the in-memory snapshot. */
  discard(): void {
    if (this.storageBackend) {
      try {
        this.storageBackend.removeItem(this.key)
      } catch (error) {
        this.onStorageError?.(error)
      }
    }
    this.envelope = null
    this.highSeq = 0
    this.emit()
  }

  /** Remove cross-window listeners and release subscriptions. */
  destroy(): void {
    if (this.destroyed) {
      return
    }
    this.destroyed = true
    if (this.storageEventHandler) {
      const win = resolveWindow()
      win?.removeEventListener('storage', this.storageEventHandler)
    }
    this.listeners.clear()
  }

  private persist(envelope: StateEnvelope<T>): void {
    if (!this.storageBackend) {
      return
    }
    try {
      this.storageBackend.setItem(this.key, JSON.stringify(envelope))
    } catch (error) {
      this.onStorageError?.(error)
    }
  }

  private readStored(): StateEnvelope<T> | null {
    if (!this.storageBackend) {
      return null
    }
    let raw: string | null
    try {
      raw = this.storageBackend.getItem(this.key)
    } catch (error) {
      this.onStorageError?.(error)
      return null
    }
    const result = decodeStateEnvelope<T>(raw, { path: this.path, release: this.release })
    if (result.ok) {
      return result.envelope
    }
    if (raw != null) {
      this.onDiscard?.({ key: this.key, reason: result.reason })
    }
    return null
  }

  private handleStorageEvent(event: StorageEvent): void {
    if (event.key !== this.key) {
      return
    }
    if (event.newValue == null) {
      // Another window removed the box. Keep the high-water sequence so a
      // late stale write cannot resurrect the discarded value.
      this.envelope = null
      this.emit()
      return
    }

    const result = decodeStateEnvelope<T>(event.newValue, {
      path: this.path,
      release: this.release,
    })
    if (!result.ok) {
      this.onDiscard?.({ key: this.key, reason: result.reason })
      return
    }
    if (result.envelope.seq <= this.highSeq) {
      // Older or equal-order write: 对不上就撇开.
      return
    }
    this.envelope = result.envelope
    this.highSeq = result.envelope.seq
    this.emit()
  }

  private emit(): void {
    for (const listener of Array.from(this.listeners)) {
      listener(this.envelope?.data, this.envelope)
    }
  }
}

export function createStateBox<T = unknown>(options: StateBoxOptions): StateBox<T> {
  return new StateBox<T>(options)
}

export interface StateStoreOptions {
  namespace?: string
  storage?: Storage | null
  now?: () => number
  writerId?: string
  sync?: boolean
  onDiscard?: StateBoxOptions['onDiscard']
  onStorageError?: StateBoxOptions['onStorageError']
}

/**
 * Registry of `StateBox` instances memoized by `(path, release)`.
 * All islands on the same article page share one box for the same scope.
 */
export class StateStore {
  private readonly boxes = new Map<string, StateBox>()
  private readonly options: StateStoreOptions

  constructor(options: StateStoreOptions = {}) {
    this.options = options
  }

  box<T = unknown>(path: string, release: string): StateBox<T> {
    const key = stateBoxStorageKey(path, release, this.options.namespace)
    const existing = this.boxes.get(key)
    if (existing) {
      return existing as StateBox<T>
    }
    const box = new StateBox<T>({
      ...this.options,
      path,
      release,
      namespace: this.options.namespace ?? DEFAULT_STATE_NAMESPACE,
    })
    this.boxes.set(key, box as StateBox)
    return box
  }

  get<T = unknown>(path: string, release: string): T | undefined {
    return this.box<T>(path, release).get()
  }

  set<T>(path: string, release: string, data: T): StateEnvelope<T> {
    return this.box<T>(path, release).set(data)
  }

  subscribe<T>(path: string, release: string, listener: StateListener<T>): () => void {
    return this.box<T>(path, release).subscribe(listener)
  }

  /** Destroy every box owned by the store. */
  dispose(): void {
    for (const box of this.boxes.values()) {
      box.destroy()
    }
    this.boxes.clear()
  }

  /**
   * Remove persisted boxes for releases other than `keepRelease`
   * (optionally limited to one path). Used after a new release ships so the
   * old leftover boxes do not accumulate.
   */
  pruneReleases(keepRelease: string, path?: string): number {
    const storageBackend = resolveStorage(this.options.storage)
    if (!storageBackend) {
      return 0
    }
    const namespace = this.options.namespace ?? DEFAULT_STATE_NAMESPACE
    const prefix = `${namespace}:`
    const removed: string[] = []
    for (let i = storageBackend.length - 1; i >= 0; i--) {
      const key = storageBackend.key(i)
      if (!key || !key.startsWith(prefix)) {
        continue
      }
      // key = namespace : encodedPath : encodedRelease
      const segments = key.slice(prefix.length).split(':')
      if (segments.length < 2) {
        continue
      }
      const release = decodeURIComponent(segments[segments.length - 1])
      const boxPath = decodeURIComponent(segments.slice(0, -1).join(':'))
      if (release === keepRelease) {
        continue
      }
      if (path !== undefined && boxPath !== path) {
        continue
      }
      storageBackend.removeItem(key)
      removed.push(key)
    }
    return removed.length
  }
}

export function createStateStore(options?: StateStoreOptions): StateStore {
  return new StateStore(options)
}

/** Read the release number from a meta tag or `data-*` attribute. */
export function resolveReleaseId(doc?: Document | null): string {
  const documentRef = doc ?? (typeof document !== 'undefined' ? document : null)
  if (!documentRef) {
    return 'unknown-release'
  }
  const meta = documentRef.querySelector<HTMLMetaElement>('meta[name="honox-release"]')
  const fromMeta = meta?.getAttribute('content')?.trim()
  if (fromMeta) {
    return fromMeta
  }
  const fromAttr = documentRef.documentElement?.getAttribute('data-honox-release')?.trim()
  if (fromAttr) {
    return fromAttr
  }
  const globalRef = globalThis as { __HONOX_RELEASE__?: unknown }
  if (typeof globalRef.__HONOX_RELEASE__ === 'string' && globalRef.__HONOX_RELEASE__.trim()) {
    return globalRef.__HONOX_RELEASE__.trim()
  }
  return 'unknown-release'
}

/** Current route path (without query/hash) used as the state scope. */
export function resolveRoutePath(locationRef?: Pick<Location, 'pathname'> | null): string {
  const locationValue = locationRef ?? (typeof location !== 'undefined' ? location : null)
  if (locationValue && typeof locationValue.pathname === 'string') {
    return locationValue.pathname || '/'
  }
  return '/'
}
