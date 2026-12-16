import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ArrowRightLeft, FileDiff, GitBranch, RefreshCw, Trash2 } from 'lucide-react'
import type { GitDiffFile, GitDiffResponse } from './types'
import { EnsureToastProvider, useToast } from './toast'
import { errorMessage } from './use-platform'
import { Button, Modal, Notice, Tooltip } from './ui'

export type GitDiffModalProps = {
  title?: string
  subtitle?: string
  loadDiff: (signal: AbortSignal) => Promise<GitDiffResponse>
  onHandoffReview?: (diff: GitDiffResponse, reviewPrompt: string) => void
  canCleanupWorktree?: boolean
  onCleanupWorktree?: (force?: boolean) => Promise<void>
  close: () => void
}

type DiffLineKind = 'meta' | 'hunk' | 'add' | 'del' | 'ctx'
type ParsedDiffLine = { kind: DiffLineKind; text: string }
type ParsedDiffSection = { path: string; lines: ParsedDiffLine[] }

const MAX_REVIEW_DIFF_CHARS = 12_000

function normalizeDiffPath(raw: string): string {
  const trimmed = raw.trim().replace(/^"(.*)"$/, '$1')
  return trimmed.replace(/^[ab]\//, '').replace(/\\/g, '/')
}

function normalizeRepoPrefix(raw: string): string {
  const normalized = raw.trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
  return normalized === '.' ? '' : normalized
}

function prefixRepoPath(repoPrefix: string, innerPath: string): string {
  const normalizedInner = normalizeDiffPath(innerPath)
  if (!normalizedInner) return ''
  if (!repoPrefix) return normalizedInner
  if (normalizedInner === repoPrefix || normalizedInner.startsWith(`${repoPrefix}/`)) return normalizedInner
  return `${repoPrefix}/${normalizedInner}`
}

function classifyDiffLine(line: string): DiffLineKind {
  if (
    line.startsWith('# Repository:') ||
    line.startsWith('diff --git ') ||
    line.startsWith('index ') ||
    line.startsWith('--- ') ||
    line.startsWith('+++ ') ||
    line.startsWith('new file mode ') ||
    line.startsWith('deleted file mode ') ||
    line.startsWith('rename from ') ||
    line.startsWith('rename to ') ||
    line.startsWith('similarity index ') ||
    line.startsWith('Binary files ')
  ) {
    return 'meta'
  }
  if (line.startsWith('@@')) return 'hunk'
  if (line.startsWith('+')) return 'add'
  if (line.startsWith('-')) return 'del'
  return 'ctx'
}

function extractHeaderPath(diffHeaderLine: string): string {
  const match = /^diff --git\s+(?:"?a\/(.+?)"?)\s+(?:"?b\/(.+?)"?)$/.exec(diffHeaderLine.trim())
  if (match) return normalizeDiffPath(match[2] || match[1])
  return ''
}

export function parseUnifiedDiffSections(rawDiff: string): ParsedDiffSection[] {
  const trimmed = rawDiff.replace(/\r\n/g, '\n')
  if (!trimmed.trim()) return []
  const rawLines = trimmed.split('\n')
  const sections: ParsedDiffSection[] = []
  let current: ParsedDiffSection | null = null
  let currentRepo = ''

  for (const line of rawLines) {
    if (line.startsWith('# Repository:')) {
      currentRepo = normalizeRepoPrefix(line.slice('# Repository:'.length))
      sections.push({ path: '', lines: [{ kind: 'meta', text: line }] })
      current = null
      continue
    }
    if (line.startsWith('diff --git ')) {
      current = {
        path: prefixRepoPath(currentRepo, extractHeaderPath(line)),
        lines: [{ kind: 'meta', text: line }],
      }
      sections.push(current)
      continue
    }
    if (!current) {
      if (!line.trim() && sections.length > 0) continue
      current = { path: '', lines: [] }
      sections.push(current)
    }
    if (!current.path && line.startsWith('+++ ') && line !== '+++ /dev/null') {
      current.path = prefixRepoPath(currentRepo, line.slice(4))
    } else if (!current.path && line.startsWith('--- ') && line !== '--- /dev/null') {
      current.path = prefixRepoPath(currentRepo, line.slice(4))
    }
    current.lines.push({ kind: classifyDiffLine(line), text: line })
  }
  return sections
}

export function buildCodeReviewPrompt(diff: GitDiffResponse, contextTitle?: string): string {
  const branchText = diff.branch ? `分支 \`${diff.branch}\`` : '当前工作目录'
  const fileSummary = diff.files
    .slice(0, 12)
    .map((file) => {
      const stats = [
        file.additions !== undefined ? `+${file.additions}` : '',
        file.deletions !== undefined ? `-${file.deletions}` : '',
      ].filter(Boolean).join('/')
      return `- [${file.status || 'M'}] ${file.path}${stats ? ` (${stats})` : ''}`
    })
    .join('\n')
  const extraCount = diff.files.length > 12 ? `\n… 另有 ${diff.files.length - 12} 个变更文件。` : ''
  const header = contextTitle ? `请对「${contextTitle}」在${branchText}的代码变更执行独立代码审查：` : `请对${branchText}的代码变更执行独立代码审查：`

  const rawDiff = diff.diff.replace(/\r\n/g, '\n').trimEnd()
  let diffBlock = ''
  if (rawDiff.trim()) {
    const sliced = rawDiff.length > MAX_REVIEW_DIFF_CHARS
    const excerpt = sliced ? rawDiff.slice(0, MAX_REVIEW_DIFF_CHARS).trimEnd() : rawDiff
    const fence = excerpt.includes('```') ? '````' : '```'
    const truncationNote = sliced || diff.truncated
      ? '\n（注：差异内容已截断，仅展示前段关键变更；如需完整差异请在对应工作目录查看。）'
      : ''
    diffBlock = `\n变更差异摘录：\n${fence}diff\n${excerpt}\n${fence}${truncationNote}`
  }

  return [
    header,
    fileSummary ? `\n变更文件（共 ${diff.files.length} 个）：\n${fileSummary}${extraCount}` : '',
    diffBlock,
    '\n重点检查：正确性、边界条件、并发/状态竞态、权限与安全边界、跨模块契约一致性，以及是否存在冗余或过度防御性代码。',
  ].filter(Boolean).join('\n')
}

function fileStatusTone(status: string): string {
  const upper = status.trim().toUpperCase()
  if (upper.startsWith('A') || upper.startsWith('?')) return 'is-added'
  if (upper.startsWith('D')) return 'is-deleted'
  if (upper.startsWith('R')) return 'is-renamed'
  return 'is-modified'
}

function fileDisplayStatus(status: string): string {
  const upper = status.trim().toUpperCase()
  if (!upper) return 'M'
  if (upper === '??') return '?'
  return upper.slice(0, 2)
}

function splitFilePath(filePath: string): { dirname: string; basename: string; full: string } {
  const normalized = filePath.replace(/\\/g, '/')
  const idx = normalized.lastIndexOf('/')
  if (idx < 0) return { dirname: '', basename: normalized, full: normalized }
  return { dirname: normalized.slice(0, idx), basename: normalized.slice(idx + 1), full: normalized }
}

export function GitDiffModal(props: GitDiffModalProps) {
  return (
    <EnsureToastProvider>
      <GitDiffModalInner {...props} />
    </EnsureToastProvider>
  )
}

function GitDiffModalInner({
  title = '代码变更',
  subtitle,
  loadDiff,
  onHandoffReview,
  canCleanupWorktree = false,
  onCleanupWorktree,
  close,
}: GitDiffModalProps) {
  const toast = useToast()
  const [data, setData] = useState<GitDiffResponse | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [selectedFile, setSelectedFile] = useState<string | null>(null)
  const [cleanupBusy, setCleanupBusy] = useState(false)
  const [cleanupError, setCleanupError] = useState<string | null>(null)
  const [cleanupDone, setCleanupDone] = useState(false)

  const loadDiffRef = useRef(loadDiff)
  loadDiffRef.current = loadDiff
  const abortRef = useRef<AbortController | null>(null)
  const aliveRef = useRef(true)

  useEffect(() => {
    aliveRef.current = true
    return () => {
      aliveRef.current = false
      abortRef.current?.abort()
    }
  }, [])

  const fetchDiff = useCallback(() => {
    abortRef.current?.abort()
    const controller = new AbortController()
    abortRef.current = controller
    setLoading(true)
    setError(null)
    void loadDiffRef.current(controller.signal)
      .then((result) => {
        if (controller.signal.aborted || !aliveRef.current) return
        setData(result)
        setSelectedFile((current) => {
          if (!current) return null
          return result.files.some((item) => item.path === current) ? current : null
        })
      })
      .catch((caught) => {
        if (controller.signal.aborted || !aliveRef.current) return
        setError(errorMessage(caught))
      })
      .finally(() => {
        if (!controller.signal.aborted && aliveRef.current) setLoading(false)
      })
  }, [])

  useEffect(() => {
    fetchDiff()
  }, [fetchDiff])

  const sections = useMemo(() => parseUnifiedDiffSections(data?.diff ?? ''), [data?.diff])

  const totals = useMemo(() => {
    let additions = 0
    let deletions = 0
    let hasStats = false
    for (const file of data?.files ?? []) {
      if (file.additions !== undefined) {
        additions += file.additions
        hasStats = true
      }
      if (file.deletions !== undefined) {
        deletions += file.deletions
        hasStats = true
      }
    }
    return { additions, deletions, hasStats }
  }, [data?.files])

  const visibleLines = useMemo<ParsedDiffLine[]>(() => {
    if (!sections.length) return []
    if (!selectedFile) return sections.flatMap((section) => section.lines)
    const target = normalizeDiffPath(selectedFile)
    const matched = sections.filter((section) => section.path && normalizeDiffPath(section.path) === target)
    return matched.flatMap((section) => section.lines)
  }, [sections, selectedFile])

  async function handleCleanup(force: boolean) {
    if (!onCleanupWorktree || cleanupBusy) return
    setCleanupBusy(true)
    setCleanupError(null)
    try {
      await onCleanupWorktree(force)
      if (!aliveRef.current) return
      setCleanupDone(true)
      toast.success(force ? '已强制清理临时 Worktree' : '已清理临时 Worktree')
      close()
    } catch (caught) {
      if (aliveRef.current) {
        setCleanupError(errorMessage(caught))
      }
    } finally {
      if (aliveRef.current) setCleanupBusy(false)
    }
  }

  const hasChanges = Boolean(data?.isGitRepo && (data.files.length > 0 || data.diff.trim().length > 0))
  const modalTitle = subtitle ? `${title} · ${subtitle}` : title

  return (
    <Modal
      title={modalTitle}
      wide
      className="git-diff-modal"
      close={() => { if (!cleanupBusy) close() }}
      preventClose={cleanupBusy}
    >
      <div className="dialog-body git-diff-body">
        <div className="git-diff-toolbar">
          <div className="git-diff-meta">
            {data?.branch ? (
              <Tooltip content={`当前分支：${data.branch}`}>
                <span className="worktree-pill">
                  <GitBranch size={11} aria-hidden="true" />
                  <span className="mono">{data.branch}</span>
                </span>
              </Tooltip>
            ) : null}
            {data?.worktree ? (
              <span className="dir-meta-tag is-managed">Worktree</span>
            ) : null}
            {data?.isGitRepo ? (
              <span className="git-diff-summary">
                <span>{data.files.length} 个文件</span>
                {totals.hasStats ? (
                  <>
                    <span className="git-diff-stat-add">+{totals.additions}</span>
                    <span className="git-diff-stat-del">-{totals.deletions}</span>
                  </>
                ) : null}
              </span>
            ) : null}
          </div>
          <div className="git-diff-actions">
            <Button
              variant="quiet"
              size="sm"
              disabled={loading || cleanupBusy}
              onClick={fetchDiff}
            >
              <RefreshCw size={13} className={loading ? 'is-spinning' : undefined} />
              刷新
            </Button>
            {canCleanupWorktree && onCleanupWorktree && !cleanupDone ? (
              <Button
                variant="quiet"
                size="sm"
                disabled={cleanupBusy}
                onClick={() => void handleCleanup(false)}
              >
                <Trash2 size={13} />
                {cleanupBusy ? '清理中…' : '清理临时 Worktree'}
              </Button>
            ) : null}
            {onHandoffReview && data && hasChanges ? (
              <Button
                variant="primary"
                size="sm"
                disabled={loading || cleanupBusy}
                onClick={() => onHandoffReview(data, buildCodeReviewPrompt(data, subtitle))}
              >
                <ArrowRightLeft size={13} />
                交接审查此变更…
              </Button>
            ) : null}
          </div>
        </div>

        {data?.cwd ? (
          <Tooltip content={data.cwd}>
            <div className="git-diff-cwd mono">{data.cwd}</div>
          </Tooltip>
        ) : null}

        {cleanupError ? (
          <Notice tone="warning" className="git-diff-cleanup-notice">
            <span>{cleanupError}</span>
            {onCleanupWorktree ? (
              <Button
                variant="danger"
                size="sm"
                disabled={cleanupBusy}
                onClick={() => void handleCleanup(true)}
              >
                {cleanupBusy ? '清理中…' : '强制清理'}
              </Button>
            ) : null}
          </Notice>
        ) : null}

        {data?.truncated ? (
          <Notice tone="info">差异内容已达到 256 KiB 展示上限，后续内容已截断。</Notice>
        ) : null}

        {error ? (
          <Notice tone="error">
            <span>{error}</span>
            <Button variant="quiet" size="sm" onClick={fetchDiff}>重试</Button>
          </Notice>
        ) : loading && !data ? (
          <div className="git-diff-empty" role="status">
            <RefreshCw size={18} className="is-spinning" aria-hidden="true" />
            <p>正在读取工作区代码变更…</p>
          </div>
        ) : data && !data.isGitRepo ? (
          <div className="git-diff-empty">
            <FileDiff size={20} aria-hidden="true" />
            <p>当前目录不是 Git 仓库，无法查看代码变更。</p>
          </div>
        ) : data && !hasChanges ? (
          <div className="git-diff-empty">
            <FileDiff size={20} aria-hidden="true" />
            <p>当前工作目录干净，无未提交改动</p>
          </div>
        ) : data ? (
          <div className="git-diff-workspace">
            {data.files.length > 0 ? (
              <aside className="git-diff-files" aria-label="变更文件列表">
                <button
                  type="button"
                  className={`git-diff-file-btn${selectedFile === null ? ' is-active' : ''}`}
                  aria-pressed={selectedFile === null}
                  onClick={() => setSelectedFile(null)}
                >
                  <span className="git-diff-file-name">全部文件 ({data.files.length})</span>
                </button>
                {data.files.map((file: GitDiffFile) => {
                  const active = selectedFile === file.path
                  const { dirname, basename, full } = splitFilePath(file.path)
                  return (
                    <Tooltip key={file.path} content={full}>
                      <button
                        type="button"
                        className={`git-diff-file-btn${active ? ' is-active' : ''}`}
                        aria-pressed={active}
                        onClick={() => setSelectedFile(active ? null : file.path)}
                      >
                        <span className={`git-diff-file-status ${fileStatusTone(file.status)}`}>
                          {fileDisplayStatus(file.status)}
                        </span>
                        <span className="git-diff-file-label">
                          <span className="git-diff-file-name mono">{basename}</span>
                          {dirname ? <span className="git-diff-file-dir mono">{dirname}</span> : null}
                        </span>
                        {file.additions !== undefined || file.deletions !== undefined ? (
                          <span className="git-diff-file-stats mono">
                            {file.additions !== undefined && file.additions > 0 ? <span className="git-diff-stat-add">+{file.additions}</span> : null}
                            {file.deletions !== undefined && file.deletions > 0 ? <span className="git-diff-stat-del">-{file.deletions}</span> : null}
                          </span>
                        ) : null}
                      </button>
                    </Tooltip>
                  )
                })}
              </aside>
            ) : null}
            <div className="git-diff-viewer" role="region" aria-label="统一差异内容">
              {visibleLines.length > 0 ? (
                <pre className="git-diff-code mono">
                  {visibleLines.map((line, idx) => (
                    <span key={idx} className={`git-diff-line is-${line.kind}`}>
                      {line.text || ' '}
                    </span>
                  ))}
                </pre>
              ) : (
                <div className="git-diff-empty">
                  <p>{selectedFile ? `「${selectedFile}」暂无文本差异预览（可能是未跟踪新文件、二进制文件或已被截断）。` : '暂无可展示的差异正文。'}</p>
                </div>
              )}
            </div>
          </div>
        ) : null}
      </div>
    </Modal>
  )
}
