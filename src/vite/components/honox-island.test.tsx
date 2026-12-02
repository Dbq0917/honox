import { DATA_SERIALIZED_PROPS } from '../../constants'
import { parseIslandProps } from '../../island-props'
import { HonoXIsland } from './honox-island'

const TestComponent = () => <div>Test</div>

describe('HonoXIsland', () => {
  it('should set key for children', () => {
    const element = HonoXIsland({
      componentName: 'Test',
      componentExport: 'Test',
      Component: () => <div>Test</div>,
      props: {
        children: <TestComponent />,
      },
    })
    // XXX: tested by internal implementation
    expect((element as any).children[1][0].key).toBe('children')
  })

  it('should serialize props as a versioned typed envelope', () => {
    const createdAt = new Date('2026-12-03T01:02:03.000Z')
    const metadata = new Map<string, number>([['views', 9]])
    const element = HonoXIsland({
      componentName: 'Detail',
      componentExport: 'default',
      Component: TestComponent,
      props: { title: 'Detail', createdAt, metadata },
    })

    const serialized = (element as unknown as { props: Record<string, string> }).props[
      DATA_SERIALIZED_PROPS
    ]
    const restored = parseIslandProps(serialized)

    expect(restored.title).toBe('Detail')
    expect(restored.createdAt).toBeInstanceOf(Date)
    expect((restored.createdAt as Date).toISOString()).toBe('2026-12-03T01:02:03.000Z')
    expect(restored.metadata).toBeInstanceOf(Map)
    expect([...(restored.metadata as Map<string, number>).entries()]).toEqual([['views', 9]])
  })

  it('should enforce the size gate through serialization options', () => {
    expect(() =>
      HonoXIsland({
        componentName: 'BigList',
        componentExport: 'default',
        Component: TestComponent,
        props: { items: Array.from({ length: 1000 }, (_, index) => ({ index })) },
        serializationOptions: { maxSerializedBytes: 64 },
      })
    ).toThrow(/exceeds the maximum of 64 bytes/)
  })

  it('should reject sensitive keys before writing the attribute', () => {
    expect(() =>
      HonoXIsland({
        componentName: 'Secret',
        componentExport: 'default',
        Component: TestComponent,
        props: { name: 'alice', loginToken: 'should-not-render' },
      })
    ).toThrow(/loginToken/)
  })
})
