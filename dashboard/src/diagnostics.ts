import type { SessionEvent } from './types'

export type Diagnostic = {
  fingerprint: string
  mergeable?: boolean
  title: string
  description: string
  guidance?: string
  raw: string
  category: 'model' | 'authentication' | 'rate_limit' | 'connection' | 'unknown'
}

type ErrorParts = { message?: string; code?: string; subreason?: string; status?: string; type?: string }
type Budget = { remaining: number; incomplete?: boolean }
const maximumLength = 128_000
const maximumIdentityLength = 16_000
const maximumDepth = 8
const errorFields = ['error', 'message', 'code', 'subreason', 'status', 'type'] as const
const wrapperFields = ['data', 'response', 'body', 'detail', 'result', 'cause'] as const
const secretFields = new Set(['apikey', 'openaiapikey', 'anthropicapikey', 'googleapikey', 'geminiapikey', 'providerapikey', 'token', 'authtoken', 'bearertoken', 'authenticationtoken', 'accesstoken', 'refreshtoken', 'idtoken', 'password', 'secret', 'clientsecret', 'authorization', 'ownertoken', 'enrollmenttoken', 'nodetoken', 'prompt', 'messages'])
const secretLabels = '(?:api[_-]?key|(?:access|refresh|id|owner|enrollment|node|auth|bearer|authentication)[_-]?token|token|password|(?:client[_-]?)?secret|authorization|prompt)'
const quotedSecretStart = new RegExp(`((?:\\\\*["'])?(?:${secretLabels})(?:\\\\*["'])?\\s*[:=]\\s*)(\\\\*)(["'])`, 'gi')
const unquotedSecretAssignment = new RegExp(`(${secretLabels}(?:\\\\*["'])?\\s*[:=]\\s*)(?!\\\\*["'])([^\\s,;\\}\\]]+)`, 'gi')

function record(value: unknown): value is Record<string, unknown> { return Boolean(value && typeof value === 'object' && !Array.isArray(value)) }
function stripPrefix(value: string): string { return value.trim().replace(/^(?:codex\s*:\s*)+/i, '').trim() }
function decode(value: string): unknown {
  const text = stripPrefix(value)
  if (!['{', '[', '"'].includes(text[0] ?? '')) return undefined
  try { return JSON.parse(text) as unknown } catch { return undefined }
}
function redactText(value: string): string {
  const text = value.replace(/\bBearer\s+[^\s"'\\,;<>]+/gi, 'Bearer [REDACTED]')
  let output = ''
  let copied = 0
  quotedSecretStart.lastIndex = 0
  for (let match = quotedSecretStart.exec(text); match; match = quotedSecretStart.exec(text)) {
    const slashes = match[2]
    const quote = match[3]
    let end = quotedSecretStart.lastIndex
    for (; end < text.length; end++) {
      if (text[end] !== quote) continue
      let slashCount = 0
      for (let index = end - 1; index >= 0 && text[index] === '\\'; index--) slashCount++
      // Encoded JSON delimiters have the same escaping level; escaped quotes inside the value do not.
      if (slashCount >= slashes.length && (slashCount - slashes.length) % (2 * (slashes.length + 1)) === 0) break
    }
    output += text.slice(copied, match.index) + match[1] + slashes + quote + '[REDACTED]' + slashes + quote
    copied = Math.min(end + 1, text.length)
    quotedSecretStart.lastIndex = copied
  }
  return (output + text.slice(copied)).replace(unquotedSecretAssignment, '$1"[REDACTED]"')
}

function redactValue(value: unknown, depth: number, budget: Budget): unknown {
  if (depth > maximumDepth || --budget.remaining < 0) { budget.incomplete = true; return '[内容过长，已省略]' }
  if (typeof value === 'string') {
    const decoded = decode(value)
    if (decoded !== undefined) {
      const safe = redactValue(decoded, depth + 1, budget)
      return JSON.stringify(safe) === JSON.stringify(decoded) ? redactText(value) : JSON.stringify(safe)
    }
    return redactText(value)
  }
  if (Array.isArray(value)) return value.map((item) => redactValue(item, depth + 1, budget))
  if (!record(value)) return value
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, secretFields.has(key.replace(/[_-]/g, '').toLowerCase()) ? '[REDACTED]' : redactValue(item, depth + 1, budget)]))
}

function safeRaw(value: string): { raw: string; incomplete: boolean } {
  const limited = value.length > maximumLength ? `${value.slice(0, maximumLength)}\n[内容过长，已截断]` : value
  const budget: Budget = { remaining: 500, incomplete: value.length > maximumLength }
  const decoded = decode(limited)
  if (decoded === undefined) return { raw: redactText(limited), incomplete: Boolean(budget.incomplete) }
  const safe = redactValue(decoded, 0, budget)
  if (JSON.stringify(safe) === JSON.stringify(decoded)) return { raw: redactText(limited), incomplete: Boolean(budget.incomplete) }
  const prefix = limited.match(/^\s*(?:codex\s*:\s*)+/i)?.[0] ?? ''
  return { raw: redactText(prefix + JSON.stringify(safe, null, limited.includes('\n') ? 2 : undefined)), incomplete: Boolean(budget.incomplete) }
}

function scalar(value: unknown): string | undefined { return typeof value === 'string' || typeof value === 'number' ? String(value) : undefined }
function extract(value: unknown, depth = 0, budget: Budget = { remaining: 80 }): ErrorParts {
  if (value === undefined) return {}
  if (depth > maximumDepth || --budget.remaining < 0) { budget.incomplete = true; return {} }
  if (typeof value === 'string') {
    const decoded = decode(value)
    return decoded === undefined ? { message: stripPrefix(value) } : extract(decoded, depth + 1, budget)
  }
  if (!record(value)) return {}
  const nested = extract(value.error, depth + 1, budget)
  const message = extract(value.message, depth + 1, budget)
  let wrapped: ErrorParts = {}
  for (const key of wrapperFields) {
    if (value[key] !== undefined) { const candidate = extract(value[key], depth + 1, budget); if (Object.values(candidate).some(Boolean)) { wrapped = candidate; break } }
  }
  return {
    message: nested.message || message.message || wrapped.message,
    code: nested.code || message.code || wrapped.code || scalar(value.code),
    subreason: nested.subreason || message.subreason || wrapped.subreason || scalar(value.subreason),
    status: nested.status || message.status || wrapped.status || scalar(value.status),
    type: nested.type || message.type || wrapped.type || scalar(value.type),
  }
}

function readable(value?: string): string | undefined {
  if (!value) return undefined
  const firstLine = value.split(/\r?\n/).map((line) => line.trim()).find(Boolean)
  if (!firstLine || ['{', '[', '"'].includes(firstLine[0])) return undefined
  return firstLine.length > 240 ? `${firstLine.slice(0, 237)}…` : firstLine
}

function modelName(message?: string): string | undefined {
  if (!message) return undefined
  const match = message.match(/['"`]([^'"`\n]{1,100})['"`]\s+model\b/i) ?? message.match(/\bmodel\s+['"`]([^'"`\n]{1,100})['"`]/i)
  return match && /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,99}$/.test(match[1]) ? match[1] : undefined
}

function canonical(value: unknown, depth = 0, budget: Budget = { remaining: 500 }): unknown {
  if (depth > maximumDepth || --budget.remaining < 0) { budget.incomplete = true; return '[内容过长，已省略]' }
  if (Array.isArray(value)) return value.map((item) => canonical(item, depth + 1, budget))
  if (!record(value)) return value
  return Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonical(value[key], depth + 1, budget)]))
}

function normalizedPayload(value: unknown, depth = 0, budget: Budget = { remaining: 300 }): unknown {
  if (depth > maximumDepth || --budget.remaining < 0) { budget.incomplete = true; return '[内容过长，已省略]' }
  if (typeof value === 'string') {
    const decoded = decode(value)
    return decoded === undefined ? stripPrefix(value) : normalizedPayload(decoded, depth + 1, budget)
  }
  if (Array.isArray(value)) return value.map((item) => normalizedPayload(item, depth + 1, budget))
  if (!record(value)) return value
  const fields = Object.fromEntries(Object.entries(value).map(([key, item]) => [key, normalizedPayload(item, depth + 1, budget)]))
  const keys = Object.keys(fields)
  if (keys.length === 1 && ['error', 'message', ...wrapperFields].includes(keys[0]) && record(fields[keys[0]])) return fields[keys[0]]
  if (record(fields.error)) {
    const nested = fields.error
    const envelope = Object.fromEntries(Object.entries(fields).filter(([key, item]) => key !== 'error' && !(key === 'type' && item === 'error')))
    const conflicts = Object.entries(envelope).some(([key, item]) => key in nested && JSON.stringify(canonical(item)) !== JSON.stringify(canonical(nested[key])))
    if (!conflicts) return { ...envelope, ...nested }
  }
  return fields
}

export function presentDiagnostic(input: string): Diagnostic {
  const sanitized = safeRaw(input)
  const { raw } = sanitized
  const extractionBudget: Budget = { remaining: 80 }
  const identityBudget: Budget = { remaining: 300 }
  const canonicalBudget: Budget = { remaining: 500 }
  const parts = extract(raw, 0, extractionBudget)
  const evidence = Object.values(parts).filter(Boolean).join(' ')
  const payloadIdentity = canonical(normalizedPayload(raw, 0, identityBudget), 0, canonicalBudget)
  const identity = JSON.stringify([parts.message?.replace(/\s+/g, ' ').trim() ?? '', parts.code ?? '', parts.subreason ?? '', parts.status ?? '', parts.type ?? '', payloadIdentity])
  const incomplete = sanitized.incomplete || extractionBudget.incomplete || identityBudget.incomplete || canonicalBudget.incomplete || identity.length > maximumIdentityLength || /\[内容过长，已(?:省略|截断)\]/.test(raw)
  const base = { fingerprint: incomplete ? `unmergeable:${identity.slice(0, 512)}` : identity, mergeable: !incomplete, raw }
  if (/model_(?:not_found|not_accessible|not_available|not_supported)|unsupported_model|model[^\n]*(?:not supported|not found|not accessible|does not exist|unavailable)|unsupported model|模型[^\n]*(?:不可用|不支持|不存在|无权)/i.test(evidence)) {
    const name = modelName(parts.message)
    return { ...base, category: 'model', title: '当前模型不可用', description: name ? `当前账号无法使用模型「${name}」。` : '当前账号无法使用指定模型。', guidance: '请在执行机器的 Harness 配置中选择受支持的模型，再新建会话。' }
  }
  if (/rate[_ -]?limit[_ -]?(?:exceeded|error|reached)|quota[_ -]?(?:exceeded|exhausted)|insufficient_quota|too many requests|请求过于频繁|额度不足|配额不足/i.test(evidence) || parts.code === 'rate_limit' || parts.status === '429') {
    return { ...base, category: 'rate_limit', title: '请求额度或频率受限', description: '服务暂时拒绝了请求，可能已达到调用频率或账号额度限制。', guidance: '请检查执行机器上 Harness 所用账号的额度与限制，稍后重试。' }
  }
  if (/authentication[_ -]?(?:error|failed|failure|required)|unauthori[sz]ed|invalid[_ -]?(?:api[_ -]?key|token)|expired[_ -]?token|permission_denied|认证失败|授权已过期/i.test(evidence) || parts.status === '401' || parts.status === '403') {
    return { ...base, category: 'authentication', title: '账号授权不可用', description: 'Harness 的账号授权无效、已过期或权限不足。', guidance: '请在执行机器检查 Harness 的账号与授权配置，再重试。' }
  }
  if (/ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENOTFOUND|fetch failed|network (?:error|unreachable)|connection (?:failed|reset|refused)|连接(?:失败|中断|超时)|网络(?:错误|不可达)/i.test(evidence)) {
    return { ...base, category: 'connection', title: '连接暂时中断', description: '暂时无法连接到 Harness 或其使用的服务。', guidance: '请检查执行机器的网络与 Harness 服务状态，再重试。' }
  }
  if (
    /\b(?:acp|harness|adapter|protocol|session|client)\b[^\n]*\binitiali[sz](?:e|ation)\b[^\n]*(?:failed|error|timeout|timed?\s*out|deadline\s+exceeded|refused|closed|aborted)|\binitiali[sz]ation\s+(?:timeout|timed?\s*out|failed|error)\b|\b(?:acp|pi|codex)\b[^\n]*(?:timed?\s*out|timeout|deadline\s+exceeded)|\b(?:handshake|startup)\s+(?:timed?\s*out|failed)\b/i.test(evidence)
  ) {
    const isTimeout = /timed?\s*out|timeout|deadline\s+exceeded/i.test(evidence)
    return {
      ...base,
      category: 'connection',
      title: isTimeout ? 'Harness 初始化超时' : 'Harness 初始化失败',
      description: readable(parts.message)
        ? `目标机器上的 Harness 未能完成启动初始化：${readable(parts.message)}`
        : '目标机器上的 Harness 未能完成启动初始化。',
      guidance: '请检查目标机器上该 Harness 的本地安装、账号登录或进程响应；确认恢复后可保留草稿重新开始对话。',
    }
  }
  if (/\bcontext\s+deadline\s+exceeded\b|\b(?:request|connection|operation|rpc)\s+timed?\s*out\b/i.test(evidence)) {
    return {
      ...base,
      category: 'connection',
      title: '连接或响应超时',
      description: readable(parts.message)
        ? `等待 Harness 或服务响应超时：${readable(parts.message)}`
        : '等待 Harness 或服务响应超时。',
      guidance: '请检查执行机器的网络连接与 Harness 进程状态，再决定是否重试。',
    }
  }
  return { ...base, category: 'unknown', title: '执行遇到问题', description: readable(parts.message) ?? (parts.code ? `Harness 返回错误：${readable(parts.code) ?? '未知错误'}。` : 'Harness 未能完成本次操作，可展开原始信息查看原因。'), guidance: '请检查原始错误及执行机器上的 Harness 配置，再决定是否重试。' }
}

function pickErrorFields(value: unknown, depth = 0, budget: Budget = { remaining: 80 }): unknown {
  if (depth > maximumDepth || --budget.remaining < 0) return undefined
  if (typeof value === 'string' || typeof value === 'number') return value
  if (!record(value)) return undefined
  const fields: Record<string, unknown> = {}
  for (const key of errorFields) {
    if (value[key] === undefined) continue
    const picked = key === 'error' && record(value[key]) ? redactValue(value[key], depth + 1, { remaining: 300 }) : pickErrorFields(value[key], depth + 1, budget)
    if (picked !== undefined && (!record(picked) || Object.keys(picked).length)) fields[key] = picked
  }
  return fields
}

function explicitError(value: unknown, depth = 0, budget: Budget = { remaining: 80 }): boolean {
  if (depth > maximumDepth || --budget.remaining < 0) return false
  if (typeof value === 'string') {
    if (/^\s*Codex\s*:\s*(?:error\b|fatal\b)/i.test(value)) return true
    const decoded = decode(value)
    return decoded !== undefined && explicitError(decoded, depth + 1, budget)
  }
  if (!record(value)) return false
  if (value.type === 'error' || value.error !== undefined && value.error !== null && value.error !== false || typeof value.status === 'number' && value.status >= 400) return true
  return [...wrapperFields, 'message'].some((key) => value[key] !== undefined && explicitError(value[key], depth + 1, budget))
}

export function eventDiagnostic(event: SessionEvent): Diagnostic | null {
  if (event.type !== 'error' && event.type !== 'notice') return null
  const candidates: string[] = []
  if (event.text?.trim()) candidates.push(event.text)
  const fields = pickErrorFields(event.data)
  if (record(fields) && Object.keys(fields).length) candidates.push(JSON.stringify(fields))
  let selected: Diagnostic | undefined
  for (const candidate of candidates) {
    const diagnostic = presentDiagnostic(candidate)
    if (diagnostic.category !== 'unknown' || explicitError(candidate)) { selected = diagnostic; break }
  }
  if (!selected && event.type !== 'error') return null
  selected ??= presentDiagnostic(candidates[0] ?? 'Harness 未提供错误详情。')
  if (candidates.length > 1) {
    const first = presentDiagnostic(candidates[0])
    const other = presentDiagnostic(candidates[1])
    if (!first.mergeable || !other.mergeable || first.fingerprint !== other.fingerprint) return presentDiagnostic(JSON.stringify({ message: candidates[0], error: fields }, null, 2))
  }
  return selected
}

export function diagnosticCopyText(diagnostic: Diagnostic): string {
  return [diagnostic.title, diagnostic.description, diagnostic.guidance, '', '原始错误（已脱敏）', safeRaw(diagnostic.raw).raw].filter((line) => line !== undefined).join('\n')
}
