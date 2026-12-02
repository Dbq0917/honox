import { COMPONENT_NAME, DATA_SERIALIZED_PROPS } from '../constants'
import { serializeIslandProps } from '../island-props'
import { createClient } from './client'

describe('createClient island props', () => {
  afterEach(() => {
    document.body.innerHTML = ''
  })

  it('hydrates top-level islands with revived typed envelope props', async () => {
    const RichDetail = () => null
    const hydrate = vi.fn()
    const createElement = vi.fn((type: unknown, props: Record<string, unknown>) => ({
      type,
      props,
    }))

    const createdAt = new Date('2026-12-03T10:15:30.000Z')
    const entries = new Map<string, number>([
      ['price', 99],
      ['stock', 7],
    ])

    const island = document.createElement('honox-island')
    island.setAttribute(COMPONENT_NAME, '/app/islands/RichDetail.tsx')
    island.setAttribute(
      DATA_SERIALIZED_PROPS,
      serializeIslandProps({ title: 'Detail', createdAt, entries })
    )
    document.body.appendChild(island)

    await createClient({
      ISLAND_FILES: {
        '/app/islands/RichDetail.tsx': async () => ({ default: RichDetail }),
      },
      hydrate,
      createElement,
    })

    expect(createElement).toHaveBeenCalledTimes(1)
    const [component, props] = createElement.mock.calls[0]
    expect(component).toBe(RichDetail)
    expect(props.title).toBe('Detail')
    expect(props.createdAt).toBeInstanceOf(Date)
    expect((props.createdAt as Date).toISOString()).toBe('2026-12-03T10:15:30.000Z')
    expect(props.entries).toBeInstanceOf(Map)
    expect([...(props.entries as Map<string, number>).entries()]).toEqual([
      ['price', 99],
      ['stock', 7],
    ])
    expect(hydrate).toHaveBeenCalledTimes(1)
    expect(island.getAttribute('data-hono-hydrated')).toBe('true')
  })

  it('hydrates legacy raw JSON props for backward compatibility', async () => {
    const LegacyIsland = () => null
    const hydrate = vi.fn()
    const createElement = vi.fn((type: unknown, props: Record<string, unknown>) => ({
      type,
      props,
    }))

    const island = document.createElement('honox-island')
    island.setAttribute(COMPONENT_NAME, '/app/islands/LegacyIsland.tsx')
    island.setAttribute(DATA_SERIALIZED_PROPS, '{"count":3}')
    document.body.appendChild(island)

    await createClient({
      ISLAND_FILES: {
        '/app/islands/LegacyIsland.tsx': async () => ({ default: LegacyIsland }),
      },
      hydrate,
      createElement,
    })

    const [, props] = createElement.mock.calls[0]
    expect(props.count).toBe(3)
  })
})
