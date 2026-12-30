import { createContext, useEffect, useMemo } from 'react'
import type { ReviewRegion } from './attachment-review-contract'
import { panesOf, type Pane, type WorkspaceTab } from './workspace-state'

export type StillImage = {
  blob: Blob
  url: string
  capturedAt: Date
  elements?: readonly ReviewRegion[]
}

type LocalDraft = {
  image: StillImage
  region?: ReviewRegion
  visible: boolean
  sessionId: string
  projectId?: string
  identity: string
}

type DraftSlot = { drafts: Map<string, LocalDraft>; key: string }
export const DraftSlotContext = createContext<DraftSlot | null>(null)

export function previewDraftKey({ id, resource }: Pane) {
  if (resource.kind === 'preview-session') {
    return JSON.stringify([id, 'preview-session', resource.previewSessionId, resource.pageId])
  }
  if (resource.kind === 'attachment' || resource.kind === 'website') {
    return JSON.stringify([id, resource.kind, resource.sessionId,
      resource.kind === 'attachment' ? resource.assetId : resource.pageId])
  }
}

// Keep unsaved pixels only while the pane belongs to this workspace. Hidden
// tabs can unmount their entire renderer, including the original live page.
export function usePreviewDrafts(tabs: WorkspaceTab[], identity: string) {
  const store = useMemo(() => ({ identity, drafts: new Map<string, LocalDraft>() }), [identity])
  useEffect(() => {
    const { drafts } = store
    function confirmLeave(event: BeforeUnloadEvent) {
      if (!drafts.size) return
      event.preventDefault()
      event.returnValue = true
    }
    window.addEventListener('beforeunload', confirmLeave)
    return () => {
      window.removeEventListener('beforeunload', confirmLeave)
      for (const draft of drafts.values()) URL.revokeObjectURL(draft.image.url)
      drafts.clear()
    }
  }, [store])
  useEffect(() => {
    if (!store.drafts.size) return
    const keep = new Set(tabs.flatMap(tab => panesOf(tab.root).map(previewDraftKey)))
    for (const [key, draft] of store.drafts) {
      if (keep.has(key)) continue
      URL.revokeObjectURL(draft.image.url)
      store.drafts.delete(key)
    }
  }, [store, tabs])
  return store.drafts
}
