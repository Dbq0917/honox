import { ScreenKeeper, ScreenTimeoutError } from './screen-keeper'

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

function makeContainer(): HTMLElement {
  const container = document.createElement('div')
  container.id = 'screen-host'
  document.body.appendChild(container)
  return container
}

function makeScreenElement(id: string): HTMLElement {
  const element = document.createElement('section')
  element.id = id
  element.textContent = id
  return element
}

describe('ScreenKeeper', () => {
  afterEach(() => {
    document.body.innerHTML = ''
  })

  it('keeps the previous screen mounted until the next screen is ready', async () => {
    const container = makeContainer()
    const oldElement = makeScreenElement('old-screen')
    const oldDispose = vi.fn()
    const keeper = new ScreenKeeper({ container })

    await keeper.show({
      id: 'old',
      element: oldElement,
      ready: Promise.resolve(),
      dispose: oldDispose,
    })
    expect(oldElement.isConnected).toBe(true)
    expect(oldElement.getAttribute('data-screen-active')).toBe('true')

    const nextElement = makeScreenElement('next-screen')
    const readyGate = deferred<void>()
    const transition = keeper.show({ id: 'next', element: nextElement, ready: readyGate.promise })
    await tick(5)

    // While the next screen is warming up, the old screen stays put and visible.
    expect(oldElement.isConnected).toBe(true)
    expect(oldElement.hasAttribute('hidden')).toBe(false)
    expect(oldElement.getAttribute('data-screen-active')).toBe('true')
    expect(nextElement.isConnected).toBe(true)
    expect(nextElement.hasAttribute('hidden')).toBe(true)
    expect(keeper.pending).toBe(true)

    readyGate.resolve()
    const result = await transition

    expect(result).toMatchObject({ swapped: true, reason: 'swapped', from: 'old', to: 'next' })
    expect(nextElement.isConnected).toBe(true)
    expect(nextElement.hasAttribute('hidden')).toBe(false)
    expect(nextElement.getAttribute('data-screen-active')).toBe('true')
    expect(oldElement.isConnected).toBe(false)
    expect(oldDispose).toHaveBeenCalledTimes(1)
    expect(keeper.current?.id).toBe('next')
    expect(keeper.pending).toBe(false)
  })

  it('discards the pending screen on exit and leaves the previous screen settled', async () => {
    const container = makeContainer()
    const oldElement = makeScreenElement('old-screen')
    const nextElement = makeScreenElement('loading-screen')
    const readyGate = deferred<void>()
    const onCancel = vi.fn()
    const keeper = new ScreenKeeper({ container, onCancel })
    await keeper.show({ id: 'old', element: oldElement, ready: Promise.resolve() })

    const transition = keeper.show({ id: 'next', element: nextElement, ready: readyGate.promise })
    await tick(5)

    keeper.exit()
    const result = await transition

    expect(result).toMatchObject({ swapped: false, reason: 'cancelled', from: 'old', to: 'next' })
    expect(onCancel).toHaveBeenCalledWith({ id: 'next' })
    expect(nextElement.isConnected).toBe(false)
    expect(oldElement.isConnected).toBe(true)
    expect(oldElement.getAttribute('data-screen-active')).toBe('true')
    expect(keeper.current?.id).toBe('old')

    // A late ready resolution after exit must not perform the swap.
    readyGate.resolve()
    await tick(10)
    expect(oldElement.isConnected).toBe(true)
    expect(keeper.current?.id).toBe('old')
    expect(container.querySelectorAll('section')).toHaveLength(1)
  })

  it('times out an unready next screen and keeps the old one', async () => {
    const container = makeContainer()
    const oldElement = makeScreenElement('old')
    const keeper = new ScreenKeeper({ container, prepareTimeoutMs: 20 })
    await keeper.show({ id: 'old', element: oldElement, ready: Promise.resolve() })

    const nextElement = makeScreenElement('never-ready')
    const result = await keeper.show({
      id: 'next',
      element: nextElement,
      ready: new Promise<void>(() => {}),
    })

    expect(result.reason).toBe('timeout')
    expect(result.swapped).toBe(false)
    expect(result.error).toBeInstanceOf(ScreenTimeoutError)
    expect(nextElement.isConnected).toBe(false)
    expect(oldElement.isConnected).toBe(true)
    expect(keeper.current?.id).toBe('old')
  })

  it('keeps the old screen when the next ready promise rejects', async () => {
    const container = makeContainer()
    const oldElement = makeScreenElement('old')
    const keeper = new ScreenKeeper({ container })
    await keeper.show({ id: 'old', element: oldElement, ready: Promise.resolve() })

    const nextElement = makeScreenElement('broken')
    const result = await keeper.show({
      id: 'next',
      element: nextElement,
      ready: Promise.reject(new Error('mount failed')),
    })
    await tick(5)

    expect(result.reason).toBe('ready-failed')
    expect(result.error).toBeInstanceOf(Error)
    expect(nextElement.isConnected).toBe(false)
    expect(oldElement.isConnected).toBe(true)
  })

  it('respects an external abort signal', async () => {
    const container = makeContainer()
    const oldElement = makeScreenElement('old')
    const keeper = new ScreenKeeper({ container })
    await keeper.show({ id: 'old', element: oldElement, ready: Promise.resolve() })

    const controller = new AbortController()
    const nextElement = makeScreenElement('abortable')
    const transition = keeper.show(
      { id: 'next', element: nextElement, ready: new Promise<void>(() => {}) },
      controller.signal
    )
    await tick(5)
    controller.abort()

    const result = await transition
    expect(result.reason).toBe('cancelled')
    expect(nextElement.isConnected).toBe(false)
    expect(oldElement.isConnected).toBe(true)
  })

  it('serializes consecutive shows and commits the last screen', async () => {
    const container = makeContainer()
    const keeper = new ScreenKeeper({ container })
    const first = makeScreenElement('s1')
    const second = makeScreenElement('s2')

    const r1 = keeper.show({ id: 's1', element: first, ready: Promise.resolve() })
    const r2 = keeper.show({ id: 's2', element: second, ready: Promise.resolve() })
    const [a, b] = await Promise.all([r1, r2])

    expect(a.swapped).toBe(true)
    expect(b).toMatchObject({ swapped: true, from: 's1', to: 's2' })
    expect(first.isConnected).toBe(false)
    expect(second.isConnected).toBe(true)
    expect(keeper.current?.id).toBe('s2')
  })

  it('destroy disposes and removes the current screen', async () => {
    const container = makeContainer()
    const element = makeScreenElement('current')
    const dispose = vi.fn()
    const keeper = new ScreenKeeper({ container })
    await keeper.show({ id: 'current', element, ready: Promise.resolve(), dispose })

    await keeper.destroy()
    expect(dispose).toHaveBeenCalledTimes(1)
    expect(element.isConnected).toBe(false)
  })
})
