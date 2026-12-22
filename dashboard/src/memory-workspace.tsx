import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import {
  Archive,
  ArrowDownLeft,
  ArrowUpRight,
  Bell,
  BookOpen,
  ChevronDown,
  ChevronRight,
  Database,
  Eye,
  File,
  FileCode2,
  FileText,
  FolderKanban,
  FolderOpen,
  GitBranch,
  Globe,
  HardDrive,
  History,
  Home,
  Inbox,
  Layers,
  Link2,
  ListTree,
  Lock,
  Menu,
  MessageSquare,
  Pencil,
  Pin,
  Plug,
  Plus,
  Radio,
  RefreshCw,
  RotateCcw,
  Save,
  Search,
  Table2,
  Trash2,
  Undo2,
  X,
  Zap,
} from 'lucide-react'
import { ApiError } from './api'
import type { PlatformApi } from './api'
import { DataTableView } from './data-table-view'
import { InformationFilesPanel } from './information-files-panel'
import {
  applyMessageSelectionToUrl,
  batchRunStatusLabels,
  parseMessageSelectionFromSearch,
} from './message-contract'
import type {
  EventSource,
  MessageBatchRun,
  MessageChannel,
  MessageRoute,
  MessageScope,
  MessageSelection,
} from './message-contract'
import { ProviderIcon, StatusDot, channelStatusDotTitle, channelVisualTone } from './messages-icons'
import { MessagesView } from './messages-view'
import type { MessagesTreeSnapshot } from './messages-view'
import type { StorageOverview, StorageVolume } from './storage-contract'
import { StorageExplorerView } from './storage-explorer-view'
import type { StorageManagementTab } from './storage-helpers'
import { StorageManagementView } from './storage-management-view'
import { StorageVolumeModal } from './storage-modals'
import { StorageUploadQueue } from './storage-upload-queue'
import { CreateTableModal } from './table-column-modal'
import type { TableScope, TableSummary } from './table-contract'
import type {
  MemoryItemDetail,
  MemoryItemSummary,
  MemoryLinkKind,
  MemoryLinkRef,
  MemoryListInput,
  MemoryNodeRef,
  MemoryRelatedHit,
  MemoryRevision,
  MemoryScope,
  MemoryScopeInfo,
  MemorySearchHit,
  MemorySearchInput,
  MemorySourceKind,
  MemorySourceRef,
  MemoryStatus,
  MemoryTreeNode,
} from './memory-contract'
import {
  appendReferenceLink,
  buildParentOptions,
  getMemoryAncestors,
  memoryReferenceUri,
  mergeRelatedHits,
  parseMemoryAliases,
  partitionMemoryTree,
  preprocessMemoryWikilinks,
  stripLeadingMatchingH1,
} from './memory-tree-helpers'
import { MessageMarkdown } from './message-markdown'
import { NavTree, NavTreeItem } from './nav-tree'
import { RailSearch, SectionRail } from './section-rail'
import type { DeviceProfile } from './device-resource-contract'
import type { Machine, Project, ProjectDetail, ResidentAgent, ResourceActivityData, Session, SessionEvent } from './types'
import { Button, ConfirmDialog, DiscardConfirmDialog, Modal, Notice, time, Tooltip } from './ui'
import { CheckboxControl, FormField } from './form-controls'
import { SelectControl } from './select-control'
import type { ChoiceOption } from './select-control'
import { EnsureToastProvider, useToast } from './toast'
import { errorMessage } from './use-platform'
import { ContentEditor } from './content-editor'
import './memory-workspace.css'

export type MemoryFocusTarget = {
  nonce: number
  scope: MemoryScope
  projectId?: string
  libraryId?: string
}

export type TableFocusTarget = {
  nonce: number
  tableId: string
}

export type DriveFocusTarget = {
  nonce: number
  volumeId?: string
  tab?: StorageManagementTab
}

type MemorySelection =
  | { kind: 'scope'; scope: MemoryScope; projectId?: string; libraryId?: string }
  | { kind: 'archived' }

type Selection =
  | MemorySelection
  | { kind: 'tables'; scope: TableScope; projectId?: string; tableId?: string }
  | ({ kind: 'messages' } & MessageSelection)
  | { kind: 'files'; projectId?: string }
  | { kind: 'storage-volume'; volumeId: string }
  | { kind: 'storage-admin'; tab?: StorageManagementTab }

type EditorDraft = {
  title: string
  summary: string
  tags: string
  aliases: string
  parentId: string
  pinned: boolean
  content: string
}
type PendingSwitch =
  | { kind: 'view'; selection: Selection }
  | { kind: 'select'; id: string; syncScope?: boolean }
  | { kind: 'reload' }

type Props = {
  api: PlatformApi
  active: boolean
  enableUnifiedDrive?: boolean
  machines?: readonly Machine[]
  residentAgents?: readonly ResidentAgent[]
  devices?: readonly DeviceProfile[]
  onDirtyChange?: (dirty: boolean) => void
  sessions?: Session[]
  projects?: Project[]
  projectDetails?: Readonly<Record<string, ProjectDetail>>
  currentUserId?: string
  events?: Readonly<Record<string, SessionEvent[]>>
  focusTarget?: MemoryFocusTarget | null
  tableFocusTarget?: TableFocusTarget | null
  driveFocusTarget?: DriveFocusTarget | null
  onOpenSession?: (sessionId: string) => void
  onOpenResource?: (item: ResourceActivityData) => void
  onLibrariesChanged?: () => void
  onTablesChanged?: () => void
  onCloudSkillsChanged?: () => void
}

const emptyDraft: EditorDraft = { title: '', summary: '', tags: '', aliases: '', parentId: '', pinned: false, content: '' }
const statusLabels: Record<MemoryStatus, string> = { active: '生效', archived: '已归档' }
const matchedLabels: Record<string, string> = { bm25: '全文', title: '标题', alias: '别名', tag: '标签', substring: '字面匹配' }
const linkKindLabels: Record<MemoryLinkKind, string> = {
  memory: '记忆',
  table: '表格',
  file: '文件',
  drive_file: '云盘',
  script: '脚本',
  script_run: '运行',
  session: '会话',
}
const sourceKindLabels: Record<MemorySourceKind, string> = {
  code: '代码',
  doc: '文档',
  url: '链接',
  session: '会话',
  table: '表格',
  other: '其他',
}
const sourceKindOrder: MemorySourceKind[] = ['code', 'doc', 'url', 'session', 'table', 'other']

function MemoryLinkKindIcon({ kind }: { kind: MemoryLinkKind }) {
  if (kind === 'table') return <Table2 size={13} aria-hidden="true" />
  if (kind === 'memory') return <BookOpen size={13} aria-hidden="true" />
  if (kind === 'drive_file') return <HardDrive size={13} aria-hidden="true" />
  if (kind === 'script' || kind === 'script_run') return <FileCode2 size={13} aria-hidden="true" />
  if (kind === 'session') return <MessageSquare size={13} aria-hidden="true" />
  return <FileText size={13} aria-hidden="true" />
}

function isMemorySelection(selection: Selection): selection is MemorySelection {
  return selection.kind === 'scope' || selection.kind === 'archived'
}

function scopeKey(scope: MemoryScope, projectId?: string, libraryId?: string): string {
  if (scope === 'project') return `project:${projectId ?? ''}`
  if (scope === 'library') return `library:${libraryId ?? ''}`
  return 'global'
}

function sameScope(
  left: { scope: MemoryScope; projectId?: string; libraryId?: string },
  right: { scope: MemoryScope; projectId?: string; libraryId?: string },
) {
  return left.scope === right.scope && (left.projectId ?? '') === (right.projectId ?? '') && (left.libraryId ?? '') === (right.libraryId ?? '')
}

function parseTags(value: string): string[] {
  return [...new Set(value.split(/[,，\s]+/).map((entry) => entry.trim().toLowerCase()).filter(Boolean))]
}
const parseAliases = parseMemoryAliases
function tagsText(tags: readonly string[]): string { return tags.join(', ') }
function aliasesText(aliases?: readonly string[]): string { return (aliases ?? []).join(', ') }
function draftOf(item: MemoryItemDetail): EditorDraft {
  return {
    title: item.title,
    summary: item.summary,
    tags: tagsText(item.tags),
    aliases: aliasesText(item.aliases),
    parentId: item.parentId ?? '',
    pinned: item.pinned,
    content: item.content,
  }
}
function filledDraft(draft: EditorDraft, initialParentId = ''): boolean {
  return Boolean(
    draft.title.trim() ||
    draft.summary.trim() ||
    draft.tags.trim() ||
    draft.aliases.trim() ||
    draft.content.trim() ||
    draft.pinned ||
    draft.parentId !== initialParentId,
  )
}
function matchedText(hit: MemorySearchHit): string { return hit.matchedBy.map((value) => matchedLabels[value] ?? value).join(' / ') }

function validateDraft(
  draft: EditorDraft,
  limits: { maxContentBytes: number } | null,
  options: { validateAliases?: boolean } = {},
) {
  const title = draft.title.trim()
  const summary = draft.summary.trim()
  if (!title) throw new Error('请填写记忆标题。')
  if (Array.from(title).length > 160) throw new Error('标题不能超过 160 个字符。')
  if (!summary) throw new Error('请填写简介。')
  if (Array.from(summary).length > 240) throw new Error('简介不能超过 240 个字符。')
  const tags = parseTags(draft.tags)
  if (tags.length > 12) throw new Error('标签最多 12 个。')
  for (const tag of tags) if (Array.from(tag).length > 40) throw new Error(`标签「${tag}」不能超过 40 个字符。`)
  const aliases = parseAliases(draft.aliases)
  if (options.validateAliases !== false) {
    if (aliases.length > 16) throw new Error('检索别名最多 16 个。')
    for (const alias of aliases) if (Array.from(alias).length > 60) throw new Error(`别名「${alias}」不能超过 60 个字符。`)
  }
  const content = draft.content
  if (!content.trim()) throw new Error('请填写记忆正文。')
  if (content.includes('\u0000')) throw new Error('正文包含不支持的空字符。')
  if (limits && new TextEncoder().encode(content).length > limits.maxContentBytes) throw new Error(`正文不能超过 ${limits.maxContentBytes} 字节。`)
  return { title, summary, tags, aliases, content }
}

function listInput(selection: Selection, tag: string): MemoryListInput | null {
  if (selection.kind === 'archived') return { status: 'archived', ...(tag ? { tag } : {}) }
  if (selection.kind === 'scope') {
    return {
      scope: selection.scope,
      ...(selection.projectId ? { projectId: selection.projectId } : {}),
      ...(selection.libraryId ? { libraryId: selection.libraryId } : {}),
      status: 'active',
      ...(tag ? { tag } : {}),
    }
  }
  return null
}

function searchInput(selection: Selection, query: string, tag: string): MemorySearchInput | null {
  const shared = { query, limit: 20, expandLinks: 1, ...(tag ? { tags: [tag] } : {}) }
  if (selection.kind === 'scope') {
    if (selection.scope === 'library' && selection.libraryId) {
      return { ...shared, status: 'active', includeGlobal: false, libraryId: selection.libraryId }
    }
    return { ...shared, status: 'active', includeGlobal: selection.scope === 'global', ...(selection.projectId ? { projectId: selection.projectId } : {}) }
  }
  if (selection.kind === 'archived') return { ...shared, status: 'archived', includeGlobal: true, allProjects: true }
  return null
}

export function InformationWorkspace(props: Props) {
  return (
    <EnsureToastProvider>
      <InformationWorkspaceInner {...props} />
    </EnsureToastProvider>
  )
}

export const MemoryWorkspace = InformationWorkspace

function CreateMemoryDialog({
  api,
  writableScopes,
  initialScopeKey,
  initialParent,
  initialScopeItems,
  limits,
  sessionNonce,
  onClose,
  onCreated,
  onDirtyChange,
}: {
  api: PlatformApi
  writableScopes: readonly MemoryScopeInfo[]
  initialScopeKey: string
  initialParent?: { id: string; title: string } | null
  initialScopeItems?: readonly MemoryItemSummary[]
  limits: { maxContentBytes: number } | null
  sessionNonce: number
  onClose: () => void
  onCreated: (item: MemoryItemDetail) => void
  onDirtyChange: (dirty: boolean) => void
}) {
  const initialParentId = initialParent?.id ?? ''
  const [targetKey, setTargetKey] = useState(initialScopeKey)
  const [draft, setDraft] = useState<EditorDraft>(() => ({ ...emptyDraft, parentId: initialParentId }))
  const [scopeItems, setScopeItems] = useState<readonly MemoryItemSummary[]>(() => initialScopeItems ?? [])
  const [busy, setBusy] = useState(false)
  const [createError, setCreateError] = useState<string | null>(null)
  const [confirmDiscard, setConfirmDiscard] = useState(false)
  const formId = useId()
  const alive = useRef(true)
  const submitting = useRef(false)
  const identity = api.identityKey

  const dirty = filledDraft(draft, targetKey === initialScopeKey ? initialParentId : '')
  const targetScope = writableScopes.find((entry) => scopeKey(entry.scope, entry.projectId, entry.libraryId) === targetKey) ?? writableScopes[0]
  const scopeOptions: ChoiceOption<string>[] = writableScopes.map((entry) => ({
    value: scopeKey(entry.scope, entry.projectId, entry.libraryId),
    label: entry.name,
  }))
  const parentOptions = useMemo(
    () => buildParentOptions(scopeItems, undefined, targetKey === initialScopeKey && initialParent ? initialParent : undefined),
    [scopeItems, targetKey, initialScopeKey, initialParent],
  )
  const submitDisabled = busy || !targetScope || !draft.title.trim() || !draft.summary.trim() || !draft.content.trim()

  useEffect(() => {
    alive.current = true
    return () => { alive.current = false }
  }, [])

  useEffect(() => {
    if (targetKey === initialScopeKey) {
      setScopeItems(initialScopeItems ?? [])
      return
    }
    if (!targetScope) {
      setScopeItems([])
      return
    }
    const controller = new AbortController()
    void api.memoryItems({
      scope: targetScope.scope,
      ...(targetScope.projectId ? { projectId: targetScope.projectId } : {}),
      ...(targetScope.libraryId ? { libraryId: targetScope.libraryId } : {}),
      status: 'active',
      limit: 200,
    }, controller.signal)
      .then((res) => {
        if (!controller.signal.aborted && alive.current) setScopeItems(res.items)
      })
      .catch(() => {
        if (!controller.signal.aborted && alive.current) setScopeItems([])
      })
    return () => controller.abort()
  }, [api, targetKey, initialScopeKey, initialScopeItems, targetScope])

  useEffect(() => {
    onDirtyChange(dirty || busy)
    return () => onDirtyChange(false)
  }, [dirty, busy, onDirtyChange])

  function update(next: Partial<EditorDraft>) {
    setDraft((current) => ({ ...current, ...next }))
    setCreateError(null)
  }

  function requestClose() {
    if (busy || submitting.current) return
    if (confirmDiscard) { setConfirmDiscard(false); return }
    if (dirty) { setConfirmDiscard(true); return }
    onClose()
  }

  async function submit() {
    if (busy || submitting.current) return
    if (!targetScope) { setCreateError('当前没有可写入的分区。'); return }
    submitting.current = true
    setBusy(true)
    setCreateError(null)
    try {
      const values = validateDraft(draft, limits)
      const result = await api.createMemoryItem({
        scope: targetScope.scope,
        ...(targetScope.projectId ? { projectId: targetScope.projectId } : {}),
        ...(targetScope.libraryId ? { libraryId: targetScope.libraryId } : {}),
        ...(draft.parentId ? { parentId: draft.parentId } : {}),
        title: values.title,
        summary: values.summary,
        tags: values.tags,
        ...(values.aliases.length > 0 ? { aliases: values.aliases } : {}),
        content: values.content,
        status: 'active',
        pinned: draft.pinned,
      })
      if (!alive.current || api.identityKey !== identity) return
      onCreated(result.item)
    } catch (caught) {
      if (alive.current && api.identityKey === identity) setCreateError(errorMessage(caught))
    } finally {
      submitting.current = false
      if (alive.current && api.identityKey === identity) setBusy(false)
    }
  }

  return (
    <>
      <Modal title="新建记忆" wide className="memory-create-dialog" preventClose={busy} close={requestClose}>
        <form className="dialog-body memory-create-form" onSubmit={(event) => { event.preventDefault(); void submit() }}>
          {createError ? <Notice tone="error">{createError}</Notice> : null}
          <div className="memory-create-scope-row">
            <FormField label="目标分区" required>
              <SelectControl
                label="目标分区"
                value={targetScope ? scopeKey(targetScope.scope, targetScope.projectId, targetScope.libraryId) : ''}
                options={scopeOptions}
                onChange={(value) => {
                  setTargetKey(value)
                  setDraft((current) => ({ ...current, parentId: value === initialScopeKey ? initialParentId : '' }))
                  setCreateError(null)
                }}
                disabled={busy || !scopeOptions.length}
                placeholder="选择目标分区"
              />
            </FormField>
            <FormField label="所属父文档" hint="可选，挂载到已有文档下形成层级结构">
              <SelectControl
                label="所属父文档"
                value={draft.parentId}
                options={parentOptions}
                onChange={(value) => update({ parentId: value })}
                disabled={busy}
                placeholder="无（根文档）"
              />
            </FormField>
          </div>
          <FormField label="记忆标题" htmlFor={`${formId}-title`} required>
            <input
              id={`${formId}-title`}
              aria-label="记忆标题"
              autoFocus
              placeholder="给这条记忆起个标题"
              value={draft.title}
              onChange={(event) => update({ title: event.target.value })}
              disabled={busy}
            />
          </FormField>
          <FormField label="简介" htmlFor={`${formId}-summary`} required hint="一句话说明何时需要这条记忆">
            <input
              id={`${formId}-summary`}
              aria-label="简介"
              placeholder="一句话说明什么时候需要这条记忆"
              value={draft.summary}
              onChange={(event) => update({ summary: event.target.value })}
              disabled={busy}
            />
          </FormField>
          <div className="memory-create-options">
            <FormField label="标签" htmlFor={`${formId}-tags`} hint="可选，用逗号或空格分隔">
              <input
                id={`${formId}-tags`}
                aria-label="记忆标签"
                placeholder="例如：编码偏好、部署"
                value={draft.tags}
                onChange={(event) => update({ tags: event.target.value })}
                disabled={busy}
              />
            </FormField>
            <FormField label="检索别名" htmlFor={`${formId}-aliases`} hint="可选，用于提高 AI 与搜索的同义词召回率">
              <input
                id={`${formId}-aliases`}
                aria-label="检索别名"
                placeholder="例如：k3s, 动态集群, worker"
                value={draft.aliases}
                onChange={(event) => update({ aliases: event.target.value })}
                disabled={busy}
              />
            </FormField>
            <CheckboxControl
              checked={draft.pinned}
              onChange={(event) => update({ pinned: event.target.checked })}
              disabled={busy}
            >
              置顶显示
            </CheckboxControl>
          </div>
          <FormField
            label={<span id={`${formId}-body-label`}>记忆正文</span>}
            required
            action={<span className="memory-format-badge">Markdown</span>}
          >
            <ContentEditor
              format="markdown"
              aria-label="记忆正文"
              aria-labelledby={`${formId}-body-label`}
              value={draft.content}
              disabled={busy}
              resourceKey={`${identity}:memory:create:${sessionNonce}:${targetScope ? scopeKey(targetScope.scope, targetScope.projectId, targetScope.libraryId) : 'none'}`}
              onSave={() => { if (!submitDisabled) void submit() }}
              onChange={(content) => update({ content })}
            />
          </FormField>
          <div className="dialog-actions">
            <Button variant="quiet" disabled={busy} onClick={requestClose}>取消</Button>
            <Button type="submit" variant="primary" disabled={submitDisabled}>
              {busy ? '创建中…' : '创建记忆'}
            </Button>
          </div>
        </form>
      </Modal>
      <DiscardConfirmDialog
        open={confirmDiscard}
        title="放弃未保存的记忆草稿？"
        description="已填写的标题、简介、标签或正文将会丢失。"
        cancelLabel="继续编辑"
        confirmLabel="放弃草稿"
        onCancel={() => setConfirmDiscard(false)}
        onConfirm={() => { setConfirmDiscard(false); onClose() }}
      />
    </>
  )
}

function InformationWorkspaceInner({
  api,
  active,
  enableUnifiedDrive = false,
  machines = [],
  residentAgents,
  devices,
  onDirtyChange,
  sessions = [],
  projects = [],
  projectDetails,
  currentUserId,
  events = {},
  focusTarget,
  tableFocusTarget,
  driveFocusTarget,
  onOpenSession,
  onOpenResource,
  onLibrariesChanged,
  onTablesChanged,
  onCloudSkillsChanged,
}: Props) {
  const toast = useToast()
  const [scopes, setScopes] = useState<MemoryScopeInfo[]>([])
  const [limits, setLimits] = useState<{ maxContentBytes: number; maxItemsPerScope: number; maxTotalItems: number; maxHistoryPerItem: number; maxTokensPerUser: number } | null>(null)
  const [revision, setRevision] = useState(0)
  const [selection, setSelection] = useState<Selection>(() => {
    if (tableFocusTarget) return { kind: 'tables', scope: 'personal', tableId: tableFocusTarget.tableId }
    if (focusTarget) {
      return {
        kind: 'scope',
        scope: focusTarget.scope,
        ...(focusTarget.projectId ? { projectId: focusTarget.projectId } : {}),
        ...(focusTarget.libraryId ? { libraryId: focusTarget.libraryId } : {}),
      }
    }
    if (typeof window !== 'undefined') {
      const fromUrl = parseMessageSelectionFromSearch(window.location.search)
      if (fromUrl) return { kind: 'messages', ...fromUrl }
    }
    return { kind: 'scope', scope: 'global' }
  })
  const lastMemorySelectionRef = useRef<MemorySelection>({ kind: 'scope', scope: 'global' })
  if (isMemorySelection(selection)) lastMemorySelectionRef.current = selection

  const [items, setItems] = useState<MemoryItemSummary[]>([])
  const [hits, setHits] = useState<MemorySearchHit[]>([])
  const [relatedHits, setRelatedHits] = useState<MemoryRelatedHit[]>([])
  const [searchStats, setSearchStats] = useState<{ total: number; truncated: boolean } | null>(null)
  const [hasMoreItems, setHasMoreItems] = useState(false)
  const [loadingMore, setLoadingMore] = useState(false)
  const [query, setQuery] = useState('')
  const [debouncedQuery, setDebouncedQuery] = useState('')
  const [tag, setTag] = useState('')
  const [listLoading, setListLoading] = useState(false)
  const [treeExpandedOverrides, setTreeExpandedOverrides] = useState<Record<string, boolean>>({})
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [detail, setDetail] = useState<MemoryItemDetail | null>(null)
  const [draft, setDraft] = useState<EditorDraft>(emptyDraft)
  const [draftVersion, setDraftVersion] = useState<number | null>(null)
  const [dirty, setDirty] = useState(false)
  const [detailLoading, setDetailLoading] = useState(false)
  const [detailFetch, setDetailFetch] = useState<{ id: string; nonce: number; syncScope?: boolean } | null>(null)
  const [editorMode, setEditorMode] = useState<'edit' | 'preview'>('edit')
  const [insertRefOpen, setInsertRefOpen] = useState(false)
  const [insertRefFilter, setInsertRefFilter] = useState('')
  const [sourcesOpen, setSourcesOpen] = useState(false)
  const [sourcesLoading, setSourcesLoading] = useState(false)
  const [sourcesLoadedId, setSourcesLoadedId] = useState<string | null>(null)
  const [draftSources, setDraftSources] = useState<MemorySourceRef[]>([])
  const [sourcesTouched, setSourcesTouched] = useState(false)
  const [conflict, setConflict] = useState(false)
  const [busy, setBusy] = useState(false)
  const [filesDirty, setFilesDirty] = useState(false)
  const [filesBusy, setFilesBusy] = useState(false)
  const [railCollapsed, setRailCollapsed] = useState(false)
  const [scopeFilter, setScopeFilter] = useState('')
  const [memoriesGroupOpen, setMemoriesGroupOpen] = useState(true)
  const [projectsOpen, setProjectsOpen] = useState(true)
  const [librariesOpen, setLibrariesOpen] = useState(true)
  const [tablesGroupOpen, setTablesGroupOpen] = useState(true)
  const [personalTablesOpen, setPersonalTablesOpen] = useState(true)
  const [projectTablesOpen, setProjectTablesOpen] = useState(true)
  const [openTableProjects, setOpenTableProjects] = useState<Record<string, boolean>>({})
  const [personalTables, setPersonalTables] = useState<TableSummary[]>([])
  const [projectTablesByProject, setProjectTablesByProject] = useState<Record<string, TableSummary[]>>({})
  const [tablesRevision, setTablesRevision] = useState(0)
  const [createTableTarget, setCreateTableTarget] = useState<{ scope: TableScope; projectId?: string; label: string } | null>(null)
  const [messagesGroupOpen, setMessagesGroupOpen] = useState(true)
  const [msgRoutesOpen, setMsgRoutesOpen] = useState(true)
  const [msgSourcesOpen, setMsgSourcesOpen] = useState(true)
  const [msgChannelsOpen, setMsgChannelsOpen] = useState(true)
  const [msgRunsOpen, setMsgRunsOpen] = useState(true)
  const [msgRoutes, setMsgRoutes] = useState<MessageRoute[]>([])
  const [msgSources, setMsgSources] = useState<EventSource[]>([])
  const [msgChannels, setMsgChannels] = useState<MessageChannel[]>([])
  const [msgRuns, setMsgRuns] = useState<MessageBatchRun[]>([])
  const [msgOpenCount, setMsgOpenCount] = useState(0)
  const [filesGroupOpen, setFilesGroupOpen] = useState(true)
  const [storageOverview, setStorageOverview] = useState<StorageOverview | null>(null)
  const [storageLoading, setStorageLoading] = useState(false)
  const [storageError, setStorageError] = useState<string | null>(null)
  const [storageRevision, setStorageRevision] = useState(0)
  const [quickCreateVolumeOpen, setQuickCreateVolumeOpen] = useState(false)
  const storageUploadQueue = useMemo(() => new StorageUploadQueue(api, 3), [api])
  const lastDriveFocusNonceRef = useRef<number | null>(driveFocusTarget?.nonce ?? null)
  const scopeSearchRef = useRef<HTMLInputElement>(null)
  const pendingScopeSearchFocusRef = useRef(false)
  const lastTableFocusNonceRef = useRef<number | null>(tableFocusTarget?.nonce ?? null)

  useEffect(() => {
    if (!railCollapsed && pendingScopeSearchFocusRef.current) {
      pendingScopeSearchFocusRef.current = false
      scopeSearchRef.current?.focus({ preventScroll: true })
    }
  }, [railCollapsed])

  const [error, setError] = useState<string | null>(null)
  const [drawer, setDrawer] = useState(false)
  const [createOpen, setCreateOpen] = useState(false)
  const [createNonce, setCreateNonce] = useState(0)
  const [createDirty, setCreateDirty] = useState(false)
  const [createInitialParent, setCreateInitialParent] = useState<{ id: string; title: string; scopeKey: string } | null>(null)
  const [pendingSwitch, setPendingSwitch] = useState<PendingSwitch | null>(null)
  const [confirmDelete, setConfirmDelete] = useState<MemoryItemDetail | null>(null)
  const [deleteError, setDeleteError] = useState<string | null>(null)
  const [historyOpen, setHistoryOpen] = useState(false)
  const [historyRevisions, setHistoryRevisions] = useState<MemoryRevision[]>([])
  const [historyLoading, setHistoryLoading] = useState(false)
  const [historyError, setHistoryError] = useState<string | null>(null)
  const [restoreCandidate, setRestoreCandidate] = useState<MemoryRevision | null>(null)
  const [historyActionError, setHistoryActionError] = useState<string | null>(null)
  const [createLibraryOpen, setCreateLibraryOpen] = useState(false)
  const [libraryName, setLibraryName] = useState('')
  const [libraryDesc, setLibraryDesc] = useState('')
  const [libraryError, setLibraryError] = useState<string | null>(null)
  const [deleteLibraryTarget, setDeleteLibraryTarget] = useState<MemoryScopeInfo | null>(null)
  const [deleteLibraryError, setDeleteLibraryError] = useState<string | null>(null)

  const alive = useRef(true)
  const editorId = useId()
  const libraryFormId = useId()
  const identity = api.identityKey
  const listEpoch = useRef(0)
  const lastListQueryKeyRef = useRef<string | null>(null)
  const detailNonceRef = useRef(0)
  const previewBodyRef = useRef<HTMLDivElement>(null)
  const loadMoreController = useRef<AbortController | null>(null)
  const lastFocusNonceRef = useRef<number | null>(focusTarget?.nonce ?? null)
  const dirtyRef = useRef(dirty || filesDirty)
  dirtyRef.current = dirty || filesDirty

  const hasUnsavedWork = dirty || createDirty || filesDirty
  const navBusy = busy || filesBusy

  const handleFilesDirtyChange = useCallback((next: boolean) => setFilesDirty(next), [])
  const handleFilesBusyChange = useCallback((next: boolean) => setFilesBusy(next), [])

  useEffect(() => {
    onDirtyChange?.(hasUnsavedWork)
  }, [hasUnsavedWork, onDirtyChange])

  useEffect(() => () => { onDirtyChange?.(false) }, [onDirtyChange])

  // StrictMode replays effect setup -> cleanup -> setup, so `alive` must be restored on every setup.
  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
      loadMoreController.current?.abort()
      loadMoreController.current = null
    }
  }, [])
  useEffect(() => { if (!active) setDrawer(false) }, [active])

  useEffect(() => {
    if (!focusTarget || focusTarget.nonce === lastFocusNonceRef.current) return
    lastFocusNonceRef.current = focusTarget.nonce
    const next: Selection = {
      kind: 'scope',
      scope: focusTarget.scope,
      ...(focusTarget.projectId ? { projectId: focusTarget.projectId } : {}),
      ...(focusTarget.libraryId ? { libraryId: focusTarget.libraryId } : {}),
    }
    setMemoriesGroupOpen(true)
    if (focusTarget.scope === 'project') setProjectsOpen(true)
    if (focusTarget.scope === 'library') setLibrariesOpen(true)
    if (dirtyRef.current) {
      setPendingSwitch({ kind: 'view', selection: next })
    } else {
      setSelection(next)
      setQuery('')
      setDebouncedQuery('')
      setTag('')
      setSelectedId(null)
      setDetailFetch(null)
      setDetail(null)
      setDraft(emptyDraft)
      setDraftVersion(null)
      setDirty(false)
      setConflict(false)
      setDrawer(false)
      setError(null)
    }
    setRevision((current) => current + 1)
  }, [focusTarget])

  useEffect(() => {
    if (!tableFocusTarget || tableFocusTarget.nonce === lastTableFocusNonceRef.current) return
    lastTableFocusNonceRef.current = tableFocusTarget.nonce
    const found = [...personalTables, ...Object.values(projectTablesByProject).flat()].find(
      (item) => item.id === tableFocusTarget.tableId,
    )
    const next: Selection = {
      kind: 'tables',
      scope: found?.scope ?? 'personal',
      ...(found?.projectId ? { projectId: found.projectId } : {}),
      tableId: tableFocusTarget.tableId,
    }
    setTablesGroupOpen(true)
    if (next.scope === 'personal') setPersonalTablesOpen(true)
    else {
      setProjectTablesOpen(true)
      if (next.projectId) setOpenTableProjects((prev) => ({ ...prev, [next.projectId!]: true }))
    }
    if (dirtyRef.current) {
      setPendingSwitch({ kind: 'view', selection: next })
    } else {
      setSelection(next)
      setDrawer(false)
      setError(null)
    }
    setTablesRevision((current) => current + 1)
  }, [tableFocusTarget, personalTables, projectTablesByProject])

  const projectIdsKey = projects.map((project) => project.id).join(',')
  useEffect(() => {
    if (!enableUnifiedDrive || !active || api.hasLegacyCredential) return
    const controller = new AbortController()
    setStorageLoading(true)
    setStorageError(null)
    void api
      .storageOverview(controller.signal)
      .then((res) => {
        if (!controller.signal.aborted) setStorageOverview(res)
      })
      .catch((caught) => {
        if (!controller.signal.aborted) setStorageError(errorMessage(caught))
      })
      .finally(() => {
        if (!controller.signal.aborted) setStorageLoading(false)
      })
    return () => controller.abort()
  }, [api, active, enableUnifiedDrive, projectIdsKey, storageRevision])

  useEffect(() => {
    if (!enableUnifiedDrive || !driveFocusTarget || driveFocusTarget.nonce === lastDriveFocusNonceRef.current) return
    lastDriveFocusNonceRef.current = driveFocusTarget.nonce
    const next: Selection = driveFocusTarget.volumeId
      ? { kind: 'storage-volume', volumeId: driveFocusTarget.volumeId }
      : { kind: 'storage-admin', tab: driveFocusTarget.tab }
    setFilesGroupOpen(true)
    if (dirtyRef.current) {
      setPendingSwitch({ kind: 'view', selection: next })
    } else {
      setSelection(next)
      setDrawer(false)
      setError(null)
    }
    setStorageRevision((current) => current + 1)
  }, [enableUnifiedDrive, driveFocusTarget])

  useEffect(() => {
    if (!active || api.hasLegacyCredential) return
    const controller = new AbortController()
    void api.tables({ scope: 'personal' }, controller.signal)
      .then((res) => {
        if (!controller.signal.aborted) setPersonalTables(res.tables)
      })
      .catch(() => {
        // Ignore gracefully when tables backend is unavailable or mocked without tables endpoints.
      })
    for (const project of projects) {
      const pid = project.id
      void api.tables({ scope: 'project', projectId: pid }, controller.signal)
        .then((res) => {
          if (!controller.signal.aborted) {
            setProjectTablesByProject((prev) => ({ ...prev, [pid]: res.tables }))
          }
        })
        .catch(() => {
          // Ignore per-project table fetch failures cleanly.
        })
    }
    return () => controller.abort()
  }, [api, active, projectIdsKey, tablesRevision])

  // Sync message selection with URL query parameters for deep linking
  useEffect(() => {
    if (!active) return
    if (selection.kind === 'messages') {
      applyMessageSelectionToUrl({
        view: selection.view,
        routeId: selection.routeId,
        sourceId: selection.sourceId,
        channelId: selection.channelId,
        runId: selection.runId,
      })
    } else if (typeof window !== 'undefined' && new URLSearchParams(window.location.search).has('msgView')) {
      applyMessageSelectionToUrl(null)
    }
  }, [active, selection])

  const msgTreeSeqRef = useRef(0)
  const msgOpenCountSeqRef = useRef(0)

  // Single authoritative monotonic-sequenced loader for shared global openCount
  const refreshMsgOpenCount = useCallback(
    (signal?: AbortSignal) => {
      if (!active || api.hasLegacyCredential) return
      const openSeq = ++msgOpenCountSeqRef.current
      void api
        .listMessageInteractions({ status: 'open', limit: 1 }, signal)
        .then((res) => {
          if (signal?.aborted) return
          if (alive.current && openSeq === msgOpenCountSeqRef.current) {
            setMsgOpenCount(res.openCount)
          }
        })
        .catch(() => {})
    },
    [api, active],
  )

  const triggerRefreshMsgOpenCount = useCallback(() => {
    refreshMsgOpenCount()
  }, [refreshMsgOpenCount])

  // Load lightweight tree summary for the left 消息 navigation tree (guarded by monotonic sequence)
  useEffect(() => {
    if (!active || api.hasLegacyCredential) return
    const controller = new AbortController()
    const seq = ++msgTreeSeqRef.current
    refreshMsgOpenCount(controller.signal)
    const isSiteAdmin = Boolean(api.currentUser?.isSiteAdmin)
    const scopePairs: Array<{ scope: MessageScope; projectId?: string }> = [
      ...(isSiteAdmin ? [{ scope: 'system' as const }] : []),
      { scope: 'personal' },
      ...projects.map((p) => ({ scope: 'project' as const, projectId: p.id })),
    ]
    const dedupe = <T extends { id: string }>(arr: T[]) => {
      const seen = new Set<string>()
      return arr.filter((item) => {
        if (seen.has(item.id)) return false
        seen.add(item.id)
        return true
      })
    }
    void Promise.all([
      Promise.allSettled(scopePairs.map((pair) => api.listMessageRoutes(pair, controller.signal))),
      Promise.allSettled(scopePairs.map((pair) => api.eventSources(pair, controller.signal))),
      Promise.allSettled(scopePairs.map((pair) => api.channels(pair, controller.signal))),
      Promise.allSettled(scopePairs.map((pair) => api.listMessageRuns({ ...pair, limit: 10 }, controller.signal))),
    ]).then(([routeRes, srcRes, chanRes, runRes]) => {
      if (controller.signal.aborted) return
      if (seq === msgTreeSeqRef.current) {
        const routesAll: MessageRoute[] = []
        for (const r of routeRes) if (r.status === 'fulfilled') routesAll.push(...r.value.routes)
        if (routeRes.some((r) => r.status === 'fulfilled')) setMsgRoutes(dedupe(routesAll))

        const sourcesAll: EventSource[] = []
        for (const r of srcRes) if (r.status === 'fulfilled') sourcesAll.push(...r.value.sources)
        if (srcRes.some((r) => r.status === 'fulfilled')) setMsgSources(dedupe(sourcesAll))

        const channelsAll: MessageChannel[] = []
        for (const r of chanRes) if (r.status === 'fulfilled') channelsAll.push(...r.value.channels)
        if (chanRes.some((r) => r.status === 'fulfilled')) setMsgChannels(dedupe(channelsAll))

        const runsAll: MessageBatchRun[] = []
        for (const r of runRes) if (r.status === 'fulfilled') runsAll.push(...r.value.runs)
        if (runRes.some((r) => r.status === 'fulfilled')) setMsgRuns(dedupe(runsAll))
      }
    })
    return () => controller.abort()
  }, [api, active, projectIdsKey, refreshMsgOpenCount])

  // Lightweight global openCount auto-refresh on focus/visibility and every 15s while visible
  useEffect(() => {
    if (!active || api.hasLegacyCredential) return
    const refreshIfVisible = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
      refreshMsgOpenCount()
    }
    const timer = window.setInterval(refreshIfVisible, 15_000)
    window.addEventListener('focus', refreshIfVisible)
    document.addEventListener('visibilitychange', refreshIfVisible)
    return () => {
      window.clearInterval(timer)
      window.removeEventListener('focus', refreshIfVisible)
      document.removeEventListener('visibilitychange', refreshIfVisible)
    }
  }, [api, active, refreshMsgOpenCount])

  const handleMessagesTreeDataChanged = useCallback((snapshot: Partial<MessagesTreeSnapshot>) => {
    if (
      snapshot.routes !== undefined ||
      snapshot.sources !== undefined ||
      snapshot.channels !== undefined ||
      snapshot.runs !== undefined
    ) {
      msgTreeSeqRef.current += 1
    }
    if (snapshot.routes !== undefined) setMsgRoutes(snapshot.routes)
    if (snapshot.sources !== undefined) setMsgSources(snapshot.sources)
    if (snapshot.channels !== undefined) setMsgChannels(snapshot.channels)
    if (snapshot.runs !== undefined) setMsgRuns(snapshot.runs)
    if (snapshot.openInteractionCount !== undefined) {
      msgOpenCountSeqRef.current += 1
      setMsgOpenCount(snapshot.openInteractionCount)
    }
  }, [])

  useEffect(() => {
    const trimmed = query.trim()
    if (!trimmed) {
      setDebouncedQuery('')
      return
    }
    loadMoreController.current?.abort()
    loadMoreController.current = null
    const timer = window.setTimeout(() => {
      setDebouncedQuery(query)
    }, 250)
    return () => window.clearTimeout(timer)
  }, [query])

  useEffect(() => {
    if (api.hasLegacyCredential) return
    const controller = new AbortController()
    void api.memoryScopes(controller.signal).then((result) => {
      if (controller.signal.aborted) return
      setScopes(result.scopes)
      setLimits(result.limits)
    }).catch((caught) => { if (!controller.signal.aborted) setError(errorMessage(caught)) })
    return () => controller.abort()
  }, [api, revision])

  useEffect(() => {
    listEpoch.current += 1
    loadMoreController.current?.abort()
    loadMoreController.current = null
    const input = listInput(selection, tag)
    const term = debouncedQuery.trim()
    const nextListKey = selection.kind === 'scope'
      ? `scope:${scopeKey(selection.scope, selection.projectId, selection.libraryId)}|tag:${tag}|q:${term}`
      : selection.kind === 'archived'
        ? `archived|tag:${tag}|q:${term}`
        : `other:${selection.kind}`
    const queryChanged = nextListKey !== lastListQueryKeyRef.current
    lastListQueryKeyRef.current = nextListKey
    if (queryChanged) {
      setItems([])
      setHits([])
      setRelatedHits([])
      setSearchStats(null)
      setHasMoreItems(false)
    }
    if (api.hasLegacyCredential || !input) return
    const controller = new AbortController()
    const search = term ? searchInput(selection, term, tag) : null
    setListLoading(true)
    setLoadingMore(false)
    setError(null)
    setHits([])
    setRelatedHits([])
    setSearchStats(null)
    setHasMoreItems(false)
    const initialLimit = selection.kind === 'scope' ? 200 : 50
    const work = search
      ? api.memorySearch(search, controller.signal).then((result) => {
        if (controller.signal.aborted) return
        setHits(result.hits)
        setRelatedHits(result.related ?? [])
        setItems(result.hits.map((hit) => hit.item))
        setHasMoreItems(false)
        setSearchStats({ total: result.totalMatched, truncated: result.truncated })
      })
      : api.memoryItems({ ...input, limit: initialLimit }, controller.signal).then((result) => {
        if (controller.signal.aborted) return
        setItems(result.items)
        setHits([])
        setRelatedHits([])
        setHasMoreItems(result.hasMore)
        setSearchStats({ total: result.total, truncated: result.hasMore })
      })
    void work.catch((caught) => { if (!controller.signal.aborted) setError(errorMessage(caught)) }).finally(() => { if (!controller.signal.aborted) setListLoading(false) })
    return () => {
      listEpoch.current += 1
      loadMoreController.current?.abort()
      loadMoreController.current = null
      controller.abort()
    }
  }, [api, selection, tag, debouncedQuery, revision])

  useEffect(() => {
    if (!detailFetch) return
    const controller = new AbortController()
    setDetailLoading(true)
    setError(null)
    void api.memoryItem(detailFetch.id, controller.signal).then((result) => {
      if (controller.signal.aborted) return
      const loaded = result.item
      setDetail(loaded)
      setDraft(draftOf(loaded))
      setDraftVersion(loaded.version)
      setDirty(false)
      setConflict(false)
      setInsertRefOpen(false)
      setSourcesOpen(false)
      setSourcesLoading(false)
      setSourcesLoadedId(loaded.sources !== undefined ? loaded.id : null)
      setDraftSources(loaded.sources ?? [])
      setSourcesTouched(false)
      if (detailFetch.syncScope) {
        setSelection((current) => {
          if (loaded.status === 'archived') {
            if (current.kind === 'archived') return current
            setQuery('')
            setDebouncedQuery('')
            setTag('')
            return { kind: 'archived' }
          }
          if (current.kind === 'scope' && sameScope(current, loaded)) return current
          setMemoriesGroupOpen(true)
          if (loaded.scope === 'project') setProjectsOpen(true)
          if (loaded.scope === 'library') setLibrariesOpen(true)
          setQuery('')
          setDebouncedQuery('')
          setTag('')
          return {
            kind: 'scope',
            scope: loaded.scope,
            ...(loaded.projectId ? { projectId: loaded.projectId } : {}),
            ...(loaded.libraryId ? { libraryId: loaded.libraryId } : {}),
          }
        })
      }
    }).catch((caught) => { if (!controller.signal.aborted) setError(errorMessage(caught)) }).finally(() => { if (!controller.signal.aborted) setDetailLoading(false) })
    return () => controller.abort()
  }, [api, detailFetch])

  // Auto-expand all ancestors of the currently selected document in the tree.
  useEffect(() => {
    if (!selectedId) return
    const ancestorIds = detail && detail.id === selectedId && detail.ancestors?.length
      ? detail.ancestors.map((entry) => entry.id)
      : getMemoryAncestors(items, selectedId).map((entry) => entry.id)
    if (!ancestorIds.length) return
    setTreeExpandedOverrides((current) => {
      let changed = false
      const next = { ...current }
      for (const ancId of ancestorIds) {
        if (next[ancId] !== true) {
          next[ancId] = true
          changed = true
        }
      }
      return changed ? next : current
    })
  }, [selectedId, detail, items])

  useEffect(() => {
    if (!historyOpen || !selectedId) return
    const controller = new AbortController()
    setHistoryLoading(true)
    setHistoryError(null)
    void api.memoryHistory(selectedId, controller.signal).then((result) => {
      if (!controller.signal.aborted) setHistoryRevisions(result.revisions)
    }).catch((caught) => { if (!controller.signal.aborted) setHistoryError(errorMessage(caught)) }).finally(() => { if (!controller.signal.aborted) setHistoryLoading(false) })
    return () => controller.abort()
  }, [api, historyOpen, selectedId])

  const scopeInfoFor = (scope: MemoryScope, projectId?: string, libraryId?: string) =>
    scopes.find((entry) => entry.scope === scope && (entry.projectId ?? '') === (projectId ?? '') && (entry.libraryId ?? '') === (libraryId ?? ''))
  const writableScopes = scopes.filter((entry) => entry.canWrite)
  const coreScopes = scopes.filter((entry) => entry.scope !== 'library')
  const libraryScopes = scopes.filter((entry) => entry.scope === 'library')
  const selectionScope = selection.kind === 'scope' ? scopeInfoFor(selection.scope, selection.projectId, selection.libraryId) : undefined
  const selectedScope = detail ? scopeInfoFor(detail.scope, detail.projectId, detail.libraryId) : undefined
  // Only trust actions when the loaded detail still belongs to the currently selected row.
  const detailReady = Boolean(selectedId && detail && detail.id === selectedId && !detailLoading)
  const currentDetail: MemoryItemDetail | null = detailReady ? detail : null
  const canWrite = currentDetail ? Boolean(selectedScope?.canWrite) : Boolean(selectionScope?.canWrite)
  const canDelete = currentDetail ? Boolean(selectedScope?.canDelete) : Boolean(selectionScope?.canDelete)
  const readOnly = !canWrite
  const tagValues = [...new Set([
    ...items.flatMap((item) => item.tags),
    ...hits.flatMap((hit) => hit.item.tags),
    ...(detail?.tags ?? []),
    ...(tag ? [tag] : []),
  ])].filter((value) => Boolean(value)).sort((left, right) => left.localeCompare(right))
  const tagOptions: ChoiceOption<string>[] = [{ value: '', label: '全部标签' }, ...tagValues.map((value) => ({ value, label: value }))]
  const visibleScopeName = selection.kind === 'scope'
    ? (selectionScope?.name ?? (selection.scope === 'global' ? '个人空间记忆' : selection.scope === 'library' ? '独立记忆库' : '项目记忆'))
    : selection.kind === 'archived'
      ? '已归档'
      : selection.kind === 'tables'
        ? (selection.scope === 'personal' ? '个人表格' : '项目表格')
        : selection.kind === 'messages'
          ? (
              selection.view === 'overview'
                ? '消息流向全景'
                : selection.view === 'inbox'
                  ? '待处理'
                  : selection.view === 'routes'
                    ? '路由'
                    : selection.view === 'sources'
                      ? '事件源'
                      : selection.view === 'channels'
                        ? '收发渠道'
                        : '批量运行'
            )
          : '文件'
  const listed = items.find((item) => item.id === selectedId)
  const versionChanged = Boolean(detailReady && listed && draftVersion !== null && listed.version !== draftVersion)
  const sourceSession = detail?.sourceSessionId ? sessions.find((session) => session.id === detail.sourceSessionId) : undefined
  const canCreateAnywhere = writableScopes.length > 0
  const defaultCreateScopeKey =
    selection.kind === 'scope' && selectionScope?.canWrite
      ? scopeKey(selectionScope.scope, selectionScope.projectId, selectionScope.libraryId)
      : writableScopes[0]
        ? scopeKey(writableScopes[0].scope, writableScopes[0].projectId, writableScopes[0].libraryId)
        : ''

  async function perform(
    work: () => Promise<void>,
    options: { clearMainError?: boolean; onError?: (caught: unknown) => void } = {},
  ) {
    if (busy) return
    setBusy(true)
    if (options.clearMainError !== false) setError(null)
    try {
      await work()
    } catch (caught) {
      if (!alive.current || api.identityKey !== identity) return
      if (options.onError) {
        options.onError(caught)
      } else if (caught instanceof ApiError && caught.code === 'MEMORY_CHANGED') {
        setConflict(true)
      } else {
        setError(errorMessage(caught))
      }
    } finally {
      if (alive.current && api.identityKey === identity) setBusy(false)
    }
  }

  // Guard every detail-bound mutation against a stale editor (row switched or detail still loading).
  function assertCurrentDetail(): MemoryItemDetail | null {
    if (!detail || detail.id !== selectedId || detailLoading) { setError('记忆正在载入，请稍后重试。'); return null }
    return detail
  }

  function clearEditorState() {
    setDetail(null)
    setDraft(emptyDraft)
    setDraftVersion(null)
    setDirty(false)
    setConflict(false)
    setInsertRefOpen(false)
  }

  function resetEditor() {
    setSelectedId(null)
    setDetailFetch(null)
    clearEditorState()
  }

  function triggerDetailFetch(id: string, syncScope = false) {
    setDetailFetch({ id, nonce: ++detailNonceRef.current, ...(syncScope ? { syncScope: true } : {}) })
  }

  // Single entry point for opening an existing item.
  function selectItem(id: string, syncScope = false) {
    clearEditorState()
    setSelectedId(id)
    triggerDetailFetch(id, syncScope)
    setDrawer(false)
    setError(null)
  }

  function focusActiveItem(item: MemoryItemDetail) {
    setMemoriesGroupOpen(true)
    setSelection({
      kind: 'scope',
      scope: item.scope,
      ...(item.projectId ? { projectId: item.projectId } : {}),
      ...(item.libraryId ? { libraryId: item.libraryId } : {}),
    })
    setQuery('')
    setDebouncedQuery('')
    setTag('')
    setSelectedId(item.id)
    setDetailFetch(null)
    setDetail(item)
    setDraft(draftOf(item))
    setDraftVersion(item.version)
    setDirty(false)
    setConflict(false)
    setInsertRefOpen(false)
    setError(null)
    setRevision((current) => current + 1)
  }

  function applySelection(next: Selection) {
    setSelection(next)
    setItems([])
    setHits([])
    setRelatedHits([])
    setSearchStats(null)
    setHasMoreItems(false)
    setQuery('')
    setDebouncedQuery('')
    setTag('')
    resetEditor()
    setFilesDirty(false)
    setDrawer(false)
    setError(null)
  }

  function requestSelection(next: Selection) {
    if (navBusy) return
    if (dirty || filesDirty) { setPendingSwitch({ kind: 'view', selection: next }); return }
    applySelection(next)
  }

  function choose(id: string, syncScope = false) {
    if (busy) return
    if (dirty && id !== selectedId) { setPendingSwitch({ kind: 'select', id, ...(syncScope ? { syncScope: true } : {}) }); return }
    if (id === selectedId && detailReady) return
    selectItem(id, syncScope)
  }

  function navigateToMemory(id: string) {
    const inCurrentList = selection.kind === 'scope' && !debouncedQuery.trim() && items.some((entry) => entry.id === id)
    choose(id, !inCurrentList)
  }

  function toggleTreeNode(nodeId: string, currentlyExpanded: boolean) {
    setTreeExpandedOverrides((current) => ({ ...current, [nodeId]: !currentlyExpanded }))
  }

  function openCreateDialog(parentNode?: Pick<MemoryItemSummary, 'id' | 'title' | 'scope' | 'projectId' | 'libraryId'>) {
    if (busy || !canCreateAnywhere) return
    setDrawer(false)
    if (parentNode) {
      setCreateInitialParent({
        id: parentNode.id,
        title: parentNode.title,
        scopeKey: scopeKey(parentNode.scope, parentNode.projectId, parentNode.libraryId),
      })
    } else {
      setCreateInitialParent(null)
    }
    setCreateNonce((current) => current + 1)
    setCreateOpen(true)
  }

  function handleCreatedItem(item: MemoryItemDetail) {
    setCreateOpen(false)
    setCreateDirty(false)
    setCreateInitialParent(null)
    if (item.parentId) {
      setTreeExpandedOverrides((current) => ({ ...current, [item.parentId!]: true }))
    }
    if (!dirty) {
      focusActiveItem(item)
    } else {
      setRevision((current) => current + 1)
    }
    toast.success('记忆已创建。')
  }

  function updateDraft(next: Partial<EditorDraft>) {
    setDraft((current) => ({ ...current, ...next }))
    setDirty(true)
    setError(null)
  }

  function confirmSwitch() {
    const pending = pendingSwitch
    if (!pending) return
    setPendingSwitch(null)
    setDirty(false)
    setFilesDirty(false)
    if (pending.kind === 'view') { applySelection(pending.selection); return }
    if (pending.kind === 'select') { selectItem(pending.id, Boolean(pending.syncScope)); return }
    performReload()
  }

  function refresh() {
    if (busy || hasUnsavedWork) return
    setRevision((current) => current + 1)
    if (selectedId) triggerDetailFetch(selectedId)
  }

  function performReload() {
    setDirty(false)
    setConflict(false)
    setError(null)
    if (selectedId) triggerDetailFetch(selectedId)
  }

  function requestReload() {
    if (dirty) { setPendingSwitch({ kind: 'reload' }); return }
    performReload()
  }

  async function loadMore() {
    const input = listInput(selection, tag)
    if (!input || query.trim() || debouncedQuery.trim() || !hasMoreItems || loadingMore || listLoading) return
    loadMoreController.current?.abort()
    const controller = new AbortController()
    loadMoreController.current = controller
    const epoch = listEpoch.current
    setLoadingMore(true)
    setError(null)
    try {
      const result = await api.memoryItems({ ...input, offset: items.length, limit: 50 }, controller.signal)
      if (controller.signal.aborted || !alive.current || api.identityKey !== identity || listEpoch.current !== epoch) return
      setItems((current) => {
        const seen = new Set(current.map((item) => item.id))
        return [...current, ...result.items.filter((item) => !seen.has(item.id))]
      })
      setHasMoreItems(result.hasMore)
      setSearchStats({ total: result.total, truncated: result.hasMore })
    } catch (caught) {
      if (!controller.signal.aborted && alive.current && api.identityKey === identity && listEpoch.current === epoch) setError(errorMessage(caught))
    } finally {
      if (loadMoreController.current === controller) loadMoreController.current = null
      if (!controller.signal.aborted && alive.current && api.identityKey === identity && listEpoch.current === epoch) setLoadingMore(false)
    }
  }

  async function loadDetailSources(targetId: string) {
    if (sourcesLoading) return
    setSourcesLoading(true)
    try {
      const result = await api.memoryItem(targetId, undefined, { includeSources: true })
      if (!alive.current || api.identityKey !== identity) return
      const loaded = result.item
      setDetail((current) => (current && current.id === loaded.id ? { ...current, sources: loaded.sources ?? [], sourceCount: loaded.sourceCount ?? loaded.sources?.length ?? 0 } : current))
      setSourcesLoadedId(loaded.id)
      setDraftSources((current) => (sourcesTouched ? current : (loaded.sources ?? [])))
    } catch (caught) {
      if (alive.current) setError(errorMessage(caught))
    } finally {
      if (alive.current) setSourcesLoading(false)
    }
  }

  async function save() {
    if (busy || detailLoading || readOnly || detail?.status === 'archived' || !dirty) return
    const current = assertCurrentDetail()
    if (!current) return
    await perform(async () => {
      const aliasesTouched = draft.aliases !== aliasesText(current.aliases)
      const values = validateDraft(draft, limits, { validateAliases: aliasesTouched })
      const parentChanged = draft.parentId !== (current.parentId ?? '')
      const prevAliases = current.aliases ?? []
      const aliasesChanged =
        aliasesTouched &&
        (values.aliases.length !== prevAliases.length ||
          values.aliases.some((entry, idx) => entry !== prevAliases[idx]))
      const cleanedSources = sourcesTouched
        ? draftSources
            .map((entry) => ({
              kind: entry.kind,
              path: entry.path.trim(),
              ...(entry.label?.trim() ? { label: entry.label.trim() } : {}),
            }))
            .filter((entry) => entry.path.length > 0)
        : undefined
      const result = await api.updateMemoryItem(current.id, {
        expectedVersion: draftVersion ?? current.version,
        title: values.title,
        summary: values.summary,
        tags: values.tags,
        ...(parentChanged ? { parentId: draft.parentId } : {}),
        ...(aliasesChanged ? { aliases: values.aliases } : {}),
        ...(cleanedSources !== undefined ? { sources: cleanedSources } : {}),
        content: values.content,
        status: current.status,
        pinned: draft.pinned,
      })
      if (!alive.current || api.identityKey !== identity) return
      setDetail(result.item)
      setDraft(draftOf(result.item))
      setDraftVersion(result.item.version)
      setSourcesLoadedId(result.item.id)
      setDraftSources(result.item.sources ?? [])
      setSourcesTouched(false)
      setDirty(false)
      setConflict(false)
      setRevision((currentRevision) => currentRevision + 1)
      toast.success(`已保存版本 ${result.item.version}。`)
    })
  }

  async function archiveItem() {
    const current = assertCurrentDetail()
    if (!current || current.status !== 'active' || readOnly) return
    await perform(async () => {
      await api.deleteMemoryItem(current.id, { expectedVersion: draftVersion ?? current.version, permanent: false })
      if (!alive.current || api.identityKey !== identity) return
      resetEditor()
      setRevision((currentRevision) => currentRevision + 1)
      toast.success('已归档，可在「已归档」中恢复。')
    })
  }

  async function executeDeleteItem(target: MemoryItemDetail) {
    if (!scopeInfoFor(target.scope, target.projectId, target.libraryId)?.canDelete) {
      setDeleteError('只有分区所有者可以永久删除记忆。')
      return
    }
    setDeleteError(null)
    await perform(async () => {
      await api.deleteMemoryItem(target.id, { expectedVersion: draftVersion ?? target.version, permanent: true })
      if (!alive.current || api.identityKey !== identity) return
      setConfirmDelete(null)
      setDeleteError(null)
      resetEditor()
      setRevision((currentRevision) => currentRevision + 1)
      toast.success('已永久删除。')
    }, {
      clearMainError: false,
      onError: (caught) => {
        if (caught instanceof ApiError && caught.code === 'MEMORY_CHANGED') setConflict(true)
        setDeleteError(errorMessage(caught))
      },
    })
  }

  async function restoreArchived() {
    const current = assertCurrentDetail()
    if (!current || current.status !== 'archived' || readOnly) return
    await perform(async () => {
      const result = await api.updateMemoryItem(current.id, {
        expectedVersion: draftVersion ?? current.version,
        title: current.title,
        summary: current.summary,
        tags: current.tags,
        content: current.content,
        status: 'active',
        pinned: current.pinned,
      })
      if (!alive.current || api.identityKey !== identity) return
      focusActiveItem(result.item)
      toast.success('记忆已恢复生效。')
    })
  }

  async function executeRestoreVersion(targetVersion: number) {
    const current = assertCurrentDetail()
    if (!current) {
      setHistoryActionError('记忆正在载入，请稍后重试。')
      return
    }
    if (readOnly || current.status === 'archived') {
      setHistoryActionError('当前状态不可恢复历史版本。')
      return
    }
    setHistoryActionError(null)
    await perform(async () => {
      const result = await api.restoreMemoryItem(current.id, { expectedVersion: draftVersion ?? current.version, targetVersion })
      if (!alive.current || api.identityKey !== identity) return
      setDetail(result.item)
      setDraft(draftOf(result.item))
      setDraftVersion(result.item.version)
      setDirty(false)
      setConflict(false)
      setRestoreCandidate(null)
      setHistoryActionError(null)
      setHistoryOpen(false)
      setRevision((currentRevision) => currentRevision + 1)
      toast.success(`已恢复到版本 ${targetVersion}。`)
    }, {
      clearMainError: false,
      onError: (caught) => {
        if (caught instanceof ApiError && caught.code === 'MEMORY_CHANGED') setConflict(true)
        setHistoryActionError(errorMessage(caught))
      },
    })
  }

  async function createLibrary() {
    setLibraryError(null)
    await perform(async () => {
      const trimmedName = libraryName.trim()
      if (!trimmedName) throw new Error('请填写记忆库名称。')
      const trimmedDesc = libraryDesc.trim()
      const result = await api.createMemoryLibrary({
        name: trimmedName,
        ...(trimmedDesc ? { description: trimmedDesc } : {}),
      })
      if (!alive.current || api.identityKey !== identity) return
      const createdScope: MemoryScopeInfo = result.scope ?? {
        scope: 'library',
        libraryId: result.library.id,
        name: result.library.name,
        ...(result.library.description ? { description: result.library.description } : {}),
        role: 'owner',
        canWrite: true,
        canDelete: true,
        activeCount: 0,
        archivedCount: 0,
      }
      setScopes((current) => {
        const filtered = current.filter((entry) => !(entry.scope === 'library' && entry.libraryId === result.library.id))
        return [...filtered, createdScope]
      })
      setCreateLibraryOpen(false)
      setLibraryName('')
      setLibraryDesc('')
      setLibraryError(null)
      setMemoriesGroupOpen(true)
      setLibrariesOpen(true)
      const nextSelection: Selection = { kind: 'scope', scope: 'library', libraryId: result.library.id }
      if (dirty || filesDirty) {
        setPendingSwitch({ kind: 'view', selection: nextSelection })
      } else {
        applySelection(nextSelection)
      }
      setRevision((current) => current + 1)
      onLibrariesChanged?.()
      toast.success(`记忆库「${result.library.name}」已创建。`)
    }, {
      clearMainError: false,
      onError: (caught) => setLibraryError(errorMessage(caught)),
    })
  }

  async function executeDeleteLibrary(target: MemoryScopeInfo) {
    if (!target.libraryId) return
    setDeleteLibraryError(null)
    await perform(async () => {
      await api.deleteMemoryLibrary(target.libraryId!)
      if (!alive.current || api.identityKey !== identity) return
      setDeleteLibraryTarget(null)
      setDeleteLibraryError(null)
      if (selection.kind === 'scope' && selection.scope === 'library' && selection.libraryId === target.libraryId) {
        applySelection({ kind: 'scope', scope: 'global' })
      }
      setRevision((current) => current + 1)
      onLibrariesChanged?.()
      toast.success(`已删除记忆库「${target.name}」。`)
    }, {
      clearMainError: false,
      onError: (caught) => setDeleteLibraryError(errorMessage(caught)),
    })
  }

  const globalScopes = coreScopes.filter((entry) => entry.scope === 'global')
  const projectScopes = coreScopes.filter((entry) => entry.scope === 'project')
  const scopeQuery = scopeFilter.trim().toLocaleLowerCase()
  const hasScopeQuery = scopeQuery.length > 0

  const memoriesRootMatches = hasScopeQuery && '记忆'.includes(scopeQuery)
  const filteredGlobals = hasScopeQuery && !memoriesRootMatches
    ? globalScopes.filter((entry) => entry.name.toLocaleLowerCase().includes(scopeQuery))
    : globalScopes
  const projectsGroupMatches = hasScopeQuery && (memoriesRootMatches || '项目记忆'.includes(scopeQuery))
  const filteredProjects = hasScopeQuery && !projectsGroupMatches
    ? projectScopes.filter((entry) => entry.name.toLocaleLowerCase().includes(scopeQuery))
    : projectScopes
  const librariesGroupMatches = hasScopeQuery && (memoriesRootMatches || '独立记忆库'.includes(scopeQuery))
  const filteredLibraries = hasScopeQuery && !librariesGroupMatches
    ? libraryScopes.filter((entry) => entry.name.toLocaleLowerCase().includes(scopeQuery))
    : libraryScopes
  const showArchivedNav = !hasScopeQuery || memoriesRootMatches || '已归档'.includes(scopeQuery)
  const showMemoriesGroup =
    !hasScopeQuery ||
    memoriesRootMatches ||
    filteredGlobals.length > 0 ||
    filteredProjects.length > 0 ||
    projectsGroupMatches ||
    filteredLibraries.length > 0 ||
    librariesGroupMatches ||
    showArchivedNav

  const allTables = [...personalTables, ...Object.values(projectTablesByProject).flat()]
  const activeTable = selection.kind === 'tables' && selection.tableId
    ? allTables.find((item) => item.id === selection.tableId)
    : undefined

  const tablesRootMatches = hasScopeQuery && '数据表格'.includes(scopeQuery)
  const personalTablesGroupMatches = hasScopeQuery && (tablesRootMatches || '个人表格'.includes(scopeQuery))
  const filteredPersonalTables = hasScopeQuery && !personalTablesGroupMatches
    ? personalTables.filter((tbl) => tbl.name.toLocaleLowerCase().includes(scopeQuery))
    : personalTables
  const showPersonalTables = !hasScopeQuery || personalTablesGroupMatches || filteredPersonalTables.length > 0

  const projectTablesGroupMatches = hasScopeQuery && (tablesRootMatches || '项目表格'.includes(scopeQuery))
  const filteredTableProjects = projects
    .map((project) => {
      const list = projectTablesByProject[project.id] ?? []
      const projMatches = !hasScopeQuery || projectTablesGroupMatches || project.name.toLocaleLowerCase().includes(scopeQuery)
      const matchedTables = projMatches ? list : list.filter((tbl) => tbl.name.toLocaleLowerCase().includes(scopeQuery))
      return { project, tables: matchedTables, visible: projMatches || matchedTables.length > 0 }
    })
    .filter((entry) => entry.visible)
  const showProjectTables = !hasScopeQuery || projectTablesGroupMatches || filteredTableProjects.length > 0
  const showTablesGroup = showPersonalTables || showProjectTables

  const messagesRootMatches = hasScopeQuery && ('消息'.includes(scopeQuery) || '流向'.includes(scopeQuery))
  const showMessageInbox = !hasScopeQuery || messagesRootMatches || '待处理'.includes(scopeQuery) || '审批'.includes(scopeQuery)
  const msgRoutesGroupMatches = hasScopeQuery && (messagesRootMatches || '路由'.includes(scopeQuery))
  const filteredMsgRoutes = hasScopeQuery && !msgRoutesGroupMatches
    ? msgRoutes.filter((r) => r.name.toLocaleLowerCase().includes(scopeQuery))
    : msgRoutes
  const showMessageRoutes = !hasScopeQuery || msgRoutesGroupMatches || filteredMsgRoutes.length > 0

  const msgSourcesGroupMatches = hasScopeQuery && (messagesRootMatches || '事件源'.includes(scopeQuery))
  const filteredMsgSources = hasScopeQuery && !msgSourcesGroupMatches
    ? msgSources.filter((s) => s.name.toLocaleLowerCase().includes(scopeQuery))
    : msgSources
  const showMessageSources = !hasScopeQuery || msgSourcesGroupMatches || filteredMsgSources.length > 0

  const msgChannelsGroupMatches = hasScopeQuery && (messagesRootMatches || '收发渠道'.includes(scopeQuery) || '渠道'.includes(scopeQuery))
  const filteredMsgChannels = hasScopeQuery && !msgChannelsGroupMatches
    ? msgChannels.filter((c) => `${c.name} ${c.provider}`.toLocaleLowerCase().includes(scopeQuery))
    : msgChannels
  const showMessageChannels = !hasScopeQuery || msgChannelsGroupMatches || filteredMsgChannels.length > 0

  const msgRunsGroupMatches = hasScopeQuery && (messagesRootMatches || '批量运行'.includes(scopeQuery) || '批量'.includes(scopeQuery))
  const filteredMsgRuns = hasScopeQuery && !msgRunsGroupMatches
    ? msgRuns.filter((r) => r.name.toLocaleLowerCase().includes(scopeQuery))
    : msgRuns
  const showMessageRuns = !hasScopeQuery || msgRunsGroupMatches || filteredMsgRuns.length > 0

  const showMessagesGroup = showMessageInbox || showMessageRoutes || showMessageSources || showMessageChannels || showMessageRuns

  const filesRootMatches = hasScopeQuery && ('文件'.includes(scopeQuery) || '网盘'.includes(scopeQuery) || '存储'.includes(scopeQuery))
  const showPersonalFiles = !hasScopeQuery || filesRootMatches || '个人文件'.includes(scopeQuery)
  const filteredFileProjects = hasScopeQuery && !filesRootMatches
    ? projects.filter((project) => `项目文件 · ${project.name}`.toLocaleLowerCase().includes(scopeQuery))
    : projects

  const driveVolumes = storageOverview?.volumes ?? []
  const driveAllocatedHomes = driveVolumes.filter((v) => v.kind === 'allocated_home')
  const drivePersonalVolumes = driveVolumes.filter((v) => v.kind === 'personal_volume')
  const driveProjectVolumes = driveVolumes.filter((v) => v.kind === 'project_shared')
  const driveGlobalRoots = storageOverview?.isSiteAdmin ? driveVolumes.filter((v) => v.kind === 'global_root') : []
  const defaultDriveVolume: StorageVolume | undefined =
    driveAllocatedHomes[0] ?? drivePersonalVolumes[0] ?? driveProjectVolumes[0] ?? driveGlobalRoots[0]

  const filteredDriveHomes = hasScopeQuery && !filesRootMatches
    ? driveAllocatedHomes.filter((v) => `${v.name} 平台个人空间`.toLocaleLowerCase().includes(scopeQuery))
    : driveAllocatedHomes
  const filteredDrivePersonals = hasScopeQuery && !filesRootMatches
    ? drivePersonalVolumes.filter((v) => `${v.name} 私人存储卷`.toLocaleLowerCase().includes(scopeQuery))
    : drivePersonalVolumes
  const filteredDriveProjects = hasScopeQuery && !filesRootMatches
    ? driveProjectVolumes.filter((v) => `项目空间 · ${v.name}`.toLocaleLowerCase().includes(scopeQuery))
    : driveProjectVolumes
  const filteredDriveGlobals = hasScopeQuery && !filesRootMatches
    ? driveGlobalRoots.filter((v) => `${v.name} 全局根空间`.toLocaleLowerCase().includes(scopeQuery))
    : driveGlobalRoots
  const matchesDriveManagement = !hasScopeQuery || filesRootMatches || '存储与镜像管理'.includes(scopeQuery) || '镜像'.includes(scopeQuery)

  const showFilesGroup = enableUnifiedDrive
    ? (filteredDriveHomes.length > 0 || filteredDrivePersonals.length > 0 || filteredDriveProjects.length > 0 || filteredDriveGlobals.length > 0 || matchesDriveManagement)
    : (showPersonalFiles || filteredFileProjects.length > 0)

  const isFilesOrDriveSelected =
    selection.kind === 'files' || selection.kind === 'storage-volume' || selection.kind === 'storage-admin'

  const hasVisibleNav = showMemoriesGroup || showTablesGroup || showMessagesGroup || showFilesGroup

  function openCreateLibrary() {
    setLibraryName('')
    setLibraryDesc('')
    setLibraryError(null)
    setDrawer(false)
    setCreateLibraryOpen(true)
  }

  const collapsedInformation = (
    <>
      <button
        type="button"
        className="rail-collapsed-icon"
        aria-label="展开并搜索信息"
        onClick={() => {
          pendingScopeSearchFocusRef.current = true
          setRailCollapsed(false)
        }}
      >
        <Search size={16} aria-hidden="true" />
      </button>
      <div className="rail-collapsed-divider" aria-hidden="true" />
      <button
        type="button"
        className={`rail-collapsed-icon${isMemorySelection(selection) ? ' resource-selected' : ''}`}
        aria-label="记忆"
        aria-current={isMemorySelection(selection) ? 'page' : undefined}
        disabled={navBusy}
        onClick={() => requestSelection(lastMemorySelectionRef.current)}
      >
        <Database size={16} aria-hidden="true" />
      </button>
      <button
        type="button"
        className={`rail-collapsed-icon${selection.kind === 'tables' ? ' resource-selected' : ''}`}
        aria-label="数据表格"
        aria-current={selection.kind === 'tables' ? 'page' : undefined}
        disabled={navBusy}
        onClick={() => requestSelection({ kind: 'tables', scope: 'personal' })}
      >
        <Table2 size={16} aria-hidden="true" />
      </button>
      <button
        type="button"
        className={`rail-collapsed-icon${selection.kind === 'messages' ? ' resource-selected' : ''}`}
        aria-label="消息"
        aria-current={selection.kind === 'messages' ? 'page' : undefined}
        disabled={navBusy}
        onClick={() => requestSelection({ kind: 'messages', view: 'overview' })}
      >
        <Bell size={16} aria-hidden="true" />
      </button>
      <button
        type="button"
        className={`rail-collapsed-icon${isFilesOrDriveSelected ? ' resource-selected' : ''}`}
        aria-label="文件"
        aria-current={isFilesOrDriveSelected ? 'page' : undefined}
        disabled={navBusy}
        onClick={() => requestSelection(enableUnifiedDrive ? { kind: 'storage-admin' } : { kind: 'files' })}
      >
        <FolderOpen size={16} aria-hidden="true" />
      </button>
    </>
  )

  const context = (mobile = false) => (
    <SectionRail
      ariaLabel="信息导航"
      mobile={mobile}
      collapsed={mobile ? false : railCollapsed}
      onToggleCollapse={mobile ? undefined : () => setRailCollapsed((current) => !current)}
      collapseLabel={{ expand: '展开信息导航', collapse: '收起信息导航' }}
      className="memory-context"
      header={
        <>
          <h2 className="sr-only">信息</h2>
          <RailSearch
            ariaLabel="搜索信息导航"
            placeholder="搜索信息…"
            clearLabel="清空搜索"
            value={scopeFilter}
            onChange={setScopeFilter}
            inputRef={mobile ? undefined : scopeSearchRef}
          />
        </>
      }
      collapsedContent={collapsedInformation}
    >
      <NavTree label="信息导航" disabled={navBusy}>
        {showMemoriesGroup ? (
          <NavTreeItem
            nodeKey="group:memories"
            emphasis="root"
            label="记忆"
            icon={<Database size={15} aria-hidden="true" />}
            expandable
            expanded={hasScopeQuery || memoriesGroupOpen}
            expandToggleDisabled={hasScopeQuery}
            onToggle={() => setMemoriesGroupOpen((open) => !open)}
            onSelect={() => {
              setMemoriesGroupOpen(true)
              if (!isMemorySelection(selection)) requestSelection(lastMemorySelectionRef.current)
            }}
          >
            {filteredGlobals.map((entry) => (
              <NavTreeItem
                key={scopeKey(entry.scope, entry.projectId, entry.libraryId)}
                nodeKey={scopeKey(entry.scope, entry.projectId, entry.libraryId)}
                label={entry.name}
                icon={<Database size={14} aria-hidden="true" />}
                selected={selection.kind === 'scope' && sameScope(selection, entry)}
                disabled={navBusy}
                meta={!entry.canWrite ? <Lock size={13} aria-label="只读" /> : undefined}
                onSelect={() => requestSelection({ kind: 'scope', scope: entry.scope })}
              />
            ))}
            {filteredProjects.length > 0 ? (
              <NavTreeItem
                nodeKey="group:projects"
                label="项目记忆"
                icon={<FolderKanban size={14} aria-hidden="true" />}
                expandable
                expanded={hasScopeQuery || projectsOpen}
                expandToggleDisabled={hasScopeQuery}
                onToggle={() => setProjectsOpen((open) => !open)}
              >
                {filteredProjects.map((entry) => (
                  <NavTreeItem
                    key={scopeKey(entry.scope, entry.projectId, entry.libraryId)}
                    nodeKey={scopeKey(entry.scope, entry.projectId, entry.libraryId)}
                    label={entry.name}
                    icon={<Database size={14} aria-hidden="true" />}
                    selected={selection.kind === 'scope' && sameScope(selection, entry)}
                    disabled={navBusy}
                    meta={!entry.canWrite ? <Lock size={13} aria-label="只读" /> : undefined}
                    onSelect={() => requestSelection({ kind: 'scope', scope: entry.scope, ...(entry.projectId ? { projectId: entry.projectId } : {}) })}
                  />
                ))}
              </NavTreeItem>
            ) : null}
            {!hasScopeQuery || librariesGroupMatches || filteredLibraries.length > 0 ? (
              <NavTreeItem
                nodeKey="group:libraries"
                label="独立记忆库"
                icon={<BookOpen size={14} aria-hidden="true" />}
                expandable
                expanded={hasScopeQuery || librariesOpen}
                expandToggleDisabled={hasScopeQuery}
                onToggle={() => setLibrariesOpen((open) => !open)}
              >
                {filteredLibraries.map((entry) => (
                  <NavTreeItem
                    key={scopeKey(entry.scope, entry.projectId, entry.libraryId)}
                    nodeKey={scopeKey(entry.scope, entry.projectId, entry.libraryId)}
                    label={entry.name}
                    icon={<BookOpen size={14} aria-hidden="true" />}
                    selected={selection.kind === 'scope' && sameScope(selection, entry)}
                    disabled={navBusy}
                    meta={!entry.canWrite ? <Lock size={13} aria-label="只读" /> : undefined}
                    actions={
                      entry.canDelete && entry.libraryId ? (
                        <Button
                          variant="quiet"
                          className="icon-button"
                          disabled={navBusy}
                          aria-label={`删除记忆库 ${entry.name}`}
                          onClick={() => {
                            setDeleteLibraryError(null)
                            setDeleteLibraryTarget(entry)
                          }}
                        >
                          <Trash2 size={13} />
                        </Button>
                      ) : undefined
                    }
                    onSelect={() => requestSelection({ kind: 'scope', scope: 'library', ...(entry.libraryId ? { libraryId: entry.libraryId } : {}) })}
                  />
                ))}
                {!hasScopeQuery || librariesGroupMatches ? (
                  <NavTreeItem
                    nodeKey="action:new-library"
                    muted
                    label="新建记忆库"
                    icon={<Plus size={14} aria-hidden="true" />}
                    disabled={navBusy}
                    onSelect={openCreateLibrary}
                  />
                ) : null}
              </NavTreeItem>
            ) : null}
            {showArchivedNav ? (
              <NavTreeItem
                nodeKey="view:archived"
                label="已归档"
                icon={<Archive size={14} aria-hidden="true" />}
                selected={selection.kind === 'archived'}
                disabled={navBusy}
                onSelect={() => requestSelection({ kind: 'archived' })}
              />
            ) : null}
          </NavTreeItem>
        ) : null}

        {showTablesGroup ? (
          <NavTreeItem
            className="memory-nav-section"
            nodeKey="group:tables"
            emphasis="root"
            label="数据表格"
            icon={<Table2 size={15} aria-hidden="true" />}
            expandable
            expanded={hasScopeQuery || tablesGroupOpen}
            expandToggleDisabled={hasScopeQuery}
            onToggle={() => setTablesGroupOpen((open) => !open)}
            onSelect={() => {
              setTablesGroupOpen(true)
              if (selection.kind !== 'tables') requestSelection({ kind: 'tables', scope: 'personal' })
            }}
          >
            {showPersonalTables ? (
              <NavTreeItem
                nodeKey="tables:personal"
                label="个人表格"
                icon={<Table2 size={14} aria-hidden="true" />}
                expandable={filteredPersonalTables.length > 0}
                expanded={hasScopeQuery || personalTablesOpen}
                expandToggleDisabled={hasScopeQuery}
                onToggle={() => setPersonalTablesOpen((open) => !open)}
                selected={selection.kind === 'tables' && selection.scope === 'personal' && !selection.tableId}
                disabled={navBusy}
                actions={
                  <Button
                    variant="quiet"
                    className="icon-button"
                    disabled={navBusy}
                    aria-label="新建个人表格"
                    onClick={() => {
                      setDrawer(false)
                      setCreateTableTarget({ scope: 'personal', label: '个人表格' })
                    }}
                  >
                    <Plus size={13} />
                  </Button>
                }
                onSelect={() => requestSelection({ kind: 'tables', scope: 'personal' })}
              >
                {filteredPersonalTables.map((tbl) => (
                  <NavTreeItem
                    key={tbl.id}
                    nodeKey={`table:${tbl.id}`}
                    label={tbl.name}
                    icon={<Table2 size={13} aria-hidden="true" />}
                    selected={selection.kind === 'tables' && selection.tableId === tbl.id}
                    disabled={navBusy}
                    onSelect={() => requestSelection({ kind: 'tables', scope: 'personal', tableId: tbl.id })}
                  />
                ))}
              </NavTreeItem>
            ) : null}
            {showProjectTables ? (
              <NavTreeItem
                nodeKey="tables:project"
                label="项目表格"
                icon={<FolderKanban size={14} aria-hidden="true" />}
                expandable={filteredTableProjects.length > 0}
                expanded={hasScopeQuery || projectTablesOpen}
                expandToggleDisabled={hasScopeQuery}
                onToggle={() => setProjectTablesOpen((open) => !open)}
                selected={selection.kind === 'tables' && selection.scope === 'project' && !selection.projectId && !selection.tableId}
                disabled={navBusy}
                onSelect={() => requestSelection({ kind: 'tables', scope: 'project' })}
              >
                {filteredTableProjects.map(({ project, tables: projectTables }) => {
                  const canCreateProjectTable = project.myRole === 'owner' || project.myRole === 'admin' || project.myRole === 'editor'
                  const isProjectExpanded = openTableProjects[project.id] ?? true
                  return (
                    <NavTreeItem
                      key={`tables:project:${project.id}`}
                      nodeKey={`tables:project:${project.id}`}
                      label={project.name}
                      icon={<FolderKanban size={13} aria-hidden="true" />}
                      expandable={projectTables.length > 0}
                      expanded={hasScopeQuery || isProjectExpanded}
                      expandToggleDisabled={hasScopeQuery}
                      onToggle={() => setOpenTableProjects((prev) => ({ ...prev, [project.id]: !isProjectExpanded }))}
                      selected={selection.kind === 'tables' && selection.scope === 'project' && selection.projectId === project.id && !selection.tableId}
                      disabled={navBusy}
                      actions={
                        canCreateProjectTable ? (
                          <Button
                            variant="quiet"
                            className="icon-button"
                            disabled={navBusy}
                            aria-label={`在项目 ${project.name} 新建表格`}
                            onClick={() => {
                              setDrawer(false)
                              setCreateTableTarget({ scope: 'project', projectId: project.id, label: project.name })
                            }}
                          >
                            <Plus size={13} />
                          </Button>
                        ) : undefined
                      }
                      onSelect={() => requestSelection({ kind: 'tables', scope: 'project', projectId: project.id })}
                    >
                      {projectTables.map((tbl) => (
                        <NavTreeItem
                          key={tbl.id}
                          nodeKey={`table:${tbl.id}`}
                          label={tbl.name}
                          icon={<Table2 size={13} aria-hidden="true" />}
                          selected={selection.kind === 'tables' && selection.tableId === tbl.id}
                          disabled={navBusy}
                          onSelect={() => requestSelection({ kind: 'tables', scope: 'project', projectId: project.id, tableId: tbl.id })}
                        />
                      ))}
                    </NavTreeItem>
                  )
                })}
              </NavTreeItem>
            ) : null}
          </NavTreeItem>
        ) : null}

        {showMessagesGroup ? (
          <NavTreeItem
            className="memory-nav-section"
            nodeKey="group:messages"
            emphasis="root"
            label="消息"
            icon={<Bell size={15} aria-hidden="true" />}
            selected={selection.kind === 'messages' && selection.view === 'overview'}
            meta={!messagesGroupOpen && msgOpenCount > 0 ? <span className="msg-tree-badge">{msgOpenCount}</span> : undefined}
            expandable
            expanded={hasScopeQuery || messagesGroupOpen}
            expandToggleDisabled={hasScopeQuery}
            onToggle={() => setMessagesGroupOpen((open) => !open)}
            onSelect={() => {
              setMessagesGroupOpen(true)
              requestSelection({ kind: 'messages', view: 'overview' })
            }}
          >
            {showMessageInbox ? (
              <NavTreeItem
                nodeKey="messages:inbox"
                label="待处理"
                icon={<Inbox size={14} aria-hidden="true" />}
                selected={selection.kind === 'messages' && selection.view === 'inbox'}
                disabled={navBusy}
                meta={
                  msgOpenCount > 0 ? (
                    <span className="msg-tree-badge" aria-label={`${msgOpenCount} 项待处理`}>
                      {msgOpenCount}
                    </span>
                  ) : undefined
                }
                onSelect={() => requestSelection({ kind: 'messages', view: 'inbox' })}
              />
            ) : null}

            {showMessageRoutes ? (
              <NavTreeItem
                nodeKey="messages:routes"
                label="路由"
                icon={<GitBranch size={14} aria-hidden="true" />}
                expandable={filteredMsgRoutes.length > 0}
                expanded={hasScopeQuery || msgRoutesOpen}
                expandToggleDisabled={hasScopeQuery}
                onToggle={() => setMsgRoutesOpen((open) => !open)}
                selected={selection.kind === 'messages' && selection.view === 'routes' && !selection.routeId}
                disabled={navBusy}
                actions={
                  <Button
                    variant="quiet"
                    className="icon-button"
                    disabled={navBusy}
                    aria-label="新建路由"
                    onClick={() => {
                      setDrawer(false)
                      setMsgRoutesOpen(true)
                      requestSelection({ kind: 'messages', view: 'routes' })
                    }}
                  >
                    <Plus size={13} />
                  </Button>
                }
                onSelect={() => requestSelection({ kind: 'messages', view: 'routes' })}
              >
                {filteredMsgRoutes.map((route) => (
                  <NavTreeItem
                    key={route.id}
                    nodeKey={`route:${route.id}`}
                    label={route.name}
                    icon={<StatusDot tone={route.enabled ? 'online' : 'idle'} label={route.enabled ? '已启用' : '已停用'} />}
                    selected={selection.kind === 'messages' && selection.view === 'routes' && selection.routeId === route.id}
                    disabled={navBusy}
                    onSelect={() => requestSelection({ kind: 'messages', view: 'routes', routeId: route.id })}
                  />
                ))}
              </NavTreeItem>
            ) : null}

            {showMessageSources ? (
              <NavTreeItem
                nodeKey="messages:sources"
                label="事件源"
                icon={<Radio size={14} aria-hidden="true" />}
                expandable={filteredMsgSources.length > 0}
                expanded={hasScopeQuery || msgSourcesOpen}
                expandToggleDisabled={hasScopeQuery}
                onToggle={() => setMsgSourcesOpen((open) => !open)}
                selected={selection.kind === 'messages' && selection.view === 'sources' && !selection.sourceId}
                disabled={navBusy}
                actions={
                  <Button
                    variant="quiet"
                    className="icon-button"
                    disabled={navBusy}
                    aria-label="新建事件源"
                    onClick={() => {
                      setDrawer(false)
                      setMsgSourcesOpen(true)
                      requestSelection({ kind: 'messages', view: 'sources' })
                    }}
                  >
                    <Plus size={13} />
                  </Button>
                }
                onSelect={() => requestSelection({ kind: 'messages', view: 'sources' })}
              >
                {filteredMsgSources.map((src) => (
                  <NavTreeItem
                    key={src.id}
                    nodeKey={`source:${src.id}`}
                    label={src.name}
                    icon={src.channelProvider ? <ProviderIcon provider={src.channelProvider} size={13} /> : <Radio size={13} aria-hidden="true" />}
                    selected={selection.kind === 'messages' && selection.view === 'sources' && selection.sourceId === src.id}
                    disabled={navBusy}
                    onSelect={() => requestSelection({ kind: 'messages', view: 'sources', sourceId: src.id })}
                  />
                ))}
              </NavTreeItem>
            ) : null}

            {showMessageChannels ? (
              <NavTreeItem
                nodeKey="messages:channels"
                label="收发渠道"
                icon={<Plug size={14} aria-hidden="true" />}
                expandable={filteredMsgChannels.length > 0}
                expanded={hasScopeQuery || msgChannelsOpen}
                expandToggleDisabled={hasScopeQuery}
                onToggle={() => setMsgChannelsOpen((open) => !open)}
                selected={selection.kind === 'messages' && selection.view === 'channels' && !selection.channelId}
                disabled={navBusy}
                actions={
                  <Button
                    variant="quiet"
                    className="icon-button"
                    disabled={navBusy}
                    aria-label="新建收发渠道"
                    onClick={() => {
                      setDrawer(false)
                      setMsgChannelsOpen(true)
                      requestSelection({ kind: 'messages', view: 'channels' })
                    }}
                  >
                    <Plus size={13} />
                  </Button>
                }
                onSelect={() => requestSelection({ kind: 'messages', view: 'channels' })}
              >
                {filteredMsgChannels.map((ch) => (
                  <NavTreeItem
                    key={ch.id}
                    nodeKey={`channel:${ch.id}`}
                    label={ch.name}
                    icon={<ProviderIcon provider={ch.provider} size={13} />}
                    meta={<StatusDot tone={channelVisualTone(ch)} label={channelStatusDotTitle(ch)} />}
                    selected={selection.kind === 'messages' && selection.view === 'channels' && selection.channelId === ch.id}
                    disabled={navBusy}
                    onSelect={() => requestSelection({ kind: 'messages', view: 'channels', channelId: ch.id })}
                  />
                ))}
              </NavTreeItem>
            ) : null}

            {showMessageRuns ? (
              <NavTreeItem
                nodeKey="messages:runs"
                label="批量运行"
                icon={<Zap size={14} aria-hidden="true" />}
                expandable={filteredMsgRuns.length > 0}
                expanded={hasScopeQuery || msgRunsOpen}
                expandToggleDisabled={hasScopeQuery}
                onToggle={() => setMsgRunsOpen((open) => !open)}
                selected={selection.kind === 'messages' && selection.view === 'runs' && !selection.runId}
                disabled={navBusy}
                actions={
                  <Button
                    variant="quiet"
                    className="icon-button"
                    disabled={navBusy}
                    aria-label="新建批量运行"
                    onClick={() => {
                      setDrawer(false)
                      setMsgRunsOpen(true)
                      requestSelection({ kind: 'messages', view: 'runs' })
                    }}
                  >
                    <Plus size={13} />
                  </Button>
                }
                onSelect={() => requestSelection({ kind: 'messages', view: 'runs' })}
              >
                {filteredMsgRuns.slice(0, 8).map((run) => (
                  <NavTreeItem
                    key={run.id}
                    nodeKey={`run:${run.id}`}
                    label={run.name}
                    icon={<Zap size={13} aria-hidden="true" />}
                    meta={
                      <StatusDot
                        tone={
                          run.status === 'running'
                            ? 'running'
                            : run.status === 'paused'
                              ? 'warning'
                              : run.status === 'completed'
                                ? 'online'
                                : run.status === 'completed_with_errors'
                                  ? 'error'
                                  : 'idle'
                        }
                        label={batchRunStatusLabels[run.status]}
                      />
                    }
                    selected={selection.kind === 'messages' && selection.view === 'runs' && selection.runId === run.id}
                    disabled={navBusy}
                    onSelect={() => requestSelection({ kind: 'messages', view: 'runs', runId: run.id })}
                  />
                ))}
              </NavTreeItem>
            ) : null}
          </NavTreeItem>
        ) : null}

        {showFilesGroup ? (
          <NavTreeItem
            className="memory-nav-section"
            nodeKey="group:files"
            emphasis="root"
            label="文件"
            selected={enableUnifiedDrive && selection.kind === 'storage-admin'}
            disabled={navBusy}
            icon={<FolderOpen size={15} aria-hidden="true" />}
            expandable
            expanded={hasScopeQuery || filesGroupOpen}
            expandToggleDisabled={hasScopeQuery}
            onToggle={() => setFilesGroupOpen((open) => !open)}
            actions={
              enableUnifiedDrive ? (
                <Button
                  variant="quiet"
                  className="icon-button"
                  disabled={navBusy}
                  aria-label="新建私人存储卷"
                  onClick={() => {
                    setDrawer(false)
                    setQuickCreateVolumeOpen(true)
                  }}
                >
                  <Plus size={13} aria-hidden="true" />
                </Button>
              ) : undefined
            }
            onSelect={() => {
              setFilesGroupOpen(true)
              if (enableUnifiedDrive) {
                requestSelection({ kind: 'storage-admin' })
              } else if (selection.kind !== 'files') {
                requestSelection({ kind: 'files' })
              }
            }}
          >
            {enableUnifiedDrive ? (
              <>
                {filteredDriveHomes.map((vol) => (
                  <NavTreeItem
                    key={`drive:${vol.id}`}
                    nodeKey={`drive:${vol.id}`}
                    label={vol.name || '平台个人空间'}
                    icon={<Home size={14} aria-hidden="true" />}
                    selected={selection.kind === 'storage-volume' && selection.volumeId === vol.id}
                    disabled={navBusy}
                    onSelect={() => requestSelection({ kind: 'storage-volume', volumeId: vol.id })}
                  />
                ))}
                {filteredDrivePersonals.map((vol) => (
                  <NavTreeItem
                    key={`drive:${vol.id}`}
                    nodeKey={`drive:${vol.id}`}
                    label={vol.name}
                    icon={<HardDrive size={14} aria-hidden="true" />}
                    selected={selection.kind === 'storage-volume' && selection.volumeId === vol.id}
                    disabled={navBusy}
                    onSelect={() => requestSelection({ kind: 'storage-volume', volumeId: vol.id })}
                  />
                ))}
                {filteredDriveProjects.map((vol) => (
                  <NavTreeItem
                    key={`drive:${vol.id}`}
                    nodeKey={`drive:${vol.id}`}
                    label={`项目空间 · ${vol.name}`}
                    icon={<FolderKanban size={14} aria-hidden="true" />}
                    selected={selection.kind === 'storage-volume' && selection.volumeId === vol.id}
                    disabled={navBusy}
                    meta={!vol.writable ? <Lock size={12} aria-label="只读" /> : undefined}
                    onSelect={() => requestSelection({ kind: 'storage-volume', volumeId: vol.id })}
                  />
                ))}
                {filteredDriveGlobals.map((vol) => (
                  <NavTreeItem
                    key={`drive:${vol.id}`}
                    nodeKey={`drive:${vol.id}`}
                    label={vol.name || '全局根空间'}
                    icon={<Globe size={14} aria-hidden="true" />}
                    selected={selection.kind === 'storage-volume' && selection.volumeId === vol.id}
                    disabled={navBusy}
                    meta={<span className="nav-tree-count">管理</span>}
                    onSelect={() => requestSelection({ kind: 'storage-volume', volumeId: vol.id })}
                  />
                ))}
              </>
            ) : (
              <>
                {showPersonalFiles ? (
                  <NavTreeItem
                    nodeKey="files:personal"
                    label="个人文件"
                    icon={<File size={14} aria-hidden="true" />}
                    selected={selection.kind === 'files' && !selection.projectId}
                    disabled={navBusy}
                    onSelect={() => requestSelection({ kind: 'files' })}
                  />
                ) : null}
                {filteredFileProjects.map((project) => (
                  <NavTreeItem
                    key={`files:project:${project.id}`}
                    nodeKey={`files:project:${project.id}`}
                    label={`项目文件 · ${project.name}`}
                    icon={<FolderKanban size={14} aria-hidden="true" />}
                    selected={selection.kind === 'files' && selection.projectId === project.id}
                    disabled={navBusy}
                    onSelect={() => requestSelection({ kind: 'files', projectId: project.id })}
                  />
                ))}
              </>
            )}
          </NavTreeItem>
        ) : null}
      </NavTree>
      {!hasVisibleNav ? <p className="rail-hint">没有匹配的导航项</p> : null}
    </SectionRail>
  )

  if (api.hasLegacyCredential) {
    return (
      <main className="module-main" aria-label="信息">
        <div className="module-empty">
          <Database size={30} aria-hidden="true" />
          <h2>信息属于你的账户</h2>
          <p>请在账户页面使用邮箱登录后访问记忆、数据表格、消息与文件。</p>
        </div>
      </main>
    )
  }

  const editorReadOnly = readOnly || detail?.status === 'archived'
  const saveDisabled = busy || detailLoading || editorReadOnly || !dirty
  const editorResourceKey = `${identity}:memory:item:${selectedId ?? ''}`
  const isSearchMode = Boolean(debouncedQuery.trim())
  const isTreeMode = selection.kind === 'scope' && !isSearchMode
  const { roots: treeRoots, deferredNodes } = isTreeMode
    ? partitionMemoryTree(items, hasMoreItems)
    : { roots: [] as MemoryTreeNode[], deferredNodes: [] as MemoryTreeNode[] }
  const canCreateChildInScope = selection.kind === 'scope' && Boolean(selectionScope?.canWrite)

  function handleOpenMemoryResource(item: ResourceActivityData) {
    if (item.action === 'deleted') return
    if (item.resourceKind === 'memory') {
      navigateToMemory(item.resourceId)
      return
    }
    if (item.resourceKind === 'table') {
      const found = allTables.find((entry) => entry.id === item.resourceId)
      if (found) {
        setTablesGroupOpen(true)
        if (found.scope === 'personal') {
          setPersonalTablesOpen(true)
        } else {
          setProjectTablesOpen(true)
          if (found.projectId) setOpenTableProjects((prev) => ({ ...prev, [found.projectId!]: true }))
        }
        requestSelection({
          kind: 'tables',
          scope: found.scope,
          ...(found.projectId ? { projectId: found.projectId } : {}),
          tableId: found.id,
        })
        return
      }
      if (onOpenResource) {
        onOpenResource(item)
        return
      }
      requestSelection({ kind: 'tables', scope: 'personal', tableId: item.resourceId })
      return
    }
    if (onOpenResource) {
      onOpenResource(item)
      return
    }
    if (item.resourceKind === 'session' && onOpenSession) {
      onOpenSession(item.resourceId)
    }
  }

  function renderTreeNode(node: MemoryTreeNode, depth: number) {
    const hasLoadedChildren = node.children.length > 0
    const childBadgeCount = Math.max(node.children.length, node.childCount ?? 0)
    const hasUnloadedChildren = hasMoreItems && (node.childCount ?? 0) > node.children.length
    const canExpand = hasLoadedChildren || hasUnloadedChildren
    const isExpanded = treeExpandedOverrides[node.id] ?? (hasLoadedChildren && depth < 2)
    const isSelected = node.id === selectedId
    return (
      <div className="memory-tree-item" key={node.id} data-depth={depth}>
        <div className={`memory-tree-node-row${isSelected ? ' is-selected' : ''}`}>
          {canExpand ? (
            <button
              type="button"
              className="memory-tree-chevron"
              aria-label={isExpanded ? '收起子文档' : '展开子文档'}
              aria-expanded={isExpanded}
              onClick={() => {
                toggleTreeNode(node.id, isExpanded)
                if (!isExpanded && hasUnloadedChildren && !loadingMore && !listLoading) {
                  void loadMore()
                }
              }}
            >
              {isExpanded ? <ChevronDown size={13} aria-hidden="true" /> : <ChevronRight size={13} aria-hidden="true" />}
            </button>
          ) : (
            <span className="memory-tree-spacer" aria-hidden="true" />
          )}
          <button
            type="button"
            aria-current={isSelected}
            title={node.summary ? `${node.title} · ${node.summary}` : node.title}
            className={`memory-tree-main${isSelected ? ' memory-row-active' : ''}`}
            disabled={busy}
            onClick={() => choose(node.id)}
          >
            <span className="memory-tree-icon" aria-hidden="true">
              {childBadgeCount > 0 ? <BookOpen size={14} /> : <FileText size={14} />}
            </span>
            <span className="memory-tree-title">{node.title}</span>
            <span className="sr-only">
              {node.summary ? ` ${node.summary}` : ''}
              {node.tags.length ? ` ${node.tags.join(' ')}` : ''}
            </span>
            {node.pinned ? (
              <span className="memory-tree-meta">
                <Pin size={12} aria-label="置顶" className="memory-tree-pin" />
              </span>
            ) : null}
          </button>
          {canCreateChildInScope ? (
            <Tooltip content="新建子文档">
              <button
                type="button"
                className="memory-tree-add-child"
                aria-label="新建子文档"
                disabled={busy}
                onClick={() => openCreateDialog(node)}
              >
                <Plus size={13} aria-hidden="true" />
              </button>
            </Tooltip>
          ) : null}
        </div>
        {canExpand && isExpanded ? (
          <div className="memory-tree-children" role="group">
            {node.children.map((child) => renderTreeNode(child, depth + 1))}
            {hasUnloadedChildren ? (
              <button
                type="button"
                className="memory-tree-load-more"
                disabled={busy || loadingMore || listLoading}
                onClick={() => void loadMore()}
              >
                {loadingMore ? '正在加载子文档…' : '加载更多子文档'}
              </button>
            ) : null}
          </div>
        ) : null}
      </div>
    )
  }

  const sameScopeItemsForEditor = detail
    ? items.filter((entry) => entry.status === 'active' && sameScope(entry, detail))
    : []
  const editorBreadcrumbs: MemoryNodeRef[] = detail
    ? (detail.ancestors && detail.ancestors.length > 0
      ? detail.ancestors
      : getMemoryAncestors(sameScopeItemsForEditor, detail.id))
    : []
  const editorParentFallback = detail?.parentId
    ? {
        id: detail.parentId,
        title: editorBreadcrumbs.at(-1)?.title ?? detail.parentId,
      }
    : undefined
  const editorParentOptions = detail
    ? buildParentOptions(sameScopeItemsForEditor, detail.id, editorParentFallback)
    : [{ value: '', label: '无（根文档）' }]
  const editorChildren: MemoryNodeRef[] = detail
    ? (detail.children && detail.children.length > 0
      ? detail.children
      : sameScopeItemsForEditor
          .filter((entry) => entry.parentId === detail.id)
          .map((entry) => ({
            id: entry.id,
            scope: entry.scope,
            ...(entry.projectId ? { projectId: entry.projectId } : {}),
            ...(entry.libraryId ? { libraryId: entry.libraryId } : {}),
            ...(entry.parentId ? { parentId: entry.parentId } : {}),
            title: entry.title,
            summary: entry.summary,
            ...(entry.childCount !== undefined ? { childCount: entry.childCount } : {}),
          })))
    : []
  const activeTitle = draft.title || detail?.title || ''
  const editorHeadings = (detail?.headings ?? []).filter((heading) => heading.level >= 1 && heading.level <= 3)
  const strippedPreviewContent = detail ? stripLeadingMatchingH1(draft.content, activeTitle) : ''
  const leadingH1Stripped = detail ? strippedPreviewContent !== draft.content : false
  const previewHeadings = leadingH1Stripped
    ? editorHeadings.filter(
        (heading, idx) =>
          !(idx === 0 && heading.level === 1 && heading.text.trim().toLocaleLowerCase() === activeTitle.trim().toLocaleLowerCase()),
      )
    : editorHeadings
  const editorLinks: MemoryLinkRef[] = detail?.links ?? []
  const editorBacklinks: MemoryNodeRef[] = detail?.backlinks ?? []
  const hasFooterRelations =
    (editorMode === 'edit' && editorHeadings.length > 0) ||
    editorLinks.length > 0 ||
    editorBacklinks.length > 0
  const previewMarkdown = detail
    ? preprocessMemoryWikilinks(strippedPreviewContent, detail.links, sameScopeItemsForEditor)
    : ''
  const mergedRelatedHits = isSearchMode ? mergeRelatedHits(relatedHits) : []

  const refFilterQuery = insertRefFilter.trim().toLocaleLowerCase()
  const refMemoryCandidates = detail
    ? sameScopeItemsForEditor.filter(
        (entry) =>
          entry.id !== detail.id &&
          (!refFilterQuery ||
            entry.title.toLocaleLowerCase().includes(refFilterQuery) ||
            entry.aliases?.some((alias) => alias.toLocaleLowerCase().includes(refFilterQuery))),
      )
    : []
  const refTableCandidates = allTables.filter(
    (tbl) => !refFilterQuery || tbl.name.toLocaleLowerCase().includes(refFilterQuery),
  )

  function handleInsertReference(label: string, uri: string) {
    if (editorReadOnly || busy || detailLoading) return
    updateDraft({ content: appendReferenceLink(draft.content, label, uri) })
    setInsertRefOpen(false)
    setInsertRefFilter('')
  }

  function normalizeHeadingTextForMatch(raw: string): string {
    return raw
      .replace(/\[([^\]\n]+)\]\([^)\n]+\)/g, '$1')
      .replace(/[*_`~]/g, '')
      .trim()
      .toLocaleLowerCase()
  }

  function scrollToPreviewHeading(tocIndex: number, targetText: string, targetLevel: number) {
    const container = previewBodyRef.current
    if (!container) return
    const renderedHeadings = Array.from(container.querySelectorAll('h1, h2, h3')).filter((el) =>
      Boolean(el.textContent?.trim()),
    )
    if (renderedHeadings.length === 0) return

    let match: Element | undefined
    if (renderedHeadings.length === previewHeadings.length && renderedHeadings[tocIndex]) {
      match = renderedHeadings[tocIndex]
    } else {
      const normalized = normalizeHeadingTextForMatch(targetText)
      let sameLevelAndTextOccurrence = 0
      let sameTextOccurrence = 0
      for (let i = 0; i < tocIndex && i < previewHeadings.length; i += 1) {
        if (normalizeHeadingTextForMatch(previewHeadings[i].text) === normalized) {
          sameTextOccurrence += 1
          if (previewHeadings[i].level === targetLevel) {
            sameLevelAndTextOccurrence += 1
          }
        }
      }
      const exactLevelMatches = renderedHeadings.filter(
        (el) =>
          el.tagName.toLowerCase() === `h${targetLevel}` &&
          normalizeHeadingTextForMatch(el.textContent ?? '') === normalized,
      )
      const anyLevelMatches = renderedHeadings.filter(
        (el) => normalizeHeadingTextForMatch(el.textContent ?? '') === normalized,
      )
      match =
        exactLevelMatches[sameLevelAndTextOccurrence] ??
        anyLevelMatches[sameTextOccurrence] ??
        exactLevelMatches[0] ??
        anyLevelMatches[0] ??
        renderedHeadings[tocIndex]
    }

    if (match && typeof match.scrollIntoView === 'function') {
      match.scrollIntoView({ behavior: 'smooth', block: 'start' })
    }
  }

  const relationStripNode = detail && hasFooterRelations ? (
    <aside className="memory-relations" aria-label="文档关联与大纲">
      {editorMode === 'edit' && editorHeadings.length > 0 ? (
        <section className="memory-relation-section">
          <div className="memory-relation-section-head">
            <ListTree size={12} aria-hidden="true" />
            <span>章节大纲</span>
          </div>
          <ul className="memory-outline-list">
            {editorHeadings.map((heading) => (
              <li
                key={`${heading.line}:${heading.slug}:${heading.text}`}
                className="memory-outline-item"
                style={{ paddingLeft: `${Math.max(0, heading.level - 1) * 12}px` }}
              >
                <span className="memory-outline-text">{heading.text}</span>
                {heading.line > 0 ? <span className="memory-outline-line">L{heading.line}</span> : null}
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {editorLinks.length > 0 ? (
        <section className="memory-relation-section">
          <div className="memory-relation-section-head">
            <ArrowUpRight size={12} aria-hidden="true" />
            <span>引用了</span>
          </div>
          <div className="memory-relation-chips">
            {editorLinks.map((link, idx) => {
              const displayLabel = link.title || link.label || link.targetId
              const isUnresolved = !link.targetId || (link.kind === 'memory' && !link.resolved)
              if (isUnresolved) {
                return (
                  <span key={`${link.kind}:${link.targetId}:${idx}`} className="memory-relation-chip is-unresolved">
                    <MemoryLinkKindIcon kind={link.kind} />
                    <span>{displayLabel}</span>
                    <em>未解析</em>
                  </span>
                )
              }
              return (
                <button
                  key={`${link.kind}:${link.targetId}:${idx}`}
                  type="button"
                  className="memory-relation-chip"
                  disabled={busy}
                  title={link.summary || displayLabel}
                  onClick={() =>
                    handleOpenMemoryResource({
                      resourceKind: link.kind,
                      action: 'found',
                      resourceId: link.targetId,
                      title: displayLabel,
                    })
                  }
                >
                  <MemoryLinkKindIcon kind={link.kind} />
                  <span>{displayLabel}</span>
                  <em>{linkKindLabels[link.kind]}</em>
                </button>
              )
            })}
          </div>
        </section>
      ) : null}
      {editorBacklinks.length > 0 ? (
        <section className="memory-relation-section">
          <div className="memory-relation-section-head">
            <ArrowDownLeft size={12} aria-hidden="true" />
            <span>被引用</span>
          </div>
          <div className="memory-relation-chips">
            {editorBacklinks.map((ref) => (
              <button
                key={ref.id}
                type="button"
                className="memory-relation-chip"
                disabled={busy}
                title={ref.summary || ref.title}
                onClick={() => navigateToMemory(ref.id)}
              >
                <BookOpen size={13} aria-hidden="true" />
                <span>{ref.title}</span>
              </button>
            ))}
          </div>
        </section>
      ) : null}
    </aside>
  ) : null

  const editorNode = detailReady && detail ? (
    <form className="memory-editor" onSubmit={(event) => { event.preventDefault(); void save() }}>
      <div className="memory-editor-scroll">
        <div className={`memory-editor-topbar${editorMode === 'preview' && previewHeadings.length > 0 ? ' has-toc' : ''}`}>
          {editorBreadcrumbs.length > 0 ? (
            <nav className="memory-breadcrumb" aria-label="文档路径">
              {editorBreadcrumbs.map((ancestor) => (
                <span className="memory-breadcrumb-seg" key={ancestor.id}>
                  <button
                    type="button"
                    className="memory-breadcrumb-link"
                    disabled={busy}
                    onClick={() => navigateToMemory(ancestor.id)}
                  >
                    {ancestor.title}
                  </button>
                  <span className="memory-breadcrumb-sep" aria-hidden="true">/</span>
                </span>
              ))}
              <span className="memory-breadcrumb-current" aria-current="page">{activeTitle}</span>
            </nav>
          ) : (
            <span className="memory-editor-scope-crumb">{selectedScope?.name ?? visibleScopeName}</span>
          )}
          <div className="memory-mode-switch" role="group" aria-label="视图模式">
            <button
              type="button"
              className={`memory-mode-btn${editorMode === 'edit' ? ' is-active' : ''}`}
              aria-pressed={editorMode === 'edit'}
              onClick={() => setEditorMode('edit')}
            >
              <Pencil size={12} aria-hidden="true" />
              <span>编辑</span>
            </button>
            <button
              type="button"
              className={`memory-mode-btn${editorMode === 'preview' ? ' is-active' : ''}`}
              aria-pressed={editorMode === 'preview'}
              onClick={() => { setEditorMode('preview'); setInsertRefOpen(false) }}
            >
              <Eye size={12} aria-hidden="true" />
              <span>预览</span>
            </button>
          </div>
        </div>

        {editorMode === 'preview' ? (
          <div className={`memory-preview-layout${previewHeadings.length > 0 ? ' has-toc' : ''}`}>
            <div className="memory-preview-main">
              <article className="memory-preview-article" aria-label="记忆阅读预览">
                <header className="memory-preview-header">
                  <div className="memory-preview-title-row">
                    <h2>{activeTitle}</h2>
                    {detail.status === 'archived' || draft.pinned ? (
                      <div className="memory-preview-badges">
                        {detail.status === 'archived' ? <span className="memory-status memory-status-archived">{statusLabels[detail.status]}</span> : null}
                        {draft.pinned ? <span className="memory-pinned"><Pin size={12} aria-hidden="true" />置顶</span> : null}
                      </div>
                    ) : null}
                  </div>
                  {draft.summary ? <p className="memory-preview-summary">{draft.summary}</p> : null}
                  {(parseTags(draft.tags).length > 0 || parseAliases(draft.aliases).length > 0) ? (
                    <div className="memory-preview-meta-chips">
                      {parseTags(draft.tags).map((entry) => (
                        <span className="memory-meta-pill" key={`tag:${entry}`}>#{entry}</span>
                      ))}
                      {parseAliases(draft.aliases).map((alias) => (
                        <span className="memory-meta-pill" key={`alias:${alias}`}>{alias}</span>
                      ))}
                    </div>
                  ) : null}
                </header>
                {previewHeadings.length > 0 ? (
                  <details className="memory-toc-inline">
                    <summary>
                      <ListTree size={12} aria-hidden="true" />
                      <span>章节大纲</span>
                    </summary>
                    <ul className="memory-toc-list">
                      {previewHeadings.map((heading, idx) => (
                        <li key={`inline:${idx}:${heading.line}:${heading.slug}:${heading.text}`} style={{ paddingLeft: `${Math.max(0, heading.level - 1) * 10}px` }}>
                          <button
                            type="button"
                            className="memory-toc-link"
                            onClick={() => scrollToPreviewHeading(idx, heading.text, heading.level)}
                          >
                            {heading.text}
                          </button>
                        </li>
                      ))}
                    </ul>
                  </details>
                ) : null}
                <div className="memory-preview-body" ref={previewBodyRef}>
                  <MessageMarkdown
                    text={previewMarkdown}
                    active={false}
                    historyReady
                    onOpenResource={handleOpenMemoryResource}
                  />
                </div>
                {editorChildren.length > 0 ? (
                  <section className="memory-preview-children" aria-label="子文档">
                    <div className="memory-preview-children-head">
                      <h3>子文档</h3>
                      {canWrite && detail.status === 'active' ? (
                        <Button
                          type="button"
                          variant="quiet"
                          size="sm"
                          disabled={busy}
                          onClick={() => openCreateDialog(detail)}
                        >
                          <Plus size={13} />新建子文档
                        </Button>
                      ) : null}
                    </div>
                    <div className="memory-preview-children-list">
                      {editorChildren.map((child) => (
                        <button
                          key={child.id}
                          type="button"
                          className="memory-preview-child-card"
                          disabled={busy}
                          onClick={() => navigateToMemory(child.id)}
                        >
                          <span className="memory-preview-child-title">
                            <FileText size={13} aria-hidden="true" />
                            <strong>{child.title}</strong>
                          </span>
                          {child.summary ? <span className="memory-preview-child-summary">{child.summary}</span> : null}
                        </button>
                      ))}
                    </div>
                  </section>
                ) : null}
              </article>
              {relationStripNode}
              {(detail.sourceCount ?? detail.sources?.length ?? 0) > 0 ? (
                <details
                  className="memory-sources-disclosure"
                  open={sourcesOpen}
                  onToggle={(event) => {
                    const next = event.currentTarget.open
                    setSourcesOpen(next)
                    if (next && sourcesLoadedId !== detail.id && detail.sources === undefined) {
                      void loadDetailSources(detail.id)
                    }
                  }}
                >
                  <summary>
                    <span>溯源出处（{detail.sourceCount ?? detail.sources?.length ?? 0}）</span>
                    <span className="memory-sources-hint">默认隐藏 · 仅溯源核对时展开</span>
                  </summary>
                  {sourcesLoading ? (
                    <p className="memory-sources-empty">正在加载溯源出处…</p>
                  ) : (detail.sources ?? []).length > 0 ? (
                    <ul className="memory-sources-list">
                      {(detail.sources ?? []).map((src, idx) => (
                        <li key={`${src.kind}:${src.path}:${idx}`} className="memory-sources-item">
                          <span className="memory-source-kind">{sourceKindLabels[src.kind]}</span>
                          {src.kind === 'url' && /^https?:\/\//i.test(src.path) ? (
                            <a className="memory-source-path" href={src.path} target="_blank" rel="noreferrer">{src.path}</a>
                          ) : (
                            <code className="memory-source-path">{src.path}</code>
                          )}
                          {src.label ? <span className="memory-source-label">{src.label}</span> : null}
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="memory-sources-empty">暂无溯源出处。</p>
                  )}
                </details>
              ) : null}
            </div>
            {previewHeadings.length > 0 ? (
              <nav className="memory-toc-rail" aria-label="章节大纲">
                <p className="memory-toc-rail-title">章节大纲</p>
                <ul className="memory-toc-list">
                  {previewHeadings.map((heading, idx) => (
                    <li key={`rail:${idx}:${heading.line}:${heading.slug}:${heading.text}`} style={{ paddingLeft: `${Math.max(0, heading.level - 1) * 10}px` }}>
                      <button
                        type="button"
                        className="memory-toc-link"
                        onClick={() => scrollToPreviewHeading(idx, heading.text, heading.level)}
                      >
                        {heading.text}
                      </button>
                    </li>
                  ))}
                </ul>
              </nav>
            ) : null}
          </div>
        ) : (
          <div className="memory-edit-column">
            <fieldset className="memory-doc-header" disabled={busy || detailLoading || editorReadOnly}>
              <input
                id={`${editorId}-title`}
                aria-label="记忆标题"
                className="memory-doc-title-input"
                placeholder="无标题文档"
                value={draft.title}
                onChange={(event) => updateDraft({ title: event.target.value })}
              />
              <input
                id={`${editorId}-summary`}
                aria-label="简介"
                className="memory-doc-summary-input"
                placeholder="添加一句话简介，说明何时需要这篇文档…"
                value={draft.summary}
                onChange={(event) => updateDraft({ summary: event.target.value })}
              />
              <div className="memory-prop-grid">
                <div className="memory-prop-row">
                  <span className="memory-prop-label">父文档</span>
                  <div className="memory-prop-value memory-prop-select">
                    <SelectControl
                      label="所属父文档"
                      compact
                      value={draft.parentId}
                      options={editorParentOptions}
                      onChange={(value) => updateDraft({ parentId: value })}
                      disabled={busy || detailLoading || editorReadOnly}
                      placeholder="无（根文档）"
                    />
                  </div>
                </div>
                <div className="memory-prop-row">
                  <label className="memory-prop-label" htmlFor={`${editorId}-tags`}>标签</label>
                  <div className="memory-prop-value">
                    <input
                      id={`${editorId}-tags`}
                      aria-label="记忆标签"
                      className="memory-prop-input"
                      placeholder="逗号或空格分隔…"
                      value={draft.tags}
                      onChange={(event) => updateDraft({ tags: event.target.value })}
                    />
                  </div>
                </div>
                <div className="memory-prop-row">
                  <label className="memory-prop-label" htmlFor={`${editorId}-aliases`}>别名</label>
                  <div className="memory-prop-value">
                    <input
                      id={`${editorId}-aliases`}
                      aria-label="检索别名"
                      className="memory-prop-input"
                      placeholder="逗号分隔，提升检索召回…"
                      value={draft.aliases}
                      onChange={(event) => updateDraft({ aliases: event.target.value })}
                    />
                  </div>
                </div>
                <div className="memory-prop-row">
                  <span className="memory-prop-label">状态</span>
                  <div className="memory-prop-value memory-prop-status-row">
                    <CheckboxControl
                      className="memory-prop-pin"
                      checked={draft.pinned}
                      onChange={(event) => updateDraft({ pinned: event.target.checked })}
                    >
                      置顶显示
                    </CheckboxControl>
                    <span className={`memory-status memory-status-${detail.status}`}>{statusLabels[detail.status]}</span>
                  </div>
                </div>
              </div>
              <details
                className="memory-sources-disclosure memory-sources-editor"
                open={sourcesOpen}
                onToggle={(event) => {
                  const next = event.currentTarget.open
                  setSourcesOpen(next)
                  if (next && sourcesLoadedId !== detail.id && (detail.sourceCount ?? 0) > 0 && detail.sources === undefined) {
                    void loadDetailSources(detail.id)
                  }
                }}
              >
                <summary>
                  <span>溯源出处（{sourcesTouched ? draftSources.length : (detail.sourceCount ?? draftSources.length)}）</span>
                  <span className="memory-sources-hint">平时不暴露 · Agent 按需 --with-sources 读取</span>
                </summary>
                <div className="memory-sources-editor-body">
                  {sourcesLoading ? (
                    <p className="memory-sources-empty">正在加载溯源出处…</p>
                  ) : (
                    <>
                      {draftSources.map((src, idx) => (
                        <div key={`edit-src:${idx}`} className="memory-source-edit-row">
                          <select
                            aria-label="出处类型"
                            className="memory-source-kind-select"
                            value={src.kind}
                            disabled={busy || detailLoading || editorReadOnly}
                            onChange={(event) => {
                              const nextKind = event.target.value as MemorySourceKind
                              setDraftSources((rows) => rows.map((row, i) => (i === idx ? { ...row, kind: nextKind } : row)))
                              setSourcesTouched(true)
                              setDirty(true)
                            }}
                          >
                            {sourceKindOrder.map((kind) => (
                              <option key={kind} value={kind}>{sourceKindLabels[kind]}</option>
                            ))}
                          </select>
                          <input
                            aria-label="出处路径"
                            className="memory-prop-input memory-source-path-input"
                            placeholder="代码目录、文档路径或 URL…"
                            value={src.path}
                            disabled={busy || detailLoading || editorReadOnly}
                            onChange={(event) => {
                              const nextPath = event.target.value
                              setDraftSources((rows) => rows.map((row, i) => (i === idx ? { ...row, path: nextPath } : row)))
                              setSourcesTouched(true)
                              setDirty(true)
                            }}
                          />
                          <input
                            aria-label="出处说明"
                            className="memory-prop-input memory-source-label-input"
                            placeholder="简短说明（可选）"
                            value={src.label ?? ''}
                            disabled={busy || detailLoading || editorReadOnly}
                            onChange={(event) => {
                              const nextLabel = event.target.value
                              setDraftSources((rows) => rows.map((row, i) => (i === idx ? { ...row, label: nextLabel } : row)))
                              setSourcesTouched(true)
                              setDirty(true)
                            }}
                          />
                          {!editorReadOnly ? (
                            <Button
                              type="button"
                              variant="quiet"
                              size="sm"
                              disabled={busy || detailLoading}
                              onClick={() => {
                                setDraftSources((rows) => rows.filter((_, i) => i !== idx))
                                setSourcesTouched(true)
                                setDirty(true)
                              }}
                            >
                              移除
                            </Button>
                          ) : null}
                        </div>
                      ))}
                      {!editorReadOnly ? (
                        <Button
                          type="button"
                          variant="quiet"
                          size="sm"
                          disabled={busy || detailLoading || draftSources.length >= 32}
                          onClick={() => {
                            setDraftSources((rows) => [...rows, { kind: 'code', path: '', label: '' }])
                            setSourcesTouched(true)
                            setDirty(true)
                          }}
                        >
                          <Plus size={12} aria-hidden="true" />添加溯源出处
                        </Button>
                      ) : null}
                    </>
                  )}
                </div>
              </details>
            </fieldset>
            <div className="memory-content-field">
              <div className="memory-content-header">
                <span id={`${editorId}-body-label`} className="memory-content-label">记忆正文</span>
                <span className="memory-body-actions">
                  {!editorReadOnly ? (
                    <Button
                      type="button"
                      variant="quiet"
                      size="sm"
                      className="memory-insert-ref-trigger"
                      disabled={busy || detailLoading}
                      aria-expanded={insertRefOpen}
                      onClick={() => {
                        setInsertRefOpen((current) => !current)
                        setInsertRefFilter('')
                      }}
                    >
                      <Link2 size={12} aria-hidden="true" />
                      <span>插入引用</span>
                    </Button>
                  ) : null}
                  <span className="memory-format-badge">Markdown</span>
                </span>
              </div>
              {insertRefOpen && !editorReadOnly ? (
                <div
                  className="memory-insert-ref-popover"
                  role="region"
                  aria-label="插入平台资源引用"
                  onKeyDown={(event) => {
                    if (event.key === 'Escape') {
                      event.preventDefault()
                      setInsertRefOpen(false)
                    }
                  }}
                >
                  <div className="memory-insert-ref-head">
                    <input
                      aria-label="筛选可引用资源"
                      placeholder="筛选文档或数据表格…"
                      value={insertRefFilter}
                      onChange={(event) => setInsertRefFilter(event.target.value)}
                      autoFocus
                    />
                    <button
                      type="button"
                      className="memory-search-clear"
                      aria-label="关闭引用选择器"
                      onClick={() => setInsertRefOpen(false)}
                    >
                      <X size={13} aria-hidden="true" />
                    </button>
                  </div>
                  <div className="memory-insert-ref-groups">
                    {refMemoryCandidates.length > 0 ? (
                      <div className="memory-insert-ref-group">
                        <span className="memory-insert-ref-group-title">同分区文档</span>
                        <div className="memory-insert-ref-list">
                          {refMemoryCandidates.slice(0, 12).map((item) => (
                            <button
                              key={item.id}
                              type="button"
                              className="memory-insert-ref-option"
                              onClick={() => handleInsertReference(item.title, memoryReferenceUri('memory', item.id))}
                            >
                              <FileText size={13} aria-hidden="true" />
                              <span>{item.title}</span>
                            </button>
                          ))}
                        </div>
                      </div>
                    ) : null}
                    {refTableCandidates.length > 0 ? (
                      <div className="memory-insert-ref-group">
                        <span className="memory-insert-ref-group-title">数据表格</span>
                        <div className="memory-insert-ref-list">
                          {refTableCandidates.slice(0, 12).map((tbl) => (
                            <button
                              key={tbl.id}
                              type="button"
                              className="memory-insert-ref-option"
                              onClick={() => handleInsertReference(tbl.name, memoryReferenceUri('table', tbl.id))}
                            >
                              <Table2 size={13} aria-hidden="true" />
                              <span>{tbl.name}</span>
                            </button>
                          ))}
                        </div>
                      </div>
                    ) : null}
                    {refMemoryCandidates.length === 0 && refTableCandidates.length === 0 ? (
                      <p className="memory-insert-ref-empty">没有可插入的文档或表格。</p>
                    ) : null}
                  </div>
                </div>
              ) : null}
              <ContentEditor
                format="markdown"
                hidePreviewToggle
                aria-label="记忆正文"
                aria-labelledby={`${editorId}-body-label`}
                value={draft.content}
                readOnly={editorReadOnly}
                disabled={busy || detailLoading}
                resourceKey={editorResourceKey}
                onSave={() => { if (!saveDisabled) void save() }}
                onChange={(content) => { if (!editorReadOnly && !busy && !detailLoading) updateDraft({ content }) }}
              />
            </div>
            {relationStripNode}
          </div>
        )}

        <div className={`memory-editor-notes${editorMode === 'preview' && previewHeadings.length > 0 ? ' has-toc' : ''}`}>
          {detail.status === 'archived' ? (
            <p className="rail-hint">
              {readOnly ? '已归档记忆仅可查看，你在此分区为只读成员。' : '已归档记忆仅可查看，可恢复或永久删除。'}
            </p>
          ) : readOnly ? (
            <p className="rail-hint">你在此分区为只读成员，只能查看与检索记忆。</p>
          ) : null}
          {sourceSession ? <p className="rail-hint">来源会话：{sourceSession.title}</p> : null}
        </div>
      </div>
      <footer className="memory-editor-footer">
        <span>{selectedScope?.name ?? visibleScopeName} · 版本 {detail.version}{detail.historyCount ? ` · ${detail.historyCount} 个历史版本` : ''}</span>
        <div className="memory-editor-actions">
          <Button variant="quiet" size="sm" disabled={busy} onClick={() => { setHistoryRevisions([]); setHistoryActionError(null); setRestoreCandidate(null); setHistoryOpen(true) }}>
            <History size={15} />历史
          </Button>
          {detail.status === 'active' && canWrite ? (
            <Button variant="quiet" size="sm" disabled={busy || dirty} onClick={() => void archiveItem()}>
              <Archive size={15} />归档
            </Button>
          ) : null}
          {detail.status === 'archived' && canWrite ? (
            <Button variant="quiet" size="sm" disabled={busy || dirty} onClick={() => void restoreArchived()}>
              <RotateCcw size={15} />恢复生效
            </Button>
          ) : null}
          {canDelete ? (
            <Button
              variant="danger"
              size="sm"
              aria-label="永久删除记忆"
              disabled={busy || dirty}
              onClick={() => { setDeleteError(null); setConfirmDelete(detail) }}
            >
              <Trash2 size={15} />永久删除
            </Button>
          ) : null}
          {detail.status !== 'archived' ? (
            <Button type="submit" size="sm" variant="primary" disabled={saveDisabled}>
              <Save size={15} />{busy ? '保存中…' : '保存'}
            </Button>
          ) : null}
        </div>
      </footer>
    </form>
  ) : selectedId && detailLoading ? (
    <div className="memory-empty">
      <p className="rail-hint" role="status">正在读取记忆…</p>
    </div>
  ) : (
    <div className="memory-empty">
      <div className="memory-empty-content">
        <span className="memory-empty-icon"><Database size={24} strokeWidth={1.5} aria-hidden="true" /></span>
        <h2>{items.length ? '选择一条记忆查看详情' : '暂无共享记忆'}</h2>
        <p>
          {selection.kind === 'scope' && selection.scope === 'global'
            ? '记录跨项目的通用偏好与约定。'
            : selection.kind === 'scope' && selection.scope === 'library'
              ? (selectionScope?.description || '记录可被多个项目联合引用的领域知识与经验。')
              : selection.kind === 'archived'
                ? '已归档记忆可在此查看、恢复或永久删除。'
                : '记录项目背景、关键决策与排障经验。'}
        </p>
        {canCreateAnywhere ? (
          <Button variant="primary" disabled={busy} onClick={() => openCreateDialog()}>
            <Plus size={16} />新建记忆
          </Button>
        ) : null}
      </div>
    </div>
  )

  const selectedFilesProject = selection.kind === 'files' && selection.projectId
    ? projects.find((project) => project.id === selection.projectId)
    : undefined
  const selectedStorageVolume = selection.kind === 'storage-volume'
    ? (driveVolumes.find((vol) => vol.id === selection.volumeId) ?? defaultDriveVolume)
    : undefined

  return (
    <>
      {context()}
      <main className="module-main memory-main" aria-label="信息">
        {selection.kind === 'storage-volume' && enableUnifiedDrive ? (
          selectedStorageVolume ? (
            <StorageExplorerView
              api={api}
              active={active}
              volume={selectedStorageVolume}
              volumes={driveVolumes}
              implementations={storageOverview?.implementations ?? []}
              projects={projects}
              uploadQueue={storageUploadQueue}
              onOpenDrawer={() => setDrawer(true)}
              onOpenStorageAdmin={(tab) => requestSelection({ kind: 'storage-admin', tab })}
              onOverviewChanged={() => setStorageRevision((n) => n + 1)}
              onCloudSkillsChanged={onCloudSkillsChanged}
              onDirtyChange={handleFilesDirtyChange}
              onBusyChange={handleFilesBusyChange}
            />
          ) : (
            <div className="memory-empty">
              <div className="memory-empty-content">
                <span className="memory-empty-icon"><HardDrive size={24} strokeWidth={1.5} aria-hidden="true" /></span>
                <h2>{storageLoading ? '正在加载存储空间…' : '暂无可用存储空间'}</h2>
                <p>{storageError ?? '你可以前往「存储与镜像管理」接入 Node 硬盘或云网盘并创建私人空间。'}</p>
                <div className="storage-chip-row">
                  <Button variant="primary" size="sm" onClick={() => requestSelection({ kind: 'storage-admin', tab: 'devices' })}>
                    <Layers size={14} aria-hidden="true" />前往存储与镜像管理
                  </Button>
                  {storageError ? (
                    <Button variant="quiet" size="sm" onClick={() => setStorageRevision((n) => n + 1)}>重试加载</Button>
                  ) : null}
                </div>
              </div>
            </div>
          )
        ) : selection.kind === 'storage-admin' && enableUnifiedDrive ? (
          <StorageManagementView
            api={api}
            active={active}
            overview={storageOverview}
            loading={storageLoading}
            error={storageError}
            machines={machines}
            currentUserId={currentUserId}
            initialTab={selection.tab ?? 'devices'}
            onRefreshOverview={() => setStorageRevision((n) => n + 1)}
            onOpenVolume={(volumeId) => requestSelection({ kind: 'storage-volume', volumeId })}
            onOpenDrawer={() => setDrawer(true)}
          />
        ) : selection.kind === 'files' ? (
          <InformationFilesPanel
            api={api}
            active={active}
            project={selectedFilesProject}
            sessions={sessions}
            events={events}
            onDirtyChange={handleFilesDirtyChange}
            onBusyChange={handleFilesBusyChange}
            onOpenDrawer={() => setDrawer(true)}
          />
        ) : selection.kind === 'tables' ? (
          activeTable ? (
            <DataTableView
              key={activeTable.id}
              api={api}
              table={activeTable}
              availableTables={allTables}
              projectMembers={activeTable.projectId ? projectDetails?.[activeTable.projectId]?.members : undefined}
              currentUserId={currentUserId}
              active={active}
              onOpenDrawer={() => setDrawer(true)}
              onTableChanged={(updated) => {
                if (updated.scope === 'personal') {
                  setPersonalTables((prev) => prev.map((item) => (item.id === updated.id ? updated : item)))
                } else if (updated.projectId) {
                  setProjectTablesByProject((prev) => ({
                    ...prev,
                    [updated.projectId!]: (prev[updated.projectId!] ?? []).map((item) => (item.id === updated.id ? updated : item)),
                  }))
                }
                onTablesChanged?.()
              }}
              onTableDeleted={(deletedId) => {
                setPersonalTables((prev) => prev.filter((item) => item.id !== deletedId))
                setProjectTablesByProject((prev) => {
                  const next: Record<string, TableSummary[]> = {}
                  for (const [pid, list] of Object.entries(prev)) {
                    next[pid] = list.filter((item) => item.id !== deletedId)
                  }
                  return next
                })
                setSelection({ kind: 'tables', scope: selection.scope, ...(selection.projectId ? { projectId: selection.projectId } : {}) })
                onTablesChanged?.()
              }}
              onNavigateToTable={(targetTableId) => {
                const target = allTables.find((item) => item.id === targetTableId)
                if (target) {
                  requestSelection({
                    kind: 'tables',
                    scope: target.scope,
                    ...(target.projectId ? { projectId: target.projectId } : {}),
                    tableId: target.id,
                  })
                }
              }}
              onBatchRun={(targetTable) => {
                setMessagesGroupOpen(true)
                setMsgRunsOpen(true)
                requestSelection({ kind: 'messages', view: 'runs', prefillTableId: targetTable.id })
              }}
            />
          ) : (() => {
            const selectedProject = selection.projectId ? projects.find((p) => p.id === selection.projectId) : undefined
            const scopeTables = selection.scope === 'personal'
              ? personalTables
              : selection.projectId
                ? (projectTablesByProject[selection.projectId] ?? [])
                : Object.values(projectTablesByProject).flat()
            const canCreateHere = selection.scope === 'personal'
              ? true
              : selectedProject
                ? (selectedProject.myRole === 'owner' || selectedProject.myRole === 'admin' || selectedProject.myRole === 'editor')
                : projects.some((p) => p.myRole === 'owner' || p.myRole === 'admin' || p.myRole === 'editor')
            const firstWritableProject = selectedProject ?? projects.find((p) => p.myRole === 'owner' || p.myRole === 'admin' || p.myRole === 'editor')
            return (
              <>
                <header className="module-toolbar memory-toolbar">
                  <Button variant="quiet" className="icon-button module-context-toggle" aria-label="打开信息导航" onClick={() => setDrawer(true)}>
                    <Menu size={18} />
                  </Button>
                  <div className="memory-heading">
                    <h1>{selectedProject ? `项目表格 · ${selectedProject.name}` : visibleScopeName}</h1>
                  </div>
                  <div className="module-toolbar-actions">
                    {canCreateHere ? (
                      <Button
                        size="sm"
                        variant="primary"
                        onClick={() => {
                          if (selection.scope === 'personal') {
                            setCreateTableTarget({ scope: 'personal', label: '个人表格' })
                          } else if (firstWritableProject) {
                            setCreateTableTarget({ scope: 'project', projectId: firstWritableProject.id, label: firstWritableProject.name })
                          }
                        }}
                      >
                        <Plus size={15} />新建表格
                      </Button>
                    ) : null}
                  </div>
                </header>
                <div className="data-table-empty-wrap">
                  <div className="data-table-empty-card">
                    <span className="memory-empty-icon"><Table2 size={24} strokeWidth={1.5} aria-hidden="true" /></span>
                    <h2>{selection.scope === 'personal' ? '个人数据表格' : selectedProject ? selectedProject.name : '项目数据表格'}</h2>
                    <p>
                      {scopeTables.length > 0
                        ? `当前共 ${scopeTables.length} 张数据表格，可在左侧导航或下方选择打开。`
                        : '暂无数据表格。新建结构化表格以管理多维字段、跨表关联、筛选排序与协作分享。'}
                    </p>
                    <div className="data-table-empty-actions">
                      {scopeTables.slice(0, 6).map((tbl) => (
                        <Button
                          key={tbl.id}
                          variant="default"
                          size="sm"
                          onClick={() =>
                            requestSelection({
                              kind: 'tables',
                              scope: tbl.scope,
                              ...(tbl.projectId ? { projectId: tbl.projectId } : {}),
                              tableId: tbl.id,
                            })
                          }
                        >
                          <Table2 size={13} />{tbl.name}
                        </Button>
                      ))}
                      {canCreateHere ? (
                        <Button
                          variant="primary"
                          size="sm"
                          onClick={() => {
                            if (selection.scope === 'personal') {
                              setCreateTableTarget({ scope: 'personal', label: '个人表格' })
                            } else if (firstWritableProject) {
                              setCreateTableTarget({ scope: 'project', projectId: firstWritableProject.id, label: firstWritableProject.name })
                            }
                          }}
                        >
                          <Plus size={14} />新建表格
                        </Button>
                      ) : null}
                    </div>
                  </div>
                </div>
              </>
            )
          })()
        ) : selection.kind === 'messages' ? (
          <MessagesView
            api={api}
            active={active}
            selection={{
              view: selection.view,
              ...(selection.routeId ? { routeId: selection.routeId } : {}),
              ...(selection.sourceId ? { sourceId: selection.sourceId } : {}),
              ...(selection.channelId ? { channelId: selection.channelId } : {}),
              ...(selection.runId ? { runId: selection.runId } : {}),
              ...(selection.prefillTableId ? { prefillTableId: selection.prefillTableId } : {}),
            }}
            projects={projects}
            sessions={sessions}
            tables={allTables}
            machines={machines}
            residentAgents={residentAgents}
            devices={devices}
            openInteractionCount={msgOpenCount}
            onRefreshOpenCount={triggerRefreshMsgOpenCount}
            onSelect={(next) => requestSelection({ kind: 'messages', ...next })}
            onOpenDrawer={() => setDrawer(true)}
            onOpenSession={onOpenSession}
            onTablesChanged={() => {
              setTablesRevision((n) => n + 1)
              onTablesChanged?.()
            }}
            onTreeDataChanged={handleMessagesTreeDataChanged}
          />
        ) : (
          <>
            <header className="module-toolbar memory-toolbar">
              <Button variant="quiet" className="icon-button module-context-toggle" aria-label="打开信息导航" onClick={() => setDrawer(true)}><Menu size={18} /></Button>
              <div className="memory-heading"><h1>{visibleScopeName}</h1></div>
              <div className="module-toolbar-actions">
                <Button variant="quiet" className="icon-button" aria-label="刷新记忆" title={hasUnsavedWork ? '请先保存或放弃当前修改' : '刷新记忆'} disabled={busy || listLoading || hasUnsavedWork} onClick={refresh}><RefreshCw size={16} /></Button>
                {canCreateAnywhere ? <Button size="sm" variant="primary" disabled={busy} onClick={() => openCreateDialog()}><Plus size={15} />新建记忆</Button> : null}
              </div>
            </header>
            {conflict ? (
              <div className="memory-feedback">
                <Notice tone="warning">
                  <span>记忆已在别处更新，当前编辑尚未保存。请载入最新版本后再修改。</span>
                  <Button size="sm" variant="quiet" disabled={busy} onClick={requestReload}>载入最新版本</Button>
                </Notice>
              </div>
            ) : null}
            {error ? (
              <div className="memory-feedback">
                <Notice tone="error">{error}</Notice>
              </div>
            ) : null}
            {versionChanged && !conflict ? (
              <div className="memory-feedback">
                <Notice tone="info">
                  <span>云端已有新版本，当前编辑器保留先前内容。</span>
                  <Button size="sm" variant="quiet" disabled={busy} onClick={requestReload}>载入新版本</Button>
                </Notice>
              </div>
            ) : null}
            <div className="memory-panes">
              <section className="memory-list" aria-label="记忆列表">
                <div className="memory-list-heading">
                  <h2>文档目录</h2>
                  {listLoading ? (
                    <p className="memory-list-meta">正在加载…</p>
                  ) : isSearchMode && searchStats?.truncated ? (
                    <p className="memory-list-meta">结果已截断</p>
                  ) : null}
                </div>
                <div className="memory-list-toolbar">
                  <label className="memory-search">
                    <Search size={13} aria-hidden="true" />
                    <input
                      aria-label="搜索记忆"
                      placeholder="搜索文档…"
                      value={query}
                      onChange={(event) => setQuery(event.target.value)}
                    />
                    {query ? (
                      <Tooltip content="清空搜索">
                        <button
                          type="button"
                          className="memory-search-clear"
                          aria-label="清空搜索"
                          onClick={() => { setQuery(''); setDebouncedQuery('') }}
                        >
                          <X size={13} aria-hidden="true" />
                        </button>
                      </Tooltip>
                    ) : null}
                  </label>
                  <SelectControl
                    label="标签筛选"
                    placeholder="全部标签"
                    compact
                    value={tag}
                    options={tagOptions}
                    onChange={setTag}
                    disabled={busy || (!tag && tagValues.length === 0)}
                  />
                </div>
                <div className={`memory-rows${isTreeMode ? ' memory-rows-tree' : ''}`}>
                  {isTreeMode ? (
                    <>
                      {treeRoots.map((root) => renderTreeNode(root, 0))}
                      {deferredNodes.length > 0 ? (
                        <div className="memory-tree-deferred" aria-label="待加载父文档的子文档">
                          <button
                            type="button"
                            className="memory-tree-load-more memory-tree-deferred-hint"
                            disabled={busy || loadingMore || listLoading}
                            onClick={() => void loadMore()}
                          >
                            {loadingMore ? '正在加载所属父文档…' : '加载更多以显示所属父文档'}
                          </button>
                          <div className="memory-tree-children" role="group">
                            {deferredNodes.map((node) => renderTreeNode(node, 1))}
                          </div>
                        </div>
                      ) : null}
                    </>
                  ) : (
                    items.map((item) => {
                      const hit = hits.find((entry) => entry.item.id === item.id)
                      const scope = scopeInfoFor(item.scope, item.projectId, item.libraryId)
                      const showSource =
                        selection.kind !== 'scope' ||
                        (isSearchMode && (selection.scope === 'project' || !sameScope(item, selection)))
                      const sourceLabel = item.scope === 'global'
                        ? (scope?.name ?? '个人空间记忆')
                        : (scope?.name ?? (item.scope === 'library' ? '独立记忆库' : '项目记忆'))
                      return (
                        <button type="button" key={item.id} aria-current={item.id === selectedId} className={`memory-row${item.id === selectedId ? ' memory-row-active' : ''}`} disabled={busy} onClick={() => choose(item.id)}>
                          <span className="memory-row-head"><strong>{item.title}</strong>{item.pinned ? <Pin size={13} aria-label="置顶" /> : null}</span>
                          <span className="memory-row-summary">{item.summary}</span>
                          {hit ? <span className="memory-snippet">{hit.snippet}<em>命中：{matchedText(hit)}</em></span> : null}
                          <span className="memory-row-meta">
                            {showSource ? <span className={`memory-source-tag${item.scope === 'global' ? ' memory-source-global' : ''}`}>{sourceLabel}</span> : null}
                            {item.tags.map((entry) => <span className="memory-tag" key={entry}>{entry}</span>)}
                            <time>{time(item.updatedAt)}</time>
                          </span>
                        </button>
                      )
                    })
                  )}
                  {isSearchMode && mergedRelatedHits.length > 0 ? (
                    <div className="memory-related-hits" aria-label="关联记忆">
                      <p className="memory-related-heading">
                        <Link2 size={12} aria-hidden="true" />
                        <span>关联文档</span>
                      </p>
                      {mergedRelatedHits.map((related) => (
                        <button
                          key={`rel:${related.item.id}`}
                          type="button"
                          className={`memory-row memory-related-row${related.item.id === selectedId ? ' memory-row-active' : ''}`}
                          disabled={busy}
                          onClick={() => navigateToMemory(related.item.id)}
                        >
                          <span className="memory-row-head">
                            <strong>{related.item.title}</strong>
                            <span className="memory-tag">
                              {related.relation === 'both' ? '双向' : related.relation === 'outgoing' ? '引用了' : '被引用'}
                            </span>
                          </span>
                          <span className="memory-row-summary">{related.item.summary}</span>
                        </button>
                      ))}
                    </div>
                  ) : null}
                  {!listLoading && !items.length ? <p className="memory-empty-note">{debouncedQuery.trim() ? '没有匹配的记忆。' : selection.kind === 'archived' ? '暂无已归档记忆。' : '暂无记忆。'}</p> : null}
                </div>
                {hasMoreItems && !listLoading && !debouncedQuery.trim() ? <div className="memory-list-more"><Button size="sm" variant="quiet" disabled={busy || loadingMore || listLoading} onClick={() => void loadMore()}>{loadingMore ? '正在加载…' : '加载更多'}</Button></div> : null}
              </section>
              {editorNode}
            </div>
          </>
        )}

        {drawer && active ? <Modal title="信息导航" className="workspace-drawer" dismissOnBackdrop close={() => setDrawer(false)}>{context(true)}</Modal> : null}

        {createOpen ? (
          <CreateMemoryDialog
            key={`${identity}:${createNonce}`}
            api={api}
            writableScopes={writableScopes}
            initialScopeKey={createInitialParent?.scopeKey ?? defaultCreateScopeKey}
            initialParent={createInitialParent ? { id: createInitialParent.id, title: createInitialParent.title } : null}
            initialScopeItems={
              selection.kind === 'scope' &&
              !isSearchMode &&
              scopeKey(selection.scope, selection.projectId, selection.libraryId) === (createInitialParent?.scopeKey ?? defaultCreateScopeKey)
                ? items
                : []
            }
            limits={limits}
            sessionNonce={createNonce}
            onClose={() => { setCreateOpen(false); setCreateInitialParent(null) }}
            onCreated={handleCreatedItem}
            onDirtyChange={setCreateDirty}
          />
        ) : null}

        <DiscardConfirmDialog
          open={Boolean(pendingSwitch)}
          title="放弃未保存的修改？"
          description={
            pendingSwitch?.kind === 'reload'
              ? '载入云端最新版本将丢失当前未保存的修改。你也可以返回继续编辑并保存。'
              : '切换后当前未保存的修改将会丢失。你也可以返回继续编辑并保存。'
          }
          cancelLabel="继续编辑"
          confirmLabel={pendingSwitch?.kind === 'reload' ? '放弃修改并载入' : '放弃修改并切换'}
          onCancel={() => setPendingSwitch(null)}
          onConfirm={confirmSwitch}
        />

        <ConfirmDialog
          open={Boolean(confirmDelete)}
          title="永久删除记忆？"
          description={
            confirmDelete
              ? <>将永久删除「{confirmDelete.title}」。永久删除后无法恢复，且历史版本将一并移除。</>
              : undefined
          }
          confirmLabel="永久删除"
          busyLabel="删除中…"
          variant="danger"
          busy={busy}
          error={deleteError}
          onCancel={() => { if (!busy) { setConfirmDelete(null); setDeleteError(null) } }}
          onConfirm={() => { if (confirmDelete) void executeDeleteItem(confirmDelete) }}
        />

        {historyOpen && detail && !restoreCandidate ? (
          <Modal title={`历史版本 · ${detail.title}`} wide preventClose={busy} close={() => { if (!busy) { setHistoryOpen(false); setHistoryError(null) } }}>
            <div className="dialog-body memory-history">
              {historyError ? <Notice tone="error">{historyError}</Notice> : null}
              {editorReadOnly ? <p className="memory-history-hint">当前记忆为{detail.status === 'archived' ? '已归档' : '只读'}状态，仅可查看历史版本。</p> : null}
              {historyLoading ? <p className="rail-hint" role="status">正在加载历史版本…</p> : null}
              {!historyLoading && !historyRevisions.length ? <p className="memory-empty-note">暂无历史版本。</p> : null}
              {historyRevisions.map((itemRevision) => (
                <article className="memory-history-row" key={itemRevision.version}>
                  <header>
                    <div>
                      <strong>版本 {itemRevision.version}</strong>
                      <p>{itemRevision.title}</p>
                    </div>
                    <Button
                      variant="quiet"
                      size="sm"
                      disabled={busy || editorReadOnly}
                      onClick={() => { setHistoryActionError(null); setRestoreCandidate(itemRevision) }}
                    >
                      <Undo2 size={15} />恢复此版本
                    </Button>
                  </header>
                  <p className="memory-history-summary">{itemRevision.summary}</p>
                  <details>
                    <summary>查看内容 · {time(itemRevision.savedAt)}</summary>
                    <pre>{itemRevision.content}</pre>
                  </details>
                </article>
              ))}
            </div>
          </Modal>
        ) : null}

        <ConfirmDialog
          open={Boolean(restoreCandidate && detail)}
          title={`恢复到版本 ${restoreCandidate?.version ?? ''}？`}
          description={
            dirty
              ? `将恢复到版本 ${restoreCandidate?.version ?? ''}，这会覆盖当前尚未保存的修改。`
              : `将当前记忆恢复到版本 ${restoreCandidate?.version ?? ''} 的内容。`
          }
          confirmLabel="恢复此版本"
          busyLabel="恢复中…"
          variant="danger"
          busy={busy}
          error={historyActionError}
          onCancel={() => { if (!busy) { setRestoreCandidate(null); setHistoryActionError(null) } }}
          onConfirm={() => { if (restoreCandidate) void executeRestoreVersion(restoreCandidate.version) }}
        />

        {createTableTarget ? (
          <CreateTableModal
            api={api}
            scope={createTableTarget.scope}
            projectId={createTableTarget.projectId}
            scopeLabel={createTableTarget.label}
            onClose={() => setCreateTableTarget(null)}
            onCreated={(created) => {
              if (created.scope === 'personal') {
                setPersonalTables((prev) => [created, ...prev.filter((item) => item.id !== created.id)])
                setPersonalTablesOpen(true)
              } else if (created.projectId) {
                setProjectTablesByProject((prev) => ({
                  ...prev,
                  [created.projectId!]: [created, ...(prev[created.projectId!] ?? []).filter((item) => item.id !== created.id)],
                }))
                setProjectTablesOpen(true)
                setOpenTableProjects((prev) => ({ ...prev, [created.projectId!]: true }))
              }
              setTablesGroupOpen(true)
              setCreateTableTarget(null)
              applySelection({
                kind: 'tables',
                scope: created.scope,
                ...(created.projectId ? { projectId: created.projectId } : {}),
                tableId: created.id,
              })
              onTablesChanged?.()
              toast.success(`表格「${created.name}」已创建`)
            }}
          />
        ) : null}

        {createLibraryOpen ? (
          <Modal
            title="新建记忆库"
            preventClose={busy}
            close={() => { if (!busy) { setCreateLibraryOpen(false); setLibraryError(null) } }}
          >
            <form
              className="dialog-body"
              onSubmit={(event) => {
                event.preventDefault()
                void createLibrary()
              }}
            >
              {libraryError ? <Notice tone="error">{libraryError}</Notice> : null}
              <FormField label="记忆库名称" htmlFor={`${libraryFormId}-name`} required>
                <input
                  id={`${libraryFormId}-name`}
                  autoFocus
                  maxLength={120}
                  required
                  disabled={busy}
                  placeholder="例如：后端架构规范"
                  value={libraryName}
                  onChange={(event) => {
                    setLibraryName(event.target.value)
                    setLibraryError(null)
                  }}
                />
              </FormField>
              <FormField label="说明" htmlFor={`${libraryFormId}-desc`}>
                <input
                  id={`${libraryFormId}-desc`}
                  maxLength={240}
                  disabled={busy}
                  placeholder="可选，简要说明用途"
                  value={libraryDesc}
                  onChange={(event) => setLibraryDesc(event.target.value)}
                />
              </FormField>
              <div className="dialog-actions">
                <Button variant="quiet" disabled={busy} onClick={() => { setCreateLibraryOpen(false); setLibraryError(null) }}>取消</Button>
                <Button type="submit" variant="primary" disabled={busy || !libraryName.trim()}>
                  {busy ? '创建中…' : '创建记忆库'}
                </Button>
              </div>
            </form>
          </Modal>
        ) : null}

        <ConfirmDialog
          open={Boolean(deleteLibraryTarget)}
          title="删除记忆库？"
          description={
            deleteLibraryTarget
              ? <>确认删除独立记忆库「{deleteLibraryTarget.name}」？删除后该记忆库及其关联关系将被移除，此操作无法恢复。</>
              : undefined
          }
          confirmLabel="确认删除"
          busyLabel="删除中…"
          variant="danger"
          busy={busy}
          error={deleteLibraryError}
          onCancel={() => { if (!busy) { setDeleteLibraryTarget(null); setDeleteLibraryError(null) } }}
          onConfirm={() => { if (deleteLibraryTarget) void executeDeleteLibrary(deleteLibraryTarget) }}
        />

        {quickCreateVolumeOpen && enableUnifiedDrive ? (
          <StorageVolumeModal
            api={api}
            scope="personal"
            policies={storageOverview?.policies ?? []}
            implementations={storageOverview?.implementations ?? []}
            onClose={() => setQuickCreateVolumeOpen(false)}
            onSaved={(created) => {
              setQuickCreateVolumeOpen(false)
              setStorageRevision((n) => n + 1)
              setFilesGroupOpen(true)
              applySelection({ kind: 'storage-volume', volumeId: created.id })
            }}
            onJumpToDevices={() => {
              setQuickCreateVolumeOpen(false)
              requestSelection({ kind: 'storage-admin', tab: 'devices' })
            }}
          />
        ) : null}
      </main>
    </>
  )
}
