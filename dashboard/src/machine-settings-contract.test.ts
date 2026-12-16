import { afterEach, describe, expect, it, vi } from 'vitest'
import { ApiError, parseMachine, PlatformApi } from './api'
import { MachineSettingsContractError, parseMachineResources, parseMachineSettingsOperation } from './machine-settings-contract'
import { retainMachineMetadata } from './use-platform'
import type { Machine } from './types'

const machine: Machine = { id: 'machine', ownerId: 'owner', name: '电脑', os: 'linux', arch: 'amd64', version: 'binary-9', instanceId: 'instance', capacity: 3, roots: ['/project'], harnesses: [], lastSeen: '2026-11-29T00:00:00Z', online: true, revoked: false }
const resources = { cpuModel: 'Synthetic CPU', logicalCpuCount: 16, totalMemoryBytes: 16 * 1024 ** 3, availableMemoryBytes: 0, sampledAt: '2026-11-29T00:00:00.123456789Z' }
const operation = { id: 'operation', machineId: machine.id, instanceId: machine.instanceId, status: 'pending', requestedCapacity: 4, createdAt: '2026-11-29T00:00:00Z', expiresAt: '2026-11-29T00:01:00Z' }
const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } })
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })

describe('machine telemetry and settings contracts', () => {
  it('accepts old Node omissions and true zero available memory without inventing unknown measurements', () => {
    expect(parseMachine(machine)).toMatchObject(machine)
    expect(parseMachine(machine).resources).toBeUndefined()
    expect(parseMachine(machine).settingsVersion).toBeUndefined()
    expect(parseMachine({ ...machine, resources, settingsVersion: 0, machineSettings: true })).toMatchObject({ resources: { availableMemoryBytes: 0, logicalCpuCount: 16 }, settingsVersion: 0, machineSettings: true })
    expect(parseMachineResources({ sampledAt: resources.sampledAt })).toEqual({ sampledAt: resources.sampledAt })
  })
  it('rejects malformed telemetry and timestamps explicitly, while allowing legal future clock drift', () => {
    for (const bad of [null, { ...resources, cpuModel: '' }, { ...resources, cpuModel: 'x'.repeat(257) }, { ...resources, cpuModel: 'line\nline' }, { ...resources, logicalCpuCount: 0 }, { ...resources, logicalCpuCount: 1048577 }, { ...resources, totalMemoryBytes: 0 }, { ...resources, totalMemoryBytes: Number.MAX_SAFE_INTEGER + 1 }, { ...resources, availableMemoryBytes: -1 }, { ...resources, availableMemoryBytes: resources.totalMemoryBytes + 1 }, { ...resources, totalMemoryBytes: undefined }, { ...resources, sampledAt: '2026-02-30T00:00:00Z' }, { ...resources, sampledAt: '0001-01-01T00:00:00.000Z' }, { ...resources, sampledAt: 'not a time' }]) {
      expect(() => parseMachine({ ...machine, resources: bad })).toThrow(ApiError)
    }
    expect(parseMachineResources({ ...resources, sampledAt: '2099-01-01T00:00:00Z' }).sampledAt).toBe('2099-01-01T00:00:00Z')
    expect(() => parseMachine({ ...machine, machineSettings: null })).toThrow(ApiError)
    for (const settingsVersion of [null, -1, .5, Number.MAX_SAFE_INTEGER + 1]) expect(() => parseMachine({ ...machine, settingsVersion })).toThrow(ApiError)
  })
  it('requires coherent terminal results and accepts a same-value version-zero acknowledgement', () => {
    expect(parseMachineSettingsOperation({ operation })).toMatchObject(operation)
    expect(parseMachineSettingsOperation({ operation: { ...operation, status: 'succeeded', result: { capacity: 4, settingsVersion: 0 } } }).result?.settingsVersion).toBe(0)
    for (const bad of [{ ...operation, status: 'cancelled' }, { ...operation, status: 'succeeded' }, { ...operation, result: { capacity: 4, settingsVersion: 2 } }, { ...operation, status: 'succeeded', result: { capacity: 5, settingsVersion: 2 } }, { ...operation, status: 'succeeded', result: { capacity: 4, settingsVersion: -1 } }, { ...operation, expiresAt: operation.createdAt }, { ...operation, requestedCapacity: 257 }, { ...operation, id: '../foreign' }, { ...operation, instanceId: 'x'.repeat(129) }]) expect(() => parseMachineSettingsOperation({ operation: bad })).toThrow(MachineSettingsContractError)
  })
  it('keeps confirmed settings through an older heartbeat only for the same owner and instance', () => {
    const saved = { ...machine, capacity: 6, settingsVersion: 3 }, stale = { ...machine, capacity: 3, settingsVersion: 1, lastSeen: 'fresh-heartbeat' }
    expect(retainMachineMetadata([saved], [stale])[0]).toMatchObject({ capacity: 6, settingsVersion: 3, lastSeen: 'fresh-heartbeat' })
    expect(retainMachineMetadata([saved], [{ ...stale, instanceId: 'new-instance' }])[0].capacity).toBe(3)
    expect(retainMachineMetadata([saved], [{ ...stale, ownerId: 'another-owner' }])[0].capacity).toBe(3)
  })
})

describe('machine settings API ownership and idempotency', () => {
  it('retains the same body and key after an uncertain submission, independently of the executable version', async () => {
    const writes: RequestInit[] = []
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (url.endsWith('/auth/me')) return json({ user: { id: 'owner', name: 'Owner', email: 'owner@example.test' }, csrfToken: 'synthetic' })
      writes.push(init!)
      if (writes.length === 1) throw new TypeError('lost response')
      return json({ operation }, 202)
    }))
    const api = new PlatformApi('https://controller.example.test'); await api.me()
    const input = { capacity: 4, expectedVersion: 2, expectedInstanceId: machine.instanceId }
    await expect(api.updateMachineSettings(machine.id, input)).rejects.toThrow('无法连接')
    await expect(api.updateMachineSettings(machine.id, input)).resolves.toMatchObject(operation)
    expect(writes).toHaveLength(2)
    expect(writes[0].body).toBe(writes[1].body)
    expect(JSON.parse(String(writes[0].body))).toEqual(input)
    expect((writes[0].headers as Record<string, string>)['Idempotency-Key']).toBe((writes[1].headers as Record<string, string>)['Idempotency-Key'])
    expect(writes[0].headers).toMatchObject({ 'X-CSRF-Token': 'synthetic', 'X-AIBuilder-Request': '1' })
  })
  it('forbids owner-token legacy access and invalid capacities before issuing a write', async () => {
    const fetcher = vi.fn(); vi.stubGlobal('fetch', fetcher)
    const legacy = new PlatformApi('https://controller.example.test', 'synthetic-owner-token')
    await expect(legacy.updateMachineSettings(machine.id, { capacity: 4, expectedVersion: 0, expectedInstanceId: 'i' })).rejects.toMatchObject({ code: 'ACCOUNT_REQUIRED' })
    await expect(legacy.machineSettingsOperation('operation')).rejects.toMatchObject({ code: 'ACCOUNT_REQUIRED' })
    const api = new PlatformApi('https://controller.example.test'); vi.spyOn(api, 'currentUser', 'get').mockReturnValue({ id: 'owner', name: 'Owner', email: 'owner@example.test' })
    for (const capacity of [0, 257, .5, Infinity]) await expect(api.updateMachineSettings(machine.id, { capacity, expectedVersion: 0, expectedInstanceId: 'i' })).rejects.toMatchObject({ code: 'INVALID_MACHINE_SETTINGS' })
    expect(fetcher).not.toHaveBeenCalled()
  })
  it('rejects an operation belonging to another machine or lookup id', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => url.endsWith('/auth/me') ? json({ user: { id: 'owner', name: 'Owner', email: 'owner@example.test' }, csrfToken: 'synthetic' }) : json({ operation: { ...operation, machineId: 'foreign-machine' } })))
    const api = new PlatformApi('https://controller.example.test'); await api.me()
    await expect(api.updateMachineSettings(machine.id, { capacity: 4, expectedVersion: 0, expectedInstanceId: machine.instanceId })).rejects.toMatchObject({ code: 'INVALID_RESPONSE' })
    await expect(api.machineSettingsOperation('another-operation')).rejects.toMatchObject({ code: 'INVALID_RESPONSE' })
  })
})
