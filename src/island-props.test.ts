import {
  DEFAULT_MAX_SERIALIZED_PROPS_BYTES,
  ISLAND_PROPS_ENVELOPE_VERSION,
  ISLAND_PROPS_FORMAT,
  IslandPropsError,
  configureIslandPropsPolicy,
  decodeIslandProps,
  encodeIslandProps,
  parseIslandProps,
  serializeIslandProps,
} from './island-props'

describe('island props envelope', () => {
  afterEach(() => {
    configureIslandPropsPolicy({
      maxSerializedBytes: DEFAULT_MAX_SERIALIZED_PROPS_BYTES,
      onSensitiveKey: 'throw',
      redactionPlaceholder: '[REDACTED]',
    })
  })

  it('serializes plain props as a versioned envelope', () => {
    const serialized = serializeIslandProps({ initial: 5, id: 'first' })
    const envelope = JSON.parse(serialized)
    expect(envelope.format).toBe(ISLAND_PROPS_FORMAT)
    expect(envelope.version).toBe(ISLAND_PROPS_ENVELOPE_VERSION)
    expect(envelope.data).toEqual({ initial: 5, id: 'first' })
  })

  it('round-trips primitive and nested plain values', () => {
    const props = {
      n: 42,
      pi: 3.14,
      name: 'counter',
      enabled: true,
      nothing: null,
      list: [1, 'two', { three: 3 }],
      nested: { a: { b: 'c' } },
    }
    const restored = parseIslandProps(serializeIslandProps(props))
    expect(restored).toEqual(props)
  })

  it('round-trips Date values with their prototype and instant', () => {
    const createdAt = new Date('2026-01-02T03:04:05.000Z')
    const restored = parseIslandProps(serializeIslandProps({ createdAt }))
    expect(restored.createdAt).toBeInstanceOf(Date)
    expect((restored.createdAt as Date).toISOString()).toBe('2026-01-02T03:04:05.000Z')
    expect((restored.createdAt as Date).getTime()).toBe(createdAt.getTime())
  })

  it('round-trips Map values including nested entries', () => {
    const metadata = new Map<string, number>([
      ['score', 42],
      ['level', 7],
    ])
    const restored = parseIslandProps(serializeIslandProps({ metadata }))
    expect(restored.metadata).toBeInstanceOf(Map)
    expect([...(restored.metadata as Map<string, number>).entries()]).toEqual([
      ['score', 42],
      ['level', 7],
    ])
  })

  it('round-trips Map with object keys and rich values', () => {
    const key = { id: 1 }
    const map = new Map<object, Date>([[key, new Date('2026-05-06T07:08:09.000Z')]])
    const restored = parseIslandProps(serializeIslandProps({ map })) as {
      map: Map<{ id: number }, Date>
    }
    const [restoredKey, restoredValue] = [...restored.map.entries()][0]
    expect(restoredKey).toEqual({ id: 1 })
    expect(restoredValue).toBeInstanceOf(Date)
    expect(restoredValue.toISOString()).toBe('2026-05-06T07:08:09.000Z')
  })

  it('round-trips Set, RegExp and BigInt', () => {
    const props = {
      tags: new Set(['a', 'b', 'c']),
      pattern: /hello\s+world/gi,
      big: 123456789012345678901234567890n,
    }
    const restored = parseIslandProps(serializeIslandProps(props))
    expect(restored.tags).toBeInstanceOf(Set)
    expect([...(restored.tags as Set<string>)]).toEqual(['a', 'b', 'c'])
    expect(restored.pattern).toBeInstanceOf(RegExp)
    expect(restored.pattern as RegExp).toEqual(/hello\s+world/gi)
    expect(restored.big).toBe(BigInt('123456789012345678901234567890'))
  })

  it('keeps undefined prop keys', () => {
    const restored = parseIslandProps(serializeIslandProps({ maybe: undefined }))
    expect('maybe' in restored).toBe(true)
    expect(restored.maybe).toBeUndefined()
  })

  it('accepts legacy plain JSON attribute strings unchanged', () => {
    const legacy = '{"initial":5,"id":"first"}'
    expect(parseIslandProps(legacy)).toEqual({ initial: 5, id: 'first' })
  })

  it('accepts legacy empty and missing attribute values', () => {
    expect(parseIslandProps('{}')).toEqual({})
    expect(parseIslandProps('')).toEqual({})
    expect(parseIslandProps(null)).toEqual({})
    expect(parseIslandProps(undefined)).toEqual({})
  })

  it('throws on malformed JSON', () => {
    expect(() => parseIslandProps('{not json')).toThrow(IslandPropsError)
    try {
      parseIslandProps('{not json')
    } catch (error) {
      expect(error).toBeInstanceOf(IslandPropsError)
      expect((error as IslandPropsError).code).toBe('ISLAND_PROPS_INVALID_ENVELOPE')
    }
  })

  it('rejects unsupported envelope versions', () => {
    const future = JSON.stringify({ format: ISLAND_PROPS_FORMAT, version: 99, data: {} })
    expect(() => parseIslandProps(future)).toThrow(/version 99/)
    try {
      parseIslandProps(future)
    } catch (error) {
      expect((error as IslandPropsError).code).toBe('ISLAND_PROPS_UNSUPPORTED_VERSION')
    }
  })

  it('enforces the size gate and reports the byte limit', () => {
    const huge = {
      items: Array.from({ length: 4000 }, (_, index) => ({ id: index, name: `item-${index}` })),
    }
    expect(() => serializeIslandProps(huge, { maxSerializedBytes: 1024 })).toThrow(IslandPropsError)
    try {
      serializeIslandProps(huge, { maxSerializedBytes: 1024 })
    } catch (error) {
      expect(error).toBeInstanceOf(IslandPropsError)
      expect((error as IslandPropsError).code).toBe('ISLAND_PROPS_TOO_LARGE')
      expect((error as Error).message).toMatch(/exceeds the maximum of 1024 bytes/)
    }
  })

  it('uses the default size gate for oversized list payloads', () => {
    const listResult = {
      results: Array.from({ length: 20000 }, (_, index) => ({
        id: index,
        title: `ListItem ${index}`,
        summary: 'x'.repeat(20),
      })),
    }
    const serialized = JSON.stringify(listResult)
    expect(Buffer.byteLength(serialized, 'utf8')).toBeGreaterThan(
      DEFAULT_MAX_SERIALIZED_PROPS_BYTES
    )
    expect(() => serializeIslandProps(listResult)).toThrow(
      /ISLAND_PROPS_TOO_LARGE|exceeds the maximum/
    )
  })

  it('blocks sensitive keys by default without leaking values', () => {
    const props = { user: 'alice', token: 'super-secret-token-value' }
    expect(() => serializeIslandProps(props)).toThrow(IslandPropsError)
    try {
      serializeIslandProps(props)
    } catch (error) {
      expect((error as IslandPropsError).code).toBe('ISLAND_PROPS_SENSITIVE_KEY')
      expect((error as Error).message).toMatch(/token/)
    }
  })

  it('detects sensitive keys nested inside objects and maps-of-objects', () => {
    expect(() => serializeIslandProps({ session: { accessToken: 'abc' } })).toThrow(
      /session\.accessToken/
    )
    expect(() => serializeIslandProps({ outer: { password: 'p' } })).toThrow(/outer\.password/)
    expect(() => serializeIslandProps({ credentials: 'pw' })).toThrow(/credentials/)
  })

  it('redacts sensitive values in redact mode', () => {
    const serialized = serializeIslandProps(
      { name: 'alice', apiKey: 'sk-live-1234567890' },
      { onSensitiveKey: 'redact' }
    )
    expect(serialized).not.toContain('sk-live-1234567890')
    const restored = parseIslandProps(serialized)
    expect(restored.name).toBe('alice')
    expect(restored.apiKey).toBe('[REDACTED]')
  })

  it('supports custom sensitive patterns and placeholder', () => {
    const serialized = serializeIslandProps(
      { internalId: 'abc-123' },
      {
        sensitiveKeyPatterns: [/internalId/i],
        onSensitiveKey: 'redact',
        redactionPlaceholder: '***',
      }
    )
    expect(parseIslandProps(serialized).internalId).toBe('***')
  })

  it('rejects circular references', () => {
    const circular: Record<string, unknown> = { name: 'loop' }
    circular.self = circular
    expect(() => serializeIslandProps(circular)).toThrow(IslandPropsError)
    try {
      serializeIslandProps(circular)
    } catch (error) {
      expect((error as IslandPropsError).code).toBe('ISLAND_PROPS_CIRCULAR')
    }
  })

  it('does not treat repeated shared references as cycles', () => {
    const shared = { value: 1 }
    const restored = parseIslandProps(serializeIslandProps({ first: shared, second: shared }))
    expect(restored).toEqual({ first: { value: 1 }, second: { value: 1 } })
  })

  it('encodes and decodes directly as a pure transform', () => {
    const encoded = encodeIslandProps({ when: new Date('2026-01-01T00:00:00.000Z') })
    const decoded = decodeIslandProps(encoded) as { when: Date }
    expect(decoded.when).toBeInstanceOf(Date)
  })

  it('global policy configuration affects serialization', () => {
    configureIslandPropsPolicy({ maxSerializedBytes: 32 })
    expect(() => serializeIslandProps({ padding: 'a'.repeat(100) })).toThrow(
      /exceeds the maximum of 32 bytes/
    )
  })
})
