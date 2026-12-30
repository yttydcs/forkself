import { useEffect, useMemo, useRef, useState } from 'react'
import type { DragEvent as ReactDragEvent, FormEvent } from 'react'
import {
  Columns2, Folder, FolderOpen, Globe, Image as ImageIcon, Laptop,
  MessageSquarePlus, Search, Upload,
} from 'lucide-react'
import { ApiError, type PlatformApi } from './api'
import { encodeFileToBase64, MAX_MESSAGE_ATTACHMENT_BYTES } from './composer-helpers'
import { usePersonalPlugins } from './personal-plugin-context'
import { PersonalPluginIcon, PluginVisualIcon, resolvePreviewPluginMeta } from './preview-plugin-icon'
import {
  defaultPreviewUrlTitle, looksLikePreviewUrl, normalizeUserPreviewUrl,
  type CreatePreviewSessionInput, type PreviewSession, type PreviewSessionScope, type UpdatePreviewSessionInput,
} from './preview-session-contract'
import type { Machine, Project, WorkspaceFileEntry } from './types'
import { Button, Modal, Notice } from './ui'
import { errorMessage } from './use-platform'
import './preview-session-launcher.css'

const MAX_DROPPED_PREVIEW_FILES = 4

export type PreviewLauncherTarget =
  | { scope: 'project'; project: Project }
  | { scope: 'machine'; machine: Machine }
  | { scope: 'personal' }

interface WorkspaceRootOption {
  key: string
  machineId: string
  machineName: string
  cwd: string
  online: boolean
}

export function extractDroppedHttpUrl(dataTransfer: DataTransfer | null | undefined): string | null {
  if (!dataTransfer) return null
  const uriList = dataTransfer.getData('text/uri-list')
  const candidates = [
    ...uriList.split(/\r?\n/).map((line) => line.trim()).filter((line) => line && !line.startsWith('#')),
    dataTransfer.getData('text/plain').trim(),
  ].filter(Boolean)
  for (const candidate of candidates) {
    if (!looksLikePreviewUrl(candidate)) continue
    try {
      return normalizeUserPreviewUrl(candidate)
    } catch {
      // Ignore malformed candidate and check next.
    }
  }
  return null
}

export async function uploadFilesAsPreviewSessions(options: {
  api: PlatformApi
  files: readonly File[]
  scope: PreviewSessionScope
  projectId?: string
  machineId?: string
  createPreviewSession: (input: CreatePreviewSessionInput) => Promise<PreviewSession>
}): Promise<PreviewSession[]> {
  const { api, files, scope, projectId, machineId, createPreviewSession } = options
  const slice = files.slice(0, MAX_DROPPED_PREVIEW_FILES)
  if (!slice.length) return []
  for (const file of slice) {
    if (file.size <= 0) {
      throw new Error(`文件「${file.name || '未命名'}」为空，无法创建预览会话。`)
    }
    if (file.size > MAX_MESSAGE_ATTACHMENT_BYTES) {
      throw new Error(`文件「${file.name}」超过单文件大小上限。`)
    }
  }
  const created: PreviewSession[] = []
  for (const file of slice) {
    const contentBase64 = await encodeFileToBase64(file)
    const asset = await api.uploadAsset({
      name: file.name || '未命名文件',
      contentBase64,
      ...(projectId ? { projectId } : {}),
    })
    const previewSession = await createPreviewSession({
      scope,
      ...(projectId ? { projectId } : {}),
      ...(machineId ? { machineId } : {}),
      sourceKind: 'asset',
      assetId: asset.id,
      title: file.name || asset.name,
    })
    created.push(previewSession)
  }
  return created
}

export function PreviewSessionLauncherModal({
  api,
  target,
  machines,
  onCreatePreviewSession,
  onCreated,
  onOpenNewAgent,
  onClose,
}: {
  api: PlatformApi
  target: PreviewLauncherTarget
  machines: readonly Machine[]
  onCreatePreviewSession: (input: CreatePreviewSessionInput) => Promise<PreviewSession>
  onCreated: (session: PreviewSession, placement?: 'focused' | 'right' | 'tab') => void
  onOpenNewAgent?: (context: { projectId?: string; machineId?: string; cwd?: string }) => void
  onClose: () => void
}) {
  const personalPluginState = usePersonalPlugins()
  const personalPlugins = useMemo(
    () => (personalPluginState?.plugins ?? []).filter((plugin) => plugin.enabled),
    [personalPluginState?.plugins],
  )
  const [query, setQuery] = useState('')
  const [customTitle, setCustomTitle] = useState('')
  const [mode, setMode] = useState<'omnibox' | 'url' | 'workspace'>('omnibox')
  const [workspaceOptions, setWorkspaceOptions] = useState<WorkspaceRootOption[]>([])
  const [selectedWorkspaceKey, setSelectedWorkspaceKey] = useState('')
  const [fileSearchResult, setFileSearchResult] = useState<{
    workspaceKey: string
    query: string
    files: WorkspaceFileEntry[]
  } | null>(null)
  const [fileSearchError, setFileSearchError] = useState<string | null>(null)
  const [filesLoading, setFilesLoading] = useState(false)
  const [busy, setBusy] = useState(false)
  const [dragOver, setDragOver] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [fileAccept, setFileAccept] = useState<string>('')
  const omniboxRef = useRef<HTMLInputElement>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const searchChainRef = useRef<Promise<void>>(Promise.resolve())

  const projectId = target.scope === 'project' ? target.project.id : undefined
  const targetMachineId = target.scope === 'machine' ? target.machine.id : undefined

  const machineById = useMemo(() => new Map(machines.map((item) => [item.id, item])), [machines])

  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    async function loadRoots() {
      const options: WorkspaceRootOption[] = []
      const seen = new Set<string>()
      const pushOption = (machineId: string, cwd: string) => {
        const cleanCwd = cwd.trim()
        if (!machineId || !cleanCwd) return
        const key = `${machineId}::${cleanCwd}`
        if (seen.has(key)) return
        seen.add(key)
        const machine = machineById.get(machineId)
        options.push({
          key,
          machineId,
          machineName: machine?.name || machineId,
          cwd: cleanCwd,
          online: Boolean(machine?.online && !machine?.revoked),
        })
      }

      if (target.scope === 'machine') {
        for (const root of target.machine.roots) pushOption(target.machine.id, root)
        try {
          const wsList = await api.listWorkspaces({ machineId: target.machine.id }, signal)
          for (const ws of wsList) pushOption(ws.machineId, ws.path)
        } catch {
          // Optional workspace list enhancement.
        }
      } else if (target.scope === 'project') {
        const [detailRes, wsRes] = await Promise.allSettled([
          api.project(target.project.id, signal),
          api.listWorkspaces({ projectId: target.project.id }, signal),
        ])
        if (wsRes.status === 'fulfilled') {
          for (const ws of wsRes.value) pushOption(ws.machineId, ws.path)
        }
        if (detailRes.status === 'fulfilled') {
          for (const loc of detailRes.value.locations) pushOption(loc.machineId, loc.cwd)
        }
        if (!options.length && target.project.defaultMachineId) {
          const defaultMachine = machineById.get(target.project.defaultMachineId)
          if (defaultMachine) {
            for (const root of defaultMachine.roots) pushOption(defaultMachine.id, root)
          }
        }
      } else {
        for (const machine of machines) {
          if (machine.revoked) continue
          for (const root of machine.roots) pushOption(machine.id, root)
        }
      }
      options.sort((a, b) => Number(b.online) - Number(a.online))
      if (signal.aborted) return
      setWorkspaceOptions(options)
      setSelectedWorkspaceKey((current) => (options.some((opt) => opt.key === current) ? current : (options[0]?.key ?? '')))
    }
    void loadRoots()
    return () => controller.abort()
  }, [api, machineById, machines, target])

  const selectedWorkspace = useMemo(
    () => workspaceOptions.find((item) => item.key === selectedWorkspaceKey) ?? workspaceOptions[0],
    [selectedWorkspaceKey, workspaceOptions],
  )

  const trimmedQuery = query.trim()
  const urlCandidate = useMemo(() => {
    if (!trimmedQuery || mode === 'workspace') return null
    if (mode !== 'url' && !looksLikePreviewUrl(trimmedQuery)) return null
    try {
      return normalizeUserPreviewUrl(trimmedQuery)
    } catch {
      return null
    }
  }, [mode, trimmedQuery])

  const shouldSearchWorkspace = Boolean(
    selectedWorkspace?.online &&
    mode !== 'url' &&
    (mode === 'workspace' || (trimmedQuery.length > 0 && !/^https?:\/\//i.test(trimmedQuery))),
  )

  const hasCurrentFileSearch = Boolean(
    selectedWorkspace &&
    fileSearchResult?.workspaceKey === selectedWorkspace.key &&
    fileSearchResult.query === trimmedQuery,
  )
  const workspaceFiles = useMemo(
    () => (hasCurrentFileSearch && fileSearchResult ? fileSearchResult.files : []),
    [fileSearchResult, hasCurrentFileSearch],
  )
  const exactWorkspaceFileMatch = useMemo(() => {
    if (!trimmedQuery || mode === 'url' || !hasCurrentFileSearch || /^https?:\/\//i.test(trimmedQuery)) {
      return undefined
    }
    const lowered = trimmedQuery.replace(/\\/g, '/').replace(/^\/+/, '').toLowerCase()
    return workspaceFiles.find((entry) => {
      const normalizedPath = entry.path.replace(/\\/g, '/').replace(/^\/+/, '').toLowerCase()
      const baseName = normalizedPath.split('/').pop() ?? ''
      return normalizedPath === lowered || baseName === lowered
    })
  }, [hasCurrentFileSearch, mode, trimmedQuery, workspaceFiles])

  useEffect(() => {
    if (!shouldSearchWorkspace || !selectedWorkspace) {
      setFileSearchResult(null)
      setFileSearchError(null)
      setFilesLoading(false)
      return
    }
    const workspaceKey = selectedWorkspace.key
    const searchQuery = trimmedQuery
    const machineId = selectedWorkspace.machineId
    const cwd = selectedWorkspace.cwd
    setFilesLoading(true)
    setFileSearchError(null)
    const controller = new AbortController()
    const runSearch = async () => {
      for (let attempt = 0; ; attempt += 1) {
        if (controller.signal.aborted) return
        try {
          const res = await api.workspaceFiles(
            machineId,
            {
              cwd,
              ...(projectId ? { projectId } : {}),
              ...(searchQuery ? { query: searchQuery } : {}),
              limit: 30,
            },
            controller.signal,
          )
          if (controller.signal.aborted) return
          setFileSearchResult({
            workspaceKey,
            query: searchQuery,
            files: res.files.filter((entry) => !entry.isDir),
          })
          setFileSearchError(null)
          setFilesLoading(false)
          return
        } catch (caught) {
          if (controller.signal.aborted) return
          const retryable = caught instanceof ApiError && (caught.status === 409 || caught.status === 429)
          if (retryable && attempt < 2) {
            await new Promise<void>((resolve) => {
              const retryTimer = window.setTimeout(resolve, 220 * (attempt + 1))
              controller.signal.addEventListener('abort', () => {
                window.clearTimeout(retryTimer)
                resolve()
              }, { once: true })
            })
            continue
          }
          setFileSearchResult({ workspaceKey, query: searchQuery, files: [] })
          setFileSearchError(errorMessage(caught))
          setFilesLoading(false)
          return
        }
      }
    }
    const timer = window.setTimeout(() => {
      const next = searchChainRef.current.then(runSearch, runSearch)
      searchChainRef.current = next.then(() => undefined, () => undefined)
    }, searchQuery ? 140 : 0)
    return () => {
      window.clearTimeout(timer)
      controller.abort()
    }
  }, [api, projectId, selectedWorkspace, shouldSearchWorkspace, trimmedQuery])

  async function createUrlSession(placement: 'focused' | 'right' = 'focused') {
    if (busy) return
    setError(null)
    let normalizedUrl: string
    try {
      normalizedUrl = normalizeUserPreviewUrl(query)
    } catch (caught) {
      setError(errorMessage(caught))
      return
    }
    const title = customTitle.trim() || defaultPreviewUrlTitle(normalizedUrl)
    setBusy(true)
    try {
      const created = await onCreatePreviewSession({
        scope: target.scope,
        ...(projectId ? { projectId } : {}),
        ...(targetMachineId ? { machineId: targetMachineId } : {}),
        sourceKind: 'url',
        url: normalizedUrl,
        title,
      })
      onCreated(created, placement)
    } catch (caught) {
      setError(errorMessage(caught))
    } finally {
      setBusy(false)
    }
  }

  async function createWorkspaceFileSession(entry: WorkspaceFileEntry, placement: 'focused' | 'right' = 'focused') {
    if (busy || !selectedWorkspace) return
    setError(null)
    const normalizedPath = entry.path.replace(/\\/g, '/').replace(/^\/+/, '')
    const baseName = normalizedPath.split('/').pop() || normalizedPath
    const title = customTitle.trim() || baseName
    setBusy(true)
    try {
      const created = await onCreatePreviewSession({
        scope: target.scope === 'personal' ? 'machine' : target.scope,
        ...(projectId ? { projectId } : {}),
        machineId: selectedWorkspace.machineId,
        sourceKind: 'workspace_file',
        workspaceCwd: selectedWorkspace.cwd,
        workspacePath: normalizedPath,
        title,
      })
      onCreated(created, placement)
    } catch (caught) {
      setError(errorMessage(caught))
    } finally {
      setBusy(false)
    }
  }

  async function handleUploadFiles(files: readonly File[], placement: 'focused' | 'right' = 'focused') {
    if (busy || !files.length) return
    setError(null)
    setBusy(true)
    try {
      const created = await uploadFilesAsPreviewSessions({
        api,
        files,
        scope: target.scope,
        projectId,
        machineId: targetMachineId,
        createPreviewSession: async (input) => {
          const singleCustomTitle = files.length === 1 && customTitle.trim() ? customTitle.trim() : input.title
          return onCreatePreviewSession({ ...input, title: singleCustomTitle })
        },
      })
      const last = created[created.length - 1]
      if (last) onCreated(last, placement)
    } catch (caught) {
      setError(errorMessage(caught))
    } finally {
      setBusy(false)
    }
  }

  function handleOmniboxSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return
    if (!filesLoading && exactWorkspaceFileMatch) {
      void createWorkspaceFileSession(exactWorkspaceFileMatch, 'focused')
      return
    }
    if (urlCandidate || mode === 'url') {
      void createUrlSession('focused')
      return
    }
    if (!filesLoading && hasCurrentFileSearch && workspaceFiles.length > 0) {
      void createWorkspaceFileSession(workspaceFiles[0], 'focused')
      return
    }
    if (!shouldSearchWorkspace && trimmedQuery) {
      setError('请输入有效的 http:// 或 https:// 网页地址，或连接在线工作区目录后搜索文件。')
    }
  }

  function handleDrop(event: ReactDragEvent<HTMLDivElement>) {
    event.preventDefault()
    setDragOver(false)
    if (busy) return
    const files = Array.from(event.dataTransfer.files ?? [])
    if (files.length > 0) {
      void handleUploadFiles(files, 'focused')
      return
    }
    const droppedUrl = extractDroppedHttpUrl(event.dataTransfer)
    if (droppedUrl) {
      setQuery(droppedUrl)
      setBusy(true)
      setError(null)
      onCreatePreviewSession({
        scope: target.scope,
        ...(projectId ? { projectId } : {}),
        ...(targetMachineId ? { machineId: targetMachineId } : {}),
        sourceKind: 'url',
        url: droppedUrl,
        title: customTitle.trim() || defaultPreviewUrlTitle(droppedUrl),
      }).then(
        (created) => onCreated(created, 'focused'),
        (caught) => setError(errorMessage(caught)),
      ).finally(() => setBusy(false))
    }
  }

  function triggerFilePicker(accept = '') {
    setFileAccept(accept)
    queueMicrotask(() => fileInputRef.current?.click())
  }

  const scopeTitle = target.scope === 'project'
    ? `项目 · ${target.project.name}`
    : target.scope === 'machine'
      ? `设备 · ${target.machine.name}`
      : '个人空间'

  const showResults = Boolean(urlCandidate || shouldSearchWorkspace)

  return (
    <Modal
      title="新建或引用 Session"
      close={onClose}
      wide
      dismissOnBackdrop
      preventClose={busy}
      className="preview-launcher-dialog"
    >
      <div
        className={`preview-launcher-body${dragOver ? ' is-drag-over' : ''}`}
        onDragOver={(event) => {
          if (event.dataTransfer.types.includes('Files') || event.dataTransfer.types.includes('text/uri-list') || event.dataTransfer.types.includes('text/plain')) {
            event.preventDefault()
            event.dataTransfer.dropEffect = 'copy'
            if (!dragOver) setDragOver(true)
          }
        }}
        onDragLeave={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
            setDragOver(false)
          }
        }}
        onDrop={handleDrop}
      >
        <div className="preview-launcher-context">
          <span className="preview-launcher-scope-pill">
            {target.scope === 'machine' ? <Laptop size={13} aria-hidden /> : <Folder size={13} aria-hidden />}
            <bdi>{scopeTitle}</bdi>
          </span>
          {workspaceOptions.length > 0 ? (
            <select
              aria-label="选择工作区目录"
              className="preview-launcher-cwd-select"
              value={selectedWorkspace?.key ?? ''}
              disabled={busy}
              onChange={(event) => setSelectedWorkspaceKey(event.target.value)}
            >
              {workspaceOptions.map((opt) => (
                <option key={opt.key} value={opt.key}>
                  {opt.machineName} · {opt.cwd}{opt.online ? '' : '（离线）'}
                </option>
              ))}
            </select>
          ) : null}
        </div>

        <form className="preview-launcher-omnibox-wrap" onSubmit={handleOmniboxSubmit}>
          <div className="preview-launcher-omnibox">
            <Search size={16} aria-hidden className="preview-launcher-omnibox-icon" />
            <input
              ref={omniboxRef}
              autoFocus
              type="text"
              aria-label="搜索文件或输入 URL"
              className="preview-launcher-omnibox-input"
              placeholder={
                mode === 'url'
                  ? '输入 https:// 网址或 localhost:端口，回车创建 URL Session'
                  : mode === 'workspace'
                    ? '搜索当前工作区文件（如 index.html、banner.png、README.md）'
                    : '搜索文件或输入 URL'
              }
              value={query}
              disabled={busy}
              onChange={(event) => {
                setQuery(event.target.value)
                if (error) setError(null)
              }}
            />
            {(urlCandidate || mode === 'url') && trimmedQuery ? (
              <Button type="submit" size="sm" variant="primary" disabled={busy}>
                {busy ? '正在创建…' : '创建'}
              </Button>
            ) : null}
          </div>

          {(urlCandidate || mode === 'url' || customTitle) ? (
            <div className="preview-launcher-title-row">
              <input
                type="text"
                aria-label="显示名称（选填）"
                className="preview-launcher-title-input"
                placeholder="显示名称（选填，留空自动从网址或文件名提取）"
                value={customTitle}
                maxLength={120}
                disabled={busy}
                onChange={(event) => setCustomTitle(event.target.value)}
              />
            </div>
          ) : null}
        </form>

        {error ? <Notice tone="error">{error}</Notice> : null}

        {showResults ? (
          <div className="preview-launcher-results" role="listbox" aria-label="匹配结果">
            {urlCandidate ? (
              <div className="preview-launcher-result-item">
                <button
                  type="button"
                  className="preview-launcher-result-main"
                  disabled={busy}
                  onClick={() => void createUrlSession('focused')}
                >
                  <span className="preview-launcher-result-icon">
                    <Globe size={15} aria-hidden />
                  </span>
                  <span className="preview-launcher-result-text">
                    <span className="preview-launcher-result-title">
                      {customTitle.trim() || defaultPreviewUrlTitle(urlCandidate)}
                    </span>
                    <span className="preview-launcher-result-sub">{urlCandidate}</span>
                  </span>
                </button>
                <div className="preview-launcher-result-actions">
                  <span className="preview-launcher-plugin-badge">网页预览</span>
                  <Button
                    size="sm"
                    variant="quiet"
                    title="在当前标签右侧分屏打开"
                    aria-label="右侧分屏打开 URL"
                    disabled={busy}
                    onClick={() => void createUrlSession('right')}
                  >
                    <Columns2 size={13} aria-hidden />
                  </Button>
                </div>
              </div>
            ) : null}

            {workspaceFiles.map((entry) => {
              const normalizedPath = entry.path.replace(/\\/g, '/').replace(/^\/+/, '')
              const baseName = normalizedPath.split('/').pop() || normalizedPath
              const visual = resolvePreviewPluginMeta({ sourceKind: 'workspace_file', name: baseName }, personalPlugins)
              return (
                <div key={normalizedPath} className="preview-launcher-result-item">
                  <button
                    type="button"
                    className="preview-launcher-result-main"
                    disabled={busy}
                    onClick={() => void createWorkspaceFileSession(entry, 'focused')}
                  >
                    <span className="preview-launcher-result-icon">
                      <PluginVisualIcon visual={visual} size={15} />
                    </span>
                    <span className="preview-launcher-result-text">
                      <span className="preview-launcher-result-title"><bdi>{baseName}</bdi></span>
                      <span className="preview-launcher-result-sub"><bdi>{normalizedPath}</bdi></span>
                    </span>
                  </button>
                  <div className="preview-launcher-result-actions">
                    <span className="preview-launcher-plugin-badge">{visual.pluginLabel}</span>
                    <Button
                      size="sm"
                      variant="quiet"
                      title="在当前标签右侧分屏打开"
                      aria-label={`右侧分屏打开 ${baseName}`}
                      disabled={busy}
                      onClick={() => void createWorkspaceFileSession(entry, 'right')}
                    >
                      <Columns2 size={13} aria-hidden />
                    </Button>
                  </div>
                </div>
              )
            })}

            {!urlCandidate && !workspaceFiles.length ? (
              <div className="preview-launcher-empty">
                {filesLoading
                  ? '正在搜索工作区文件…'
                  : fileSearchError
                    ? `搜索工作区文件失败：${fileSearchError}`
                    : selectedWorkspace?.online
                      ? '未找到匹配的工作区文件，可直接输入完整 URL 或拖入本地文件。'
                      : '当前未检测到在线工作区目录，可直接输入 URL 或上传本地图片/文件。'}
              </div>
            ) : null}
          </div>
        ) : null}

        <input
          ref={fileInputRef}
          type="file"
          hidden
          multiple
          accept={fileAccept || undefined}
          aria-label="上传本地图片或文件创建 Preview Session"
          onChange={(event) => {
            const picked = Array.from(event.target.files ?? [])
            event.target.value = ''
            if (picked.length > 0) void handleUploadFiles(picked, 'focused')
          }}
        />

        <div className="preview-launcher-section">
          <div className="preview-launcher-section-header">
            <span className="preview-launcher-section-title">打开</span>
            <span className="preview-launcher-section-hint">支持拖放文件或链接直接创建 · 图标由插件提供</span>
          </div>
          <div className="preview-launcher-cards">
            <button
              type="button"
              className={`preview-launcher-card${mode === 'url' ? ' is-active' : ''}`}
              disabled={busy}
              onClick={() => {
                setMode((current) => (current === 'url' ? 'omnibox' : 'url'))
                omniboxRef.current?.focus()
              }}
            >
              <Globe size={18} aria-hidden className="preview-launcher-card-icon" />
              <span className="preview-launcher-card-label">网页 URL</span>
            </button>

            <button
              type="button"
              className="preview-launcher-card"
              disabled={busy}
              onClick={() => triggerFilePicker('')}
            >
              <ImageIcon size={18} aria-hidden className="preview-launcher-card-icon" />
              <span className="preview-launcher-card-label">图片 / 文件</span>
            </button>

            <button
              type="button"
              className={`preview-launcher-card${mode === 'workspace' ? ' is-active' : ''}`}
              disabled={busy || !selectedWorkspace?.online}
              title={!selectedWorkspace?.online ? '需关联在线设备工作区目录后浏览工作区文件' : undefined}
              onClick={() => {
                setMode((current) => (current === 'workspace' ? 'omnibox' : 'workspace'))
                omniboxRef.current?.focus()
              }}
            >
              <FolderOpen size={18} aria-hidden className="preview-launcher-card-icon" />
              <span className="preview-launcher-card-label">工作区文件</span>
            </button>

            {onOpenNewAgent ? (
              <button
                type="button"
                className="preview-launcher-card"
                disabled={busy}
                onClick={() => {
                  onClose()
                  onOpenNewAgent({
                    projectId,
                    machineId: targetMachineId ?? selectedWorkspace?.machineId,
                    cwd: selectedWorkspace?.cwd,
                  })
                }}
              >
                <MessageSquarePlus size={18} aria-hidden className="preview-launcher-card-icon" />
                <span className="preview-launcher-card-label">Agent 对话</span>
              </button>
            ) : (
              <button
                type="button"
                className="preview-launcher-card"
                disabled={busy}
                onClick={() => triggerFilePicker('image/*')}
              >
                <Upload size={18} aria-hidden className="preview-launcher-card-icon" />
                <span className="preview-launcher-card-label">上传图片</span>
              </button>
            )}
          </div>
        </div>

        {personalPlugins.length > 0 ? (
          <div className="preview-launcher-section">
            <div className="preview-launcher-section-header">
              <span className="preview-launcher-section-title">已启用个人插件</span>
              <span className="preview-launcher-section-hint">点击按插件扩展名导入</span>
            </div>
            <div className="preview-launcher-plugins-bar">
              {personalPlugins.map((plugin) => (
                <button
                  key={plugin.id}
                  type="button"
                  className="preview-launcher-plugin-chip"
                  disabled={busy}
                  onClick={() => triggerFilePicker(plugin.extensions.map((ext) => `.${ext}`).join(','))}
                >
                  <PersonalPluginIcon plugin={plugin} size={13} />
                  <span><bdi>{plugin.name}</bdi></span>
                  <span className="muted">({plugin.extensions.map((ext) => `.${ext}`).join(' ')})</span>
                </button>
              ))}
            </div>
          </div>
        ) : null}
      </div>
    </Modal>
  )
}

export function EditPreviewSessionModal({
  session,
  onSave,
  onClose,
}: {
  session: PreviewSession
  onSave: (id: string, input: UpdatePreviewSessionInput) => Promise<PreviewSession>
  onClose: () => void
}) {
  const [title, setTitle] = useState(session.title)
  const [url, setUrl] = useState(session.url ?? '')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return
    setError(null)
    const nextTitle = title.trim()
    if (!nextTitle) {
      setError('请输入显示名称。')
      return
    }
    const patch: UpdatePreviewSessionInput = { title: nextTitle }
    if (session.sourceKind === 'url') {
      try {
        patch.url = normalizeUserPreviewUrl(url)
      } catch (caught) {
        setError(errorMessage(caught))
        return
      }
    }
    setBusy(true)
    try {
      await onSave(session.id, patch)
      onClose()
    } catch (caught) {
      setError(errorMessage(caught))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal title="编辑 Preview Session" close={onClose} preventClose={busy}>
      <form className="stack" onSubmit={handleSubmit}>
        <label className="field">
          <span>显示名称</span>
          <input
            type="text"
            autoFocus
            required
            maxLength={120}
            value={title}
            disabled={busy}
            onChange={(event) => setTitle(event.target.value)}
          />
        </label>
        {session.sourceKind === 'url' ? (
          <label className="field">
            <span>网页 URL</span>
            <input
              type="text"
              required
              value={url}
              disabled={busy}
              placeholder="https://example.com 或 http://localhost:3000"
              onChange={(event) => setUrl(event.target.value)}
            />
          </label>
        ) : null}
        {session.sourceKind === 'workspace_file' && session.workspacePath ? (
          <div className="muted" style={{ fontSize: 12 }}>
            工作区路径：<bdi>{session.workspaceCwd}</bdi> / <bdi>{session.workspacePath}</bdi>
          </div>
        ) : null}
        {error ? <Notice tone="error">{error}</Notice> : null}
        <div className="row" style={{ justifyContent: 'flex-end', gap: 8 }}>
          <Button variant="quiet" disabled={busy} onClick={onClose}>取消</Button>
          <Button type="submit" variant="primary" disabled={busy}>
            {busy ? '正在保存…' : '保存'}
          </Button>
        </div>
      </form>
    </Modal>
  )
}
