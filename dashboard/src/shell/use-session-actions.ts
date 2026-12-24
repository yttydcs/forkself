import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { Dispatch, MutableRefObject, SetStateAction } from 'react'
import { ApiError, ConversationStartError, platformAssetUrl } from '@/api'
import type { PlatformApi } from '@/api'
import type { ReviewCitation } from '@/review-citation'
import type {
  ComposerAttachmentItem,
  MessageInput,
  OpenSession,
  Project,
  Session,
  SessionEvent,
  StartConversationInput,
  User,
} from '@/types'
import { canCreateProjectSession, restoreComposerAttachment } from '@/composer-helpers'
import { sessionArchiveAction } from '@/session-state'
import type { NewConversationSnapshot } from '@/new-conversation'
import { errorMessage } from '@/use-platform'
import {
  activeWorkspace,
  closePane,
  closeTab,
  findSessionView,
  openResource,
  panesOf,
  replacePaneResourceIfMatch,
  workspaceOpenLimit,
} from '@/workspace-state'
import type { OpenPlacement, Resource, WorkspaceState } from '@/workspace-state'
import type { AuthPhase, HandoffTarget, PlatformRefreshFn, SessionModelChoice, SessionStartFailure, SharedOpenStatus } from './types'

type ToastLike = {
  success: (message: string, options?: { id?: string; duration?: number; action?: { label: string; onClick: () => void } }) => void
  info: (message: string, options?: { id?: string; duration?: number; action?: { label: string; onClick: () => void } }) => void
  warning: (message: string) => void
  error: (message: string) => void
}

export type UseSessionActionsParams = {
  api: PlatformApi
  authPhase: AuthPhase
  accountLocked: boolean
  activeUser: User | null
  isPopoutMode: boolean
  projects: readonly Project[]
  platformSessions: readonly Session[]
  openSessionIdSet: ReadonlySet<string>
  foregroundSessionIds: readonly string[]
  openSessionIdSetRef: MutableRefObject<ReadonlySet<string>>
  sharedOpenState: Record<string, SharedOpenStatus>
  setSharedOpenState: Dispatch<SetStateAction<Record<string, SharedOpenStatus>>>
  retainedSharedSessions: Record<string, Session>
  setRetainedSharedSessions: Dispatch<SetStateAction<Record<string, Session>>>
  identityAbortRef: MutableRefObject<AbortController>
  workspaceRef: MutableRefObject<WorkspaceState>
  setWorkspace: Dispatch<SetStateAction<WorkspaceState>>
  setMobileRail: Dispatch<SetStateAction<boolean>>
  setHandoffTarget: Dispatch<SetStateAction<HandoffTarget | null>>
  clearMovingPaneIfRemovedRef: MutableRefObject<(removed: ReadonlySet<string>) => void>
  refreshPlatform: PlatformRefreshFn
  runSession: (id: string, operation: () => Promise<unknown>) => Promise<boolean>
  updatePlatformSession: (session: Session) => void
  openRef: MutableRefObject<(resource: Resource, placement?: OpenPlacement) => void>
  exitPopoutToWorkspaceRef: MutableRefObject<(sessionId?: string) => void>
  toast: ToastLike
}

export function useSessionActions({
  api,
  authPhase,
  accountLocked,
  activeUser,
  isPopoutMode,
  projects,
  platformSessions,
  openSessionIdSet,
  foregroundSessionIds,
  openSessionIdSetRef,
  sharedOpenState,
  setSharedOpenState,
  retainedSharedSessions,
  setRetainedSharedSessions,
  identityAbortRef,
  workspaceRef,
  setWorkspace,
  setMobileRail,
  setHandoffTarget,
  clearMovingPaneIfRemovedRef,
  refreshPlatform,
  runSession,
  updatePlatformSession,
  openRef,
  exitPopoutToWorkspaceRef,
  toast,
}: UseSessionActionsParams) {
  const [newDrafts, setNewDrafts] = useState<Record<string, string>>({})
  const [newComposeByPane, setNewComposeByPane] = useState<Record<string, NewConversationSnapshot>>({})
  const [submittingPanes, setSubmittingPanes] = useState<Record<string, boolean>>({})
  const [paneSubmitErrors, setPaneSubmitErrors] = useState<Record<string, string>>({})
  const [sessionDrafts, setSessionDrafts] = useState<Record<string, string>>({})
  const [reviewDrafts, setReviewDrafts] = useState<Record<string, ReviewCitation[]>>({})
  const [sessionAttachments, setSessionAttachments] = useState<Record<string, ComposerAttachmentItem[]>>({})
  const [sessionModels, setSessionModels] = useState<Record<string, SessionModelChoice>>({})
  const [sessionNativeChoices, setSessionNativeChoices] = useState<
    Record<string, NonNullable<NewConversationSnapshot['nativeChoices']>>
  >({})
  const [sessionStartErrors, setSessionStartErrors] = useState<Record<string, SessionStartFailure>>({})
  const [startingSessions, setStartingSessions] = useState<Record<string, boolean>>({})
  const [optimisticSessions, setOptimisticSessions] = useState<Record<string, Session>>({})
  const [optimisticAutoApprove, setOptimisticAutoApprove] = useState<Record<string, boolean>>({})
  const [answered, setAnswered] = useState<Record<string, ReadonlySet<string>>>({})
  const [optimisticShared, setOptimisticShared] = useState<Record<string, boolean>>({})

  const [deleteSessionTarget, setDeleteSessionTarget] = useState<Session | null>(null)
  const [deletingSession, setDeletingSession] = useState(false)
  const [purgeArchivedTargets, setPurgeArchivedTargets] = useState<Session[] | null>(null)
  const [purgingArchived, setPurgingArchived] = useState(false)

  const inFlightStartUrlsRef = useRef<Map<string, number>>(new Map())
  const sharedOpenInFlightRef = useRef<Set<string>>(new Set())
  const trackedSharedIdsRef = useRef<Set<string>>(new Set())
  const submittingPaneLocksRef = useRef<Set<string>>(new Set())
  const paneRevisionRef = useRef<Map<string, number>>(new Map())
  const draftRevisionRef = useRef<Map<string, number>>(new Map())

  const newDraftsRef = useRef(newDrafts)
  newDraftsRef.current = newDrafts
  const newComposeRef = useRef(newComposeByPane)
  newComposeRef.current = newComposeByPane
  const sessionDraftsRef = useRef(sessionDrafts)
  sessionDraftsRef.current = sessionDrafts
  const sessionAttachmentsRef = useRef(sessionAttachments)
  sessionAttachmentsRef.current = sessionAttachments

  const bumpPaneRevision = useCallback((paneId: string) => {
    paneRevisionRef.current.set(paneId, (paneRevisionRef.current.get(paneId) ?? 0) + 1)
  }, [])

  const revokeBlobUrlIfUnused = useCallback(
    (
      url: string | undefined,
      exclude?: { paneIds?: ReadonlySet<string>; sessionIds?: ReadonlySet<string> },
    ) => {
      if (!url || !url.startsWith('blob:') || typeof URL === 'undefined' || typeof URL.revokeObjectURL !== 'function') return
      if ((inFlightStartUrlsRef.current.get(url) ?? 0) > 0) return
      for (const [pid, snap] of Object.entries(newComposeRef.current)) {
        if (exclude?.paneIds?.has(pid)) continue
        if (snap.attachments?.some((att) => att.previewUrl === url)) return
      }
      for (const [sid, list] of Object.entries(sessionAttachmentsRef.current)) {
        if (exclude?.sessionIds?.has(sid)) continue
        if (list.some((att) => att.previewUrl === url)) return
      }
      URL.revokeObjectURL(url)
    },
    [],
  )

  const cleanupRemovedPanes = useCallback(
    (paneIds: readonly string[]) => {
      if (!paneIds.length) return
      const removed = new Set(paneIds)
      clearMovingPaneIfRemovedRef.current(removed)
      for (const id of removed) {
        paneRevisionRef.current.delete(id)
        draftRevisionRef.current.delete(id)
      }
      setNewDrafts((current) => {
        if (!paneIds.some((id) => id in current)) return current
        const next = { ...current }
        for (const id of removed) delete next[id]
        return next
      })
      const prevCompose = newComposeRef.current
      if (paneIds.some((id) => id in prevCompose)) {
        const nextCompose = { ...prevCompose }
        const candidateUrls = new Set<string>()
        for (const id of removed) {
          for (const att of prevCompose[id]?.attachments ?? []) {
            if (att.previewUrl?.startsWith('blob:')) candidateUrls.add(att.previewUrl)
          }
          delete nextCompose[id]
        }
        newComposeRef.current = nextCompose
        setNewComposeByPane((current) => {
          if (!paneIds.some((id) => id in current)) return current
          const next = { ...current }
          for (const id of removed) delete next[id]
          return next
        })
        for (const url of candidateUrls) {
          revokeBlobUrlIfUnused(url, { paneIds: removed })
        }
      }
      setPaneSubmitErrors((current) => {
        const next = { ...current }
        for (const id of removed) delete next[id]
        return next
      })
    },
    [clearMovingPaneIfRemovedRef, revokeBlobUrlIfUnused],
  )

  const handleShareExpired = useCallback(
    (sessionId: string) => {
      api.clearShareViewToken(sessionId)
      setRetainedSharedSessions((current) => {
        if (!(sessionId in current)) return current
        const next = { ...current }
        delete next[sessionId]
        return next
      })
      setSharedOpenState((current) => ({
        ...current,
        [sessionId]: { error: '无法打开共享会话：此分享已达最大阅读次数、已过期或已被撤销。' },
      }))
    },
    [api],
  )

  const platformById = useMemo(() => {
    const byId = new Map<string, Session>()
    for (const session of platformSessions) byId.set(session.id, session)
    return byId
  }, [platformSessions])

  useEffect(() => {
    if (api.hasLegacyCredential || authPhase !== 'authenticated' || accountLocked || !activeUser?.id) return
    const currentUserId = activeUser.id
    // Opening consumes a shared view. Restoring hidden tabs must not spend any.
    for (const id of new Set(foregroundSessionIds)) {
      if (!openSessionIdSet.has(id)) continue
      const session = platformById.get(id)
      if (!session || !session.ownerId || session.ownerId === currentUserId) continue
      if (sharedOpenState[id] === 'ready') {
        setRetainedSharedSessions((current) => (current[id] === session ? current : { ...current, [id]: session }))
        continue
      }
      if (sharedOpenState[id] !== undefined || sharedOpenInFlightRef.current.has(id)) continue
      sharedOpenInFlightRef.current.add(id)
      trackedSharedIdsRef.current.add(id)
      setRetainedSharedSessions((current) => (current[id] === session ? current : { ...current, [id]: session }))
      setSharedOpenState((current) => (id in current ? current : { ...current, [id]: 'opening' }))
      const expectedIdentity = api.identityKey
      void api.openSharedSession(id)
        .then(() => {
          if (api.identityKey !== expectedIdentity) return
          if (!openSessionIdSetRef.current.has(id)) {
            api.clearShareViewToken(id)
            return
          }
          setSharedOpenState((current) => ({ ...current, [id]: 'ready' }))
        })
        .catch((caught) => {
          if (api.identityKey !== expectedIdentity) return
          if (!openSessionIdSetRef.current.has(id)) return
          const msg = caught instanceof ApiError && (caught.status === 410 || caught.code === 'SHARE_EXPIRED')
            ? '无法打开共享会话：此分享已达最大阅读次数、已过期或已被撤销。'
            : `无法打开共享会话：${errorMessage(caught)}`
          setSharedOpenState((current) => ({ ...current, [id]: { error: msg } }))
        })
        .finally(() => {
          sharedOpenInFlightRef.current.delete(id)
        })
    }
  }, [api, authPhase, accountLocked, activeUser?.id, foregroundSessionIds, openSessionIdSet, openSessionIdSetRef, platformById, sharedOpenState])

  useEffect(() => {
    const closed: string[] = []
    for (const id of trackedSharedIdsRef.current) {
      if (!openSessionIdSet.has(id)) closed.push(id)
    }
    if (!closed.length) return
    for (const id of closed) {
      trackedSharedIdsRef.current.delete(id)
      api.clearShareViewToken(id)
    }
    setSharedOpenState((current) => {
      let changed = false
      const next = { ...current }
      for (const id of closed) {
        if (id in next) { delete next[id]; changed = true }
      }
      return changed ? next : current
    })
    setRetainedSharedSessions((current) => {
      let changed = false
      const next = { ...current }
      for (const id of closed) {
        if (id in next) { delete next[id]; changed = true }
      }
      return changed ? next : current
    })
  }, [api, openSessionIdSet])

  const allSessions = useMemo(() => {
    const extra = new Map<string, Session>()
    for (const [id, session] of Object.entries(retainedSharedSessions)) {
      if (!platformById.has(id) && openSessionIdSet.has(id) && api.getShareViewToken(id)) {
        extra.set(id, session)
      }
    }
    for (const [id, session] of Object.entries(optimisticSessions)) {
      if (!platformById.has(id) && !extra.has(id)) extra.set(id, session)
    }
    return [...platformById.values(), ...extra.values()]
      .map((session) =>
        session.id in optimisticAutoApprove
          ? { ...session, autoApprove: optimisticAutoApprove[session.id] }
          : session,
      )
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  }, [platformById, retainedSharedSessions, openSessionIdSet, api, optimisticSessions, optimisticAutoApprove])

  const canControlSession = useCallback(
    (session: Session): boolean => {
      if (api.hasLegacyCredential) return true
      if (session.ownerId && api.currentUser?.id && session.ownerId !== api.currentUser.id) {
        return false
      }
      if (session.projectId) {
        const project = projects.find((item) => item.id === session.projectId)
        return Boolean(project && canCreateProjectSession(project.myRole))
      }
      return !session.ownerId || session.ownerId === api.currentUser?.id
    },
    [api, projects],
  )

  const reopenConversation = useCallback(
    (session: Session, selectedModelId?: string) => {
      const project = session.projectId ? projects.find((item) => item.id === session.projectId) : undefined
      if (session.projectId && (!project || !canCreateProjectSession(project.myRole))) return
      const limit = workspaceOpenLimit(workspaceRef.current, 'tab')
      if (limit) { toast.warning(limit); return }
      const resource: Resource = {
        kind: 'new',
        machineId: session.machineId,
        harnessId: session.harnessId,
        cwd: session.cwd,
        ...(session.projectId ? { projectId: session.projectId } : {}),
        ...(selectedModelId ? { modelId: selectedModelId } : {}),
        ...(session.configState === 'unknown' ? { requireModelReview: true } : {}),
      }
      const next = openResource(workspaceRef.current, resource, 'tab')
      const pane = panesOf(activeWorkspace(next).root)[0]
      setNewDrafts((current) => ({ ...current, [pane.id]: sessionDraftsRef.current[session.id] ?? '' }))
      setWorkspace(next)
      setMobileRail(false)
    },
    [projects, setMobileRail, setWorkspace, toast, workspaceRef],
  )

  const startFromPane = useCallback(
    async (paneId: string, originResource: Resource, input: StartConversationInput, message: MessageInput, localAttachments: ComposerAttachmentItem[] = []): Promise<boolean> => {
      if (submittingPaneLocksRef.current.has(paneId)) return false
      submittingPaneLocksRef.current.add(paneId)
      setSubmittingPanes((current) => ({ ...current, [paneId]: true }))
      setPaneSubmitErrors((current) => { const next = { ...current }; delete next[paneId]; return next })
      const expectedIdentity = api.identityKey
      const expectedRevision = paneRevisionRef.current.get(paneId) ?? 0
      const submittedDraftSnapshot = newDraftsRef.current[paneId] ?? message.text
      const submittedAttachmentSnapshot = localAttachments.filter(
        (att) => att.status === 'ready' && Boolean(att.assetId),
      )
      const retainedBlobUrls: string[] = []
      for (const att of submittedAttachmentSnapshot) {
        if (att.previewUrl?.startsWith('blob:')) {
          retainedBlobUrls.push(att.previewUrl)
          inFlightStartUrlsRef.current.set(att.previewUrl, (inFlightStartUrlsRef.current.get(att.previewUrl) ?? 0) + 1)
        }
      }
      let releasedRetainedUrls = false
      const releaseRetainedBlobUrls = () => {
        if (releasedRetainedUrls) return
        releasedRetainedUrls = true
        for (const url of retainedBlobUrls) {
          const remaining = (inFlightStartUrlsRef.current.get(url) ?? 0) - 1
          if (remaining > 0) inFlightStartUrlsRef.current.set(url, remaining)
          else inFlightStartUrlsRef.current.delete(url)
        }
        for (const url of retainedBlobUrls) {
          revokeBlobUrlIfUnused(url)
        }
      }
      const buildRecoveredAttachments = (): ComposerAttachmentItem[] => {
        if (!message.attachments?.length) return submittedAttachmentSnapshot
        const byAssetId = new Map(submittedAttachmentSnapshot.map(att => [att.assetId, att]))
        return message.attachments.map((att, idx) => byAssetId.get(att.assetId) ?? restoreComposerAttachment(
          att, `att-recover-${Date.now()}-${idx}`, input.projectId, platformAssetUrl(api.origin, att.assetId, true),
        ))
      }
      const signal = identityAbortRef.current.signal
      const isOriginPane = () =>
        api.identityKey === expectedIdentity &&
        (paneRevisionRef.current.get(paneId) ?? 0) === expectedRevision &&
        workspaceRef.current.tabs.some((tab) => panesOf(tab.root).some((pane) => pane.id === paneId && pane.resource === originResource))

      try {
        const session = await api.startConversation(input, message, {
          signal,
          onCreated: (created) => {
            if (api.identityKey !== expectedIdentity || signal.aborted) return
            setStartingSessions((current) => ({ ...current, [created.id]: true }))
            setOptimisticSessions((current) => ({ ...current, [created.id]: created }))
            if (message.modelId) setSessionModels((current) => ({ ...current, [created.id]: { id: message.modelId! } }))
            void refreshPlatform().catch(() => {})

            if (isOriginPane()) {
              const liveDraft = newDraftsRef.current[paneId] ?? ''
              if (liveDraft !== submittedDraftSnapshot && liveDraft.trim()) {
                setSessionDrafts((current) => ({ ...current, [created.id]: current[created.id] || liveDraft }))
              }
              bumpPaneRevision(paneId)
              cleanupRemovedPanes([paneId])
              setWorkspace((current) => replacePaneResourceIfMatch(current, paneId, originResource, { kind: 'session', sessionId: created.id }))
            } else {
              setNewDrafts((current) => {
                const currentDraftRev = draftRevisionRef.current.get(paneId) ?? expectedRevision
                if (currentDraftRev !== expectedRevision || current[paneId] !== submittedDraftSnapshot) return current
                const next = { ...current }
                delete next[paneId]
                return next
              })
            }
          },
        })
        if (api.identityKey !== expectedIdentity) return false
        setStartingSessions((current) => {
          const next = { ...current }
          delete next[session.id]
          return next
        })
        releaseRetainedBlobUrls()
        void refreshPlatform().catch(() => {})
        return true
      } catch (caught) {
        if (api.identityKey !== expectedIdentity || signal.aborted) return false
        if (caught instanceof ConversationStartError && caught.session) {
          const created = caught.session
          const recovered = buildRecoveredAttachments()
          setStartingSessions((current) => {
            const next = { ...current }
            delete next[created.id]
            return next
          })
          setOptimisticSessions((current) => ({ ...current, [created.id]: created }))
          if (message.text) {
            setSessionDrafts((current) => ({ ...current, [created.id]: current[created.id] || message.text }))
          }
          if (recovered.length > 0 && !sessionAttachmentsRef.current[created.id]?.length) {
            sessionAttachmentsRef.current = { ...sessionAttachmentsRef.current, [created.id]: recovered }
            setSessionAttachments((current) => (
              current[created.id]?.length ? current : { ...current, [created.id]: recovered }
            ))
          }
          setSessionStartErrors((current) => ({ ...current, [created.id]: { phase: caught.phase, message: caught.message } }))
          if (isOriginPane()) {
            bumpPaneRevision(paneId)
            cleanupRemovedPanes([paneId])
            setWorkspace((current) => replacePaneResourceIfMatch(current, paneId, originResource, { kind: 'session', sessionId: created.id }))
          }
          releaseRetainedBlobUrls()
          void refreshPlatform().catch(() => {})
          return true
        }
        releaseRetainedBlobUrls()
        if (isOriginPane()) setPaneSubmitErrors((current) => ({ ...current, [paneId]: errorMessage(caught) }))
        return false
      } finally {
        releaseRetainedBlobUrls()
        submittingPaneLocksRef.current.delete(paneId)
        if (api.identityKey === expectedIdentity) {
          setSubmittingPanes((current) => {
            if (!(paneId in current)) return current
            const next = { ...current }
            delete next[paneId]
            return next
          })
        }
      }
    },
    [api, bumpPaneRevision, cleanupRemovedPanes, identityAbortRef, refreshPlatform, revokeBlobUrlIfUnused, setWorkspace, workspaceRef],
  )

  const resumeOnlyFromPane = useCallback(
    async (paneId: string, originResource: Resource, input: OpenSession): Promise<boolean> => {
      if (submittingPaneLocksRef.current.has(paneId)) return false
      submittingPaneLocksRef.current.add(paneId)
      setSubmittingPanes((current) => ({ ...current, [paneId]: true }))
      setPaneSubmitErrors((current) => { const next = { ...current }; delete next[paneId]; return next })
      const expectedIdentity = api.identityKey
      const expectedRevision = paneRevisionRef.current.get(paneId) ?? 0
      const signal = identityAbortRef.current.signal
      try {
        const created = await api.open(input, signal)
        if (api.identityKey !== expectedIdentity || signal.aborted) return false
        setOptimisticSessions((current) => ({ ...current, [created.id]: created }))
        if (
          (paneRevisionRef.current.get(paneId) ?? 0) === expectedRevision &&
          workspaceRef.current.tabs.some((tab) => panesOf(tab.root).some((pane) => pane.id === paneId && pane.resource === originResource))
        ) {
          const retainedDraft = newDraftsRef.current[paneId] ?? ''
          if (retainedDraft) {
            setSessionDrafts((current) => {
              const existing = current[created.id] ?? ''
              return { ...current, [created.id]: !existing || existing === retainedDraft ? retainedDraft : `${existing}\n\n${retainedDraft}` }
            })
          }
          bumpPaneRevision(paneId)
          cleanupRemovedPanes([paneId])
          setWorkspace((current) => replacePaneResourceIfMatch(current, paneId, originResource, { kind: 'session', sessionId: created.id }))
        }
        void refreshPlatform().catch(() => {})
        return true
      } catch (caught) {
        if (
          api.identityKey === expectedIdentity &&
          !signal.aborted &&
          (paneRevisionRef.current.get(paneId) ?? 0) === expectedRevision &&
          workspaceRef.current.tabs.some((tab) => panesOf(tab.root).some((pane) => pane.id === paneId && pane.resource === originResource))
        ) {
          setPaneSubmitErrors((current) => ({ ...current, [paneId]: errorMessage(caught) }))
        }
        return false
      } finally {
        submittingPaneLocksRef.current.delete(paneId)
        if (api.identityKey === expectedIdentity) {
          setSubmittingPanes((current) => {
            if (!(paneId in current)) return current
            const next = { ...current }
            delete next[paneId]
            return next
          })
        }
      }
    },
    [api, bumpPaneRevision, cleanupRemovedPanes, identityAbortRef, refreshPlatform, setWorkspace, workspaceRef],
  )

  const loadChildEvents = useCallback(
    async (childSessionId: string, signal?: AbortSignal, parentSessionId?: string): Promise<SessionEvent[] | null> => {
      if (authPhase !== 'authenticated' || !api.accountVerified || signal?.aborted) return null
      const parentToken = parentSessionId && api.getShareViewToken(parentSessionId)
      if (parentSessionId && parentToken) {
        api.registerChildShareSession(childSessionId, parentSessionId)
      }
      const expectedIdentity = api.identityKey
      const childToken = api.getShareViewToken(childSessionId)
      const current = () => !signal?.aborted && api.accountVerified && api.identityKey === expectedIdentity &&
        api.getShareViewToken(childSessionId) === childToken && (!parentSessionId || api.getShareViewToken(parentSessionId) === parentToken)
      const tail = await api.recentEvents(childSessionId, undefined, signal)
      if (!current()) return null
      if (tail) {
        // The delegation card needs only outstanding approvals from earlier pages.
        const missing = new Set(tail.pendingRequestIds)
        const olderRequests: SessionEvent[] = []
        let page = tail
        while (missing.size) {
          for (const event of page.events) {
            const id = event.data?.requestId
            if (event.type !== 'permission_request' || typeof id !== 'string') continue
            if (missing.delete(id) && page !== tail) olderRequests.push(event)
          }
          if (!missing.size || !page.hasEarlier) break
          const earlier = await api.recentEvents(childSessionId, page.events[0].sequence, signal)
          if (!current()) return null
          if (!earlier) throw new Error('当前服务暂不支持向前翻页，请刷新后重试。')
          page = earlier
        }
        return olderRequests.sort((a, b) => a.sequence - b.sequence).concat(tail.events)
      }

      // Controllers without recent pages only support forward cursors.
      const collected: SessionEvent[] = []
      let cursor = 0
      for (let pageIndex = 0; pageIndex < 20; pageIndex += 1) {
        const page = await api.events(childSessionId, cursor, signal)
        if (!current()) return null
        collected.push(...page.events)
        cursor = page.nextSequence
        if (page.events.length < 100) break
      }
      return collected
    },
    [api, authPhase],
  )

  const renameSession = useCallback(
    async (session: Session, title: string) => {
      const signal = identityAbortRef.current.signal
      const updated = await api.renameSession(session.id, title, signal)
      if (signal.aborted) return
      updatePlatformSession(updated)
      setOptimisticSessions(current => session.id in current ? { ...current, [session.id]: updated } : current)
    },
    [api, identityAbortRef, updatePlatformSession],
  )

  const unarchiveSession = useCallback(
    async (session: Session) => {
      const ok = await runSession(session.id, async () => {
        await api.unarchiveSession(session.id)
      })
      if (ok) {
        toast.success(`已取消归档「${session.title}」`, { id: `archive-${session.id}` })
      }
    },
    [api, runSession, toast],
  )

  const archiveSession = useCallback(
    async (session: Session) => {
      if (!canControlSession(session) || session.archivedAt || sessionArchiveAction(session).disabled) return
      const signal = identityAbortRef.current.signal
      let archived = false
      const ok = await runSession(session.id, async () => {
        try {
          const result = await api.archiveSession(session.id, signal, { closeIfIdle: session.status === 'idle' })
          archived = Boolean(result.archivedAt)
        } catch (caught) {
          const error = caught instanceof ApiError && caught.code === 'SESSION_ACTIVE'
            ? new ApiError('当前会话无法归档，请检查是否仍在执行任务或有消息排队。', caught.status, caught.code)
            : caught
          if (!signal.aborted) toast.error(errorMessage(error))
          throw error
        }
      })
      if (ok && !archived) {
        toast.info(`已请求归档「${session.title}」，正在等待机器确认。`)
      } else if (ok) {
        toast.info(`已归档「${session.title}」`, {
          id: `archive-${session.id}`,
          duration: 6000,
          action: { label: '撤销', onClick: () => void unarchiveSession(session) },
        })
      }
    },
    [api, canControlSession, identityAbortRef, runSession, toast, unarchiveSession],
  )

  const closeDeletedSessionViews = useCallback(
    (ids: readonly string[]) => {
      if (ids.length === 0) return
      const idSet = new Set(ids)
      setOptimisticSessions((current) => {
        let changed = false
        const next = { ...current }
        for (const id of idSet) {
          if (id in next) { delete next[id]; changed = true }
        }
        return changed ? next : current
      })
      setWorkspace((current) => {
        let next = current
        for (const id of idSet) {
          let hit = findSessionView(next, id)
          while (hit) {
            const ownerTab = next.tabs.find((tab) => tab.id === hit!.tabId)
            next = !ownerTab || panesOf(ownerTab.root).length <= 1
              ? closeTab(next, hit.tabId)
              : closePane(next, hit.paneId)
            hit = findSessionView(next, id)
          }
        }
        return next
      })
    },
    [setWorkspace],
  )

  const handleConfirmDeleteSession = useCallback(async () => {
    if (!deleteSessionTarget || deletingSession) return
    const target = deleteSessionTarget
    setDeletingSession(true)
    try {
      await api.deleteSession(target.id)
      setDeleteSessionTarget(null)
      closeDeletedSessionViews([target.id])
      await refreshPlatform().catch(() => {})
      toast.success(`已永久删除「${target.title}」`)
    } catch (caught) {
      toast.error(errorMessage(caught))
    } finally {
      setDeletingSession(false)
    }
  }, [api, closeDeletedSessionViews, deleteSessionTarget, deletingSession, refreshPlatform, toast])

  const handleConfirmPurgeArchivedSessions = useCallback(async () => {
    if (!purgeArchivedTargets || purgingArchived) return
    setPurgingArchived(true)
    try {
      const result = await api.purgeArchivedSessions()
      setPurgeArchivedTargets(null)
      closeDeletedSessionViews(result.deletedIds)
      await refreshPlatform().catch(() => {})
      if (result.deletedCount > 0 && result.skippedCount > 0) {
        toast.success(`已清空 ${result.deletedCount} 条已归档会话（另有 ${result.skippedCount} 条因存在未归档子会话或分身绑定而保留）。`)
      } else if (result.deletedCount > 0) {
        toast.success(`已清空 ${result.deletedCount} 条已归档会话。`)
      } else if (result.skippedCount > 0) {
        toast.info(`当前 ${result.skippedCount} 条已归档会话因存在未归档子会话或分身绑定暂不可删除。`)
      } else {
        toast.info('当前没有可清空的已归档会话。')
      }
    } catch (caught) {
      toast.error(errorMessage(caught))
    } finally {
      setPurgingArchived(false)
    }
  }, [api, closeDeletedSessionViews, purgeArchivedTargets, purgingArchived, refreshPlatform, toast])

  const toggleSessionAutoApprove = useCallback(
    async (session: Session, next: boolean) => {
      const expectedIdentity = api.identityKey
      setOptimisticAutoApprove((current) => ({ ...current, [session.id]: next }))
      try {
        const updated = await api.setSessionAutoApprove(session.id, next, identityAbortRef.current.signal)
        if (api.identityKey !== expectedIdentity) return
        updatePlatformSession(updated)
        setOptimisticSessions((current) => (session.id in current ? { ...current, [session.id]: updated } : current))
        setOptimisticAutoApprove((current) => {
          if (!(session.id in current)) return current
          const nextMap = { ...current }
          delete nextMap[session.id]
          return nextMap
        })
        void refreshPlatform().catch(() => {})
      } catch (caught) {
        if (api.identityKey !== expectedIdentity) return
        setOptimisticAutoApprove((current) => {
          if (!(session.id in current)) return current
          const nextMap = { ...current }
          delete nextMap[session.id]
          return nextMap
        })
        toast.error(errorMessage(caught))
      }
    },
    [api, identityAbortRef, refreshPlatform, toast, updatePlatformSession],
  )

  const handoffConversation = useCallback(
    async (input: StartConversationInput, message?: MessageInput): Promise<boolean> => {
      const expectedIdentity = api.identityKey
      const signal = identityAbortRef.current.signal
      const hasInitialMessage = Boolean(message && (message.text.trim() || message.attachments?.length))
      if (!hasInitialMessage) {
        const created = await api.open({ ...input, title: input.title?.trim() || '分支对话' }, signal)
        if (api.identityKey !== expectedIdentity || signal.aborted) return false
        setOptimisticSessions((current) => ({ ...current, [created.id]: created }))
        if (input.modelId) setSessionModels((current) => ({ ...current, [created.id]: { id: input.modelId! } }))
        setHandoffTarget(null)
        if (isPopoutMode) exitPopoutToWorkspaceRef.current(created.id)
        else openRef.current({ kind: 'session', sessionId: created.id })
        void refreshPlatform().catch(() => {})
        return true
      }
      try {
        const createdSession = await api.startConversation(input, message!, {
          signal,
          onCreated: (created) => {
            if (api.identityKey !== expectedIdentity || signal.aborted) return
            setStartingSessions((current) => ({ ...current, [created.id]: true }))
            setOptimisticSessions((current) => ({ ...current, [created.id]: created }))
            if (message!.modelId) setSessionModels((current) => ({ ...current, [created.id]: { id: message!.modelId! } }))
            setHandoffTarget(null)
            if (isPopoutMode) exitPopoutToWorkspaceRef.current(created.id)
            else openRef.current({ kind: 'session', sessionId: created.id })
            void refreshPlatform().catch(() => {})
          },
        })
        if (api.identityKey !== expectedIdentity) return false
        setStartingSessions((current) => {
          const next = { ...current }
          delete next[createdSession.id]
          return next
        })
        void refreshPlatform().catch(() => {})
        return true
      } catch (caught) {
        if (api.identityKey !== expectedIdentity || signal.aborted) return false
        if (caught instanceof ConversationStartError && caught.session) {
          const created = caught.session
          setStartingSessions((current) => {
            const next = { ...current }
            delete next[created.id]
            return next
          })
          setOptimisticSessions((current) => ({ ...current, [created.id]: created }))
          setSessionDrafts((current) => ({ ...current, [created.id]: current[created.id] || message!.text }))
          setSessionStartErrors((current) => ({ ...current, [created.id]: { phase: caught.phase, message: caught.message } }))
          setHandoffTarget(null)
          if (isPopoutMode) exitPopoutToWorkspaceRef.current(created.id)
          else openRef.current({ kind: 'session', sessionId: created.id })
          void refreshPlatform().catch(() => {})
          return true
        }
        throw caught
      }
    },
    [api, exitPopoutToWorkspaceRef, identityAbortRef, isPopoutMode, openRef, refreshPlatform, setHandoffTarget],
  )

  const resetSessionActionState = useCallback(() => {
    sharedOpenInFlightRef.current.clear()
    trackedSharedIdsRef.current.clear()
    submittingPaneLocksRef.current.clear()
    paneRevisionRef.current.clear()
    draftRevisionRef.current.clear()
    setOptimisticShared({})
    setSharedOpenState({})
    setRetainedSharedSessions({})
    setNewDrafts({})
    if (typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
      const urlsToRevoke = new Set<string>()
      for (const snap of Object.values(newComposeRef.current)) {
        for (const att of snap.attachments ?? []) {
          if (att.previewUrl?.startsWith('blob:')) urlsToRevoke.add(att.previewUrl)
        }
      }
      for (const list of Object.values(sessionAttachmentsRef.current)) {
        for (const att of list) {
          if (att.previewUrl?.startsWith('blob:')) urlsToRevoke.add(att.previewUrl)
        }
      }
      for (const url of inFlightStartUrlsRef.current.keys()) {
        if (url.startsWith('blob:')) urlsToRevoke.add(url)
      }
      for (const url of urlsToRevoke) URL.revokeObjectURL(url)
    }
    inFlightStartUrlsRef.current.clear()
    newComposeRef.current = {}
    sessionAttachmentsRef.current = {}
    setNewComposeByPane({})
    setSubmittingPanes({})
    setPaneSubmitErrors({})
    setSessionDrafts({})
    setReviewDrafts({})
    setSessionAttachments({})
    setSessionModels({})
    setSessionNativeChoices({})
    setSessionStartErrors({})
    setStartingSessions({})
    setOptimisticSessions({})
    setOptimisticAutoApprove({})
    setAnswered({})
    setDeleteSessionTarget(null)
    setDeletingSession(false)
    setPurgeArchivedTargets(null)
    setPurgingArchived(false)
  }, [setRetainedSharedSessions, setSharedOpenState])

  return {
    newDrafts, setNewDrafts, newDraftsRef,
    newComposeByPane, setNewComposeByPane, newComposeRef,
    submittingPanes, paneSubmitErrors,
    sessionDrafts, setSessionDrafts, sessionDraftsRef,
    reviewDrafts, setReviewDrafts,
    sessionAttachments, setSessionAttachments, sessionAttachmentsRef,
    sessionModels, setSessionModels,
    sessionNativeChoices, setSessionNativeChoices,
    sessionStartErrors, setSessionStartErrors,
    startingSessions,
    optimisticShared, setOptimisticShared,
    sharedOpenState, retainedSharedSessions,
    answered, setAnswered,
    deleteSessionTarget, setDeleteSessionTarget, deletingSession,
    purgeArchivedTargets, setPurgeArchivedTargets, purgingArchived,
    submittingPaneLocksRef, paneRevisionRef, draftRevisionRef,
    allSessions,
    bumpPaneRevision, revokeBlobUrlIfUnused, cleanupRemovedPanes,
    handleShareExpired, canControlSession,
    reopenConversation, startFromPane, resumeOnlyFromPane, loadChildEvents,
    renameSession, archiveSession, unarchiveSession,
    handleConfirmDeleteSession, handleConfirmPurgeArchivedSessions,
    toggleSessionAutoApprove, handoffConversation,
    resetSessionActionState,
  }
}
