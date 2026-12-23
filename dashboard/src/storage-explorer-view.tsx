import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import type { ChangeEvent, DragEvent, FormEvent, MouseEvent as ReactMouseEvent, ReactNode } from 'react'
import { createPortal } from 'react-dom'
import {
  AlertCircle,
  ArrowDown,
  ArrowUp,
  AtSign,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  CloudUpload,
  Copy,
  Download,
  ExternalLink,
  File,
  FileArchive,
  FileCode2,
  FileText,
  Film,
  Folder,
  FolderGit2,
  FolderPlus,
  FolderSymlink,
  Globe,
  HardDrive,
  Home,
  Image as ImageIcon,
  LayoutGrid,
  Link2,
  List,
  Lock,
  Maximize2,
  Menu,
  Minimize2,
  MoveRight,
  Music,
  Pencil,
  RefreshCw,
  RotateCcw,
  Save,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Upload,
  X,
} from 'lucide-react'
import { ApiError, storageContentUrl } from './api'
import type { PlatformApi } from './api'
import { ContentEditor } from './content-editor'
import { CheckboxControl, FormField } from './form-controls'
import { ImageViewer } from './image-viewer'
import { normalizeStoragePath } from './storage-contract'
import type {
  StorageDirectoryListing,
  StorageEntry,
  StorageImplementation,
  StorageVolume,
} from './storage-contract'
import {
  buildDriveReferenceText,
  copyTextToClipboard,
  editorFormatForEntry,
  formatBytes,
  formatSpeed,
  isArchiveName,
  joinStoragePath,
  parentStoragePath,
  storageBreadcrumbs,
} from './storage-helpers'
import type { StorageManagementTab } from './storage-helpers'
import { RegisterDriveSkillModal, StorageMirrorModal, WebDavMountModal } from './storage-modals'
import { extractDroppedEntries, extractFileListEntries } from './storage-upload-queue'
import type { StorageUploadItem, StorageUploadQueue } from './storage-upload-queue'
import { useToast } from './toast'
import type { Project } from './types'
import { ActionMenu, Button, ConfirmDialog, DiscardConfirmDialog, Modal, Notice, Tooltip, time } from './ui'
import type { ActionMenuItem } from './ui'
import { Badge, SearchInput, Tabs, TabsList, TabsTrigger, UIButton } from '@/components/ui'
import { errorMessage } from './use-platform'
import './storage-workbench.css'

const DIRECTORY_INPUT_ATTRS = { webkitdirectory: '' } as Record<string, string>

type SortField = 'name' | 'size' | 'mtime'
type SortDir = 'asc' | 'desc'

type PendingGuard =
  | { kind: 'navigate'; path: string }
  | { kind: 'select-file'; entry: StorageEntry }
  | { kind: 'close-preview' }
  | { kind: 'reload-text' }

type ContextMenuState = {
  entry: StorageEntry
  x: number
  y: number
}

type MoveModalState = {
  mode: 'rename' | 'move' | 'copy'
  entry: StorageEntry
}

export type StorageExplorerViewProps = {
  api: PlatformApi
  active: boolean
  volume: StorageVolume
  volumes: readonly StorageVolume[]
  implementations: readonly StorageImplementation[]
  projects: readonly Project[]
  uploadQueue: StorageUploadQueue
  onOpenDrawer?: () => void
  onOpenStorageAdmin?: (tab?: StorageManagementTab) => void
  onOverviewChanged?: () => void
  onCloudSkillsChanged?: () => void
  onDirtyChange?: (dirty: boolean) => void
  onBusyChange?: (busy: boolean) => void
}

function entryVisual(entry: StorageEntry): { icon: ReactNode; className: string } {
  if (entry.isDir) {
    if (entry.skillBinding) {
      return { icon: <FolderGit2 size={16} aria-hidden="true" />, className: 'kind-skill' }
    }
    if (entry.isMountPoint) {
      return { icon: <FolderSymlink size={16} aria-hidden="true" />, className: 'kind-mount' }
    }
    return { icon: <Folder size={16} aria-hidden="true" />, className: 'kind-dir' }
  }
  if (entry.previewKind === 'image') {
    return { icon: <ImageIcon size={16} aria-hidden="true" />, className: 'kind-image' }
  }
  if (entry.previewKind === 'pdf') {
    return { icon: <FileText size={16} aria-hidden="true" />, className: 'kind-pdf' }
  }
  if (entry.previewKind === 'video') {
    return { icon: <Film size={16} aria-hidden="true" />, className: 'kind-code' }
  }
  if (entry.previewKind === 'audio') {
    return { icon: <Music size={16} aria-hidden="true" />, className: 'kind-code' }
  }
  if (entry.previewKind === 'markdown') {
    return { icon: <FileText size={16} aria-hidden="true" />, className: 'kind-markdown' }
  }
  if (entry.previewKind === 'code') {
    return { icon: <FileCode2 size={16} aria-hidden="true" />, className: 'kind-code' }
  }
  if (isArchiveName(entry.name)) {
    return { icon: <FileArchive size={16} aria-hidden="true" />, className: '' }
  }
  return { icon: <File size={16} aria-hidden="true" />, className: '' }
}

function ReplicaBadge({ summary }: { summary?: StorageEntry['replicaSummary'] }) {
  if (!summary) return <span className="storage-cell-size">—</span>
  const label = `${summary.synced}/${summary.target}`
  const tip =
    summary.status === 'healthy'
      ? `存储副本健康：全部 ${summary.target} 份已就绪`
      : summary.status === 'syncing'
        ? `后台备份同步中：已就绪 ${summary.synced} / ${summary.target} 份`
        : `部分副本同步异常：当前可用 ${summary.synced} / ${summary.target} 份`
  return (
    <Tooltip content={tip}>
      <span className={`storage-replica-chip is-${summary.status}`}>
        {summary.status === 'healthy' ? (
          <CheckCircle2 size={12} aria-hidden="true" />
        ) : summary.status === 'syncing' ? (
          <span className="storage-pill-dot storage-pulse-dot" aria-hidden="true" />
        ) : (
          <AlertCircle size={12} aria-hidden="true" />
        )}
        <span>{label}</span>
      </span>
    </Tooltip>
  )
}

function GridThumbnail({
  entry,
  origin,
  volumeId,
}: {
  entry: StorageEntry
  origin: string
  volumeId: string
}) {
  const [imgFailed, setImgFailed] = useState(false)
  const visual = entryVisual(entry)
  if (!entry.isDir && entry.previewKind === 'image' && !imgFailed) {
    return (
      <img
        src={storageContentUrl(origin, volumeId, entry.path, true)}
        alt={entry.name}
        loading="lazy"
        onError={() => setImgFailed(true)}
      />
    )
  }
  return <span className={`storage-entry-icon ${visual.className}`}>{visual.icon}</span>
}

function triggerDirectDownload(origin: string, volumeId: string, entry: StorageEntry) {
  const url = storageContentUrl(origin, volumeId, entry.path, false)
  const link = document.createElement('a')
  link.href = url
  link.download = entry.name
  link.rel = 'noopener noreferrer'
  document.body.appendChild(link)
  link.click()
  document.body.removeChild(link)
}

function ContextMenuPortal({
  menu,
  items,
  onClose,
}: {
  menu: ContextMenuState
  items: ActionMenuItem[]
  onClose: () => void
}) {
  const ref = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState<{ left: number; top: number }>({ left: menu.x, top: menu.y })

  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const rect = el.getBoundingClientRect()
    const edge = 8
    const left = Math.max(edge, Math.min(menu.x, window.innerWidth - rect.width - edge))
    const top = Math.max(edge, Math.min(menu.y, window.innerHeight - rect.height - edge))
    setPos({ left, top })
  }, [menu.x, menu.y])

  useEffect(() => {
    const handlePointer = (event: Event) => {
      if (event.target instanceof Node && ref.current?.contains(event.target)) return
      onClose()
    }
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        onClose()
      }
    }
    const handleViewport = () => onClose()
    document.addEventListener('pointerdown', handlePointer, true)
    document.addEventListener('keydown', handleKey, true)
    window.addEventListener('scroll', handleViewport, true)
    window.addEventListener('resize', handleViewport)
    return () => {
      document.removeEventListener('pointerdown', handlePointer, true)
      document.removeEventListener('keydown', handleKey, true)
      window.removeEventListener('scroll', handleViewport, true)
      window.removeEventListener('resize', handleViewport)
    }
  }, [onClose])

  return createPortal(
    <div
      ref={ref}
      role="menu"
      aria-label={`${menu.entry.name} 操作菜单`}
      className="storage-context-menu"
      style={{ left: pos.left, top: pos.top }}
    >
      {items.map((item) => (
        <div key={item.id}>
          {item.dividerBefore ? <div role="separator" className="action-menu-divider" /> : null}
          <button
            type="button"
            role="menuitem"
            disabled={item.disabled}
            className={`action-menu-item${item.danger ? ' action-menu-item-danger' : ''}`}
            onClick={() => {
              onClose()
              item.onSelect?.()
            }}
          >
            {item.icon ? <span className="action-menu-icon" aria-hidden="true">{item.icon}</span> : null}
            <span>{item.label}</span>
          </button>
        </div>
      ))}
    </div>,
    document.body,
  )
}

function UploadQueueTray({
  items,
  queue,
}: {
  items: readonly StorageUploadItem[]
  queue: StorageUploadQueue
}) {
  const [collapsed, setCollapsed] = useState(false)

  if (items.length === 0) return null

  const activeItems = items.filter((item) => item.status === 'uploading' || item.status === 'queued')
  const completedCount = items.filter((item) => item.status === 'completed').length
  const failedCount = items.filter((item) => item.status === 'failed').length
  const totalBytes = items.reduce((acc, item) => acc + item.total, 0)
  const loadedBytes = items.reduce((acc, item) => acc + (item.status === 'completed' ? item.total : item.loaded), 0)
  const aggregatePercent = totalBytes > 0 ? Math.min(100, Math.round((loadedBytes / totalBytes) * 100)) : (activeItems.length === 0 ? 100 : 0)
  const totalSpeed = items.reduce((acc, item) => acc + (item.status === 'uploading' ? item.bytesPerSecond : 0), 0)
  const hasFinished = items.some((item) => item.status === 'completed' || item.status === 'cancelled' || item.status === 'failed')

  const headerTitle =
    activeItems.length > 0
      ? `正在上传 ${completedCount + 1} / ${items.length}${totalSpeed > 0 ? ` · ${formatSpeed(totalSpeed)}` : ''}`
      : failedCount > 0
        ? `上传结束 · ${failedCount} 个失败`
        : `已完成 ${completedCount} 个文件上传`

  return (
    <aside className="storage-upload-tray" aria-label="文件上传进度">
      <div className="storage-upload-tray-head">
        <div className="storage-upload-tray-title">
          <CloudUpload size={15} aria-hidden="true" />
          <span>{headerTitle}</span>
        </div>
        <div className="storage-card-actions">
          {hasFinished ? (
            <Button
              size="sm"
              variant="quiet"
              onClick={() => {
                for (const item of items) {
                  if (item.status !== 'uploading' && item.status !== 'queued') {
                    queue.remove(item.id)
                  }
                }
              }}
            >
              清除已完成
            </Button>
          ) : null}
          <Tooltip content={collapsed ? '展开上传列表' : '收起上传列表'}>
            <Button
              size="sm"
              variant="quiet"
              className="icon-button"
              aria-label={collapsed ? '展开上传列表' : '收起上传列表'}
              onClick={() => setCollapsed((c) => !c)}
            >
              {collapsed ? <ChevronUp size={14} aria-hidden="true" /> : <ChevronDown size={14} aria-hidden="true" />}
            </Button>
          </Tooltip>
        </div>
      </div>
      <div className="storage-upload-tray-bar" role="progressbar" aria-valuenow={aggregatePercent} aria-valuemin={0} aria-valuemax={100}>
        <div className="storage-upload-tray-bar-fill" style={{ width: `${aggregatePercent}%` }} />
      </div>
      {!collapsed ? (
        <div className="storage-upload-tray-list">
          {items.map((item) => {
            const pct = item.total > 0 ? Math.min(100, Math.round((item.loaded / item.total) * 100)) : item.status === 'completed' ? 100 : 0
            return (
              <div key={item.id} className="storage-upload-row">
                <div className="storage-upload-row-top">
                  <span className="storage-upload-row-name">{item.relativePath}</span>
                  <div className="storage-card-actions">
                    {item.status === 'uploading' || item.status === 'queued' ? (
                      <Tooltip content="取消上传">
                        <Button
                          size="sm"
                          variant="quiet"
                          className="icon-button"
                          aria-label={`取消上传 ${item.name}`}
                          onClick={() => queue.cancel(item.id)}
                        >
                          <X size={13} aria-hidden="true" />
                        </Button>
                      </Tooltip>
                    ) : null}
                    {item.status === 'failed' || item.status === 'cancelled' ? (
                      <Tooltip content="重新上传">
                        <Button
                          size="sm"
                          variant="quiet"
                          className="icon-button"
                          aria-label={`重试上传 ${item.name}`}
                          onClick={() => queue.retry(item.id, { overwrite: true })}
                        >
                          <RotateCcw size={13} aria-hidden="true" />
                        </Button>
                      </Tooltip>
                    ) : null}
                    {item.status !== 'uploading' && item.status !== 'queued' ? (
                      <Tooltip content="移除记录">
                        <Button
                          size="sm"
                          variant="quiet"
                          className="icon-button"
                          aria-label={`移除记录 ${item.name}`}
                          onClick={() => queue.remove(item.id)}
                        >
                          <X size={13} aria-hidden="true" />
                        </Button>
                      </Tooltip>
                    ) : null}
                  </div>
                </div>
                <div className="storage-upload-row-meta">
                  <span>
                    {item.status === 'completed'
                      ? `已完成 · ${formatBytes(item.total)}`
                      : item.status === 'queued'
                        ? `等待中 · ${formatBytes(item.total)}`
                        : item.status === 'uploading'
                          ? `${formatBytes(item.loaded)} / ${formatBytes(item.total)} (${pct}%)`
                          : item.status === 'cancelled'
                            ? '已取消'
                            : '上传失败'}
                  </span>
                  {item.status === 'uploading' && item.bytesPerSecond > 0 ? (
                    <span>{formatSpeed(item.bytesPerSecond)}</span>
                  ) : null}
                </div>
                {item.error ? <div className="storage-upload-row-error">{item.error}</div> : null}
              </div>
            )
          })}
        </div>
      ) : null}
    </aside>
  )
}

export function StorageExplorerView({
  api,
  active,
  volume,
  volumes,
  implementations,
  projects,
  uploadQueue,
  onOpenDrawer,
  onOpenStorageAdmin,
  onOverviewChanged,
  onCloudSkillsChanged,
  onDirtyChange,
  onBusyChange,
}: StorageExplorerViewProps) {
  const toast = useToast()
  const formId = useId()
  const fileInputRef = useRef<HTMLInputElement>(null)
  const folderInputRef = useRef<HTMLInputElement>(null)
  const dragDepthRef = useRef(0)
  const alive = useRef(true)

  const [currentPath, setCurrentPath] = useState('/')
  const [listing, setListing] = useState<StorageDirectoryListing | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [revision, setRevision] = useState(0)
  const [searchQuery, setSearchQuery] = useState('')
  const [viewMode, setViewMode] = useState<'list' | 'grid'>('list')
  const [sortField, setSortField] = useState<SortField>('name')
  const [sortDir, setSortDir] = useState<SortDir>('asc')
  const [dragActive, setDragActive] = useState(false)

  // File Preview & Online Editor State
  const [selectedEntry, setSelectedEntry] = useState<StorageEntry | null>(null)
  const [previewExpanded, setPreviewExpanded] = useState(false)
  const [textContent, setTextContent] = useState('')
  const [savedTextContent, setSavedTextContent] = useState('')
  const [textEtag, setTextEtag] = useState<string | undefined>(undefined)
  const [textLoading, setTextLoading] = useState(false)
  const [textError, setTextError] = useState<string | null>(null)
  const [textConflict, setTextConflict] = useState(false)
  const [savingText, setSavingText] = useState(false)
  const [textReloadNonce, setTextReloadNonce] = useState(0)
  const [pendingGuard, setPendingGuard] = useState<PendingGuard | null>(null)

  // Action Modals & Menus
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null)
  const [createFolderOpen, setCreateFolderOpen] = useState(false)
  const [newFolderName, setNewFolderName] = useState('')
  const [folderError, setFolderError] = useState<string | null>(null)
  const [moveModal, setMoveModal] = useState<MoveModalState | null>(null)
  const [moveTargetInput, setMoveTargetInput] = useState('')
  const [moveOverwrite, setMoveOverwrite] = useState(false)
  const [moveError, setMoveError] = useState<string | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<StorageEntry | null>(null)
  const [deleteError, setDeleteError] = useState<string | null>(null)
  const [webdavOpen, setWebdavOpen] = useState(false)
  const [skillModalTarget, setSkillModalTarget] = useState<{ path: string; name: string } | null>(null)
  const [mirrorModalPath, setMirrorModalPath] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const uploadItems = useSyncExternalStore(
    uploadQueue.subscribe,
    uploadQueue.getSnapshot,
    uploadQueue.getSnapshot,
  )
  const completedForVolumeRef = useRef(0)

  const textDirty = Boolean(selectedEntry?.editableText && !textLoading && textContent !== savedTextContent)
  const implById = useMemo(() => new Map(implementations.map((i) => [i.id, i])), [implementations])

  useEffect(() => {
    alive.current = true
    return () => { alive.current = false }
  }, [])

  useEffect(() => {
    onDirtyChange?.(textDirty)
  }, [textDirty, onDirtyChange])

  useEffect(() => () => onDirtyChange?.(false), [onDirtyChange])

  useEffect(() => {
    onBusyChange?.(busy || savingText)
  }, [busy, savingText, onBusyChange])

  useEffect(() => () => onBusyChange?.(false), [onBusyChange])

  // Reset directory & preview state when switching volumes
  useEffect(() => {
    setCurrentPath('/')
    setSearchQuery('')
    setSelectedEntry(null)
    setPreviewExpanded(false)
    setTextContent('')
    setSavedTextContent('')
    setTextEtag(undefined)
    setTextError(null)
    setTextConflict(false)
    setContextMenu(null)
    setError(null)
  }, [volume.id])

  // Auto-refresh listing when uploads targeting this volume finish
  useEffect(() => {
    const completedCount = uploadItems.filter((item) => item.volumeId === volume.id && item.status === 'completed').length
    if (completedCount > completedForVolumeRef.current) {
      completedForVolumeRef.current = completedCount
      setRevision((r) => r + 1)
    } else if (completedCount < completedForVolumeRef.current) {
      completedForVolumeRef.current = completedCount
    }
  }, [uploadItems, volume.id])

  // Load current directory entries
  useEffect(() => {
    if (!active) return
    const controller = new AbortController()
    setLoading(true)
    setError(null)
    void api
      .storageEntries(volume.id, currentPath, controller.signal)
      .then((result) => {
        if (controller.signal.aborted) return
        setListing(result)
      })
      .catch((caught) => {
        if (!controller.signal.aborted) setError(errorMessage(caught))
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false)
      })
    return () => controller.abort()
  }, [api, active, volume.id, currentPath, revision])

  // Load text content when an editable text file is selected
  useEffect(() => {
    if (!selectedEntry || selectedEntry.isDir || !selectedEntry.editableText) {
      setTextContent('')
      setSavedTextContent('')
      setTextEtag(undefined)
      setTextLoading(false)
      setTextError(null)
      setTextConflict(false)
      return
    }
    const controller = new AbortController()
    setTextLoading(true)
    setTextError(null)
    setTextConflict(false)
    void api
      .storageReadText(volume.id, selectedEntry.path, controller.signal)
      .then((doc) => {
        if (controller.signal.aborted) return
        setTextContent(doc.content)
        setSavedTextContent(doc.content)
        setTextEtag(doc.etag)
      })
      .catch((caught) => {
        if (!controller.signal.aborted) setTextError(errorMessage(caught))
      })
      .finally(() => {
        if (!controller.signal.aborted) setTextLoading(false)
      })
    return () => controller.abort()
  }, [api, volume.id, selectedEntry, textReloadNonce])

  const breadcrumbs = useMemo(() => storageBreadcrumbs(currentPath), [currentPath])

  const visibleEntries = useMemo(() => {
    const entries = listing?.entries ?? []
    const q = searchQuery.trim().toLocaleLowerCase()
    const filtered = q
      ? entries.filter((entry) =>
          `${entry.name} ${entry.skillBinding?.slug ?? ''} ${entry.mediaType ?? ''}`.toLocaleLowerCase().includes(q),
        )
      : entries
    const sorted = [...filtered].sort((a, b) => {
      if (a.isDir !== b.isDir) return a.isDir ? -1 : 1
      let cmp: number
      if (sortField === 'name') cmp = a.name.localeCompare(b.name, 'zh-CN', { numeric: true })
      else if (sortField === 'size') cmp = a.size - b.size
      else cmp = a.mtime.localeCompare(b.mtime)
      return sortDir === 'asc' ? cmp : -cmp
    })
    return sorted
  }, [listing, searchQuery, sortField, sortDir])

  function executeGuard(action: PendingGuard) {
    setPendingGuard(null)
    if (action.kind === 'navigate') {
      setSelectedEntry(null)
      setPreviewExpanded(false)
      setCurrentPath(action.path)
      setSearchQuery('')
    } else if (action.kind === 'select-file') {
      setSelectedEntry(action.entry)
    } else if (action.kind === 'close-preview') {
      setSelectedEntry(null)
      setPreviewExpanded(false)
    } else if (action.kind === 'reload-text') {
      setTextReloadNonce((n) => n + 1)
    }
  }

  function navigateTo(nextPath: string) {
    const clean = normalizeStoragePath(nextPath)
    if (clean === currentPath) return
    if (textDirty) {
      setPendingGuard({ kind: 'navigate', path: clean })
      return
    }
    executeGuard({ kind: 'navigate', path: clean })
  }

  function openEntry(entry: StorageEntry) {
    if (entry.isDir) {
      navigateTo(entry.path)
      return
    }
    if (selectedEntry?.path === entry.path) return
    if (textDirty) {
      setPendingGuard({ kind: 'select-file', entry })
      return
    }
    executeGuard({ kind: 'select-file', entry })
  }

  function closePreview() {
    if (textDirty) {
      setPendingGuard({ kind: 'close-preview' })
      return
    }
    executeGuard({ kind: 'close-preview' })
  }

  const handleSaveText = useCallback(async () => {
    if (!selectedEntry || !selectedEntry.editableText || !volume.writable || savingText || !textDirty) return
    setSavingText(true)
    setTextError(null)
    setTextConflict(false)
    try {
      const updated = await api.storageWriteText(volume.id, {
        path: selectedEntry.path,
        content: textContent,
        ...(textEtag ? { expectedEtag: textEtag } : {}),
      })
      if (!alive.current) return
      setSavedTextContent(textContent)
      setTextEtag(updated.etag)
      setSelectedEntry(updated)
      setRevision((r) => r + 1)
      toast.success(`已保存「${updated.name}」。`)
    } catch (caught) {
      if (!alive.current) return
      if (caught instanceof ApiError && caught.status === 409) {
        setTextConflict(true)
      }
      setTextError(errorMessage(caught))
    } finally {
      if (alive.current) setSavingText(false)
    }
  }, [api, volume.id, volume.writable, selectedEntry, savingText, textDirty, textContent, textEtag, toast])

  function handleFileInputChange(event: ChangeEvent<HTMLInputElement>) {
    const files = event.currentTarget.files
    if (files && files.length > 0) {
      try {
        const entries = extractFileListEntries(files)
        uploadQueue.enqueue(volume.id, currentPath, entries, { overwrite: true })
        toast.info(`已加入 ${entries.length} 个文件到上传队列。`)
      } catch (caught) {
        toast.error(errorMessage(caught))
      }
    }
    event.currentTarget.value = ''
  }

  function isFileDragEvent(event: DragEvent): boolean {
    return Array.from(event.dataTransfer?.types ?? []).includes('Files')
  }

  function handleDragEnter(event: DragEvent) {
    if (!volume.writable || !isFileDragEvent(event)) return
    event.preventDefault()
    dragDepthRef.current += 1
    setDragActive(true)
  }

  function handleDragOver(event: DragEvent) {
    if (!volume.writable || !isFileDragEvent(event)) return
    event.preventDefault()
    event.dataTransfer.dropEffect = 'copy'
  }

  function handleDragLeave(event: DragEvent) {
    if (!volume.writable || !isFileDragEvent(event)) return
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1)
    if (dragDepthRef.current === 0) setDragActive(false)
  }

  async function handleDrop(event: DragEvent) {
    if (!volume.writable || !isFileDragEvent(event)) return
    event.preventDefault()
    dragDepthRef.current = 0
    setDragActive(false)
    try {
      const entries = await extractDroppedEntries(event.dataTransfer)
      if (!entries.length) return
      uploadQueue.enqueue(volume.id, currentPath, entries, { overwrite: true })
      toast.info(`已开始上传 ${entries.length} 个文件到当前目录。`)
    } catch (caught) {
      toast.error(errorMessage(caught))
    }
  }

  async function handleCreateFolder(event: FormEvent) {
    event.preventDefault()
    const trimmed = newFolderName.trim()
    if (!trimmed || busy) return
    if (/[\\/]/.test(trimmed) || trimmed === '.' || trimmed === '..') {
      setFolderError('文件夹名称不能包含斜杠或保留路径符号。')
      return
    }
    setBusy(true)
    setFolderError(null)
    try {
      const target = joinStoragePath(currentPath, trimmed)
      await api.storageMkdir(volume.id, target)
      if (!alive.current) return
      setCreateFolderOpen(false)
      setNewFolderName('')
      setRevision((r) => r + 1)
      toast.success(`已新建文件夹「${trimmed}」。`)
    } catch (caught) {
      if (alive.current) setFolderError(errorMessage(caught))
    } finally {
      if (alive.current) setBusy(false)
    }
  }

  async function handleMoveSubmit(event: FormEvent) {
    event.preventDefault()
    if (!moveModal || busy) return
    const trimmed = moveTargetInput.trim()
    if (!trimmed) {
      setMoveError(moveModal.mode === 'rename' ? '请输入新名称。' : '请输入目标路径。')
      return
    }
    let toPath: string
    try {
      if (moveModal.mode === 'rename') {
        if (/[\\/]/.test(trimmed) || trimmed === '.' || trimmed === '..') {
          setMoveError('名称不能包含斜杠。')
          return
        }
        toPath = joinStoragePath(parentStoragePath(moveModal.entry.path), trimmed)
      } else {
        toPath = normalizeStoragePath(trimmed)
      }
    } catch (caught) {
      setMoveError(errorMessage(caught))
      return
    }
    if (toPath === moveModal.entry.path && moveModal.mode !== 'copy') {
      setMoveModal(null)
      return
    }

    setBusy(true)
    setMoveError(null)
    try {
      await api.storageMove(volume.id, {
        fromPath: moveModal.entry.path,
        toPath,
        copy: moveModal.mode === 'copy',
        overwrite: moveOverwrite,
      })
      if (!alive.current) return
      if (selectedEntry?.path === moveModal.entry.path && moveModal.mode !== 'copy') {
        setSelectedEntry(null)
      }
      const actionLabel = moveModal.mode === 'rename' ? '重命名' : moveModal.mode === 'copy' ? '复制' : '移动'
      setMoveModal(null)
      setRevision((r) => r + 1)
      toast.success(`已完成${actionLabel}。`)
    } catch (caught) {
      if (alive.current) setMoveError(errorMessage(caught))
    } finally {
      if (alive.current) setBusy(false)
    }
  }

  async function handleConfirmDelete() {
    if (!deleteTarget || busy) return
    setBusy(true)
    setDeleteError(null)
    try {
      await api.storageDelete(volume.id, deleteTarget.path, deleteTarget.isDir)
      if (!alive.current) return
      if (selectedEntry?.path === deleteTarget.path) {
        setSelectedEntry(null)
        setPreviewExpanded(false)
      }
      const deletedName = deleteTarget.name
      setDeleteTarget(null)
      setRevision((r) => r + 1)
      toast.success(`已删除「${deletedName}」。`)
    } catch (caught) {
      if (alive.current) setDeleteError(errorMessage(caught))
    } finally {
      if (alive.current) setBusy(false)
    }
  }

  function buildEntryActions(entry: StorageEntry): ActionMenuItem[] {
    const items: ActionMenuItem[] = [
      {
        id: 'open',
        label: entry.isDir ? '打开文件夹' : entry.editableText ? '在线预览 / 编辑' : '查看详情 / 预览',
        icon: entry.isDir ? <Folder size={14} /> : <FileText size={14} />,
        onSelect: () => openEntry(entry),
      },
    ]

    if (!entry.isDir) {
      items.push({
        id: 'download',
        label: '下载文件',
        icon: <Download size={14} />,
        onSelect: () => triggerDirectDownload(api.origin, volume.id, entry),
      })
    }

    items.push(
      {
        id: 'copy-ref',
        label: '复制 @ 引用路径',
        icon: <AtSign size={14} />,
        dividerBefore: true,
        onSelect: () => {
          const refText = buildDriveReferenceText(volume.name, entry.path)
          void copyTextToClipboard(refText).then((ok) => {
            if (ok) toast.success(`已复制引用：${refText}`)
            else toast.error('剪贴板不可用。')
          })
        },
      },
      {
        id: 'copy-path',
        label: '复制空间路径',
        icon: <Copy size={14} />,
        onSelect: () => {
          void copyTextToClipboard(entry.path).then((ok) => {
            if (ok) toast.success(`已复制路径：${entry.path}`)
            else toast.error('剪贴板不可用。')
          })
        },
      },
    )

    if (entry.isDir) {
      if (entry.skillBinding) {
        const slug = entry.skillBinding.slug
        items.push({
          id: 'copy-skill',
          label: `复制云端技能指令 $${slug}`,
          icon: <Sparkles size={14} />,
          dividerBefore: true,
          onSelect: () => {
            void copyTextToClipboard(`$${slug}`).then((ok) => {
              if (ok) toast.success(`已复制调用指令 $${slug}`)
            })
          },
        })
      } else {
        items.push({
          id: 'register-skill',
          label: '注册为云端 $skill',
          icon: <Sparkles size={14} />,
          dividerBefore: true,
          onSelect: () => setSkillModalTarget({ path: entry.path, name: entry.name }),
        })
      }
      items.push({
        id: 'publish-mirror',
        label: '发布至镜像站',
        icon: <Globe size={14} />,
        onSelect: () => setMirrorModalPath(entry.path),
      })
    }

    if (volume.writable) {
      items.push(
        {
          id: 'rename',
          label: '重命名',
          icon: <Pencil size={14} />,
          dividerBefore: true,
          onSelect: () => {
            setMoveError(null)
            setMoveOverwrite(false)
            setMoveTargetInput(entry.name)
            setMoveModal({ mode: 'rename', entry })
          },
        },
        {
          id: 'move',
          label: '移动到…',
          icon: <MoveRight size={14} />,
          onSelect: () => {
            setMoveError(null)
            setMoveOverwrite(false)
            setMoveTargetInput(entry.path)
            setMoveModal({ mode: 'move', entry })
          },
        },
        {
          id: 'copy',
          label: '复制到…',
          icon: <Copy size={14} />,
          onSelect: () => {
            setMoveError(null)
            setMoveOverwrite(false)
            setMoveTargetInput(entry.path)
            setMoveModal({ mode: 'copy', entry })
          },
        },
        {
          id: 'delete',
          label: '删除',
          icon: <Trash2 size={14} />,
          danger: true,
          dividerBefore: true,
          onSelect: () => {
            setDeleteError(null)
            setDeleteTarget(entry)
          },
        },
      )
    }

    return items
  }

  function handleContextMenu(event: ReactMouseEvent, entry: StorageEntry) {
    event.preventDefault()
    setContextMenu({ entry, x: event.clientX, y: event.clientY })
  }

  function toggleSort(field: SortField) {
    if (sortField === field) {
      setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'))
    } else {
      setSortField(field)
      setSortDir(field === 'name' ? 'asc' : 'desc')
    }
  }

  const sortIndicator = (field: SortField) => {
    if (sortField !== field) return null
    return sortDir === 'asc' ? <ArrowUp size={12} aria-hidden="true" /> : <ArrowDown size={12} aria-hidden="true" />
  }

  return (
    <div
      className="storage-explorer"
      onDragEnter={handleDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={(event) => void handleDrop(event)}
    >
      {/* Bar 1: Unified 52px PageHeader */}
      <header className="storage-explorer-toolbar">
        <div className="storage-explorer-nav">
          {onOpenDrawer ? (
            <UIButton
              variant="ghost"
              size="icon-sm"
              className="module-context-toggle"
              aria-label="打开信息导航"
              onClick={onOpenDrawer}
            >
              <Menu size={16} aria-hidden="true" />
            </UIButton>
          ) : null}

          <nav className="storage-breadcrumbs" aria-label="目录路径">
            <button
              type="button"
              className={`storage-crumb-btn is-root${currentPath === '/' ? ' is-current' : ''}`}
              aria-current={currentPath === '/' ? 'location' : undefined}
              onClick={() => navigateTo('/')}
            >
              {volume.kind === 'allocated_home' ? (
                <Home size={15} aria-hidden="true" />
              ) : (
                <HardDrive size={15} aria-hidden="true" />
              )}
              <span>{volume.name}</span>
            </button>
            {breadcrumbs.map((crumb, idx) => {
              const isCurrent = idx === breadcrumbs.length - 1
              return (
                <span key={crumb.path} style={{ display: 'inline-flex', alignItems: 'center', gap: 2 }}>
                  <ChevronRight size={14} className="storage-crumb-sep" aria-hidden="true" />
                  <button
                    type="button"
                    className={`storage-crumb-btn${isCurrent ? ' is-current' : ''}`}
                    aria-current={isCurrent ? 'location' : undefined}
                    onClick={() => navigateTo(crumb.path)}
                  >
                    <span>{crumb.label}</span>
                  </button>
                </span>
              )
            })}
          </nav>

          {!volume.writable ? (
            <Tooltip content="你对该空间仅具有只读访问权限，可在线预览和下载文件">
              <Badge variant="secondary">
                <Lock size={11} aria-hidden="true" />只读
              </Badge>
            </Tooltip>
          ) : null}

          {listing?.parentSkillBinding ? (
            <Tooltip content="点击复制云端技能调用指令；直接修改此目录内文件将实时生效">
              <button
                type="button"
                className="storage-skill-banner-btn"
                onClick={() => {
                  const slug = listing.parentSkillBinding!.slug
                  void copyTextToClipboard(`$${slug}`).then((ok) => ok && toast.success(`已复制 $${slug}`))
                }}
              >
                <Sparkles size={12} aria-hidden="true" />
                <span>${listing.parentSkillBinding.slug}</span>
                <Copy size={11} aria-hidden="true" />
              </button>
            </Tooltip>
          ) : null}
        </div>

        <div className="storage-explorer-controls">
          <Tooltip content="查看 WebDAV 挂载地址与命令行连接方式">
            <UIButton size="sm" variant="ghost" onClick={() => setWebdavOpen(true)}>
              <Link2 size={14} aria-hidden="true" />挂载与访问
            </UIButton>
          </Tooltip>

          <Tooltip content="刷新当前目录">
            <UIButton
              size="icon-sm"
              variant="ghost"
              aria-label="刷新目录"
              disabled={loading}
              onClick={() => setRevision((r) => r + 1)}
            >
              <RefreshCw size={14} className={loading ? 'storage-spin' : undefined} aria-hidden="true" />
            </UIButton>
          </Tooltip>

          {onOpenStorageAdmin ? (
            <Tooltip content="存储设备、备份策略与镜像站设置">
              <UIButton
                size="icon-sm"
                variant="ghost"
                aria-label="存储设置"
                onClick={() => onOpenStorageAdmin('volumes')}
              >
                <SlidersHorizontal size={14} aria-hidden="true" />
              </UIButton>
            </Tooltip>
          ) : null}

          {volume.writable ? (
            <>
              <UIButton
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={() => {
                  setFolderError(null)
                  setNewFolderName('')
                  setCreateFolderOpen(true)
                }}
              >
                <FolderPlus size={14} aria-hidden="true" />新建文件夹
              </UIButton>
              <Tooltip content="上传整个文件夹（自动保留子目录结构）">
                <UIButton
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  aria-label="上传文件夹"
                  onClick={() => folderInputRef.current?.click()}
                >
                  <CloudUpload size={14} aria-hidden="true" />传文件夹
                </UIButton>
              </Tooltip>
              <UIButton
                size="sm"
                variant="default"
                disabled={busy}
                onClick={() => fileInputRef.current?.click()}
              >
                <Upload size={14} aria-hidden="true" />上传文件
              </UIButton>
            </>
          ) : null}
        </div>
      </header>

      {/* Bar 2: Unified 44px CommandBar */}
      <div className="storage-explorer-commandbar">
        <div className="storage-explorer-commandbar-left">
          <SearchInput
            ariaLabel="筛选当前目录文件"
            placeholder="筛选文件名…"
            className="w-56 max-w-full"
            value={searchQuery}
            onChange={setSearchQuery}
            onClear={() => setSearchQuery('')}
          />
        </div>
        <div className="storage-explorer-commandbar-right">
          <Tabs
            className="w-fit"
            value={viewMode}
            onValueChange={(next) => setViewMode(next as 'list' | 'grid')}
          >
            <TabsList className="w-fit" size="sm" aria-label="视图模式">
              <TabsTrigger value="list" aria-label="列表视图">
                <List size={13} aria-hidden="true" />
                <span>列表</span>
              </TabsTrigger>
              <TabsTrigger value="grid" aria-label="网格视图">
                <LayoutGrid size={13} aria-hidden="true" />
                <span>网格</span>
              </TabsTrigger>
            </TabsList>
          </Tabs>
        </div>
      </div>

      {error ? (
        <div className="storage-explorer-feedback">
          <Notice tone="error">
            <span>{error}</span>
            <Button size="sm" variant="quiet" onClick={() => setRevision((r) => r + 1)}>重试加载</Button>
          </Notice>
        </div>
      ) : null}

      {/* Main Split Body: File Canvas + Preview/Editor Pane */}
      <div className="storage-explorer-body">
        <section className="storage-explorer-canvas" aria-label={`${volume.name} 文件列表`}>
          {!loading && visibleEntries.length === 0 ? (
            <div className="storage-empty-state">
              <div className="storage-empty-card">
                <span className="storage-empty-icon">
                  <Folder size={24} strokeWidth={1.5} aria-hidden="true" />
                </span>
                <h2>{searchQuery.trim() ? '没有匹配的文件' : '此文件夹为空'}</h2>
                <p>
                  {searchQuery.trim()
                    ? '尝试更改筛选关键词，或清空搜索查看全部内容。'
                    : volume.writable
                      ? '拖入文件或文件夹即可上传，也支持通过 WebDAV 挂载访问。'
                      : '此空间当前没有文件。'}
                </p>
                {volume.writable && !searchQuery.trim() ? (
                  <div className="storage-empty-actions">
                    <UIButton size="sm" variant="outline" onClick={() => fileInputRef.current?.click()}>
                      <Upload size={14} aria-hidden="true" />上传文件
                    </UIButton>
                    <UIButton
                      size="sm"
                      variant="outline"
                      onClick={() => {
                        setFolderError(null)
                        setNewFolderName('')
                        setCreateFolderOpen(true)
                      }}
                    >
                      <FolderPlus size={14} aria-hidden="true" />新建文件夹
                    </UIButton>
                  </div>
                ) : null}
              </div>
            </div>
          ) : viewMode === 'list' ? (
            <>
              <div className="storage-list-header">
                <button type="button" onClick={() => toggleSort('name')}>名称 {sortIndicator('name')}</button>
                <button type="button" onClick={() => toggleSort('size')}>大小 {sortIndicator('size')}</button>
                <button type="button" className="storage-col-mtime" onClick={() => toggleSort('mtime')}>修改时间 {sortIndicator('mtime')}</button>
                <span className="storage-col-replica">副本状态</span>
                <span style={{ textAlign: 'right' }}>操作</span>
              </div>
              <div className="storage-list-rows" role="list">
                {visibleEntries.map((entry) => {
                  const visual = entryVisual(entry)
                  const isSelected = selectedEntry?.path === entry.path
                  const mountImplName = entry.mountImplId ? implById.get(entry.mountImplId)?.name : undefined
                  return (
                    <div
                      key={entry.path}
                      role="listitem"
                      className={`storage-list-row${isSelected ? ' is-selected' : ''}`}
                      onContextMenu={(event) => handleContextMenu(event, entry)}
                    >
                      <button
                        type="button"
                        className="storage-entry-main"
                        onClick={() => openEntry(entry)}
                      >
                        <span className={`storage-entry-icon ${visual.className}`}>{visual.icon}</span>
                        <span className="storage-entry-name-wrap">
                          <span className="storage-entry-name">{entry.name}</span>
                          <span className="storage-entry-badges">
                            {entry.isMountPoint ? (
                              <Tooltip content={mountImplName ? `子目录挂载点：映射自「${mountImplName}」` : '外部存储子目录挂载点'}>
                                <span className="storage-pill is-accent">挂载点</span>
                              </Tooltip>
                            ) : null}
                            {entry.skillBinding ? (
                              <Tooltip content={`已注册为云端技能「${entry.skillBinding.name}」`}>
                                <span className="storage-pill is-skill">${entry.skillBinding.slug}</span>
                              </Tooltip>
                            ) : null}
                          </span>
                        </span>
                      </button>

                      <span className="storage-cell-size">{entry.isDir ? '—' : formatBytes(entry.size)}</span>
                      <span className="storage-cell-mtime storage-col-mtime">{time(entry.mtime)}</span>
                      <span className="storage-cell-replica storage-col-replica">
                        {entry.isDir ? <span className="storage-cell-size">—</span> : <ReplicaBadge summary={entry.replicaSummary} />}
                      </span>
                      <div className="storage-row-actions">
                        {!entry.isDir ? (
                          <Tooltip content="下载文件">
                            <Button
                              size="sm"
                              variant="quiet"
                              className="icon-button"
                              aria-label={`下载 ${entry.name}`}
                              onClick={() => triggerDirectDownload(api.origin, volume.id, entry)}
                            >
                              <Download size={14} aria-hidden="true" />
                            </Button>
                          </Tooltip>
                        ) : null}
                        <ActionMenu
                          label={`${entry.name} 更多操作`}
                          items={buildEntryActions(entry)}
                        />
                      </div>
                    </div>
                  )
                })}
              </div>
            </>
          ) : (
            <div className="storage-grid" role="list">
              {visibleEntries.map((entry) => {
                const isSelected = selectedEntry?.path === entry.path
                return (
                  <article
                    key={entry.path}
                    role="listitem"
                    className={`storage-grid-card${isSelected ? ' is-selected' : ''}`}
                    onContextMenu={(event) => handleContextMenu(event, entry)}
                  >
                    <button type="button" className="storage-grid-open" onClick={() => openEntry(entry)}>
                      <div className="storage-grid-thumb">
                        <GridThumbnail entry={entry} origin={api.origin} volumeId={volume.id} />
                      </div>
                      <div className="storage-grid-meta">
                        <span className="storage-grid-title">{entry.name}</span>
                        <div className="storage-grid-sub">
                          <span>{entry.isDir ? '文件夹' : formatBytes(entry.size)}</span>
                          {entry.skillBinding ? (
                            <span className="storage-pill is-skill">${entry.skillBinding.slug}</span>
                          ) : entry.isMountPoint ? (
                            <span className="storage-pill is-accent">挂载点</span>
                          ) : !entry.isDir && entry.replicaSummary ? (
                            <ReplicaBadge summary={entry.replicaSummary} />
                          ) : null}
                        </div>
                      </div>
                    </button>
                    <div className="storage-grid-menu">
                      <ActionMenu label={`${entry.name} 更多操作`} items={buildEntryActions(entry)} />
                    </div>
                  </article>
                )
              })}
            </div>
          )}
        </section>

        {/* Inline Preview & Online Editor Split Pane */}
        {selectedEntry && !selectedEntry.isDir ? (
          <aside
            className={`storage-preview-pane${previewExpanded ? ' is-expanded' : ''}`}
            aria-label={`预览 ${selectedEntry.name}`}
          >
            <header className="storage-preview-header">
              <div className="storage-preview-title-wrap">
                <span className={`storage-entry-icon ${entryVisual(selectedEntry).className}`}>
                  {entryVisual(selectedEntry).icon}
                </span>
                <div className="storage-preview-title-text">
                  <strong>{selectedEntry.name}</strong>
                  <span>
                    {formatBytes(selectedEntry.size)}
                    {selectedEntry.mediaType ? ` · ${selectedEntry.mediaType}` : ''}
                    {` · 更新于 ${time(selectedEntry.mtime)}`}
                  </span>
                </div>
              </div>
              <div className="storage-preview-actions">
                <Tooltip content="复制 @ 引用路径">
                  <Button
                    size="sm"
                    variant="quiet"
                    className="icon-button"
                    aria-label="复制 @ 引用路径"
                    onClick={() => {
                      const refText = buildDriveReferenceText(volume.name, selectedEntry.path)
                      void copyTextToClipboard(refText).then((ok) => ok && toast.success(`已复制引用：${refText}`))
                    }}
                  >
                    <AtSign size={14} aria-hidden="true" />
                  </Button>
                </Tooltip>
                <Tooltip content="下载文件">
                  <Button
                    size="sm"
                    variant="quiet"
                    className="icon-button"
                    aria-label={`下载 ${selectedEntry.name}`}
                    onClick={() => triggerDirectDownload(api.origin, volume.id, selectedEntry)}
                  >
                    <Download size={14} aria-hidden="true" />
                  </Button>
                </Tooltip>
                <Tooltip content={previewExpanded ? '退出全宽预览' : '全宽展开预览'}>
                  <Button
                    size="sm"
                    variant="quiet"
                    className="icon-button"
                    aria-label={previewExpanded ? '退出全宽预览' : '全宽展开预览'}
                    onClick={() => setPreviewExpanded((e) => !e)}
                  >
                    {previewExpanded ? <Minimize2 size={14} aria-hidden="true" /> : <Maximize2 size={14} aria-hidden="true" />}
                  </Button>
                </Tooltip>
                <Tooltip content="关闭预览面板">
                  <Button
                    size="sm"
                    variant="quiet"
                    className="icon-button"
                    aria-label="关闭预览"
                    onClick={closePreview}
                  >
                    <X size={15} aria-hidden="true" />
                  </Button>
                </Tooltip>
              </div>
            </header>

            <div className="storage-preview-body">
              {selectedEntry.editableText ? (
                <>
                  {textConflict ? (
                    <Notice tone="warning">
                      <span>文件已在别处被修改，请重新加载最新内容后再保存。</span>
                      <Button size="sm" variant="quiet" onClick={() => setPendingGuard({ kind: 'reload-text' })}>
                        重新加载
                      </Button>
                    </Notice>
                  ) : null}
                  {textError && !textConflict ? (
                    <Notice tone="error">
                      <span>{textError}</span>
                      <Button size="sm" variant="quiet" onClick={() => setTextReloadNonce((n) => n + 1)}>
                        重试读取
                      </Button>
                    </Notice>
                  ) : null}
                  {textLoading ? (
                    <p className="rail-hint" role="status">正在读取文件内容…</p>
                  ) : !textError || textConflict ? (
                    <div className="storage-preview-editor-wrap">
                      <ContentEditor
                        format={editorFormatForEntry(selectedEntry)}
                        aria-label={`编辑文件 ${selectedEntry.name}`}
                        value={textContent}
                        readOnly={!volume.writable}
                        disabled={savingText}
                        resourceKey={`${api.identityKey}:storage:${volume.id}:${selectedEntry.path}:${textReloadNonce}`}
                        onChange={(val) => {
                          setTextContent(val)
                          setTextError(null)
                        }}
                        onSave={() => void handleSaveText()}
                      />
                    </div>
                  ) : null}
                </>
              ) : selectedEntry.previewKind === 'image' ? (
                <div className="storage-preview-image-stage">
                  <ImageViewer
                    src={storageContentUrl(api.origin, volume.id, selectedEntry.path, true)}
                    alt={selectedEntry.name}
                  />
                </div>
              ) : selectedEntry.previewKind === 'pdf' ? (
                <iframe
                  className="storage-pdf-frame"
                  src={storageContentUrl(api.origin, volume.id, selectedEntry.path, true)}
                  aria-label={`预览 PDF 文件 ${selectedEntry.name}`}
                />
              ) : selectedEntry.previewKind === 'video' ? (
                <video
                  key={selectedEntry.path}
                  className="storage-media-video"
                  controls
                  preload="metadata"
                  src={storageContentUrl(api.origin, volume.id, selectedEntry.path, true)}
                />
              ) : selectedEntry.previewKind === 'audio' ? (
                <div className="storage-media-audio-card">
                  <span className="storage-empty-icon">
                    <Music size={24} aria-hidden="true" />
                  </span>
                  <strong>{selectedEntry.name}</strong>
                  <audio
                    key={selectedEntry.path}
                    className="storage-media-audio"
                    controls
                    preload="metadata"
                    src={storageContentUrl(api.origin, volume.id, selectedEntry.path, true)}
                  />
                </div>
              ) : (
                <div className="storage-binary-card">
                  <span className="storage-empty-icon">
                    {entryVisual(selectedEntry).icon}
                  </span>
                  <h3>{selectedEntry.name}</h3>
                  <div className="storage-binary-meta">
                    <span>大小：{formatBytes(selectedEntry.size)}</span>
                    {selectedEntry.mediaType ? <span>类型：{selectedEntry.mediaType}</span> : null}
                    <span>修改于：{time(selectedEntry.mtime)}</span>
                  </div>
                  {selectedEntry.replicaSummary ? <ReplicaBadge summary={selectedEntry.replicaSummary} /> : null}
                  <p className="storage-card-subtitle">该文件格式暂不支持网页直接预览，请下载到本地打开。</p>
                  <Button
                    variant="primary"
                    onClick={() => triggerDirectDownload(api.origin, volume.id, selectedEntry)}
                  >
                    <Download size={15} aria-hidden="true" />下载文件
                  </Button>
                </div>
              )}
            </div>

            {selectedEntry.editableText ? (
              <footer className="storage-preview-footer">
                <span>
                  {textDirty ? (
                    <>
                      <span className="storage-dirty-dot" aria-hidden="true" />有未保存修改
                    </>
                  ) : volume.writable ? (
                    '已同步 · 支持 Ctrl/Cmd+S 快速保存'
                  ) : (
                    '只读预览模式'
                  )}
                </span>
                <div className="storage-card-actions">
                  {selectedEntry.replicaSummary ? <ReplicaBadge summary={selectedEntry.replicaSummary} /> : null}
                  {volume.writable ? (
                    <Button
                      size="sm"
                      variant="primary"
                      disabled={savingText || !textDirty || textLoading}
                      onClick={() => void handleSaveText()}
                    >
                      <Save size={14} aria-hidden="true" />{savingText ? '保存中…' : '保存更改'}
                    </Button>
                  ) : null}
                </div>
              </footer>
            ) : (
              <footer className="storage-preview-footer">
                <span className="mono">{selectedEntry.path}</span>
                <div className="storage-card-actions">
                  {selectedEntry.replicaSummary ? <ReplicaBadge summary={selectedEntry.replicaSummary} /> : null}
                  <a
                    className="button button-sm button-quiet"
                    href={storageContentUrl(api.origin, volume.id, selectedEntry.path, true)}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    <ExternalLink size={13} aria-hidden="true" />新标签页打开
                  </a>
                </div>
              </footer>
            )}
          </aside>
        ) : null}
      </div>

      {/* Full-Canvas Drag & Drop Overlay */}
      {dragActive ? (
        <div className="storage-drop-overlay" aria-live="polite">
          <div className="storage-drop-card">
            <CloudUpload size={32} aria-hidden="true" />
            <strong>松开鼠标即可上传到「{currentPath === '/' ? volume.name : currentPath}」</strong>
            <span>支持多文件与整个文件夹直接拖入，大文件流式分片传输不卡顿</span>
          </div>
        </div>
      ) : null}

      {/* Floating Upload Queue Card */}
      <UploadQueueTray items={uploadItems} queue={uploadQueue} />

      {/* Hidden File & Folder Inputs */}
      <input
        ref={fileInputRef}
        type="file"
        multiple
        className="sr-only"
        aria-label="选择上传文件"
        tabIndex={-1}
        onChange={handleFileInputChange}
      />
      <input
        ref={folderInputRef}
        type="file"
        multiple
        className="sr-only"
        aria-label="选择上传文件夹"
        tabIndex={-1}
        {...DIRECTORY_INPUT_ATTRS}
        onChange={handleFileInputChange}
      />

      {/* Right-Click Context Menu */}
      {contextMenu ? (
        <ContextMenuPortal
          menu={contextMenu}
          items={buildEntryActions(contextMenu.entry)}
          onClose={() => setContextMenu(null)}
        />
      ) : null}

      {/* Create Folder Modal */}
      {createFolderOpen ? (
        <Modal
          title="新建文件夹"
          preventClose={busy}
          close={() => { if (!busy) setCreateFolderOpen(false) }}
        >
          <form className="dialog-body storage-modal-form" onSubmit={(e) => void handleCreateFolder(e)}>
            {folderError ? <Notice tone="error">{folderError}</Notice> : null}
            <FormField label="文件夹名称" htmlFor={`${formId}-folder-name`} required hint={`将创建于 ${currentPath}`}>
              <input
                id={`${formId}-folder-name`}
                autoFocus
                disabled={busy}
                placeholder="例如：设计稿 / 归档资料"
                value={newFolderName}
                onChange={(e) => { setNewFolderName(e.target.value); setFolderError(null) }}
              />
            </FormField>
            <div className="dialog-actions">
              <Button variant="quiet" disabled={busy} onClick={() => setCreateFolderOpen(false)}>取消</Button>
              <Button type="submit" variant="primary" disabled={busy || !newFolderName.trim()}>
                {busy ? '创建中…' : '创建文件夹'}
              </Button>
            </div>
          </form>
        </Modal>
      ) : null}

      {/* Rename / Move / Copy Modal */}
      {moveModal ? (
        <Modal
          title={
            moveModal.mode === 'rename'
              ? `重命名 · ${moveModal.entry.name}`
              : moveModal.mode === 'copy'
                ? `复制到… · ${moveModal.entry.name}`
                : `移动到… · ${moveModal.entry.name}`
          }
          preventClose={busy}
          close={() => { if (!busy) setMoveModal(null) }}
        >
          <form className="dialog-body storage-modal-form" onSubmit={(e) => void handleMoveSubmit(e)}>
            {moveError ? <Notice tone="error">{moveError}</Notice> : null}
            <FormField
              label={moveModal.mode === 'rename' ? '新名称' : '目标完整路径'}
              htmlFor={`${formId}-move-target`}
              required
              hint={moveModal.mode === 'rename' ? undefined : '例如：/归档/新文件名.md'}
            >
              <input
                id={`${formId}-move-target`}
                className={moveModal.mode === 'rename' ? undefined : 'mono'}
                autoFocus
                disabled={busy}
                value={moveTargetInput}
                onChange={(e) => { setMoveTargetInput(e.target.value); setMoveError(null) }}
              />
            </FormField>
            {moveModal.mode !== 'rename' ? (
              <CheckboxControl
                checked={moveOverwrite}
                disabled={busy}
                onChange={(e) => setMoveOverwrite(e.target.checked)}
              >
                若目标路径已存在同名文件，允许覆盖
              </CheckboxControl>
            ) : null}
            <div className="dialog-actions">
              <Button variant="quiet" disabled={busy} onClick={() => setMoveModal(null)}>取消</Button>
              <Button type="submit" variant="primary" disabled={busy || !moveTargetInput.trim()}>
                {busy ? '处理中…' : moveModal.mode === 'rename' ? '确认重命名' : moveModal.mode === 'copy' ? '确认复制' : '确认移动'}
              </Button>
            </div>
          </form>
        </Modal>
      ) : null}

      {/* Delete Confirmation */}
      <ConfirmDialog
        open={Boolean(deleteTarget)}
        title={deleteTarget?.isDir ? '删除文件夹？' : '删除文件？'}
        description={
          deleteTarget
            ? deleteTarget.isDir
              ? `将删除文件夹「${deleteTarget.name}」及其中的所有子文件和子目录，此操作无法撤销。`
              : `将删除文件「${deleteTarget.name}」，此操作无法撤销。`
            : undefined
        }
        confirmLabel="确认删除"
        busyLabel="删除中…"
        variant="danger"
        busy={busy}
        error={deleteError}
        onCancel={() => { if (!busy) setDeleteTarget(null) }}
        onConfirm={handleConfirmDelete}
      />

      {/* Unsaved Text Editor Guard */}
      <DiscardConfirmDialog
        open={Boolean(pendingGuard)}
        title="放弃当前未保存的修改？"
        description="你在右侧编辑器中的修改尚未保存，离开后这些改动将会丢失。"
        cancelLabel="继续编辑"
        confirmLabel="放弃修改"
        onCancel={() => setPendingGuard(null)}
        onConfirm={() => { if (pendingGuard) executeGuard(pendingGuard) }}
      />

      {/* WebDAV Connection Popover Modal */}
      {webdavOpen ? (
        <WebDavMountModal
          origin={api.origin}
          volume={volume}
          onClose={() => setWebdavOpen(false)}
        />
      ) : null}

      {/* Register Folder as Cloud $skill Modal */}
      {skillModalTarget ? (
        <RegisterDriveSkillModal
          api={api}
          volume={volume}
          folderPath={skillModalTarget.path}
          folderName={skillModalTarget.name}
          projects={projects}
          onClose={() => setSkillModalTarget(null)}
          onRegistered={() => {
            setSkillModalTarget(null)
            setRevision((r) => r + 1)
            onCloudSkillsChanged?.()
          }}
        />
      ) : null}

      {/* Quick Publish Folder to Mirror Station Modal */}
      {mirrorModalPath ? (
        <StorageMirrorModal
          api={api}
          volumes={volumes}
          initialVolumeId={volume.id}
          initialBasePath={mirrorModalPath}
          onClose={() => setMirrorModalPath(null)}
          onSaved={() => {
            setMirrorModalPath(null)
            onOverviewChanged?.()
          }}
        />
      ) : null}
    </div>
  )
}
