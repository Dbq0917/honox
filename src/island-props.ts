/**
 * Versioned, typed envelope for island props.
 *
 * Island props cross the server/HTML/client boundary as the value of the
 * `data-serialized-props` attribute. Historically the value was a plain
 * `JSON.stringify` result, which silently erased rich values: `Date` became
 * an ISO string and `Map`/`Set` became `{}`. There was also no size guard
 * and no protection against sensitive keys ending up in the page source.
 *
 * The wire format is a single JSON envelope:
 *
 * ```json
 * { "format": "honox/island-props", "version": 1, "data": { ...props } }
 * ```
 *
 * Rich values inside `data` are encoded as tagged values so they revive with
 * their original prototype on the client. Values that are not envelopes
 * (plain JSON produced by older HonoX versions) are returned as-is, so legacy
 * attribute strings keep working.
 */

export const ISLAND_PROPS_FORMAT = 'honox/island-props' as const
export const ISLAND_PROPS_ENVELOPE_VERSION = 1 as const

/**
 * Default upper bound for the serialized attribute value, measured in UTF-8
 * bytes. Keeps large payloads (for example a whole list result) out of the
 * server-rendered HTML.
 */
export const DEFAULT_MAX_SERIALIZED_PROPS_BYTES = 128 * 1024

/**
 * Property names that must never be embedded into the HTML attribute.
 * Matching is case-insensitive and applied to every object key at any depth.
 */
export const DEFAULT_SENSITIVE_KEY_PATTERNS: readonly RegExp[] = [
  /password|passwd|pwd/i,
  /secret/i,
  /token/i,
  /credential/i,
  /authorization/i,
  /api[_\-]?key/i,
  /access[_\-]?key/i,
  /private[_\-]?key/i,
  /cookie/i,
  /session[_\-]?(?:id|token|key|secret)/i,
]

export type IslandPropsSensitiveAction = 'throw' | 'redact'

export type IslandPropsErrorCode =
  | 'ISLAND_PROPS_TOO_LARGE'
  | 'ISLAND_PROPS_SENSITIVE_KEY'
  | 'ISLAND_PROPS_CIRCULAR'
  | 'ISLAND_PROPS_INVALID_ENVELOPE'
  | 'ISLAND_PROPS_UNSUPPORTED_VERSION'

export class IslandPropsError extends Error {
  readonly code: IslandPropsErrorCode

  constructor(code: IslandPropsErrorCode, message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = 'IslandPropsError'
    this.code = code
  }
}

export interface IslandPropsPolicy {
  /**
   * Maximum size of the serialized envelope in UTF-8 bytes.
   * @default {@link DEFAULT_MAX_SERIALIZED_PROPS_BYTES}
   */
  maxSerializedBytes?: number
  /**
   * Key patterns treated as sensitive.
   * @default {@link DEFAULT_SENSITIVE_KEY_PATTERNS}
   */
  sensitiveKeyPatterns?: readonly RegExp[]
  /**
   * `throw` (default) rejects serialization with an {@link IslandPropsError};
   * `redact` replaces sensitive values with {@link redactionPlaceholder}.
   */
  onSensitiveKey?: IslandPropsSensitiveAction
  /**
   * Placeholder used in `redact` mode.
   * @default '[REDACTED]'
   */
  redactionPlaceholder?: string
}

export interface ResolvedIslandPropsPolicy {
  maxSerializedBytes: number
  sensitiveKeyPatterns: readonly RegExp[]
  onSensitiveKey: IslandPropsSensitiveAction
  redactionPlaceholder: string
}

export type IslandPropsSerializeOptions = IslandPropsPolicy

interface IslandPropsEnvelope {
  format: typeof ISLAND_PROPS_FORMAT
  version: number
  data: unknown
}

const TAG_TYPE = '@@honox/type'
const TAG_VALUE = '@@honox/value'

interface TaggedValue {
  [TAG_TYPE]: string
  [TAG_VALUE]: unknown
}

const defaultPolicy: ResolvedIslandPropsPolicy = {
  maxSerializedBytes: DEFAULT_MAX_SERIALIZED_PROPS_BYTES,
  sensitiveKeyPatterns: DEFAULT_SENSITIVE_KEY_PATTERNS,
  onSensitiveKey: 'throw',
  redactionPlaceholder: '[REDACTED]',
}

let globalPolicy: ResolvedIslandPropsPolicy = { ...defaultPolicy }

/**
 * Override the process-wide default policy used by {@link serializeIslandProps}
 * and the `<HonoXIsland>` server component when no per-call policy is given.
 * Pass a partial policy; omitted fields keep their current values.
 */
export const configureIslandPropsPolicy = (policy: IslandPropsPolicy): void => {
  globalPolicy = {
    maxSerializedBytes: policy.maxSerializedBytes ?? globalPolicy.maxSerializedBytes,
    sensitiveKeyPatterns: policy.sensitiveKeyPatterns ?? globalPolicy.sensitiveKeyPatterns,
    onSensitiveKey: policy.onSensitiveKey ?? globalPolicy.onSensitiveKey,
    redactionPlaceholder: policy.redactionPlaceholder ?? globalPolicy.redactionPlaceholder,
  }
}

export const getIslandPropsPolicy = (): ResolvedIslandPropsPolicy => globalPolicy

const resolvePolicy = (options?: IslandPropsSerializeOptions): ResolvedIslandPropsPolicy => ({
  maxSerializedBytes: options?.maxSerializedBytes ?? globalPolicy.maxSerializedBytes,
  sensitiveKeyPatterns: options?.sensitiveKeyPatterns ?? globalPolicy.sensitiveKeyPatterns,
  onSensitiveKey: options?.onSensitiveKey ?? globalPolicy.onSensitiveKey,
  redactionPlaceholder: options?.redactionPlaceholder ?? globalPolicy.redactionPlaceholder,
})

const utf8ByteLength = (value: string): number => {
  if (typeof TextEncoder !== 'undefined') {
    return new TextEncoder().encode(value).byteLength
  }
  return unescape(encodeURIComponent(value)).length
}

const objectToStringTag = (value: object): string =>
  Object.prototype.toString.call(value).slice(8, -1)

const createTagged = (type: string, value: unknown): TaggedValue => ({
  [TAG_TYPE]: type,
  [TAG_VALUE]: value,
})

const isSensitiveKey = (key: string, patterns: readonly RegExp[]): boolean =>
  patterns.some((pattern) => pattern.test(key))

const sensitiveKeyError = (keyPath: string): IslandPropsError =>
  new IslandPropsError(
    'ISLAND_PROPS_SENSITIVE_KEY',
    `Island prop key "${keyPath}" looks like a credential or secret and must not be serialized into the HTML attribute. ` +
      'Remove it from island props, pass it through a server-only channel, or configure `onSensitiveKey: "redact"`.'
  )

const circularError = (keyPath: string): IslandPropsError =>
  new IslandPropsError(
    'ISLAND_PROPS_CIRCULAR',
    `Island props contain a circular reference at "${keyPath}". Island props must be serializable data.`
  )

/**
 * Recursively encode a props value into JSON-safe data, tagging rich built-in
 * types so they can be revived by {@link decodeIslandProps}.
 */
export const encodeIslandProps = (
  value: unknown,
  policy: ResolvedIslandPropsPolicy = globalPolicy,
  seen: WeakSet<object> = new WeakSet(),
  keyPath = '$'
): unknown => {
  if (value === null) {
    return null
  }

  const valueType = typeof value
  if (valueType === 'string' || valueType === 'number' || valueType === 'boolean') {
    return value
  }
  if (valueType === 'bigint') {
    return createTagged('BigInt', (value as bigint).toString())
  }
  if (valueType === 'undefined') {
    return createTagged('Undefined', null)
  }
  if (valueType === 'function' || valueType === 'symbol') {
    // Functions and symbols cannot cross the attribute boundary; plain
    // JSON.stringify would drop them, so encode them as undefined.
    return createTagged('Undefined', null)
  }

  if (valueType !== 'object') {
    return String(value)
  }

  const objectValue = value as object
  const tag = objectToStringTag(objectValue)

  if (tag === 'Date') {
    const date = value as Date
    return createTagged('Date', Number.isNaN(date.getTime()) ? null : date.toISOString())
  }
  if (tag === 'RegExp') {
    const regexp = value as RegExp
    return createTagged('RegExp', { source: regexp.source, flags: regexp.flags })
  }
  if (tag === 'Map') {
    const map = value as Map<unknown, unknown>
    if (seen.has(objectValue)) {
      throw circularError(keyPath)
    }
    seen.add(objectValue)
    try {
      const entries = Array.from(map.entries(), ([mapKey, mapValue]) => [
        encodeIslandProps(mapKey, policy, seen, `${keyPath}.<map-key>`),
        encodeIslandProps(mapValue, policy, seen, `${keyPath}.<map-value>`),
      ])
      return createTagged('Map', entries)
    } finally {
      seen.delete(objectValue)
    }
  }
  if (tag === 'Set') {
    const set = value as Set<unknown>
    if (seen.has(objectValue)) {
      throw circularError(keyPath)
    }
    seen.add(objectValue)
    try {
      const entries = Array.from(set.values(), (item, index) =>
        encodeIslandProps(item, policy, seen, `${keyPath}[${index}]`)
      )
      return createTagged('Set', entries)
    } finally {
      seen.delete(objectValue)
    }
  }
  if (Array.isArray(objectValue)) {
    const array = objectValue as unknown[]
    if (seen.has(objectValue)) {
      throw circularError(keyPath)
    }
    seen.add(objectValue)
    try {
      return array.map((item, index) =>
        encodeIslandProps(item, policy, seen, `${keyPath}[${index}]`)
      )
    } finally {
      seen.delete(objectValue)
    }
  }

  if (seen.has(objectValue)) {
    throw circularError(keyPath)
  }
  seen.add(objectValue)
  try {
    const result: Record<string, unknown> = {}
    for (const key of Object.keys(objectValue as Record<string, unknown>)) {
      const childPath = keyPath === '$' ? key : `${keyPath}.${key}`
      if (isSensitiveKey(key, policy.sensitiveKeyPatterns)) {
        if (policy.onSensitiveKey === 'redact') {
          result[key] = policy.redactionPlaceholder
          continue
        }
        throw sensitiveKeyError(childPath)
      }
      result[key] = encodeIslandProps(
        (objectValue as Record<string, unknown>)[key],
        policy,
        seen,
        childPath
      )
    }
    return result
  } finally {
    seen.delete(objectValue)
  }
}

const isTaggedValue = (value: unknown): value is TaggedValue =>
  !!value &&
  typeof value === 'object' &&
  typeof (value as Record<string, unknown>)[TAG_TYPE] === 'string'

/**
 * Recursively revive encoded data produced by {@link encodeIslandProps}.
 */
export const decodeIslandProps = (value: unknown): unknown => {
  if (Array.isArray(value)) {
    return value.map((item) => decodeIslandProps(item))
  }
  if (value !== null && typeof value === 'object') {
    const record = value as Record<string, unknown>
    if (isTaggedValue(record)) {
      const type = record[TAG_TYPE]
      const payload = record[TAG_VALUE]
      switch (type) {
        case 'Date':
          return payload === null || payload === undefined
            ? new Date(NaN)
            : new Date(payload as string)
        case 'Map':
          return new Map(
            (payload as [unknown, unknown][]).map(([mapKey, mapValue]) => [
              decodeIslandProps(mapKey),
              decodeIslandProps(mapValue),
            ])
          )
        case 'Set':
          return new Set((payload as unknown[]).map((item) => decodeIslandProps(item)))
        case 'RegExp': {
          const regexpPayload = payload as { source: string; flags: string }
          return new RegExp(regexpPayload.source, regexpPayload.flags)
        }
        case 'BigInt':
          return BigInt(payload as string)
        case 'Undefined':
          return undefined
        default:
          // Unknown tag from a newer encoder: keep the tagged object's data
          // decoded instead of crashing hydration.
          return decodePlainObject(record)
      }
    }
    return decodePlainObject(record)
  }
  return value
}

const decodePlainObject = (record: Record<string, unknown>): Record<string, unknown> => {
  const result: Record<string, unknown> = {}
  for (const key of Object.keys(record)) {
    result[key] = decodeIslandProps(record[key])
  }
  return result
}

const isIslandPropsEnvelope = (value: unknown): value is IslandPropsEnvelope =>
  !!value &&
  typeof value === 'object' &&
  (value as IslandPropsEnvelope).format === ISLAND_PROPS_FORMAT &&
  typeof (value as IslandPropsEnvelope).version === 'number'

/**
 * Encode island props into the versioned typed envelope string that is safe to
 * place in the `data-serialized-props` attribute.
 *
 * Throws {@link IslandPropsError} when the payload exceeds the size gate,
 * contains a sensitive key (in `throw` mode), or is not serializable.
 */
export const serializeIslandProps = (
  props: Record<string, unknown> | null | undefined,
  options?: IslandPropsSerializeOptions
): string => {
  const policy = resolvePolicy(options)
  const data = encodeIslandProps(props ?? {}, policy)
  const envelope: IslandPropsEnvelope = {
    format: ISLAND_PROPS_FORMAT,
    version: ISLAND_PROPS_ENVELOPE_VERSION,
    data,
  }

  let serialized: string
  try {
    serialized = JSON.stringify(envelope)
  } catch (cause) {
    throw new IslandPropsError(
      'ISLAND_PROPS_CIRCULAR',
      'Failed to serialize island props into the typed envelope.',
      { cause }
    )
  }

  const byteSize = utf8ByteLength(serialized)
  if (byteSize > policy.maxSerializedBytes) {
    throw new IslandPropsError(
      'ISLAND_PROPS_TOO_LARGE',
      `Island props serialize to ${byteSize} bytes, which exceeds the maximum of ` +
        `${policy.maxSerializedBytes} bytes for the data-serialized-props attribute. ` +
        'Pass large lists or datasets by reference (fetch them on the client) or raise ' +
        'the limit via the island props policy.'
    )
  }

  return serialized
}

/**
 * Parse a `data-serialized-props` attribute value back into props.
 *
 * New versioned envelopes are decoded with their rich types restored. Plain
 * JSON strings from older HonoX versions are accepted unchanged, so cached
 * HTML and mixed versions keep hydrating.
 */
export const parseIslandProps = (
  serialized: string | null | undefined
): Record<string, unknown> => {
  if (serialized == null || serialized === '') {
    return {}
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(serialized)
  } catch (cause) {
    throw new IslandPropsError(
      'ISLAND_PROPS_INVALID_ENVELOPE',
      'The data-serialized-props attribute is not valid JSON.',
      { cause }
    )
  }

  if (isIslandPropsEnvelope(parsed)) {
    if (parsed.version !== ISLAND_PROPS_ENVELOPE_VERSION) {
      throw new IslandPropsError(
        'ISLAND_PROPS_UNSUPPORTED_VERSION',
        `Unsupported island props envelope version ${parsed.version}; ` +
          `this client supports version ${ISLAND_PROPS_ENVELOPE_VERSION}.`
      )
    }
    const data = decodeIslandProps(parsed.data)
    return data && typeof data === 'object' && !Array.isArray(data)
      ? (data as Record<string, unknown>)
      : {}
  }

  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
    return parsed as Record<string, unknown>
  }

  return {}
}

/** Compatibility alias for {@link parseIslandProps}. */
export const deserializeIslandProps = parseIslandProps
