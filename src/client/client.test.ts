import { createClient } from './client'
import type { ClientOptions } from './client'
import { createMountQueue } from './mount-queue'

describe('createClient hydration ordering', () => {
  afterEach(() => {
    document.body.innerHTML = ''
  })

  it('hydrates island blocks in document order through the mount queue', async () => {
    document.body.innerHTML = `
      <honox-island component-name="/app/islands/article/ReadCount.tsx" data-serialized-props='{"initial":128}'></honox-island>
      <honox-island component-name="/app/islands/article/Marks.tsx" data-serialized-props='{}'></honox-island>
      <honox-island component-name="/app/islands/article/WarmBlock.tsx" data-serialized-props='{"index":0}'></honox-island>
    `

    const hydrateOrder: string[] = []
    const queue = createMountQueue()
    const hydrate = vi.fn(async (_children: unknown, element: Element) => {
      hydrateOrder.push(element.getAttribute('component-name') as string)
    })
    const createElement = vi.fn((Component: unknown, props: unknown) => ({ Component, props }))
    const island = () => Promise.resolve({ default: () => null })
    const options: ClientOptions<unknown> = {
      ISLAND_FILES: {
        '/app/islands/article/ReadCount.tsx': island,
        '/app/islands/article/Marks.tsx': island,
        '/app/islands/article/WarmBlock.tsx': island,
      },
      hydrate,
      createElement,
      mountQueue: queue,
      triggerHydration: async (hydrateComponent) => {
        await hydrateComponent(document)
      },
    }

    await createClient<unknown>(options)

    expect(hydrateOrder).toEqual([
      '/app/islands/article/ReadCount.tsx',
      '/app/islands/article/Marks.tsx',
      '/app/islands/article/WarmBlock.tsx',
    ])
    expect(queue.executionOrder).toEqual([
      '/app/islands/article/ReadCount.tsx',
      '/app/islands/article/Marks.tsx',
      '/app/islands/article/WarmBlock.tsx',
    ])
    expect(document.querySelectorAll('[data-hono-hydrated]')).toHaveLength(3)
  })

  it('does not schedule the same block twice when hydration is triggered concurrently', async () => {
    document.body.innerHTML = `
      <honox-island component-name="/app/islands/Only.tsx" data-serialized-props='{}'></honox-island>
    `

    const hydrate = vi.fn(async () => {})
    const options: ClientOptions<unknown> = {
      ISLAND_FILES: {
        '/app/islands/Only.tsx': () => Promise.resolve({ default: () => null }),
      },
      hydrate,
      createElement: () => ({ type: 'Island' }),
      triggerHydration: async (hydrateComponent) => {
        await Promise.all([hydrateComponent(document), hydrateComponent(document)])
      },
    }

    await createClient<unknown>(options)
    expect(hydrate).toHaveBeenCalledTimes(1)
  })

  it('resolves with no island files', async () => {
    await expect(createClient()).resolves.toBeUndefined()
  })
})
