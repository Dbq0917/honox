import {
  MountBatchCancelledError,
  MountCancelledError,
  MountQueue,
  MountTimeoutError,
  createMountQueue,
} from './mount-queue'

const tick = (ms = 0) => new Promise<void>((resolve) => setTimeout(resolve, ms))

function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const waitFor = async (predicate: () => boolean, timeoutMs = 500) => {
  const start = Date.now()
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) {
      throw new Error('waitFor timed out')
    }
    await tick(5)
  }
}

describe('MountQueue', () => {
  it('is a FIFO queue: arrival order is mount order regardless of speed', async () => {
    const queue = createMountQueue()
    const events: string[] = []
    const firstGate = deferred<void>()

    const first = queue.enqueue(
      async () => {
        events.push('start:a')
        await firstGate.promise
        events.push('end:a')
        return 'a'
      },
      { label: 'a' }
    )
    const second = queue.enqueue(
      async () => {
        events.push('start:b')
        await tick(5)
        events.push('end:b')
        return 'b'
      },
      { label: 'b' }
    )
    const third = queue.enqueue(
      async () => {
        events.push('start:c')
        events.push('end:c')
        return 'c'
      },
      { label: 'c' }
    )

    await waitFor(() => events.includes('start:a'))
    await tick(10)
    expect(events).toEqual(['start:a'])

    firstGate.resolve()
    await expect(Promise.all([first, second, third])).resolves.toEqual(['a', 'b', 'c'])
    expect(events).toEqual(['start:a', 'end:a', 'start:b', 'end:b', 'start:c', 'end:c'])
    expect(queue.executionOrder).toEqual(['a', 'b', 'c'])
  })

  it('allows only one pusher per block key and coalesces duplicates', async () => {
    const queue = createMountQueue()
    const task = vi.fn(async () => {
      await tick(10)
      return 'done'
    })
    const block = { id: 'first-screen-block' }

    const results = await Promise.all([
      queue.enqueue(task, { key: block, label: 'block' }),
      queue.enqueue(task, { key: block, label: 'block' }),
    ])

    expect(results).toEqual(['done', 'done'])
    expect(task).toHaveBeenCalledTimes(1)

    await queue.enqueue(task, { key: block })
    expect(task).toHaveBeenCalledTimes(2)
  })

  it('runs keyless jobs in FIFO order without coalescing', async () => {
    const queue = createMountQueue()
    const order: string[] = []
    await Promise.all([
      queue.enqueue(async () => {
        await tick(10)
        order.push('a')
      }),
      queue.enqueue(async () => {
        order.push('b')
      }),
    ])
    expect(order).toEqual(['a', 'b'])
    expect(queue.executionOrder).toHaveLength(2)
  })

  it('voids the whole batch on cancel and keeps the queue moving', async () => {
    const queue = createMountQueue()
    const batch = queue.createBatch('article-batch')
    const headGate = deferred<void>()

    const head = batch.enqueue(
      (signal) =>
        new Promise<void>((resolve, reject) => {
          signal.addEventListener(
            'abort',
            () => reject(signal.reason ?? new MountCancelledError()),
            { once: true }
          )
          headGate.promise.then(resolve)
        }),
      { label: 'head' }
    )

    await waitFor(() => queue.executionOrder.includes('head'))

    const queuedTask = vi.fn(async () => 'never')
    const queued = batch.enqueue(queuedTask, { label: 'queued' })
    const outsider = queue.enqueue(async () => 'outsider', { label: 'outsider' })

    batch.cancel()

    await expect(queued).rejects.toBeInstanceOf(MountBatchCancelledError)
    await expect(head).rejects.toBeInstanceOf(MountBatchCancelledError)
    expect(queuedTask).not.toHaveBeenCalled()

    headGate.resolve()
    await expect(outsider).resolves.toBe('outsider')

    const afterCancel = queue.enqueue(async () => 'alive', { label: 'after-cancel' })
    await expect(afterCancel).resolves.toBe('alive')
    expect(queue.executionOrder).toContain('after-cancel')
  })

  it('times out a stalled pusher and advances the queue', async () => {
    const queue = new MountQueue({ defaultTimeoutMs: 25 })
    const stalled = queue.enqueue(() => new Promise<void>(() => {}), { label: 'stalled' })
    await expect(stalled).rejects.toBeInstanceOf(MountTimeoutError)

    const next = queue.enqueue(async () => 'next', { label: 'next' })
    await expect(next).resolves.toBe('next')
  })

  it('respects a per-job timeout overriding the queue default', async () => {
    const queue = new MountQueue({ defaultTimeoutMs: 10_000 })
    const stalled = queue.enqueue(() => new Promise<void>(() => {}), {
      label: 'slow',
      timeoutMs: 15,
    })
    await expect(stalled).rejects.toBeInstanceOf(MountTimeoutError)
  })

  it('rejects with the task error but still processes later jobs', async () => {
    const queue = createMountQueue()
    const failure = queue.enqueue(
      async () => {
        throw new Error('boom')
      },
      { label: 'failing' }
    )
    await expect(failure).rejects.toThrow('boom')
    await expect(queue.enqueue(async () => 'ok', { label: 'ok' })).resolves.toBe('ok')
  })

  it('resolves whenIdle after the queue drains', async () => {
    const queue = createMountQueue()
    let idleResolved = false
    const idle = queue.whenIdle().then(() => {
      idleResolved = true
    })
    queue.enqueue(async () => {
      await tick(10)
    })
    await tick(30)
    await idle
    expect(idleResolved).toBe(true)
  })

  it('invalidates the current generation and drops pending jobs', async () => {
    const queue = createMountQueue()
    const gate = deferred<void>()
    const running = queue.enqueue(() => gate.promise, { label: 'running' })
    await waitFor(() => queue.executionOrder.includes('running'))

    const pending = queue.enqueue(async () => 'pending', { label: 'pending' })
    queue.invalidate()
    await expect(pending).rejects.toBeInstanceOf(MountCancelledError)
    await expect(running).rejects.toBeInstanceOf(MountCancelledError)

    gate.resolve()
    await queue.whenIdle()

    const fresh = queue.enqueue(async () => 'fresh-generation', { label: 'fresh' })
    await expect(fresh).resolves.toBe('fresh-generation')
    expect(queue.generation).toBe(1)
  })

  it('reports start and settle callbacks with status', async () => {
    const starts: string[] = []
    const settles: Array<{ label?: string; status: string }> = []
    const queue = new MountQueue({
      onStart: (info) => starts.push(info.label ?? ''),
      onSettle: (info) => settles.push({ label: info.label, status: info.status }),
    })

    await queue.enqueue(async () => 'ok', { label: 'one' })
    await queue
      .enqueue(
        async () => {
          throw new Error('x')
        },
        { label: 'two' }
      )
      .catch(() => {})

    expect(starts).toEqual(['one', 'two'])
    expect(settles).toEqual([
      { label: 'one', status: 'fulfilled' },
      { label: 'two', status: 'rejected' },
    ])
  })
})
