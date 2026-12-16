import { describe, expect, it } from 'vitest'
import { deviceDescriptor, normalizeDeviceEndpoint, parseCredentialResponse, parseDeviceDetail, parseSubscriptionResponse } from './device-resource-contract'
import { configurationCategory, parseConfigurationResponse } from './resource-contract'

const metadata = { id: 'profile', name: 'Private', version: 1, createdAt: '2026-11-29T00:00:00Z', updatedAt: '2026-11-29T00:00:00Z' }
describe('device and subscription resource boundaries', () => {
  it('keeps configuration classification independent from its serialization and supports old records', () => {
    const config = { ...metadata, size: 1, filename: 'config.json', kind: 'json' }
    expect(configurationCategory(parseConfigurationResponse({ configuration: config }))).toBe('general')
    expect(parseConfigurationResponse({ configuration: { ...config, category: 'mcp' } }).category).toBe('mcp')
    expect(() => parseConfigurationResponse({ configuration: { ...config, category: 'skill' } })).toThrow('配置分类与文件格式不一致')
    expect(configurationCategory({ kind: 'skill' })).toBe('skill')
  })
  it('normalizes an SSH host and rejects inline credentials or unsupported endpoint protocols', () => {
    expect(normalizeDeviceEndpoint('ssh', 'example.test:2222')).toBe('ssh://example.test:2222')
    expect(normalizeDeviceEndpoint('kubernetes', 'https://cluster.example.test')).toBe('https://cluster.example.test')
    for (const endpoint of ['ssh://user:secret@example.test', 'ssh://example.test?token=x', 'file:///private', 'host bad']) expect(() => normalizeDeviceEndpoint('ssh', endpoint)).toThrow()
  })
  it('copies only usable nonsecret connection metadata', () => {
    const device = parseDeviceDetail({ device: { ...metadata, type: 'kubernetes', endpoint: 'https://cluster.example.test', username: 'operator', context: 'dev', namespace: 'team', credentialId: 'credential-private', notes: 'private notes' } })
    expect(JSON.parse(deviceDescriptor(device))).toEqual({ type: 'kubernetes', endpoint: 'https://cluster.example.test', username: 'operator', context: 'dev', namespace: 'team' })
    expect(deviceDescriptor(device)).not.toContain('credential-private')
    expect(deviceDescriptor(device)).not.toContain('private notes')
  })
  it('rejects accidental secret disclosure in metadata and native login claims in manual profiles', () => {
    expect(() => parseCredentialResponse({ credential: { ...metadata, type: 'password', hasSecret: true, secret: 'not-metadata' } })).toThrow('凭据响应未保持隐藏')
    expect(() => parseSubscriptionResponse({ account: { ...metadata, provider: 'codex', status: 'authenticated' } })).toThrow('登记账号不能声明原生登录状态')
    expect(parseSubscriptionResponse({ account: { ...metadata, provider: 'codex', status: 'unverified' } }).status).toBe('unverified')
  })
})
