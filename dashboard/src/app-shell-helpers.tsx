import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import type { AccountBoundary, PlatformApi } from './api'
import type { EnsureCatalogFn } from './catalog-status'
import { useSessionPresence, useShareReadingPosition } from './session-presence'
import type { PresenceViewer, ResidentAgent, Session } from './types'
import { UIButton } from '@/components/ui'
import { ConfirmDialog } from './ui'

export function AppDangerConfirmDialogs({
  deleteAgentTarget,
  deletingAgent,
  onCancelDeleteAgent,
  onConfirmDeleteAgent,
  deleteSessionTarget,
  deletingSession,
  onCancelDeleteSession,
  onConfirmDeleteSession,
  purgeArchivedTargets,
  purgingArchived,
  onCancelPurgeArchived,
  onConfirmPurgeArchived,
}: {
  deleteAgentTarget: ResidentAgent | null
  deletingAgent: boolean
  onCancelDeleteAgent: () => void
  onConfirmDeleteAgent: () => void
  deleteSessionTarget: Session | null
  deletingSession: boolean
  onCancelDeleteSession: () => void
  onConfirmDeleteSession: () => void
  purgeArchivedTargets: Session[] | null
  purgingArchived: boolean
  onCancelPurgeArchived: () => void
  onConfirmPurgeArchived: () => void
}) {
  return (
    <>
      <ConfirmDialog
        open={Boolean(deleteAgentTarget)}
        title={deleteAgentTarget ? `移除分身「${deleteAgentTarget.name}」？` : '移除分身？'}
        description="移除前请先关闭分身当前的对话，并将它负责的 Case 改派或结案。移除后，发给这个分身的消息将停止投递。"
        confirmLabel="确认移除"
        busyLabel="移除中…"
        variant="danger"
        busy={deletingAgent}
        onCancel={onCancelDeleteAgent}
        onConfirm={onConfirmDeleteAgent}
      />

      <ConfirmDialog
        open={Boolean(deleteSessionTarget)}
        title={deleteSessionTarget ? `永久删除「${deleteSessionTarget.title}」？` : '永久删除会话？'}
        description="永久删除后将清除该会话的对话记录、分享链接与平台归档，且无法恢复。"
        confirmLabel="永久删除"
        busyLabel="删除中…"
        variant="danger"
        busy={deletingSession}
        onCancel={onCancelDeleteSession}
        onConfirm={onConfirmDeleteSession}
      />

      <ConfirmDialog
        open={Boolean(purgeArchivedTargets)}
        title="清空已归档会话？"
        description={
          purgeArchivedTargets && purgeArchivedTargets.length > 0
            ? `将永久删除当前账号下 ${purgeArchivedTargets.length} 条可清理的已归档会话及其记录与分享链接，且无法恢复（分身正在使用的会话或仍有未归档子会话的条目会自动跳过）。`
            : '将永久删除当前账号下所有可清理的已归档会话，且无法恢复。'
        }
        confirmLabel="确认清空"
        busyLabel="清空中…"
        variant="danger"
        busy={purgingArchived}
        onCancel={onCancelPurgeArchived}
        onConfirm={onConfirmPurgeArchived}
      />
    </>
  )
}

export function SessionLivePane({
  api,
  sessionId,
  currentUserId,
  presenceEnabled,
  children,
}: {
  api: PlatformApi
  sessionId: string
  currentUserId?: string
  presenceEnabled: boolean
  children: (state: {
    viewers: PresenceViewer[]
    shareFocus: boolean
    onShareFocusChange: (next: boolean) => void
    onFocusSequenceChange: (seq: number) => void
  }) => ReactNode
}) {
  const [focusState, setFocusState] = useState<{ sessionId: string; seq: number }>({ sessionId: '', seq: 0 })
  const [shareFocus, setShareFocus] = useShareReadingPosition()
  const focusSequence = focusState.sessionId === sessionId ? focusState.seq : 0
  const handleFocusSequenceChange = useCallback((seq: number) => {
    setFocusState((current) => (current.sessionId === sessionId && current.seq === seq ? current : { sessionId, seq }))
  }, [sessionId])
  const viewers = useSessionPresence({
    api,
    sessionId,
    enabled: presenceEnabled,
    currentUserId,
    focusSequence,
    shareFocus,
  })
  return (
    <>
      {children({
        viewers,
        shareFocus,
        onShareFocusChange: setShareFocus,
        onFocusSequenceChange: handleFocusSequenceChange,
      })}
    </>
  )
}

export function ProjectLoader({
  projectId,
  load,
  onLoadCredentials,
  onLoadDevices,
  onLoadAccountPools,
  onLoadMemories,
  onLoadScripts,
  children,
}: {
  projectId: string
  load: (id: string) => void
  onLoadCredentials?: () => void
  onLoadDevices?: () => void
  onLoadAccountPools?: () => void
  onLoadMemories?: () => void
  onLoadScripts?: (id: string) => void
  children: ReactNode
}) {
  useEffect(() => { load(projectId) }, [projectId, load])
  useEffect(() => { onLoadCredentials?.() }, [onLoadCredentials])
  useEffect(() => { onLoadDevices?.() }, [onLoadDevices])
  useEffect(() => { onLoadAccountPools?.() }, [projectId, onLoadAccountPools])
  useEffect(() => { onLoadMemories?.() }, [onLoadMemories])
  useEffect(() => { onLoadScripts?.(projectId) }, [projectId, onLoadScripts])
  return <>{children}</>
}

export function AccountBoundaryGate({
  api,
  boundary,
  dirty,
  children,
}: {
  api: PlatformApi
  boundary: AccountBoundary
  dirty: boolean
  children: ReactNode
}) {
  const [confirming, setConfirming] = useState(false)
  const [retrying, setRetrying] = useState(false)
  const locked = Boolean(api.currentUser && boundary.status !== 'ready')
  const scope = useRef<HTMLDivElement>(null)
  const dialogs = useRef<HTMLDialogElement[]>([])
  const previousFocus = useRef<HTMLElement | null>(null)
  useLayoutEffect(() => {
    if (locked) {
      previousFocus.current = document.activeElement instanceof HTMLElement && scope.current?.contains(document.activeElement) ? document.activeElement : null
      dialogs.current = [...(scope.current?.querySelectorAll<HTMLDialogElement>('dialog[open]') ?? [])]
      for (const dialog of dialogs.current) dialog.close()
      window.dispatchEvent(new Event('aibuilder:account-suspended'))
    } else {
      for (const dialog of dialogs.current) if (dialog.isConnected && scope.current?.contains(dialog) && !dialog.open) dialog.showModal()
      dialogs.current = []
      if (previousFocus.current?.isConnected && scope.current?.contains(previousFocus.current)) previousFocus.current.focus({ preventScroll: true })
      previousFocus.current = null
    }
  }, [locked])
  return (
    <>
      <div ref={scope} className="account-scope-content" hidden={locked} inert={locked}>{children}</div>
      {locked ? (
        <main className="auth-shell account-verification" aria-label="确认当前登录">
          <section className="auth-card">
            <h1>确认当前登录</h1>
            <p role="alert">{boundary.message || '正在确认账户…'}</p>
            {dirty ? <p>本页未保存的编辑仍保留在原账户内存中。恢复原账户后，可以继续编辑。</p> : null}
            <div className="account-verification-actions">
              <UIButton variant="outline" disabled={retrying || confirming} onClick={() => { setRetrying(true); void api.recheckAccount(true).finally(() => setRetrying(false)) }}>
                重新确认原账户
              </UIButton>
              {['changed', 'signed-out'].includes(boundary.status) ? (
                <UIButton variant={dirty ? 'destructive' : 'default'} disabled={confirming || retrying} onClick={() => { setConfirming(true); void api.acceptAccountChange().finally(() => setConfirming(false)) }}>
                  {dirty ? '丢弃本页编辑并继续' : '使用当前登录继续'}
                </UIButton>
              ) : null}
            </div>
          </section>
        </main>
      ) : null}
    </>
  )
}

export function SessionCatalogLoader({
  enabled,
  machineId,
  harnessId,
  cwd,
  projectId,
  sessionId,
  sessionStatus,
  sessionModelId,
  machineSignal,
  onEnsure,
}: {
  enabled: boolean
  machineId: string
  harnessId: string
  cwd: string
  projectId?: string
  sessionId: string
  sessionStatus: Session['status']
  sessionModelId?: string
  machineSignal: string
  onEnsure: EnsureCatalogFn
}) {
  const sessionPhase = sessionStatus === 'opening' ? 'opening' : 'settled'
  useEffect(() => {
    if (!enabled) return
    onEnsure({ machineId, harnessId, cwd, projectId, sessionId })
  }, [enabled, machineId, harnessId, cwd, projectId, sessionId, sessionPhase, sessionModelId, machineSignal, onEnsure])
  return null
}
