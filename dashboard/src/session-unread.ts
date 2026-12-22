import type { Session, SessionEvent, SessionStatus } from './types'

export const resultEventTypes = new Set(['assistant_delta', 'assistant_message', 'tool_result', 'file_delivery', 'error'])
export const completedResultStatuses = new Set<SessionStatus>(['idle', 'closed', 'error', 'interrupted'])
export const maximumReadCheckpoints = 2000
const maximumStoredBytes = 768_000
const storagePrefix = 'aibuilder:read-results:v1:'

type StoragePort = Pick<Storage, 'getItem' | 'setItem'>
type Observation = { id: string; status: SessionStatus; sequence?: number; hasSummary: boolean }
type Snapshot = { reads: ReadonlyMap<string, number>; initialized: boolean; warning: string | null }

export function readCheckpointKey(origin: string, userId?: string): string | null {
  return userId ? `${storagePrefix}${encodeURIComponent(origin)}:${encodeURIComponent(userId)}` : null
}

export function latestResultSequence(events: readonly SessionEvent[]): number {
  for (let index = events.length - 1; index >= 0; index--) {
    const event = events[index]
    if (event.type === 'file_delivery' && event.data?.retrieved === true) continue
    if (resultEventTypes.has(event.type)) return event.sequence
  }
  return 0
}

function decodeCheckpoints(raw: string): Map<string, number> {
  if (raw.length > maximumStoredBytes) throw new Error('Read checkpoint storage exceeds its size limit')
  const data: unknown = JSON.parse(raw)
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('Invalid read checkpoint storage')
  const entries = Object.entries(data)
  if (entries.length > maximumReadCheckpoints || entries.some(([id, value]) => !id || id.length > 256 || typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0)) {
    throw new Error('Invalid read checkpoint entries')
  }
  return new Map(entries as [string, number][])
}

// Only platform IDs and read cursors are persisted; messages, native IDs and credentials stay out.
export class SessionReadTracker {
  private snapshot: Snapshot = { reads: new Map(), initialized: false, warning: null }
  private listeners = new Set<() => void>()
  private observations = new Map<string, Observation>()
  private pendingLegacyBaselines = new Set<string>()
  private order: string[] = []
  private lastSaved: string | null = null
  private storage?: StoragePort
  private reported = false
  private firstObservation = true
  private restoredAtCapacity = false

  constructor(private readonly key: string | null, storage?: StoragePort, private readonly report: (message: string) => void = (message) => console.warn(message)) {
    this.storage = storage
    if (!key || !storage) return
    try {
      const raw = storage.getItem(key)
      if (raw !== null) {
        this.snapshot = { reads: decodeCheckpoints(raw), initialized: true, warning: null }
        this.restoredAtCapacity = this.snapshot.reads.size >= maximumReadCheckpoints
        this.lastSaved = raw
      }
    } catch {
      this.storage = undefined
      this.warn('未读标记无法读取，暂时仅在本页记录。')
    }
  }

  readonly subscribe = (listener: () => void): (() => void) => { this.listeners.add(listener); return () => this.listeners.delete(listener) }
  readonly getSnapshot = (): Snapshot => this.snapshot

  private warn(message: string): void {
    if (!this.reported) { this.report(message); this.reported = true }
    this.snapshot = { ...this.snapshot, warning: message }
  }

  private publish(reads: Map<string, number>, initialized: boolean, persist = true): void {
    this.snapshot = { ...this.snapshot, reads, initialized }
    if (persist) this.save()
    for (const listener of this.listeners) listener()
  }

  private save(): void {
    if (!this.key || !this.storage || !this.snapshot.initialized) return
    try {
      // Merge other tabs' read acknowledgements before writing our current account's scope.
      const current = this.storage.getItem(this.key)
      const remote = current === null ? new Map<string, number>() : decodeCheckpoints(current)
      const reads = new Map(this.snapshot.reads)
      for (const [id, value] of remote) {
        if (this.observations.has(id) && value > (reads.get(id) ?? -1)) reads.set(id, value)
      }
      this.snapshot = { ...this.snapshot, reads }
      const kept = this.order.slice(0, maximumReadCheckpoints).flatMap((id) => reads.has(id) ? [[id, reads.get(id)!] as const] : [])
      if (this.order.length > maximumReadCheckpoints) this.warn('较早会话的未读标记暂时仅在本页记录。')
      const serialized = JSON.stringify(Object.fromEntries(kept))
      if (serialized === this.lastSaved && serialized === current) return
      this.storage.setItem(this.key, serialized)
      this.lastSaved = serialized
    } catch {
      this.storage = undefined
      this.warn('未读标记无法保存，暂时仅在本页记录。')
    }
  }

  observe(sessions: readonly Session[], loadedResults: ReadonlyMap<string, number>, historyReady: Readonly<Record<string, boolean>>, loaded: boolean): void {
    if (!loaded) return
    const reads = new Map(this.snapshot.reads)
    const firstSnapshot = !this.snapshot.initialized
    let changed = firstSnapshot
    this.order = sessions.map((session) => session.id)
    const observations = new Map(sessions.map((session) => {
      const observed = loadedResults.get(session.id)
      const known = session.lastResultSequence
      const sequence = known === undefined ? (historyReady[session.id] ? observed ?? 0 : undefined) : known
      return [session.id, { id: session.id, status: session.status, sequence, hasSummary: known !== undefined }]
    }))
    const observationsChanged = observations.size !== this.observations.size || [...observations].some(([id, next]) => {
      const previous = this.observations.get(id)
      return !previous || previous.sequence !== next.sequence || previous.status !== next.status
    })
    this.observations = observations
    for (const [id, observation] of this.observations) {
      if (observation.sequence === undefined) {
        if (!reads.has(id)) this.pendingLegacyBaselines.add(id)
      } else if (((firstSnapshot || (this.firstObservation && this.restoredAtCapacity)) && !reads.has(id)) || this.pendingLegacyBaselines.has(id) || (!reads.has(id) && !observation.hasSummary)) {
        reads.set(id, observation.sequence)
        this.pendingLegacyBaselines.delete(id)
        changed = true
      } else if (!reads.has(id)) {
        reads.set(id, 0)
        changed = true
      }
    }
    for (const id of reads.keys()) {
      if (!this.observations.has(id)) { reads.delete(id); this.pendingLegacyBaselines.delete(id); changed = true }
    }
    this.firstObservation = false
    if (changed || observationsChanged) this.publish(reads, true, changed)
  }

  markRead(id: string, through: number): void {
    const observation = this.observations.get(id)
    if (!this.snapshot.initialized || !observation || observation.sequence === undefined || !completedResultStatuses.has(observation.status)) return
    if (!Number.isSafeInteger(through) || through < observation.sequence || through <= (this.snapshot.reads.get(id) ?? 0)) return
    const reads = new Map(this.snapshot.reads)
    reads.set(id, through)
    this.publish(reads, true)
  }

  syncStorage(raw: string | null): void {
    if (!this.storage || raw === null) return
    try {
      const remote = decodeCheckpoints(raw)
      const reads = new Map(this.snapshot.reads)
      let changed = false
      for (const [id, value] of remote) {
        if (this.observations.has(id) && value > (reads.get(id) ?? -1)) { reads.set(id, value); changed = true }
      }
      if (changed) this.publish(reads, this.snapshot.initialized)
    } catch { this.warn('未读标记无法同步，当前页面的记录仍然可用。'); for (const listener of this.listeners) listener() }
  }
}
