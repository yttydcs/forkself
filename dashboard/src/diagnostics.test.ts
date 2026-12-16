import { describe, expect, it } from 'vitest'
import { diagnosticCopyText, eventDiagnostic, presentDiagnostic } from './diagnostics'
import type { SessionEvent } from './types'

const modelError = { type: 'error', status: 400, error: { type: 'invalid_request_error', message: "The 'gpt-6.2-sol' model is not supported when using Codex with a ChatGPT account.", code: 'model_not_found', subreason: 'model_not_accessible_catalog' } }
function event(type: string, text?: string, data?: Record<string, unknown>): SessionEvent { return { eventId: 'e', sessionId: 's', sequence: 1, type, text, data, createdAt: '2026-11-28T00:00:00Z' } }

describe('safe error presentation', () => {
  it('normalizes the exact Codex model error into a useful account explanation', () => {
    const result = presentDiagnostic(`Codex: ${JSON.stringify(modelError)}`)
    expect(result.category).toBe('model')
    expect(result.title).toBe('当前模型不可用')
    expect(result.description).toBe('当前账号无法使用模型「gpt-6.2-sol」。')
    expect(result.guidance).toContain('执行机器的 Harness 配置')
    expect(result.guidance).toContain('再新建会话')
    expect(result.guidance).not.toMatch(/登录|自动切换|静默/)
  })

  it('ignores Codex prefixes and JSON key order while distinguishing actual errors', () => {
    const plain = presentDiagnostic(JSON.stringify(modelError))
    const reordered = presentDiagnostic(`Codex: ${JSON.stringify({ error: { subreason: modelError.error.subreason, code: modelError.error.code, message: modelError.error.message, type: modelError.error.type }, status: 400, type: 'error' })}`)
    expect(reordered.fingerprint).toBe(plain.fingerprint)
    expect(presentDiagnostic(JSON.stringify({ ...modelError, error: { ...modelError.error, code: 'another_code' } })).fingerprint).not.toBe(plain.fingerprint)
    expect(presentDiagnostic(JSON.stringify({ ...modelError, error: { ...modelError.error, message: 'Another failure' } })).fingerprint).not.toBe(plain.fingerprint)
  })

  it('unwraps bounded nested JSON strings and response wrappers', () => {
    const wrapped = JSON.stringify({ response: { body: JSON.stringify({ error: JSON.stringify(modelError) }) } })
    expect(presentDiagnostic(wrapped).category).toBe('model')
    expect(presentDiagnostic(wrapped).description).toContain('gpt-6.2-sol')
    expect(presentDiagnostic(wrapped).fingerprint).toBe(presentDiagnostic(JSON.stringify(modelError)).fingerprint)
    let excessive = JSON.stringify(modelError)
    for (let index = 0; index < 12; index++) excessive = JSON.stringify({ error: excessive })
    expect(() => presentDiagnostic(excessive)).not.toThrow()
  })

  it('keeps unknown summaries readable and raw errors as plain text', () => {
    const result = presentDiagnostic('{"unexpected":{"payload":"value"}}')
    expect(result.category).toBe('unknown')
    expect(result.description).not.toContain('{')
    expect(result.raw).toContain('"unexpected"')
    expect(presentDiagnostic('{"unexpected":{"payload":"other"}}').fingerprint).not.toBe(result.fingerprint)
    const html = presentDiagnostic('Error: <img src=x onerror=alert(1)>\nsecond line')
    expect(html.description).toBe('Error: <img src=x onerror=alert(1)>')
    expect(html.raw).toContain('\nsecond line')
    expect(typeof html.raw).toBe('string')
  })

  it('redacts credentials in raw text and nested JSON before presenting or copying', () => {
    const raw = 'request failed\nAuthorization: Bearer bearer-secret\napi_key="api-secret" token=token-secret password=\'password with spaces\' secret: secret-value'
    const result = presentDiagnostic(raw)
    const copied = diagnosticCopyText(result)
    for (const secret of ['bearer-secret', 'api-secret', 'token-secret', 'password with spaces', 'secret-value']) expect(copied).not.toContain(secret)
    expect(result.raw).toContain('\n')
    expect(result.raw).toContain('[REDACTED]')
    const nested = presentDiagnostic(JSON.stringify({ error: JSON.stringify({ message: 'failed', api_key: 'nested-secret', token: 'nested-token' }), password: 'root-password' }))
    expect(diagnosticCopyText(nested)).not.toMatch(/nested-secret|nested-token|root-password/)
  })

  it('copies only whitelisted error fields, never the event payload or prompt', () => {
    const result = eventDiagnostic(event('error', undefined, { error: { message: 'Provider failed', code: 'provider_error', prompt: 'private prompt', api_key: 'private-key', request: { messages: ['private message'] } }, prompt: 'outer private prompt', token: 'owner-secret', machineId: 'private-machine' }))
    expect(result).not.toBeNull()
    const copied = diagnosticCopyText(result!)
    expect(copied).toContain('Provider failed')
    expect(copied).toContain('provider_error')
    expect(copied).not.toMatch(/private|owner-secret|machineId/)
    expect(copied).toContain('[REDACTED]')
  })

  it('retains distinct diagnostic resources and paths even when their message and code match', () => {
    const first = { error: { message: 'File could not be read', code: 'read_failed', resource: 'repo-a', path: '/work/a.ts' } }
    const resource = { error: { ...first.error, resource: 'repo-b' } }
    const path = { error: { ...first.error, path: '/work/b.ts' } }
    const result = presentDiagnostic(JSON.stringify(first))
    expect(presentDiagnostic(JSON.stringify(resource)).fingerprint).not.toBe(result.fingerprint)
    expect(presentDiagnostic(JSON.stringify(path)).fingerprint).not.toBe(result.fingerprint)
    expect(presentDiagnostic(JSON.stringify({ response: first })).fingerprint).toBe(result.fingerprint)
    const firstEvent = eventDiagnostic(event('error', undefined, first))!
    const nextEvent = eventDiagnostic(event('error', undefined, path))!
    expect(nextEvent.fingerprint).not.toBe(firstEvent.fingerprint)
    expect(firstEvent.raw).toContain('/work/a.ts')
  })

  it('preserves additional data.error context even when text already identifies the failure', () => {
    const text = `Codex: ${JSON.stringify(modelError)}`
    const first = eventDiagnostic(event('error', text, { error: { param: 'model', request_id: 'request-a', path: '/catalog/a' }, prompt: 'OUTER_PRIVATE_PROMPT', commandId: 'command-a' }))!
    const next = eventDiagnostic(event('error', text, { error: { param: 'model', request_id: 'request-b', path: '/catalog/b' } }))!
    expect(first.category).toBe('model')
    expect(first.description).toContain('gpt-6.2-sol')
    expect(next.fingerprint).not.toBe(first.fingerprint)
    expect(first.raw).toContain('Codex:')
    expect(first.raw).toContain('request-a')
    expect(first.raw).toContain('/catalog/a')
    expect(first.raw).not.toMatch(/OUTER_PRIVATE_PROMPT|command-a/)
    const raw = presentDiagnostic(JSON.stringify(modelError))
    expect(eventDiagnostic(event('notice', text))?.fingerprint).toBe(raw.fingerprint)
    expect(eventDiagnostic(event('error', text, { commandId: 'command-a', adapter: 'codex', method: 'turn/start' }))?.fingerprint).toBe(raw.fingerprint)
  })

  it('rejects merging whenever complete diagnostic identity exceeds a limit', () => {
    const payload = (tail: string) => JSON.stringify({ error: { message: 'unsupported model', code: 'unsupported_model', details: [...Array.from({ length: 350 }, () => 'same'), tail] } })
    for (const raw of [payload('a'), payload('b'), JSON.stringify({ error: { message: 'x'.repeat(20_000) } }), 'x'.repeat(130_000)]) {
      const diagnostic = presentDiagnostic(raw)
      expect(diagnostic.mergeable).toBe(false)
      expect(diagnostic.fingerprint.length).toBeLessThanOrEqual(525)
    }
    expect(presentDiagnostic('x'.repeat(130_000)).raw).toContain('[内容过长，已截断]')
    let deep = JSON.stringify({ message: 'failure' })
    for (let index = 0; index < 12; index++) deep = JSON.stringify({ error: deep })
    const diagnostic = presentDiagnostic(deep)
    expect(diagnostic.mergeable).toBe(false)
    expect(diagnostic.raw).toMatch(/内容过长，已(?:省略|截断)/)
  })

  it('redacts nested authToken values again after a card adds a raw text header', () => {
    const raw = JSON.stringify({ error: { message: 'unsupported model', body: JSON.stringify({ token: 'SYNTHETIC_MAIN_TOKEN', authToken: 'SYNTHETIC_NESTED_AUTH_TOKEN', openaiApiKey: 'SYNTHETIC_OPENAI_KEY' }) } })
    const diagnostic = presentDiagnostic(raw)
    expect(diagnostic.category).toBe('model')
    expect(diagnostic.description).toBe('当前账号无法使用指定模型。')
    expect(diagnostic.raw).not.toMatch(/SYNTHETIC_MAIN_TOKEN|SYNTHETIC_NESTED_AUTH_TOKEN|SYNTHETIC_OPENAI_KEY/)
    expect(diagnosticCopyText({ ...diagnostic, raw: `事件 1 · 12:00\n${diagnostic.raw}` })).not.toMatch(/SYNTHETIC_MAIN_TOKEN|SYNTHETIC_NESTED_AUTH_TOKEN|SYNTHETIC_OPENAI_KEY/)
    expect(diagnosticCopyText({ ...diagnostic, raw: `事件 1 · 12:00\n${raw}` })).not.toMatch(/SYNTHETIC_MAIN_TOKEN|SYNTHETIC_NESTED_AUTH_TOKEN|SYNTHETIC_OPENAI_KEY/)
  })

  it('retains ordinary audit notices while recognizing explicit nested failures', () => {
    expect(eventDiagnostic(event('notice', '机器访问凭据已撤销，等待本机确认进程状态。', { type: 'credential_revoked', status: 200 }))).toBeNull()
    expect(eventDiagnostic(event('notice', '会话已恢复，保留原始历史。'))).toBeNull()
    expect(eventDiagnostic(event('notice', 'Authentication succeeded; rate limits updated. Connection closed by owner.'))).toBeNull()
    expect(eventDiagnostic(event('notice', undefined, { error: false, message: 'audit completed' }))).toBeNull()
    expect(eventDiagnostic(event('notice', '{"message":"audit completed","status":200}'))).toBeNull()
    expect(eventDiagnostic(event('notice', JSON.stringify({ message: JSON.stringify(modelError) })))?.category).toBe('model')
    expect(eventDiagnostic(event('notice', 'Codex: Error: provider crashed'))?.category).toBe('unknown')
    expect(eventDiagnostic(event('notice', undefined, { type: 'error', message: 'Explicit failure' }))?.description).toBe('Explicit failure')
    expect(eventDiagnostic(event('assistant_message', JSON.stringify(modelError)))).toBeNull()
    expect(eventDiagnostic(event('error'))).not.toBeNull()
  })

  it.each([
    [{ error: { message: 'Invalid API key', code: 'invalid_api_key' }, status: 401 }, 'authentication'],
    [{ error: { message: 'Too many requests', code: 'rate_limit_exceeded' }, status: 429 }, 'rate_limit'],
    [{ error: { message: 'connect ECONNREFUSED 127.0.0.1' } }, 'connection'],
  ] as const)('classifies known provider failures without changing their history', (raw, category) => {
    expect(presentDiagnostic(JSON.stringify(raw)).category).toBe(category)
  })
})
