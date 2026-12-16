import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  FileDiff,
  Folder,
  GitBranch,
  GitMerge,
  LoaderCircle,
  MessageSquarePlus,
  PanelRightOpen,
  RefreshCw,
  Send,
  Trash2,
} from 'lucide-react'
import { ApiError } from './api'
import { summarizeDirectoryLabel } from './composer-helpers'
import { parseUnifiedDiffSections } from './git-diff-modal'
import { HarnessIcon } from './harness-icon'
import { SessionActivity } from './session-activity'
import { terminalStatuses } from './session-state'
import { EnsureToastProvider, useToast } from './toast'
import type {
  CreateBranchWorkspaceInput,
  Machine,
  MergeBackWorkspaceInput,
  Session,
  SessionStatus,
  Workspace,
  WorkspaceDiffResponse,
  WorkspaceMergeBackResult,
  WorkspaceSessionRef,
} from './types'
import {
  parseWorkspaceConflictDetails,
  parseWorkspaceInUseDetails,
  workspaceKindLabel,
} from './workspace-contract'
import type { WorkspaceConflictRepoInfo } from './workspace-contract'
import { DeriveBranchWorkspaceModal } from './workspace-modals'
import { Button, Modal, Notice, statusNames, Tooltip } from './ui'
import { errorMessage } from './use-platform'
import './workspace-ui.css'

export type WorkspaceDetailModalProps = {
  workspace: Workspace
  currentSession?: Session
  sessions?: readonly Session[]
  machine?: Machine
  projectName?: string
  readOnly?: boolean
  online?: boolean
  loadWorkspace?: (workspaceId: string, signal: AbortSignal) => Promise<Workspace>
  loadDiff?: (workspaceId: string, signal: AbortSignal) => Promise<WorkspaceDiffResponse>
  onMergeBack?: (workspaceId: string, input?: MergeBackWorkspaceInput) => Promise<WorkspaceMergeBackResult>
  onDeleteWorkspace?: (workspaceId: string, force?: boolean) => Promise<void>
  onDeriveWorkspace?: (input: CreateBranchWorkspaceInput) => Promise<Workspace>
  onOpenSession?: (sessionId: string, placement?: 'right' | 'focused') => void
  onNewSessionInWorkspace?: (workspace: Workspace) => void
  onAskAgent?: (prompt: string) => Promise<boolean> | boolean | void
  onWorkspaceDeleted?: (workspaceId: string) => void
  onWorkspaceDerived?: (workspace: Workspace) => void
  close: () => void
}

function isKnownSessionStatus(value: string): value is SessionStatus {
  return value in statusNames
}

function nonGitStatusTone(status: string): string {
  const lower = status.trim().toLowerCase()
  if (lower.startsWith('a') || lower.includes('add') || lower === 'untracked' || lower === '??') return 'is-added'
  if (lower.startsWith('d') || lower.includes('del') || lower.includes('rem')) return 'is-deleted'
  return 'is-modified'
}

function nonGitStatusShort(status: string): string {
  const lower = status.trim().toLowerCase()
  if (lower.startsWith('a') || lower.includes('add')) return 'A'
  if (lower.startsWith('d') || lower.includes('del') || lower.includes('rem')) return 'D'
  if (lower.startsWith('r') || lower.includes('ren')) return 'R'
  if (lower === 'untracked' || lower === '??') return '?'
  return 'M'
}

export function buildAgentMergeConflictPrompt(
  workspace: Workspace,
  reasonCode: 'MERGE_CONFLICT' | 'ORIGIN_DIRTY',
  conflictRepos: readonly WorkspaceConflictRepoInfo[],
): string {
  const originDesc = workspace.originPath ? `源工作区 \`${workspace.originPath}\`` : '源工作区'
  const branchDesc = workspace.branchName ? `分支 \`${workspace.branchName}\`` : `工作区「${workspace.name}」`
  if (reasonCode === 'ORIGIN_DIRTY') {
    return [
      `请协助将当前分支工作区（${branchDesc}，路径 \`${workspace.path}\`）安全合并回${originDesc}。`,
      '刚才平台自动合并返回 ORIGIN_DIRTY（源工作区存在未提交改动）。',
      '请先检查源工作区的 `git status` 与改动内容，与我确认或在确保不丢失源工作区改动的前提下处理未提交文件，再完成合并并验证结果。',
    ].join('\n')
  }
  const repoLines = conflictRepos.map((item) => {
    const label = item.relPath === '.' ? '根仓库' : item.relPath
    const files = item.conflicts.length > 0 ? `：${item.conflicts.join('、')}` : ''
    const err = item.error ? `（${item.error}）` : ''
    return `- ${label}${files}${err}`
  })
  return [
    `请协助解决合并冲突，并将当前分支工作区（${branchDesc}，路径 \`${workspace.path}\`）合并回${originDesc}。`,
    repoLines.length > 0 ? `冲突位置：\n${repoLines.join('\n')}` : '',
    '请先检查各仓库状态与差异，妥善解决冲突、运行相关检查，确认合并后分支与源工作区状态干净。',
  ].filter(Boolean).join('\n\n')
}

export function buildAgentMergeOrPushPrompt(workspace: Workspace, diff?: WorkspaceDiffResponse | null): string {
  const targetDesc = workspace.kind === 'branch'
    ? `分支工作区「${workspace.name}」（分支 \`${workspace.branchName || '当前分支'}\`，派生自 ${workspace.originPath ? `\`${workspace.originPath}\`` : '主工作区'}）`
    : `主工作区「${workspace.name}」（路径 \`${workspace.path}\`）`
  const repoHint = diff?.repos?.length
    ? `当前检测到 ${diff.repos.length} 个 Git 仓库：${diff.repos.map((r) => (r.relPath === '.' ? '根仓库' : r.relPath)).join('、')}。`
    : ''
  if (workspace.kind === 'branch') {
    return [
      `请检查${targetDesc}的改动状态，整理并提交尚未提交的更改，然后将改动合并回源工作区或按项目 Git 推送策略推送当前分支。`,
      repoHint,
      '若涉及推送远端或覆盖风险，请先向我说明目标分支与变更摘要。',
    ].filter(Boolean).join('\n')
  }
  return [
    `请检查${targetDesc}的改动状态，确认变更与提交信息后按项目 Git 推送策略执行提交或推送。`,
    repoHint,
  ].filter(Boolean).join('\n')
}

export function WorkspaceDetailModal(props: WorkspaceDetailModalProps) {
  return (
    <EnsureToastProvider>
      <WorkspaceDetailModalInner {...props} />
    </EnsureToastProvider>
  )
}

function WorkspaceDetailModalInner({
  workspace: initialWorkspace,
  currentSession,
  sessions = [],
  machine,
  projectName,
  readOnly = false,
  online = true,
  loadWorkspace,
  loadDiff,
  onMergeBack,
  onDeleteWorkspace,
  onDeriveWorkspace,
  onOpenSession,
  onNewSessionInWorkspace,
  onAskAgent,
  onWorkspaceDeleted,
  onWorkspaceDerived,
  close,
}: WorkspaceDetailModalProps) {
  const toast = useToast()
  const [workspace, setWorkspace] = useState<Workspace>(initialWorkspace)
  const [diff, setDiff] = useState<WorkspaceDiffResponse | null>(null)
  const [loadingDiff, setLoadingDiff] = useState(Boolean(loadDiff && online))
  const [diffError, setDiffError] = useState<string | null>(null)
  const [selectedRepo, setSelectedRepo] = useState<string | null>(null)

  const [mergeBusy, setMergeBusy] = useState(false)
  const [mergeError, setMergeError] = useState<string | null>(null)
  const [mergeConflict, setMergeConflict] = useState<{
    code: 'MERGE_CONFLICT' | 'ORIGIN_DIRTY'
    message: string
    repos: WorkspaceConflictRepoInfo[]
  } | null>(null)

  const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false)
  const [deleteBusy, setDeleteBusy] = useState(false)
  const [deleteError, setDeleteError] = useState<string | null>(null)
  const [deleteConflict, setDeleteConflict] = useState<'dirty' | ReturnType<typeof parseWorkspaceInUseDetails> | null>(null)

  const [deriveOpen, setDeriveOpen] = useState(false)
  const [agentBusy, setAgentBusy] = useState(false)

  const aliveRef = useRef(true)
  const diffAbortRef = useRef<AbortController | null>(null)
  const wsAbortRef = useRef<AbortController | null>(null)
  const loadDiffRef = useRef(loadDiff)
  loadDiffRef.current = loadDiff
  const loadWorkspaceRef = useRef(loadWorkspace)
  loadWorkspaceRef.current = loadWorkspace

  useEffect(() => {
    setWorkspace(initialWorkspace)
  }, [initialWorkspace])

  useEffect(() => {
    aliveRef.current = true
    return () => {
      aliveRef.current = false
      diffAbortRef.current?.abort()
      wsAbortRef.current?.abort()
    }
  }, [])

  const fetchWorkspaceDetail = useCallback(() => {
    const loader = loadWorkspaceRef.current
    if (!loader) return
    wsAbortRef.current?.abort()
    const controller = new AbortController()
    wsAbortRef.current = controller
    void loader(initialWorkspace.id, controller.signal)
      .then((fresh) => {
        if (!controller.signal.aborted && aliveRef.current) {
          setWorkspace(fresh)
        }
      })
      .catch(() => {
        // Retain initial workspace snapshot if refresh fails.
      })
  }, [initialWorkspace.id])

  const fetchDiff = useCallback(() => {
    const loader = loadDiffRef.current
    if (!loader || !online) {
      setLoadingDiff(false)
      return
    }
    diffAbortRef.current?.abort()
    const controller = new AbortController()
    diffAbortRef.current = controller
    setLoadingDiff(true)
    setDiffError(null)
    void loader(initialWorkspace.id, controller.signal)
      .then((result) => {
        if (controller.signal.aborted || !aliveRef.current) return
        setDiff(result)
        setSelectedRepo((current) => {
          if (result.repos.length <= 1) return result.repos[0]?.relPath ?? null
          if (current && result.repos.some((r) => r.relPath === current)) return current
          return null
        })
      })
      .catch((caught) => {
        if (controller.signal.aborted || !aliveRef.current) return
        setDiffError(errorMessage(caught))
      })
      .finally(() => {
        if (!controller.signal.aborted && aliveRef.current) setLoadingDiff(false)
      })
  }, [initialWorkspace.id, online])

  useEffect(() => {
    fetchWorkspaceDetail()
    fetchDiff()
  }, [fetchWorkspaceDetail, fetchDiff])

  const collaborativeSessions = useMemo<WorkspaceSessionRef[]>(() => {
    const byId = new Map<string, WorkspaceSessionRef>()
    for (const ref of workspace.activeSessions ?? []) {
      byId.set(ref.sessionId, ref)
    }
    for (const item of sessions) {
      if (item.workspaceId !== workspace.id || item.archivedAt) continue
      if (terminalStatuses.has(item.status) && item.id !== currentSession?.id) continue
      if (!byId.has(item.id)) {
        byId.set(item.id, {
          sessionId: item.id,
          title: item.title,
          status: item.status,
          harnessId: item.harnessId,
          role: item.role || undefined,
          parentSessionId: item.parentSessionId,
        })
      }
    }
    if (currentSession && currentSession.workspaceId === workspace.id && !byId.has(currentSession.id)) {
      byId.set(currentSession.id, {
        sessionId: currentSession.id,
        title: currentSession.title,
        status: currentSession.status,
        harnessId: currentSession.harnessId,
        role: currentSession.role || undefined,
        parentSessionId: currentSession.parentSessionId,
      })
    }
    return [...byId.values()].sort((a, b) => {
      if (a.sessionId === currentSession?.id) return -1
      if (b.sessionId === currentSession?.id) return 1
      return a.title.localeCompare(b.title)
    })
  }, [workspace.activeSessions, workspace.id, sessions, currentSession])

  const displayedActiveCount = useMemo(
    () => collaborativeSessions.filter((s) => !terminalStatuses.has(s.status as SessionStatus)).length,
    [collaborativeSessions],
  )
  const activeNonTerminalCount = deleteConflict && deleteConflict !== 'dirty' ? deleteConflict.count : displayedActiveCount

  const visibleRepos = useMemo(() => {
    if (!diff?.repos?.length) return []
    if (!selectedRepo) return diff.repos
    return diff.repos.filter((repo) => repo.relPath === selectedRepo)
  }, [diff?.repos, selectedRepo])

  const combinedDiffSections = useMemo(() => {
    const sections = []
    for (const repo of visibleRepos) {
      const raw = repo.diff?.trim()
      if (!raw) continue
      const prefixed = visibleRepos.length > 1 && repo.relPath !== '.'
        ? `# Repository: ${repo.relPath}\n${raw}`
        : raw
      sections.push(...parseUnifiedDiffSections(prefixed))
    }
    return sections
  }, [visibleRepos])

  const currentBranchText = useMemo(() => {
    if (workspace.branchName) return workspace.branchName
    if (diff?.repos?.length === 1 && diff.repos[0].branch) return diff.repos[0].branch
    if (workspace.repos?.length === 1 && workspace.repos[0].branch) return workspace.repos[0].branch
    return ''
  }, [workspace.branchName, workspace.repos, diff?.repos])

  const lineageText = useMemo(() => {
    const parts: string[] = []
    if (workspace.parentWorkspaceName) parts.push(workspace.parentWorkspaceName)
    if (workspace.baseRef) parts.push(workspace.baseRef)
    if (workspace.originPath) parts.push(workspace.originPath)
    return parts.join(' · ')
  }, [workspace.parentWorkspaceName, workspace.baseRef, workspace.originPath])

  async function handleMergeBack() {
    if (!onMergeBack || mergeBusy) return
    setMergeBusy(true)
    setMergeError(null)
    setMergeConflict(null)
    try {
      const result = await onMergeBack(workspace.id, {
        strategy: 'merge',
        includeNonGit: Boolean(diff?.nonGitChanges?.length),
      })
      if (!aliveRef.current) return
      if (result.merged) {
        toast.success(`已安全合并回源工作区（${result.repos.length > 0 ? `${result.repos.length} 个仓库` : '已完成同步'}）。`)
        fetchDiff()
        fetchWorkspaceDetail()
      } else {
        setMergeError('合并未完成，请检查各仓库状态后重试。')
      }
    } catch (caught) {
      if (!aliveRef.current) return
      if (caught instanceof ApiError && (caught.code === 'MERGE_CONFLICT' || caught.code === 'ORIGIN_DIRTY')) {
        const conflictRepos = parseWorkspaceConflictDetails(caught.details)
        setMergeConflict({
          code: caught.code,
          message: caught.message,
          repos: conflictRepos,
        })
      } else {
        setMergeError(errorMessage(caught))
      }
    } finally {
      if (aliveRef.current) setMergeBusy(false)
    }
  }

  async function handleAskAgent(prompt: string) {
    if (!onAskAgent || agentBusy) return
    setAgentBusy(true)
    try {
      const sent = await onAskAgent(prompt)
      if (!aliveRef.current) return
      if (sent !== false) {
        close()
      }
    } catch (caught) {
      if (aliveRef.current) toast.error(errorMessage(caught))
    } finally {
      if (aliveRef.current) setAgentBusy(false)
    }
  }

  async function handleDelete(force: boolean) {
    if (!onDeleteWorkspace || deleteBusy) return
    setDeleteBusy(true)
    setDeleteError(null)
    try {
      await onDeleteWorkspace(workspace.id, force)
      if (!aliveRef.current) return
      toast.success(`已删除分支工作区「${workspace.name}」。`)
      onWorkspaceDeleted?.(workspace.id)
      close()
    } catch (caught) {
      if (!aliveRef.current) return
      setDeleteConflict(caught instanceof ApiError && caught.status === 409
        ? caught.code === 'WORKSPACE_IN_USE' ? parseWorkspaceInUseDetails(caught.details)
          : caught.code === 'WORKSPACE_DIRTY' ? 'dirty' : null
        : null)
      setDeleteError(errorMessage(caught))
    } finally {
      if (aliveRef.current) setDeleteBusy(false)
    }
  }

  const busy = mergeBusy || deleteBusy || agentBusy
  const isBranch = workspace.kind === 'branch'

  return (
    <>
      <Modal
        title={`工作区 · ${workspace.name}`}
        wide
        className="workspace-detail-modal"
        close={() => { if (!busy) close() }}
        preventClose={busy}
      >
        <div className="workspace-detail-body">
          {/* Borderless compact 2-column lineage overview */}
          <dl className="workspace-detail-overview" aria-label="工作区血缘概览">
            <div className="workspace-detail-prop">
              <dt>类型</dt>
              <dd>
                {isBranch ? <GitBranch size={13} aria-hidden="true" /> : <Folder size={13} aria-hidden="true" />}
                <span>{workspaceKindLabel(workspace.kind)}</span>
              </dd>
            </div>
            <div className="workspace-detail-prop">
              <dt>当前分支</dt>
              <dd>
                {currentBranchText ? (
                  <Tooltip content={currentBranchText}>
                    <span className="mono">{currentBranchText}</span>
                  </Tooltip>
                ) : (
                  <span>—</span>
                )}
              </dd>
            </div>
            <div className="workspace-detail-prop is-wide">
              <dt>路径</dt>
              <dd>
                <Tooltip content={workspace.path}>
                  <span className="mono">{workspace.path}</span>
                </Tooltip>
              </dd>
            </div>
            {isBranch || lineageText ? (
              <div className="workspace-detail-prop is-wide">
                <dt>派生自</dt>
                <dd>
                  <Tooltip content={lineageText || '主工作区'}>
                    <span className="mono">
                      {workspace.parentWorkspaceName || (workspace.originPath ? summarizeDirectoryLabel(workspace.originPath) : '主工作区')}
                      {workspace.baseRef ? ` (${workspace.baseRef})` : ''}
                      {workspace.originPath ? ` · ${workspace.originPath}` : ''}
                    </span>
                  </Tooltip>
                </dd>
              </div>
            ) : null}
          </dl>

          {/* Collaborative sessions section */}
          <section className="workspace-detail-section" aria-label="协作会话">
            <div className="workspace-detail-section-head">
              <h3>协作会话</h3>
              {onNewSessionInWorkspace && !readOnly ? (
                <Button
                  variant="quiet"
                  size="sm"
                  disabled={busy}
                  onClick={() => {
                    onNewSessionInWorkspace(workspace)
                    close()
                  }}
                >
                  <MessageSquarePlus size={13} aria-hidden="true" />
                  在此工作区新开会话
                </Button>
              ) : null}
            </div>

            {collaborativeSessions.length === 0 ? (
              <p className="workspace-modal-hint">当前工作区暂无其他活跃会话。</p>
            ) : (
              <div className="workspace-session-list" role="list" aria-label="工作区活跃会话列表">
                {collaborativeSessions.map((ref) => {
                  const isCurrent = ref.sessionId === currentSession?.id
                  const statusLabel = isKnownSessionStatus(ref.status) ? statusNames[ref.status] : ref.status
                  return (
                    <button
                      key={ref.sessionId}
                      type="button"
                      role="listitem"
                      className={`workspace-session-row${isCurrent ? ' is-current' : ''}`}
                      disabled={!onOpenSession || isCurrent}
                      onClick={() => {
                        if (!isCurrent && onOpenSession) {
                          onOpenSession(ref.sessionId, 'right')
                          close()
                        }
                      }}
                    >
                      <HarnessIcon harness={{ id: ref.harnessId || 'codex' }} size={14} />
                      <span className="workspace-session-title">{ref.title || ref.sessionId}</span>
                      {isKnownSessionStatus(ref.status) ? <SessionActivity status={ref.status} /> : null}
                      <span className="workspace-session-meta">{isCurrent ? '当前会话' : statusLabel}</span>
                      {!isCurrent && onOpenSession ? (
                        <PanelRightOpen size={13} aria-hidden="true" />
                      ) : null}
                    </button>
                  )
                })}
              </div>
            )}
          </section>

          {/* Multi-repo & non-Git Diff section */}
          <section className="workspace-detail-section" aria-label="变更与 Diff">
            <div className="workspace-detail-section-head">
              <h3>变更与 Diff</h3>
              <div className="workspace-detail-section-tools">
                {loadDiff ? (
                  <Button
                    variant="quiet"
                    size="sm"
                    disabled={loadingDiff || !online || busy}
                    onClick={fetchDiff}
                  >
                    <RefreshCw size={13} className={loadingDiff ? 'is-spinning' : undefined} aria-hidden="true" />
                    刷新
                  </Button>
                ) : null}
              </div>
            </div>

            {!online ? (
              <Notice tone="warning">所在机器当前离线，暂无法读取实时工作区变更。</Notice>
            ) : diffError ? (
              <Notice tone="error">
                <span>{diffError}</span>
                <Button variant="quiet" size="sm" onClick={fetchDiff}>重试</Button>
              </Notice>
            ) : loadingDiff && !diff ? (
              <div className="git-diff-empty" role="status">
                <RefreshCw size={18} className="is-spinning" aria-hidden="true" />
                <p>正在扫描工作区仓库与文件变更…</p>
              </div>
            ) : diff ? (
              <>
                {diff.truncated ? (
                  <Notice tone="info">差异内容已达到展示上限，后续内容已截断。</Notice>
                ) : null}

                {diff.repos.length > 1 ? (
                  <div className="workspace-repo-tabs" role="tablist" aria-label="工作区仓库切换">
                    <button
                      type="button"
                      role="tab"
                      aria-selected={selectedRepo === null}
                      className={`workspace-repo-tab${selectedRepo === null ? ' is-active' : ''}`}
                      onClick={() => setSelectedRepo(null)}
                    >
                      <span>全部仓库</span>
                    </button>
                    {diff.repos.map((repo) => {
                      const active = selectedRepo === repo.relPath
                      const label = repo.relPath === '.' ? '根目录' : repo.relPath
                      return (
                        <button
                          key={repo.relPath}
                          type="button"
                          role="tab"
                          aria-selected={active}
                          className={`workspace-repo-tab mono${active ? ' is-active' : ''}`}
                          onClick={() => setSelectedRepo(repo.relPath)}
                        >
                          {repo.dirty ? <span className="workspace-repo-dirty-dot" aria-label="有未提交改动" /> : null}
                          <span>{label}</span>
                        </button>
                      )
                    })}
                  </div>
                ) : null}

                {visibleRepos.length > 0 ? (
                  <div className="workspace-repo-meta-strip">
                    {visibleRepos.map((repo) => {
                      const label = repo.relPath === '.' ? '根仓库' : repo.relPath
                      return (
                        <span key={repo.relPath} className="mono">
                          {visibleRepos.length > 1 ? `${label}: ` : ''}
                          {repo.branch || 'HEAD'}
                          {repo.baseBranch ? ` ← ${repo.baseBranch}` : ''}
                          {repo.ahead ? ` ↑${repo.ahead}` : ''}
                          {repo.behind ? ` ↓${repo.behind}` : ''}
                          {repo.stat ? (
                            <span className="workspace-diff-stat" style={{ display: 'block', whiteSpace: 'pre-wrap', fontFamily: 'var(--font-mono)' }}>
                              {repo.stat}
                            </span>
                          ) : null}
                        </span>
                      )
                    })}
                  </div>
                ) : null}

                {combinedDiffSections.length > 0 ? (
                  <div className="git-diff-viewer" role="region" aria-label="工作区差异内容">
                    <pre className="git-diff-code mono">
                      {combinedDiffSections.flatMap((section, sectionIdx) =>
                        section.lines.map((line, lineIdx) => (
                          <span key={`${sectionIdx}-${lineIdx}`} className={`git-diff-line is-${line.kind}`}>
                            {line.text || ' '}
                          </span>
                        )),
                      )}
                    </pre>
                  </div>
                ) : diff.nonGitChanges.length === 0 ? (
                  <div className="git-diff-empty">
                    <FileDiff size={18} aria-hidden="true" />
                    <p>
                      {selectedRepo
                        ? '所选仓库暂无可显示的差异。'
                        : diff.hasGit
                          ? diff.clean ? '当前工作区干净，无未提交改动。' : '工作区存在改动，暂无可显示的差异。'
                          : '当前工作区无 Git 仓库，相对基线无文件变更。'}
                    </p>
                  </div>
                ) : null}

                {diff.nonGitChanges.length > 0 ? (
                  <div className="workspace-detail-section" aria-label="非 Git 文件变更">
                    <div className="workspace-detail-section-head">
                      <h3>非 Git 文件变更</h3>
                    </div>
                    <div className="workspace-nongit-list" role="list">
                      {diff.nonGitChanges.map((item) => (
                        <div key={item.relPath} className="workspace-nongit-row" role="listitem">
                          <span className={`git-diff-file-status ${nonGitStatusTone(item.status)}`}>
                            {nonGitStatusShort(item.status)}
                          </span>
                          <span className="workspace-nongit-path mono">{item.relPath}</span>
                          <span className="workspace-session-meta">{item.status}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                ) : null}
              </>
            ) : null}
          </section>

          {/* Merge conflict / origin dirty guidance */}
          {mergeConflict ? (
            <Notice tone="warning" className="workspace-conflict-box">
              <div>
                <strong>
                  {mergeConflict.code === 'ORIGIN_DIRTY'
                    ? '源工作区存在未提交改动，已中止安全合并'
                    : '合并回源存在冲突，源工作区已保持干净'}
                </strong>
                <p className="workspace-modal-hint">{mergeConflict.message}</p>
                {mergeConflict.repos.length > 0 ? (
                  <ul className="workspace-conflict-repos mono">
                    {mergeConflict.repos.map((entry, idx) => (
                      <li key={`${entry.relPath}-${idx}`}>
                        {entry.relPath === '.' ? '根仓库' : entry.relPath}
                        {entry.conflicts.length > 0 ? `：${entry.conflicts.join(', ')}` : ''}
                        {entry.error ? `（${entry.error}）` : ''}
                      </li>
                    ))}
                  </ul>
                ) : null}
              </div>
              {onAskAgent && !readOnly ? (
                <div>
                  <Button
                    variant="primary"
                    size="sm"
                    disabled={busy}
                    onClick={() => void handleAskAgent(
                      buildAgentMergeConflictPrompt(workspace, mergeConflict.code, mergeConflict.repos),
                    )}
                  >
                    <Send size={13} aria-hidden="true" />
                    让 Agent 处理合并
                  </Button>
                </div>
              ) : null}
            </Notice>
          ) : null}

          {mergeError ? <Notice tone="error">{mergeError}</Notice> : null}

          {/* Branch workspace delete confirmation */}
          {deleteConfirmOpen && isBranch ? (
            <Notice tone="warning" className="workspace-conflict-box">
              <div>
                <strong>确认删除分支工作区「{workspace.name}」？</strong>
                <p className="workspace-modal-hint">
                  将清理关联 Git worktree 并移除该分支工作区目录（不影响源工作区）。
                  {activeNonTerminalCount > 0 ? ` 当前仍有 ${activeNonTerminalCount} 个活跃会话绑定此工作区。` : ''}
                  {deleteConflict && deleteConflict !== 'dirty' ? ' 请先关闭活跃会话，再重试删除。' : ''}
                  {deleteConflict === 'dirty' ? ' 强制删除会丢弃尚未保存的工作区改动。' : ''}
                </p>
                {deleteConflict && deleteConflict !== 'dirty' && deleteConflict.sessions.length > 0 ? (
                  <ul className="workspace-conflict-repos">
                    {deleteConflict.sessions.map((session) => <li key={session.sessionId}>{session.title || session.sessionId}</li>)}
                  </ul>
                ) : null}
                {deleteError ? <p className="workspace-modal-hint" role="alert">{deleteError}</p> : null}
              </div>
              <div className="workspace-detail-actions-primary">
                <Button variant="quiet" size="sm" disabled={deleteBusy} onClick={() => { setDeleteConfirmOpen(false); setDeleteError(null); setDeleteConflict(null) }}>
                  取消
                </Button>
                <Button
                  variant="danger"
                  size="sm"
                  disabled={deleteBusy}
                  onClick={() => void handleDelete(deleteConflict === 'dirty')}
                >
                  {deleteBusy ? <LoaderCircle size={13} className="account-spin" aria-hidden="true" /> : <Trash2 size={13} aria-hidden="true" />}
                  {deleteBusy ? '删除中…' : deleteConflict === 'dirty' ? '强制删除' : '确认删除'}
                </Button>
              </div>
            </Notice>
          ) : null}

          {/* Action bar */}
          <div className="workspace-detail-actions">
            <div className="workspace-detail-actions-primary">
              {onDeriveWorkspace && !readOnly ? (
                <Button
                  variant="quiet"
                  size="sm"
                  disabled={!online || busy}
                  onClick={() => setDeriveOpen(true)}
                >
                  <GitBranch size={13} aria-hidden="true" />
                  派生子分支工作区
                </Button>
              ) : null}

              {isBranch && onMergeBack && !readOnly ? (
                <Button
                  variant="primary"
                  size="sm"
                  disabled={!online || busy}
                  onClick={() => void handleMergeBack()}
                >
                  {mergeBusy ? <LoaderCircle size={13} className="account-spin" aria-hidden="true" /> : <GitMerge size={13} aria-hidden="true" />}
                  {mergeBusy ? '正在合并…' : '安全合并回源'}
                </Button>
              ) : null}

              {onAskAgent && !readOnly ? (
                <Button
                  variant="quiet"
                  size="sm"
                  disabled={busy}
                  onClick={() => void handleAskAgent(buildAgentMergeOrPushPrompt(workspace, diff))}
                >
                  <Send size={13} aria-hidden="true" />
                  让 Agent 合并 / 推送
                </Button>
              ) : null}
            </div>

            {isBranch && onDeleteWorkspace && !readOnly ? (
              <div className="workspace-detail-actions-danger">
                <Button
                  variant="danger"
                  size="sm"
                  disabled={busy}
                  onClick={() => {
                    setDeleteConfirmOpen(true)
                    setDeleteError(null)
                    setDeleteConflict(null)
                  }}
                >
                  <Trash2 size={13} aria-hidden="true" />
                  删除分支工作区
                </Button>
              </div>
            ) : null}
          </div>
        </div>
      </Modal>

      {deriveOpen && onDeriveWorkspace ? (
        <DeriveBranchWorkspaceModal
          sourceWorkspaces={[workspace]}
          defaultParentWorkspaceId={workspace.id}
          projectId={workspace.projectId || undefined}
          projectName={projectName}
          machine={machine}
          onSubmit={onDeriveWorkspace}
          onCreated={(created) => {
            onWorkspaceDerived?.(created)
            setDeriveOpen(false)
          }}
          close={() => setDeriveOpen(false)}
        />
      ) : null}
    </>
  )
}
