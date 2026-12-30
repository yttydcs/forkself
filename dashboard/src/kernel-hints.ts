export type KernelHintKind = 'case' | 'draft' | 'work_case' | 'work_project' | 'workspace_layout' | 'question' | 'preview_session_personal' | 'preview_session_project'

export type KernelHint = {
  kind: KernelHintKind
  id: string
  seq: number
}

export type KernelHintBatch = {
  hints: readonly KernelHint[]
  reconnect?: boolean
}

type Listener = (batch: KernelHintBatch) => void

const listeners = new Set<Listener>()

export function coalesceKernelHints(
  existing: Map<string, KernelHint>,
  incoming: readonly KernelHint[],
): void {
  for (const hint of incoming) {
    if (!hint.id) continue
    const key = `${hint.kind}:${hint.id}`
    const prev = existing.get(key)
    if (!prev || hint.seq >= prev.seq) {
      existing.set(key, hint)
    }
  }
}

export function publishKernelHintBatch(batch: KernelHintBatch): void {
  if (!batch.reconnect && batch.hints.length === 0) return
  for (const listener of listeners) {
    listener(batch)
  }
}

export function subscribeKernelHints(listener: Listener): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}
