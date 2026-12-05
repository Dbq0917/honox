import { StateStore, createStateBox, decodeStateEnvelope, stateBoxStorageKey } from './state-box'

interface ArticleState {
  reads: number
  marks: string[]
}

describe('StateBox', () => {
  const boxes: Array<{ destroy?: () => void; dispose?: () => void }> = []

  afterEach(() => {
    boxes.forEach((box) => {
      box.destroy?.()
      box.dispose?.()
    })
    boxes.length = 0
    localStorage.clear()
  })

  const makeBox = <T>(options: Parameters<typeof createStateBox<T>>[0]) => {
    const box = createStateBox<T>(options)
    boxes.push(box)
    return box
  }

  it('restores state from the same path + release box after a fresh instance', () => {
    const first = makeBox<ArticleState>({ path: '/article/1', release: 'r1' })
    first.set({ reads: 129, marks: ['hello'] })

    const second = makeBox<ArticleState>({ path: '/article/1', release: 'r1' })
    expect(second.get()).toEqual({ reads: 129, marks: ['hello'] })
    expect(second.sequence).toBe(1)
  })

  it('keeps path and release scopes in separate boxes', () => {
    const box = makeBox<{ value: number }>({ path: '/a', release: 'r1' })
    box.set({ value: 1 })

    const otherPath = makeBox<{ value: number }>({ path: '/b', release: 'r1' })
    const otherRelease = makeBox<{ value: number }>({ path: '/a', release: 'r2' })

    expect(otherPath.get()).toBeUndefined()
    expect(otherRelease.get()).toBeUndefined()
    expect(localStorage.getItem(stateBoxStorageKey('/a', 'r1'))).toContain('"seq":1')
    expect(localStorage.getItem(stateBoxStorageKey('/a', 'r2'))).toBeNull()
  })

  it('advances a monotonic sequence on every write', () => {
    const box = makeBox<{ n: number }>({ path: '/p', release: 'r' })
    const first = box.set({ n: 1 })
    const second = box.set({ n: 2 })

    expect(first.seq).toBe(1)
    expect(second.seq).toBe(2)
    expect(box.sequence).toBe(2)
    expect(JSON.parse(localStorage.getItem(box.key) as string).seq).toBe(2)
  })

  it('discards malformed, legacy and unsupported-version payloads', () => {
    const key = stateBoxStorageKey('/p', 'r')

    localStorage.setItem(key, '{broken json')
    expect(makeBox({ path: '/p', release: 'r' }).get()).toBeUndefined()

    localStorage.setItem(key, JSON.stringify({ reads: 9, marks: [] }))
    expect(makeBox<ArticleState>({ path: '/p', release: 'r' }).get()).toBeUndefined()

    localStorage.setItem(
      key,
      JSON.stringify({
        format: 'honox.state-box',
        version: 99,
        path: '/p',
        release: 'r',
        seq: 1,
        data: { reads: 1 },
      })
    )
    expect(makeBox<ArticleState>({ path: '/p', release: 'r' }).get()).toBeUndefined()

    const box = makeBox<ArticleState>({ path: '/p', release: 'r' })
    box.set({ reads: 7, marks: [] })
    expect(makeBox<ArticleState>({ path: '/p', release: 'r' }).get()).toEqual({
      reads: 7,
      marks: [],
    })
  })

  it('rejects envelopes bound to a different path or release', () => {
    const foreign = {
      format: 'honox.state-box',
      version: 1,
      path: '/other',
      release: 'r-old',
      seq: 5,
      writer: 'old-tab',
      at: 1,
      data: { reads: 999 },
    }
    localStorage.setItem(stateBoxStorageKey('/p', 'r-new'), JSON.stringify(foreign))

    const box = makeBox<ArticleState>({ path: '/p', release: 'r-new' })
    expect(box.get()).toBeUndefined()
    expect(box.sequence).toBe(0)
  })

  it('decodes envelopes with explicit reason codes', () => {
    const scope = { path: '/p', release: 'r' }
    expect(decodeStateEnvelope(null, scope).ok).toBe(false)
    expect(decodeStateEnvelope('nope', scope)).toMatchObject({ ok: false, reason: 'invalid-json' })
    expect(decodeStateEnvelope('{"a":1}', scope)).toMatchObject({
      ok: false,
      reason: 'not-envelope',
    })
    const valid = {
      format: 'honox.state-box',
      version: 1,
      ...scope,
      seq: 1,
      writer: 'w',
      at: 1,
      data: 'x',
    }
    expect(decodeStateEnvelope(JSON.stringify(valid), scope)).toEqual({
      ok: true,
      envelope: valid,
    })
  })

  it('applies newer cross-window writes and drops stale sequence writes', () => {
    const tabOne = makeBox<ArticleState>({ path: '/article', release: 'r1', writerId: 'tab-1' })
    tabOne.set({ reads: 1, marks: [] })
    const staleEnvelope = tabOne.getEnvelope()

    const tabTwo = makeBox<ArticleState>({ path: '/article', release: 'r1', writerId: 'tab-2' })
    tabTwo.set({ reads: 2, marks: ['from-tab-2'] })
    const newerEnvelope = tabTwo.getEnvelope()

    const updates: Array<ArticleState | undefined> = []
    tabOne.subscribe((data) => updates.push(data))

    window.dispatchEvent(
      new StorageEvent('storage', {
        key: tabOne.key,
        newValue: JSON.stringify(newerEnvelope),
      })
    )
    expect(tabOne.get()).toEqual({ reads: 2, marks: ['from-tab-2'] })
    expect(updates).toEqual([{ reads: 2, marks: ['from-tab-2'] }])

    window.dispatchEvent(
      new StorageEvent('storage', {
        key: tabOne.key,
        newValue: JSON.stringify(staleEnvelope),
      })
    )
    expect(tabOne.get()).toEqual({ reads: 2, marks: ['from-tab-2'] })
    expect(updates).toHaveLength(1)
  })

  it('notifies subscribers for local writes and unsubscribes', () => {
    const box = makeBox<{ n: number }>({ path: '/p', release: 'r' })
    const seen: number[] = []
    const unsubscribe = box.subscribe((data) => seen.push(data?.n ?? -1))
    box.set({ n: 1 })
    box.set({ n: 2 })
    unsubscribe()
    box.set({ n: 3 })
    expect(seen).toEqual([1, 2])
  })

  it('reports discarded remote payloads through onDiscard', () => {
    const onDiscard = vi.fn()
    const box = makeBox<unknown>({ path: '/p', release: 'r', onDiscard })
    window.dispatchEvent(new StorageEvent('storage', { key: box.key, newValue: 'garbage{' }))
    expect(onDiscard).toHaveBeenCalledWith({ key: box.key, reason: 'invalid-json' })
  })

  it('works as an in-memory box without a storage backend', () => {
    const box = makeBox<{ n: number }>({ path: '/p', release: 'r', storage: null })
    box.set({ n: 42 })
    expect(box.get()).toEqual({ n: 42 })
    expect(localStorage.getItem(box.key)).toBeNull()
  })

  it('StateStore memoizes one box per scope and prunes old releases', () => {
    const store = new StateStore({ namespace: 'test-store' })
    boxes.push(store)

    const first = store.box<ArticleState>('/article', 'r-new')
    first.set({ reads: 5, marks: [] })
    const again = store.box<ArticleState>('/article', 'r-new')
    expect(again).toBe(first)

    store.box('/article', 'r-old').set({ reads: 1, marks: [] })
    store.box('/other', 'r-old').set({ reads: 1, marks: [] })
    expect(
      localStorage.getItem(stateBoxStorageKey('/article', 'r-old', 'test-store'))
    ).not.toBeNull()

    const removed = store.pruneReleases('r-new')
    expect(removed).toBe(2)
    expect(localStorage.getItem(stateBoxStorageKey('/article', 'r-old', 'test-store'))).toBeNull()
    expect(localStorage.getItem(stateBoxStorageKey('/other', 'r-old', 'test-store'))).toBeNull()
    expect(
      localStorage.getItem(stateBoxStorageKey('/article', 'r-new', 'test-store'))
    ).not.toBeNull()

    store.dispose()
  })
})
