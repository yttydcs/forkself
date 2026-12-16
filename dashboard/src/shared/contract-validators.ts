export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

export function hasControlChars(value: string, options: { rejectDel?: boolean } = {}): boolean {
  const rejectDel = options.rejectDel ?? false
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i)
    if (code < 32 || (rejectDel && code === 127)) return true
  }
  return false
}

const RFC3339_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,9})?(Z|[+-]\d{2}:\d{2})$/
const ZERO_TIMESTAMP_MS = Date.parse('0001-01-01T00:00:00Z')

export function isValidRfc3339Timestamp(value: string, options: { rejectZero?: boolean } = {}): boolean {
  const parts = RFC3339_RE.exec(value)
  if (!parts) return false
  const parsed = Date.parse(value)
  if (!Number.isFinite(parsed)) return false
  if ((options.rejectZero ?? true) && parsed === ZERO_TIMESTAMP_MS) return false
  const [, yearStr, monthStr, dayStr, hourStr, minuteStr, secondStr, zone] = parts
  const year = Number(yearStr)
  const month = Number(monthStr)
  const day = Number(dayStr)
  const hour = Number(hourStr)
  const minute = Number(minuteStr)
  const second = Number(secondStr)
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0)
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]
  if (month < 1 || month > 12 || day < 1 || day > days[month - 1] || hour > 23 || minute > 59 || second > 59) {
    return false
  }
  if (zone !== 'Z' && (Number(zone.slice(1, 3)) > 23 || Number(zone.slice(4)) > 59)) {
    return false
  }
  return true
}

export type ContractValidatorMessages = {
  object?: (label: string) => string
  string?: (label: string) => string
  identifierEmpty?: (label: string) => string
  number?: (label: string) => string
  integer?: (label: string) => string
  boolean?: (label: string) => string
  array?: (label: string) => string
  oneOf?: (label: string) => string
}

export type ContractValidatorOptions = {
  messages?: ContractValidatorMessages
  trimIdentifier?: boolean
}

export function createContractValidators(
  createError: (message: string) => Error,
  options: ContractValidatorOptions = {},
) {
  const messages = options.messages ?? {}
  const trimIdentifier = options.trimIdentifier ?? true
  const invalid = (label: string) => `${label}格式无效。`

  function asObject(value: unknown, label: string): Record<string, unknown> {
    if (!isPlainObject(value)) {
      throw createError((messages.object ?? invalid)(label))
    }
    return value
  }

  function asString(value: unknown, label: string): string {
    if (typeof value !== 'string') {
      throw createError((messages.string ?? invalid)(label))
    }
    return value
  }

  function asOptionalString(value: unknown, label: string): string | undefined {
    if (value === undefined || value === null || value === '') return undefined
    const text = asString(value, label)
    return text === '' ? undefined : text
  }

  function asIdentifier(value: unknown, label: string): string {
    const raw = asString(value, label)
    const trimmed = raw.trim()
    if (!trimmed) {
      throw createError((messages.identifierEmpty ?? ((l) => `${l}缺失。`))(label))
    }
    return trimIdentifier ? trimmed : raw
  }

  function asNumber(value: unknown, label: string): number {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      throw createError((messages.number ?? invalid)(label))
    }
    return value
  }

  function asSafeInteger(
    value: unknown,
    label: string,
    minimum = Number.MIN_SAFE_INTEGER,
    maximum = Number.MAX_SAFE_INTEGER,
  ): number {
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < minimum || value > maximum) {
      throw createError((messages.integer ?? invalid)(label))
    }
    return value
  }

  function asNonNegativeInt(value: unknown, label: string): number {
    return asSafeInteger(value, label, 0)
  }

  function asBoolean(value: unknown, label: string): boolean {
    if (typeof value !== 'boolean') {
      throw createError((messages.boolean ?? invalid)(label))
    }
    return value
  }

  function asArray(value: unknown, label: string): unknown[] {
    if (!Array.isArray(value)) {
      throw createError((messages.array ?? invalid)(label))
    }
    return value
  }

  function asOneOf<T extends string>(value: unknown, allowed: readonly T[], label: string): T {
    if (typeof value !== 'string' || !(allowed as readonly string[]).includes(value)) {
      throw createError((messages.oneOf ?? ((l) => `${l}值不支持。`))(label))
    }
    return value as T
  }

  return {
    asObject,
    asString,
    asOptionalString,
    asIdentifier,
    asNumber,
    asSafeInteger,
    asNonNegativeInt,
    asBoolean,
    asArray,
    asOneOf,
  }
}
