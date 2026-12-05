/**
 * Arrival-order mount queue for island blocks.
 *
 * Jobs are pumped strictly in enqueue (arrival) order, so a late but fast
 * block can never mount before an earlier one. A block key coalesces duplicate
 * enqueues onto a single in-flight pusher. Jobs belong to batches: cancelling
 * a batch voids every queued/running job of that batch. Each job may carry a
 * timeout so a stalled pusher cannot hold the queue forever.
 */

export class MountCancelledError extends Error {
  constructor(message = 'Mount job was cancelled') {
    super(message)
    this.name = 'MountCancelledError'
  }
}

export class MountBatchCancelledError extends MountCancelledError {
  readonly batchId: string
  constructor(batchId: string, message?: string) {
    super(message ?? `Mount batch ${batchId} was cancelled`)
    this.name = 'MountBatchCancelledError'
    this.batchId = batchId
  }
}

export class MountTimeoutError extends Error {
  readonly timeoutMs: number
  readonly label?: string
  constructor(timeoutMs: number, label?: string) {
    super(`Mount job${label ? ` "${label}"` : ''} timed out after ${timeoutMs}ms`)
    this.name = 'MountTimeoutError'
    this.timeoutMs = timeoutMs
    this.label = label
  }
}

export type MountTask<T> = (signal: AbortSignal) => T | Promise<T>

export type MountSettleStatus = 'fulfilled' | 'rejected' | 'timeout' | 'cancelled'

export interface MountJobInfo {
  id: number
  label?: string
  key?: unknown
  batchId?: string
}

export interface MountSettleInfo extends MountJobInfo {
  status: MountSettleStatus
  durationMs: number
  reason?: unknown
}

export interface MountQueueOptions {
  /** Default execution timeout for every job; `0`/undefined disables it. */
  defaultTimeoutMs?: number
  onStart?: (info: MountJobInfo) => void
  onSettle?: (info: MountSettleInfo) => void
}

export interface MountEnqueueOptions {
  /**
   * Block identity. Enqueues sharing a key while one is in flight (queued or
   * running) join the same pusher promise instead of starting another.
   */
  key?: unknown
  /** Batch the job belongs to; cancelling the batch voids the job. */
  batch?: MountBatch | string
  /** Execution timeout in milliseconds (overrides the queue default). */
  timeoutMs?: number
  /** Human-readable label used in ordering records and errors. */
  label?: string
}

export interface MountBatch {
  readonly id: string
  readonly cancelled: boolean
  enqueue<T>(task: MountTask<T>, options?: Omit<MountEnqueueOptions, 'batch'>): Promise<T>
  cancel(reason?: unknown): void
}

interface BatchState {
  id: string
  controller: AbortController
  cancelled: boolean
}

interface Job<T> extends MountJobInfo {
  task: MountTask<T>
  timeoutMs: number
  controller: AbortController
  startedAt: number
  finishedAt: number
  done: boolean
  resolve: (value: T) => void
  reject: (reason?: unknown) => void
  timer: ReturnType<typeof setTimeout> | null
}

const keyLabel = (key: unknown): string | undefined => {
  if (key === undefined || key === null) {
    return undefined
  }
  if (typeof key === 'string' || typeof key === 'number') {
    return String(key)
  }
  if (typeof key === 'object' && 'nodeName' in key) {
    const element = key as Element
    return `${element.nodeName.toLowerCase()}${
      element.getAttribute('component-name') ? `[${element.getAttribute('component-name')}]` : ''
    }`
  }
  return undefined
}

export class MountQueue {
  private readonly options: MountQueueOptions
  private jobs: Job<unknown>[] = []
  private readonly inFlight = new Map<unknown, Promise<unknown>>()
  private readonly batches = new Map<string, BatchState>()
  private readonly idleWaiters: Array<() => void> = []
  private readonly orderLog: string[] = []
  private globalController = new AbortController()
  private nextJobId = 1
  private nextBatchId = 1
  private pumping = false
  private activeCount = 0
  private generationValue = 0

  constructor(options: MountQueueOptions = {}) {
    this.options = options
  }

  /** Number of queued jobs plus the currently running job. */
  get size(): number {
    return this.jobs.length + this.activeCount
  }

  /** Monotonic generation; bumped by {@link invalidate}. */
  get generation(): number {
    return this.generationValue
  }

  /** Labels/keys of jobs in the order their pushers started. */
  get executionOrder(): readonly string[] {
    return this.orderLog
  }

  /** Create a batch scope; cancelling it voids all of its jobs. */
  createBatch(id?: string): MountBatch {
    const batchId = id ?? `batch-${this.nextBatchId++}`
    if (this.batches.has(batchId)) {
      throw new Error(`Mount batch ${batchId} already exists`)
    }
    const state: BatchState = {
      id: batchId,
      controller: new AbortController(),
      cancelled: false,
    }
    this.batches.set(batchId, state)
    const handle: MountBatch = {
      id: batchId,
      get cancelled() {
        return state.cancelled
      },
      enqueue: <T>(task: MountTask<T>, options?: Omit<MountEnqueueOptions, 'batch'>) =>
        this.enqueue(task, { ...options, batch: handle }),
      cancel: (reason?: unknown) => this.cancelBatch(batchId, reason),
    }
    return handle
  }

  /**
   * Enqueue a mount task. Resolves/rejects with the task result; duplicate
   * keys while a pusher is active share that pusher's promise.
   */
  enqueue<T>(task: MountTask<T>, options: MountEnqueueOptions = {}): Promise<T> {
    if (options.key !== undefined && this.inFlight.has(options.key)) {
      return this.inFlight.get(options.key) as Promise<T>
    }

    const batchId = typeof options.batch === 'string' ? options.batch : options.batch?.id
    const batchState = batchId ? this.batches.get(batchId) : undefined
    const controller = new AbortController()
    const linkAbort = (source: AbortSignal, reason: () => unknown) => {
      if (source.aborted) {
        controller.abort(reason())
        return
      }
      source.addEventListener(
        'abort',
        () => {
          if (!controller.signal.aborted) {
            controller.abort(reason())
          }
        },
        { once: true }
      )
    }
    linkAbort(
      this.globalController.signal,
      () => new MountCancelledError('Mount queue invalidated')
    )
    if (batchState) {
      linkAbort(batchState.controller.signal, () =>
        batchState.cancelled
          ? new MountBatchCancelledError(
              batchState.id,
              batchState.controller.signal.reason as string | undefined
            )
          : new MountCancelledError()
      )
    }

    let resolveJob!: (value: T) => void
    let rejectJob!: (reason?: unknown) => void
    const promise = new Promise<T>((resolve, reject) => {
      resolveJob = resolve
      rejectJob = reject
    })

    const label = options.label ?? keyLabel(options.key)
    const job: Job<T> = {
      id: this.nextJobId++,
      key: options.key,
      label,
      batchId: batchState?.id,
      task,
      timeoutMs: options.timeoutMs ?? this.options.defaultTimeoutMs ?? 0,
      controller,
      startedAt: 0,
      finishedAt: 0,
      done: false,
      resolve: resolveJob,
      reject: rejectJob,
      timer: null,
    }

    if (options.key !== undefined) {
      this.inFlight.set(options.key, promise as Promise<unknown>)
    }
    this.jobs.push(job as Job<unknown>)
    void this.pump()
    return promise
  }

  /** Cancel every queued/running job of a batch and drop the batch. */
  cancelBatch(batchId: string, reason?: unknown): void {
    const batch = this.batches.get(batchId)
    if (!batch) {
      return
    }
    batch.cancelled = true
    if (!batch.controller.signal.aborted) {
      batch.controller.abort(reason ?? new MountBatchCancelledError(batchId))
    }

    const remaining: Job<unknown>[] = []
    for (const job of this.jobs) {
      if (job.batchId === batchId && !job.done) {
        this.settleCancelled(job, reason ?? new MountBatchCancelledError(batchId))
      } else {
        remaining.push(job)
      }
    }
    this.jobs = remaining
  }

  /**
   * Void the current generation: cancel all batches and pending jobs. New
   * enqueues afterwards run in a fresh generation.
   */
  invalidate(reason?: unknown): void {
    this.generationValue += 1
    const previousGlobal = this.globalController
    this.globalController = new AbortController()
    if (!previousGlobal.signal.aborted) {
      previousGlobal.abort(reason ?? new MountCancelledError('Mount queue invalidated'))
    }
    for (const batchId of Array.from(this.batches.keys())) {
      this.cancelBatch(batchId, reason)
    }
    const remaining: Job<unknown>[] = []
    for (const job of this.jobs) {
      if (!job.done) {
        this.settleCancelled(job, reason ?? new MountCancelledError('Mount queue invalidated'))
      } else {
        remaining.push(job)
      }
    }
    this.jobs = remaining
  }

  /** Resolves once every job enqueued so far has settled. */
  whenIdle(): Promise<void> {
    if (!this.pumping && this.jobs.length === 0 && this.activeCount === 0) {
      return Promise.resolve()
    }
    return new Promise<void>((resolve) => {
      this.idleWaiters.push(resolve)
    })
  }

  private async pump(): Promise<void> {
    if (this.pumping) {
      return
    }
    this.pumping = true
    try {
      while (this.jobs.length > 0) {
        const job = this.jobs.shift()!
        if (job.done) {
          continue
        }
        if (job.controller.signal.aborted) {
          this.settleCancelled(job, job.controller.signal.reason)
          continue
        }
        await this.runJob(job)
      }
    } finally {
      this.pumping = false
      this.flushIdleWaiters()
    }
  }

  private async runJob(job: Job<unknown>): Promise<void> {
    this.activeCount += 1
    job.startedAt = Date.now()
    this.orderLog.push(job.label ?? `job-${job.id}`)
    this.options.onStart?.({ id: job.id, label: job.label, key: job.key, batchId: job.batchId })

    if (job.timeoutMs > 0) {
      job.timer = setTimeout(() => {
        if (!job.done && !job.controller.signal.aborted) {
          job.controller.abort(new MountTimeoutError(job.timeoutMs, job.label))
        }
      }, job.timeoutMs)
    }

    const abortPromise = new Promise<never>((_, reject) => {
      if (job.controller.signal.aborted) {
        reject(job.controller.signal.reason ?? new MountCancelledError())
        return
      }
      job.controller.signal.addEventListener(
        'abort',
        () => reject(job.controller.signal.reason ?? new MountCancelledError()),
        { once: true }
      )
    })

    let status: MountSettleStatus = 'fulfilled'
    let reason: unknown
    try {
      const taskResult = job.task(job.controller.signal)
      const value = await Promise.race([Promise.resolve(taskResult), abortPromise])
      this.finish(job, () => job.resolve(value))
    } catch (error) {
      reason = error
      status = this.classifyError(job, error)
      this.finish(job, () => job.reject(error))
    } finally {
      if (job.timer) {
        clearTimeout(job.timer)
        job.timer = null
      }
      this.activeCount -= 1
      this.deleteInFlight(job)
      job.finishedAt = Date.now()
      this.options.onSettle?.({
        id: job.id,
        label: job.label,
        key: job.key,
        batchId: job.batchId,
        status,
        durationMs: job.startedAt ? job.finishedAt - job.startedAt : 0,
        reason,
      })
    }
  }

  private finish<T>(job: Job<T>, settle: () => void): void {
    if (job.done) {
      return
    }
    job.done = true
    settle()
  }

  private settleCancelled(job: Job<unknown>, reason?: unknown): void {
    if (job.done) {
      return
    }
    job.done = true
    if (job.timer) {
      clearTimeout(job.timer)
      job.timer = null
    }
    this.deleteInFlight(job)
    job.finishedAt = Date.now()
    job.reject(reason ?? new MountCancelledError())
    this.options.onSettle?.({
      id: job.id,
      label: job.label,
      key: job.key,
      batchId: job.batchId,
      status: 'cancelled',
      durationMs: job.startedAt ? job.finishedAt - job.startedAt : 0,
      reason,
    })
    this.flushIdleWaiters()
  }

  private classifyError(job: Job<unknown>, error: unknown): MountSettleStatus {
    if (
      error instanceof MountTimeoutError ||
      job.controller.signal.reason instanceof MountTimeoutError
    ) {
      return 'timeout'
    }
    if (error instanceof MountCancelledError || job.controller.signal.aborted) {
      return 'cancelled'
    }
    return 'rejected'
  }

  private deleteInFlight(job: Job<unknown>): void {
    if (job.key !== undefined) {
      this.inFlight.delete(job.key)
    }
  }

  private flushIdleWaiters(): void {
    if (this.pumping || this.jobs.length > 0 || this.activeCount > 0) {
      return
    }
    const waiters = this.idleWaiters.splice(0)
    for (const resolve of waiters) {
      resolve()
    }
  }
}

export function createMountQueue(options?: MountQueueOptions): MountQueue {
  return new MountQueue(options)
}
